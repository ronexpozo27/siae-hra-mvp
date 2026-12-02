import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitFor(check, description, { timeout = 8000, signal } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      const result = await check();
      if (result) return result;
    } catch {
      // Chrome puede estar reemplazando la página durante una navegación.
    }
    await delay(50, undefined, { signal });
  }
  throw new Error('No se completó: ' + description);
}

export async function startChrome() {
  const linuxCI = process.platform === 'linux' && process.env.GITHUB_ACTIONS === 'true';
  const flags = linuxCI ? ['--disable-dev-shm-usage'] : [];
  try {
    return await launchChrome(flags);
  } catch (error) {
    const sandboxFailure = /No usable sandbox|Failed to move to new namespace|SUID sandbox helper|Running as root without --no-sandbox/i;
    if (!linuxCI || !sandboxFailure.test(error.cause?.stderr ?? '')) throw error;
    console.warn('El sandbox de Chrome falló en el runner de GitHub. Se reintenta solo para la prueba local del runner.');
    return launchChrome([...flags, '--no-sandbox']);
  }
}

async function launchChrome(flags) {
  const base = resolve(tmpdir());
  const profile = await mkdtemp(join(base, 'siae-chrome-'));
  const executable = process.env.CHROME_BIN ||
    (process.platform === 'win32'
      ? join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe')
      : 'google-chrome');
  const child = spawn(executable, [
    '--headless', '--disable-gpu', '--no-first-run', ...flags,
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--window-size=1280,930', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  let reportedPort;
  let spawnError;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    stderr = (stderr + chunk).slice(-12000);
    reportedPort ??= stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)?.[1];
  });
  child.once('error', error => { spawnError = error; });
  const exited = new Promise(resolveExit => child.once('close', (code, signal) => resolveExit({ code, signal })));
  const startup = new AbortController();
  let socket;

  async function close() {
    startup.abort();
    socket?.close();
    child.kill();
    await exited;
    if (dirname(profile) === base) await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  try {
    const page = await Promise.race([
      waitFor(async () => {
        const port = reportedPort ?? (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0];
        if (!/^\d+$/.test(port)) return;
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', {
          signal: AbortSignal.any([startup.signal, AbortSignal.timeout(2000)]),
        });
        if (!response.ok) return;
        const pages = await response.json();
        return pages.find(target => target.type === 'page' && target.webSocketDebuggerUrl);
      }, 'arranque de Chrome', { timeout: 30000, signal: startup.signal }),
      exited.then(({ code, signal }) => {
        throw spawnError ?? new Error(`Chrome terminó antes de iniciar (código ${code}, señal ${signal}).`);
      }),
    ]);
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await once(socket, 'open', { signal: AbortSignal.timeout(4000) });

    let nextId = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      pending.get(message.id)?.(message);
    });

    function send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolveCommand, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Tiempo agotado en Chrome: ' + method));
        }, 5000);
        pending.set(id, message => {
          pending.delete(id);
          clearTimeout(timer);
          if (message.error) reject(new Error('Error de Chrome en ' + method));
          else resolveCommand(message.result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }

    return {
      close,
      send,
      async evaluate(expression) {
        const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error('Chrome no pudo evaluar el estado de la página.');
        return result.result.value;
      },
    };
  } catch (error) {
    await close().catch(cleanupError => console.warn('No se pudo limpiar el perfil de pruebas:', cleanupError.message));
    throw new Error(`${error.message}\nChrome stderr:\n${stderr.trim() || '(sin salida)'}`, { cause: { stderr } });
  }
}
