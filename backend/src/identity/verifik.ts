import { normalize, object, queryProvider, type Config, type Provider } from './provider';

export function verifik(config: Config, fetcher = fetch): Provider {
  return dni => {
    const url = new URL(config.endpoint);
    url.searchParams.set('documentType', 'DNI');
    url.searchParams.set('documentNumber', dni);
    return queryProvider(config, url, (status, value) => {
      const root = object(value);
      if (status === 404 && root?.code === 'NotFound') return { kind: 'not-found' };
      const data = object(root?.data);
      if (status !== 200 || !data || data.documentType !== 'DNI') return { kind: 'incomplete' };
      return normalize(dni, data.documentNumber, data.firstName, data.lastName, data.dateOfBirth, data.sex);
    }, fetcher);
  };
}
