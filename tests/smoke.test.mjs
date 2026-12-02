import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createApp } from '../dist/backend/server.js';

const run = promisify(execFile);

test('Express sirve Angular y comprueba PostgreSQL y Redis', async (context) => {
  const { app, closeDatabase } = createApp();
  const server = app.listen(0, '127.0.0.1');
  context.after(async () => {
    try {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    } finally {
      await closeDatabase();
    }
  });

  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function get(path) {
    const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(6000) });
    assert.equal(response.status, 200, `GET ${path} devolvió HTTP ${response.status}`);
    return response;
  }

  await context.test('GET /healthz confirma que Express está activo', async () => {
    assert.deepEqual(await (await get('/healthz')).json(), { status: 'ok' });
  });

  await context.test('GET /readyz confirma SELECT 1 y PONG desde Express', async () => {
    assert.deepEqual(await (await get('/readyz')).json(), {
      status: 'ready',
      postgres: true,
      redis: true,
    });
  });

  await context.test('GET / sirve un frontend Angular que renderiza en Chrome', async () => {
    const index = await get('/');
    assert.match(index.headers.get('content-type') ?? '', /^text\/html/);
    await index.text();

    const chrome = process.env.CHROME_BIN ||
      (process.platform === 'win32'
        ? `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`
        : 'google-chrome');
    const { stdout } = await run(chrome, [
      '--headless',
      '--disable-gpu',
      '--no-first-run',
      '--dump-dom',
      baseUrl,
    ], { timeout: 25_000, windowsHide: true });

    assert.match(stdout, /<app-root[^>]*>[\s\S]*?<h1>.*SIAE-HRA<\/h1>[\s\S]*?<\/app-root>/);
    assert.match(stdout, /<h2>Inicio de sesión<\/h2>/);
    assert.match(stdout, /id="user"[^>]*autocomplete="username"/);
    assert.match(stdout, /id="password"[^>]*autocomplete="current-password"[^>]*type="password"/);
    assert.match(stdout, /¿Olvidó su contraseña\?/);
  });
});
