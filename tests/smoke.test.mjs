import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { startChrome, waitFor } from './chrome.mjs';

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

  await context.test('GET / sirve un frontend Angular que renderiza en Chrome', async browserTest => {
    const index = await get('/');
    assert.match(index.headers.get('content-type') ?? '', /^text\/html/);
    await index.text();

    const chrome = await startChrome();
    browserTest.after(() => chrome.close());
    await chrome.send('Page.navigate', { url: baseUrl });
    const html = await waitFor(() => chrome.evaluate(
      'document.querySelector("#password") && document.querySelector("app-root")?.outerHTML',
    ), 'formulario de autenticación');

    assert.match(html, /<app-root[^>]*>[\s\S]*?<h1>.*SIAE-HRA<\/h1>[\s\S]*?<\/app-root>/);
    assert.equal(await chrome.evaluate('document.querySelector(".auth-card h2").textContent.trim()'), 'Inicio de sesión');
    assert.match(html, /id="user"[^>]*autocomplete="username"/);
    assert.match(html, /id="password"[^>]*autocomplete="current-password"[^>]*type="password"/);
    assert.match(html, /¿Olvidó su contraseña\?/);
  });
});
