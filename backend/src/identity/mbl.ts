import { normalize, object, queryProvider, type Config, type Provider } from './provider';

export function mbl(config: Config, fetcher = fetch): Provider {
  return dni => {
    const url = new URL(config.endpoint);
    url.pathname += '/' + dni;
    return queryProvider(config, url, (status, value) => {
      const root = object(value);
      const data = object(root?.data);
      if (status !== 200 || root?.success !== true || !data) return { kind: 'incomplete' };
      const surnames = [data.apellido_paterno, data.apellido_materno];
      if (surnames.some(part => typeof part !== 'string' || !/\p{L}/u.test(part))) return { kind: 'incomplete' };
      return normalize(dni, data.numero, data.nombres, surnames.join(' '), data.fecha_nacimiento, data.sexo);
    }, fetcher);
  };
}
