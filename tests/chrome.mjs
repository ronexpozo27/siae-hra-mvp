import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitFor(check, description) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch {
      // Chrome puede estar reemplazando la página durante una navegación.
    }
    await delay(50);
  }
  throw new Error('No se completó: ' + description);
}

export async function startChrome() {
  const base = resolve(tmpdir());
  const profile = await mkdtemp(join(base, 'siae-chrome-'));
  const executable = process.env.CHROME_BIN ||
    (process.platform === 'win32'
      ? join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe')
      : 'google-chrome');
  const child = spawn(executable, [
    '--headless', '--disable-gpu', '--no-first-run',
    '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--window-size=1280,930', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  const exited = once(child, 'exit').catch(() => undefined);
  let socket;

  async function close() {
    socket?.close();
    child.kill();
    await exited;
    if (dirname(profile) === base) await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }

  try {
    const port = await Promise.race([
      waitFor(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0], 'arranque de Chrome'),
      exited.then(() => { throw new Error('Chrome terminó antes de iniciar.'); }),
    ]);
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list', {
      signal: AbortSignal.timeout(4000),
    })).json();
    const page = pages.find(target => target.type === 'page');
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
    await close();
    throw error;
  }
}
