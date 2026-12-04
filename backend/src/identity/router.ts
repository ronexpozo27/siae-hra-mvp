import express, { Router, type ErrorRequestHandler } from 'express';
import { requestHasTrustedOrigin } from '../auth/router';
import type { createIdentityLookup } from './lookup';
import { validProvider } from './selection';
import { object } from './provider';
import { auditIdentityProvider, auditIdentityTrace } from '../audit/recorder';

export function identityRouter(lookup: ReturnType<typeof createIdentityLookup>): Router {
  const router = Router();
  router.post('/lookup', (request, response, next) => {
    if (!requestHasTrustedOrigin(request)) {
      response.status(403).json({ error: 'Origen no permitido.' });
      return;
    }
    if (!request.is('application/json')) {
      response.status(400).json({ error: 'Se requiere un cuerpo JSON.' });
      return;
    }
    next();
  }, express.json({ limit: '1kb' }), async (request, response) => {
    const body = object(request.body);
    const dni = body && Object.keys(body).every(key => key === 'dni' || key === 'provider') ? body.dni : undefined;
    const selected = body?.provider === undefined ? 'endpoint' : body.provider;
    if (!validProvider(selected)) {
      response.status(400).json({ error: 'Proveedor de identidad inválido.' });
      return;
    }
    const result = await lookup(dni, (provider, outcome) => auditIdentityProvider(response, dni, provider, outcome), {
      provider: selected, observe: trace => auditIdentityTrace(response, dni, trace),
    });
    response.status(result.status).json(result.body);
  });

  const handleError: ErrorRequestHandler = (failure: unknown, _request, response, next) => {
    if (response.headersSent) {
      next(new Error('Consulta de identidad no disponible.'));
      return;
    }
    const status = object(failure)?.status;
    if (status === 400 || status === 413 || status === 415) {
      response.status(400).json({ error: 'Solicitud inválida.' });
    } else response.status(503).json({ error: 'Consulta de identidad no disponible.' });
  };
  router.use(handleError);
  return router;
}
