import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';
import { startChrome, waitFor } from './chrome.mjs';

const pages = [
  ['/inicio', 'Inicio'], ['/usuarios', 'Usuarios'], ['/pacientes', 'Pacientes'],
  ['/historial-clinico', 'Historial clínico'], ['/laboratorio', 'Laboratorio'],
  ['/imagenes', 'Imágenes'], ['/seguros', 'Seguros'], ['/recetas', 'Recetas'],
  ['/ordenes', 'Órdenes'], ['/farmacia', 'Farmacia'], ['/auditoria', 'Auditoría'],
];
const apiPaths = [
  ['/usuarios', '/users'], ['/pacientes', '/patients'], ['/pacientes', '/identity/lookup'],
  ['/historial-clinico', '/services/hc/query'], ['/laboratorio', '/services/lab/records'],
  ['/imagenes', '/services/img/consultations'], ['/seguros', '/services/insurance/query'],
  ['/recetas', '/prescriptions'], ['/ordenes', '/orders'],
  ['/farmacia', '/pharmacy-requests'], ['/farmacia', '/services/pharmacy/query'], ['/auditoria', '/audit'],
];
const scenarios = [
  { role: 'ADMIN_TI', label: 'Administrador TI', username: 'prueba-admin', denied: [] },
  { role: 'MEDICO', label: 'Médico', username: 'prueba-medico', denied: ['/usuarios', '/auditoria'] },
  { role: 'ENFERMERIA', label: 'Enfermería', username: 'prueba-enfermeria', denied: ['/usuarios', '/ordenes', '/auditoria'] },
];

test('T005: dashboard y permisos con los tres roles en Chrome', { timeout: 90000 }, async context => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  process.env.IDENTITY_MODE = 'endpoint-stub';
  delete process.env.APP_ORIGIN;
  delete process.env.SESSION_TTL_SECONDS;
  const pool = createDatabasePool();
  const identities = [];
  const password = randomBytes(24).toString('hex');
  const profileCalls = [];
  const clinicalHistory = {
    attentions: [{ date: '2020-01-01', type: 'Control simulado' }],
    summary: { code: 'HC-SIM-100', bloodGroup: 'AB', rh: '+', allergies: [],
      reviewCount: 3, medications: [{ date: '2020-01-01', name: 'Producto ficticio A' }],
      background: 'Antecedente ficticio de fractura antigua' },
  };
  const labPanel = { code: 'LAB-SIM-011', date: '2025-05-12', groups: [
    { name: 'Hemograma', rows: [
      { exam: 'Hemoglobina', result: '13.1', unit: 'g/dL' }, { exam: 'Hematocrito', result: '40', unit: '%' },
      { exam: 'Leucocitos', result: '7000', unit: 'células/µL' }, { exam: 'Plaquetas', result: '250000', unit: 'células/µL' },
    ] },
    { name: 'Bioquímica', rows: ['Glucosa', 'Urea', 'Creatinina'].map(exam => ({ exam, result: '12', unit: 'mg/dL' })) },
    { name: 'Perfil lipídico', rows: ['Colesterol total', 'HDL', 'LDL', 'Triglicéridos'].map(exam => ({ exam, result: '85', unit: 'mg/dL' })) },
    { name: 'Coagulación', rows: [{ exam: 'Tiempo de protrombina', result: '12', unit: 's' }, { exam: 'INR', result: '1', unit: 'adimensional' }] },
    { name: 'Examen de orina', rows: [
      { exam: 'Color', result: 'Ámbar', unit: '' }, { exam: 'Aspecto', result: 'Transparente', unit: '' },
      { exam: 'pH', result: '6', unit: 'adimensional' }, { exam: 'Proteínas', result: 'Negativo', unit: '' },
      { exam: 'Glucosa', result: 'Negativo', unit: '' },
    ] },
  ] };
  const imageReferences = {
    tac: { code: 'IMG-SIM-001', dataset: 'organamnist', asset: 'organamnist-001.png' },
    eco: { code: 'IMG-SIM-026', dataset: 'breastmnist', asset: 'breastmnist-001.png' },
    rx: { code: 'IMG-SIM-051', dataset: 'pneumoniamnist', asset: 'pneumoniamnist-001.png' },
    rm: { code: 'RM-SIM-001', dataset: 'figshare-brain-mri', asset: 'rm-sim-001.png' },
  };
  const plan = { code: 'SEG-009', name: 'Sanitas EPS', kind: 'EPS', description: 'Plan de prueba',
    coverage: 'Cobertura referencial de prueba', sourceUrl: 'https://www.gob.pe/' };
  const { app, closeDatabase } = createApp(undefined, undefined, {
    insuranceCatalog: async () => [plan],
    list: async () => [],
    health: async () => 'operational',
    queryImages: async (_dni, modalities) => modalities.map(modality => ({
      modality, available: true, simulated: true, version: 1, data: {
        image: imageReferences[modality],
        reports: [{ date: '2025-05-12', study: 'Estudio simulado', report: 'Informe ficticio A' }],
      },
    })),
    image: async () => Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkXQAAAAASUVORK5CYII=', 'base64'),
    query: async (service, dni) => {
      if (service === 'insurance') {
        profileCalls.push(dni);
        if (dni === '00000003') await new Promise(resolve => setTimeout(resolve, 600));
        if (dni === '00000001' || dni === '00000003') {
          return { available: true, simulated: true, version: 1, data: { insurer: 'Sanitas EPS', plan } };
        }
      }
      if (service === 'hc') {
        if (dni === '00000002') throw Error('HC no disponible temporalmente');
        if (dni === '00000001' || dni === '00000003') {
          return { available: true, simulated: true, version: 1, data: clinicalHistory };
        }
      }
      if (service === 'lab' && dni === '00000011') return { available: true, simulated: true, version: 1, data: { panel: labPanel, results: [] } };
      return { available: false, simulated: true, version: 1, data: null };
    },
  });
  const server = app.listen(0, '127.0.0.1');
  let chrome;
  context.after(async () => {
    try {
      await chrome?.close();
    } finally {
      try {
        await new Promise((resolveClose, reject) => {
          server.close(error => error ? reject(error) : resolveClose());
          server.closeAllConnections();
        });
        await closeDatabase();
      } finally {
        try {
          const ids = identities.map(user => user.id);
          await pool.query('DELETE FROM siae_hra.consultations WHERE actor_id = ANY($1::uuid[])', [ids]);
          await pool.query('DELETE FROM siae_hra.users WHERE id = ANY($1::uuid[])', [ids]);
        } finally {
          await pool.end();
        }
      }
    }
  });

  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const api = apiPaths.map(([, path]) => '/api/v1' + path);
  const absent = await Promise.all(api.map(path => fetch(base + path, { signal: AbortSignal.timeout(4000) })));
  for (const response of absent) {
    assert.equal(response.status, 401);
    await response.json();
  }

  // Las capturas usan nombres de prueba fijos; las pruebas ordinarias usan un sufijo único.
  const screenshots = process.env.T005_SCREENSHOT_DIR;
  const suffix = screenshots ? '' : '-' + randomBytes(8).toString('hex');
  if (screenshots) await mkdir(resolve(screenshots), { recursive: true });
  const passwordHash = await hashPassword(password);
  for (const scenario of scenarios) {
    const { rows: [user] } = await pool.query(`
      INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1, $2, $3)
      RETURNING id, username
    `, [scenario.username + suffix, scenario.role, passwordHash]);
    identities.push(user);
  }

  chrome = await startChrome();
  const ui = chrome;
  async function navigate(path) {
    await ui.send('Page.navigate', { url: base + path });
  }
  const loginReady = () => waitFor(() => ui.evaluate(
    'location.pathname === "/login" && Boolean(document.querySelector("#password"))',
  ), 'formulario de inicio de sesión');
  const homeReady = () => waitFor(() => ui.evaluate(
    'location.pathname === "/inicio" && Boolean(document.querySelector(".cards .module-card"))',
  ), 'dashboard de inicio');

  assert.equal((await fetch(base + '/api/v1/dashboard/summary')).status, 401);
  await navigate('/usuarios');
  await loginReady();
  for (const [index, scenario] of scenarios.entries()) {
    await context.test(scenario.role + ': menú, tarjetas, rutas directas, API y sesión', async () => {
      const username = identities[index].username;
      await ui.evaluate(`
        (() => {
          document.querySelector('#user').value = ${JSON.stringify(username)};
          document.querySelector('#password').value = ${JSON.stringify(password)};
          document.querySelector('.auth-card form').requestSubmit();
        })()
      `);
      await homeReady();
      const allowed = pages.filter(([path]) => !scenario.denied.includes(path));
      const navigation = await ui.evaluate(
        'Array.from(document.querySelectorAll(".sidebar a"), a => [a.getAttribute("href"), a.textContent.trim()])',
      );
      assert.deepEqual(navigation, allowed);
      const quick = scenario.role === 'ENFERMERIA'
        ? ['Registrar paciente', 'Ver pacientes', 'Historial clínico', 'Laboratorio', 'Imágenes', 'Seguros']
        : ['Ver pacientes', 'Historial clínico', 'Laboratorio', 'Imágenes', 'Recetas', 'Órdenes', 'Farmacia', 'Seguros'];
      if (scenario.role === 'ADMIN_TI') {
        assert.deepEqual(await ui.evaluate(
          'Array.from(document.querySelectorAll(".module-card"), a => [a.getAttribute("href"), a.querySelector("strong").textContent.trim()])',
        ), allowed.slice(1));
        await waitFor(() => ui.evaluate('document.querySelector(".metric-card strong")?.textContent === "3"'), 'indicadores reales del administrador');
        assert.equal(await ui.evaluate('document.querySelectorAll(".trend-days li").length'), 7);
        const first = await ui.evaluate('document.querySelector(".dashboard-timestamp time").dateTime');
        await ui.evaluate('document.querySelector(".home-heading button").click()');
        await waitFor(() => ui.evaluate('document.querySelector(".dashboard-timestamp time")?.dateTime !== ' + JSON.stringify(first)), 'actualización administrativa');
      } else {
        assert.deepEqual(await ui.evaluate('Array.from(document.querySelectorAll(".module-card strong"), el => el.textContent.trim())'), quick);
        assert.equal(await ui.evaluate('Boolean(document.querySelector(".metrics, .infrastructure"))'), false);
        assert.equal(await ui.evaluate('performance.getEntriesByType("resource").some(resource => resource.name.endsWith("/dashboard/summary"))'), false);
      }
      assert.equal(await ui.evaluate('fetch("/api/v1/dashboard/summary").then(response => response.status)'), scenario.role === 'ADMIN_TI' ? 200 : 403);
      assert.equal(await ui.evaluate('Array.from(document.querySelectorAll(".sidebar a, .sidebar button, .module-card")).every(element => element.querySelector("app-icon svg[focusable=false]") && element.querySelector("app-icon").getAttribute("aria-hidden") === "true")'), true);
      for (const width of [1024, 768, 390]) {
        await ui.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
        const sizes = await ui.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]');
        assert.equal(sizes[0], sizes[1], 'Desbordamiento horizontal en ' + width + ' px');
        if (screenshots && width === 390) {
          const { data } = await ui.send('Page.captureScreenshot', { format: 'png' });
          await writeFile(resolve(screenshots, scenario.role + '-movil.png'), Buffer.from(data, 'base64'));
        }
      }
      await ui.send('Emulation.clearDeviceMetricsOverride');
      assert.equal(await ui.evaluate('document.querySelector(".identity").textContent.trim()'), username + ' · ' + scenario.label);

      if (screenshots) {
        const { data } = await ui.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(resolve(screenshots, scenario.role + '.png'), Buffer.from(data, 'base64'));
      }

      if (scenario.role !== 'ADMIN_TI') {
        await ui.evaluate('Array.from(document.querySelectorAll(".module-card")).find(card => card.textContent.includes("Ver pacientes")).click()');
        await waitFor(() => ui.evaluate('document.querySelector("#patients-query") !== null'), 'acceso directo al listado');
        await navigate('/inicio');
        await homeReady();
        if (scenario.role === 'ENFERMERIA') {
          await ui.evaluate('Array.from(document.querySelectorAll(".module-card")).find(card => card.textContent.includes("Registrar paciente")).click()');
          await waitFor(() => ui.evaluate('document.querySelector("#patient-dni") !== null'), 'acceso directo al registro');
        }
      }
      const statuses = await ui.evaluate(
        `Promise.all(${JSON.stringify(api)}.map(async path => {
          const response = await fetch(path);
          await response.json();
          return response.status;
        }))`,
      );
      assert.deepEqual(statuses, apiPaths.map(([path, endpoint]) => scenario.denied.includes(path) ? 403
        : ['/users', '/patients', '/prescriptions', '/orders', '/pharmacy-requests', '/audit', '/services/lab/records', '/services/img/consultations'].includes(endpoint) ? 200 : 404));
      await navigate('/recetas');
      await waitFor(() => ui.evaluate(
        'Boolean(document.querySelector("#rx-dni")) && document.querySelector(".prescriptions-panel").textContent.includes("RECETAS SIMULADAS")',
      ), 'formulario de recetas simuladas');
      if (!scenario.denied.includes('/ordenes')) {
        await navigate('/ordenes');
        await waitFor(() => ui.evaluate(
          'document.querySelector("#order-destination")?.options.length === 4 && document.querySelector(".orders-panel").textContent.includes("ÓRDENES SIMULADAS")',
        ), 'formulario de órdenes simuladas');
      }
      await navigate('/farmacia');
      await waitFor(() => ui.evaluate(
        'document.querySelector("#pharmacy-section")?.options.length === 7 && document.querySelector("#pharmacy-quantity")?.min === "1" && document.querySelector(".pharmacy-panel").textContent.includes("SOLICITUDES SIMULADAS")',
      ), 'formulario de farmacia simulada');
      if (scenario.role === 'ADMIN_TI') {
        await navigate('/auditoria');
        await waitFor(() => ui.evaluate(
          'Boolean(document.querySelector("#audit-query")) && document.querySelector(".audit-panel").textContent.includes("Solo lectura")',
        ), 'bitácora de auditoría de solo lectura');
        for (const path of ['/historial-clinico', '/laboratorio', '/imagenes', '/seguros']) {
          await navigate(path);
          await waitFor(() => ui.evaluate(
            'Boolean(document.querySelector("#service-dni")) && /Datos simulados|Sin validez cl.nica|Afiliaci.n simulada/.test(document.querySelector(".external-panel").textContent)',
          ), 'consulta externa en ' + path);
        }
        await ui.evaluate(`
          Array.from(document.querySelectorAll('.external-panel button'))
            .find(button => button.textContent.includes('Gestionar registros')).click()
        `);
        await waitFor(() => ui.evaluate(
          'Array.from(document.querySelectorAll(".external-panel button")).some(button => button.textContent.includes("Nuevo registro") && !button.disabled)',
        ), 'gestión de registros simulados');
        await ui.evaluate(`
          Array.from(document.querySelectorAll('.external-panel button'))
            .find(button => button.textContent.includes('Nuevo registro')).click()
        `);
        await waitFor(() => ui.evaluate(
          'Boolean(document.querySelector("dialog[open] #record-dni")) && document.querySelector("dialog").textContent.includes("Sanitas EPS")',
        ), 'formulario de seguro simulado');
        await ui.evaluate('document.querySelector("dialog[open] button[type=button]").click()');
        await ui.evaluate('document.querySelector(".external-panel > .users-actions > button").click()');
        await waitFor(() => ui.evaluate('!document.querySelector("dialog[open]") && Boolean(document.querySelector("#service-dni"))'), 'formulario Seguros');
        await ui.evaluate('(() => { const field = document.querySelector("#service-dni"); field.value = "00000001"; field.form.requestSubmit(); })()');
        await waitFor(() => ui.evaluate('document.querySelector(".external-panel a")?.href === "https://www.gob.pe/"'), 'fuente oficial de la cobertura');
        assert.ok(await ui.evaluate('document.querySelector(".external-panel").textContent.includes("Cobertura referencial de prueba")'));
        profileCalls.length = 0;
        await navigate('/usuarios');
        await waitFor(() => ui.evaluate('Boolean(document.querySelector("#users-password"))'), 'formulario de usuarios');
        const fixture = 't006-ui-' + randomBytes(8).toString('hex');
        try {
          await ui.evaluate(`
            (() => {
              document.querySelector('#users-name').value = 'Cuenta ficticia';
              document.querySelector('#users-username').value = ${JSON.stringify(fixture)};
              document.querySelector('#users-password').value = ${JSON.stringify(password)};
              const type = document.querySelector('#users-access-type');
              type.value = 'indefinite';
              type.dispatchEvent(new Event('change'));

            })()
          `);
          await waitFor(() => ui.evaluate('document.querySelector("#users-access-end").disabled'), 'vencimiento deshabilitado para acceso indefinido');
          await ui.evaluate('document.querySelector(".users-panel form").requestSubmit()');
          await waitFor(() => ui.evaluate('document.querySelector(".users-panel [role=status]")?.textContent.includes("Registro guardado")'), 'alta desde Angular');
          await ui.evaluate('Array.from(document.querySelectorAll(".users-panel button")).find(button => button.textContent.includes("Ver usuarios")).click()');
          await waitFor(() => ui.evaluate(`document.querySelector(".users-table")?.textContent.includes(${JSON.stringify(fixture)})`), 'listado de usuarios');
        } finally {
          await pool.query('DELETE FROM siae_hra.users WHERE username = $1', [fixture]);
        }
      }
      if (scenario.denied.includes('/ordenes')) {
        assert.equal(await ui.evaluate(`
          fetch('/api/v1/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
            .then(response => response.status)
        `), 403);
      }

      for (const path of scenario.denied) {
        await navigate(path);
        await waitFor(() => ui.evaluate(
          'location.pathname === "/acceso-denegado" && document.querySelector(".dashboard-content h1")?.textContent.trim() === "Acceso denegado"',
        ), 'guard de ' + path);
      }

      await navigate('/inicio');
      await homeReady();
      await ui.evaluate('document.querySelector(\'.module-card[href^="/pacientes"]\').click()');
      const patientsReady = () => waitFor(() => ui.evaluate(
        'location.pathname === "/pacientes" && document.querySelector(".dashboard-content h1")?.textContent.trim() === "Pacientes"',
      ), 'vista de Pacientes');
      await patientsReady();
      await ui.send('Page.reload');
      await patientsReady();
      assert.equal(await ui.evaluate('document.querySelector(".identity").textContent.trim()'), username + ' · ' + scenario.label);

      if (scenario.role === 'ADMIN_TI') {
        await ui.evaluate(`
          Array.from(document.querySelectorAll('.patients-panel button'))
            .find(button => button.textContent.includes('Registrar paciente')).click()
        `);
        await waitFor(() => ui.evaluate('Boolean(document.querySelector("#patient-dni"))'), 'formulario de pacientes');
        assert.equal(await ui.evaluate('Boolean(document.querySelector("#patient-condition"))'), false);
        assert.deepEqual(await ui.evaluate('Array.from(document.querySelector("#patient-identity-provider").options, option => option.value)'), ['endpoint', 'apiperu']);
        assert.equal(await ui.evaluate('document.querySelector("#patient-identity-provider").value'), 'endpoint');
        const setDni = value => ui.evaluate(
          '(() => { const input = document.querySelector("#patient-dni"); input.value = '
          + JSON.stringify(value) + '; input.dispatchEvent(new Event("input", { bubbles: true })); })()',
        );
        const profileValues = () => ui.evaluate('["insurance", "history"].map(key => document.querySelector("#patient-" + key).value)');
        assert.deepEqual(await profileValues(), ['Pendiente de consulta', 'Pendiente de consulta']);
        assert.equal(await ui.evaluate('["insurance", "history"].every(key => document.querySelector("#patient-" + key).readOnly)'), true);
        await setDni('0000000');
        await setDni('00000002');
        await setDni('00000001');
        await waitFor(async () => (await profileValues())[0] === 'Consultando', 'estado de consulta del formulario');
        await waitFor(async () => (await profileValues())[0] === 'Sanitas EPS', 'consulta automática de perfiles');
        await waitFor(async () => (await profileValues())[1] === 'Disponible', 'estado independiente de HC');
        assert.deepEqual(await profileValues(), ['Sanitas EPS', 'Disponible']);
        assert.ok(await ui.evaluate('document.querySelector("#patient-insurance-coverage").textContent.includes("Cobertura referencial")'));
        assert.deepEqual(profileCalls, ['00000001']);
        await ui.evaluate('document.querySelector("#patient-history-open").click()');
        await waitFor(() => ui.evaluate('document.querySelector(".patients-panel").textContent.includes("Control simulado")'), 'detalle de historial');
        const patientHistory = await ui.evaluate('document.querySelector("app-clinical-history").textContent');
        for (const label of ['HC-SIM-100', 'AB+', 'Ninguna registrada', 'Producto ficticio A', 'fractura antigua', 'Sin validez clínica']) {
          assert.ok(patientHistory.includes(label));
        }
        await setDni('00000001');
        await waitFor(() => ui.evaluate('document.querySelector("#patient-lookup")?.disabled === false'), 'botón Consultar DNI');
        await ui.evaluate('document.querySelector("#patient-lookup").click()');
        await waitFor(() => ui.evaluate(
          'Boolean(document.querySelector("#patient-names")?.value && document.querySelector("#patient-surnames")?.value) && document.querySelector(".patients-panel").textContent.includes("Identidad sin verificar")',
        ), 'autocompletado identificado como ficticio');
        assert.equal(await ui.evaluate(`['#patient-birth', '#patient-sex'].every(selector => {
          const field = document.querySelector(selector);
          return field.required && !field.value;
        })`), true);
        assert.deepEqual(profileCalls, ['00000001']);
        await ui.evaluate(`(() => {
          const selector = document.querySelector('#patient-identity-provider');
          selector.value = 'apiperu';
          selector.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitFor(() => ui.evaluate('document.querySelector("#patient-names").value === ""'), 'cambio de proveedor limpia autocompletado');
        assert.deepEqual(await profileValues(), ['Sanitas EPS', 'Disponible']);
        await ui.evaluate('document.querySelector("#patient-lookup").click()');
        await waitFor(() => ui.evaluate('document.querySelector(".patients-panel").textContent.includes("no está configurado")'), 'proveedor secundario deshabilitado');
        assert.deepEqual(profileCalls, ['00000001']);
        await setDni('00000003');
        await waitFor(() => profileCalls.includes('00000003'), 'inicio de consulta que quedará obsoleta');
        await setDni('00000002');
        await waitFor(async () => (await profileValues())[0] === 'No disponible', 'ausencia de seguro');
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.deepEqual(await profileValues(), ['No disponible', 'Error de conexión o respuesta']);
        assert.equal(await ui.evaluate('Boolean(document.querySelector("#patient-history-open"))'), false);
        await setDni('');
        await waitFor(async () => (await profileValues())[0] === 'Pendiente de consulta', 'limpieza de resultados');
        await ui.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        assert.ok(await ui.evaluate(
          'document.documentElement.scrollWidth === innerWidth && document.querySelector(".sidebar nav").scrollWidth > innerWidth',
        ));
        await ui.send('Emulation.clearDeviceMetricsOverride');
        await navigate('/historial-clinico');
        await waitFor(() => ui.evaluate('Boolean(document.querySelector("#service-dni"))'), 'formulario de historial');
        await ui.evaluate(          '(() => { const field = document.querySelector("#service-dni"); field.value = "00000001"; field.form.requestSubmit(); })()',
        );
        await waitFor(() => ui.evaluate('Boolean(document.querySelector("app-clinical-history"))'), 'resultado del módulo de historial');
        assert.equal(await ui.evaluate('document.querySelector("app-clinical-history").textContent'), patientHistory);
        if (screenshots) {
          const { data } = await ui.send('Page.captureScreenshot', { format: 'png' });
          await writeFile(resolve(screenshots, 'historial-clinico.png'), Buffer.from(data, 'base64'));
        }
        await navigate('/laboratorio');
        await waitFor(() => ui.evaluate('Boolean(document.querySelector("#service-dni"))'), 'formulario de Laboratorio');
        await ui.evaluate('(() => { const field = document.querySelector("#service-dni"); field.value = "00000011"; field.form.requestSubmit(); })()');
        await waitFor(() => ui.evaluate('Boolean(document.querySelector("app-lab-results"))'), 'panel sintético de Laboratorio');
        const panel = await ui.evaluate('document.querySelector("app-lab-results").textContent');
        for (const label of ['LAB-SIM-011', '2025-05-12', 'Hematología', 'Hemoglobina', 'g/dL', 'Bioquímica', 'Perfil lipídico', 'Coagulación', 'Examen de orina']) {
          assert.ok(panel.includes(label));
        }
        assert.equal(await ui.evaluate('document.querySelector(".external-panel").textContent.includes("Sin validez clínica")'), true);
        assert.equal(await ui.evaluate('document.querySelectorAll("app-lab-results tbody tr").length'), 18);
        assert.equal(await ui.evaluate('document.querySelector(".external-panel").textContent.includes("00000002")'), false);
        await navigate('/imagenes');
        await waitFor(() => ui.evaluate('Boolean(document.querySelector("#service-dni"))'), 'formulario de Imágenes');
        const submit = 'document.querySelector("#service-dni").form.querySelector("button[type=submit]")';
        const setImageDni = value => ui.evaluate('(() => { const f = document.querySelector("#service-dni"); f.value = '
          + JSON.stringify(value) + '; f.dispatchEvent(new Event("input", { bubbles: true })); })()');
        await setImageDni('00000011');
        assert.equal(await ui.evaluate(submit + '.disabled'), true);
        assert.equal(await ui.evaluate('document.querySelectorAll(".image-modalities input:checked").length'), 0);
        await ui.evaluate('document.querySelector(".image-modalities input").click()');
        await setImageDni('00000');
        assert.equal(await ui.evaluate(submit + '.disabled'), true);
        await setImageDni('00000011');
        await waitFor(() => ui.evaluate(submit + '.disabled === false'), 'búsqueda de imágenes habilitada');
        await ui.evaluate(submit + '.click()');
        await waitFor(() => ui.evaluate('document.querySelectorAll("app-image-study").length === 4'), 'cuatro imágenes');
        for (const [index, { code }] of Object.values(imageReferences).entries()) {
          const study = 'document.querySelectorAll("app-image-study")[' + index + ']';
          await waitFor(() => ui.evaluate(study + '.querySelector("figure img").naturalWidth > 0'), 'imagen de referencia cargada');
          const reference = await ui.evaluate(study + '.textContent');
          for (const label of [code, 'CC BY 4.0', 'No corresponde al DNI', '2025-05-12', 'Región anatómica']) assert.ok(reference.includes(label));
          await ui.evaluate(study + '.querySelector("figure button").click()');
          await waitFor(() => ui.evaluate(study + '.querySelector("dialog[open] img")?.naturalWidth > 0'), 'imagen ampliada');
          assert.ok(await ui.evaluate(study + '.querySelector("dialog[open] img").getBoundingClientRect().width > 128'));
          await ui.evaluate(study + '.querySelector("dialog button").click()');
        }
        await ui.evaluate('document.querySelector("#service-dni").form.querySelector("button[type=button]").click()');
        await waitFor(() => ui.evaluate('!document.querySelector("#service-dni").value && !document.querySelector("app-image-study")'), 'formulario de imágenes limpio');
        assert.equal(await ui.evaluate('document.querySelectorAll(".image-modalities input:checked").length'), 0);
      }

      await ui.evaluate('document.querySelector(".sidebar button").click()');
      await loginReady();
      await navigate('/pacientes');
      await loginReady();
    });
  }
});
