# siae-hra
MVP académico. Repositorio y despliegue independientes. Leer AGENTS.md y specs/spec.md, plan.md, tasks.md, contract.md. Demo aprobado: specs/SIAE-HRA-admin.html. El titular validó Endpoint.pe y ApiPeruDev desde Registrar paciente en un entorno privado.

Endpoint.pe consulta nombres y apellidos. Fecha de nacimiento y sexo son manuales. Las simulaciones son persistentes por sujeto y servicio.

## Ejecutar la base de T001

Desde `siae-hra`, con Node.js 26 y npm. En Windows PowerShell:

```powershell
npm.cmd ci --engine-strict
npm.cmd run build
npm.cmd start
```

Express sirve el frontend Angular en http://localhost:3000/ y el endpoint
de salud en http://localhost:3000/healthz. La variable `PORT` configura el puerto.

## Infraestructura local de T002

Si todavía no existe `.env`, copia `.env.example` y asigna a
`POSTGRES_PASSWORD` una contraseña propia para desarrollo. Conserva ese archivo
en tu equipo. Git lo ignora.

```powershell
docker compose config --quiet
docker compose up -d --wait
docker compose ps
npm.cmd ci --engine-strict
npm.cmd run build
npm.cmd run db:migrate
npm.cmd start
```

PostgreSQL escucha en `127.0.0.1:15432` y Redis en `127.0.0.1:16379`.
Puedes cambiar esos puertos mediante `POSTGRES_PORT` y `REDIS_PORT` en `.env`.
Express utiliza esos mismos valores para las conexiones locales. Si configuras
`DATABASE_URL` o `REDIS_URL`, cada URL tiene prioridad sobre la configuración local.

Para comprobar las conexiones desde Express, consulta
`http://localhost:3000/readyz`. Devuelve HTTP 200 cuando PostgreSQL responde a
`SELECT 1` y Redis devuelve `PONG`. Si una dependencia falla, devuelve HTTP 503.
`/healthz` sigue comprobando que Express esté en ejecución.

La migración inicial crea el esquema `siae_hra`. El comando registra las migraciones
aplicadas en PostgreSQL y puede ejecutarse otra vez sobre la misma base. El volumen
`siae-hra_postgres-data` conserva los datos tras reiniciar los contenedores.

## Integración continua de T003

El workflow `CI` se ejecuta con cada push a `main` y cada pull request
dirigido a `main`. El job `SIAE-HRA CI` usa Ubuntu y Node.js 26.14.0.
GitHub Actions crea PostgreSQL y Redis temporales para el job. La configuración
de pruebas se define en el workflow y no requiere el archivo `.env` local.

Para ejecutar las mismas verificaciones en PowerShell, usa el `.env` local de
T002 y Chrome instalado. Si Chrome está en otra ubicación, configura `CHROME_BIN`
con la ruta a su ejecutable.

```powershell
docker compose up -d --wait
npm.cmd ci --engine-strict
npm.cmd run verify
```

`verify` ejecuta `lint`, `typecheck`, `build`, `db:migrate` y `test` en ese
orden. Las pruebas arrancan Express en un puerto temporal, verifican
`/healthz` y la conexión a PostgreSQL y Redis mediante `/readyz`, y comprueban
que Chrome renderice el frontend Angular servido por Express.

Tras el primer resultado exitoso en GitHub, la protección de `main` debe
exigir un pull request y el check `SIAE-HRA CI` antes de permitir el merge.
Esta regla se configura en el repositorio de GitHub.

## Autenticación de T004

Genera 32 bytes aleatorios en hexadecimal y configura `SESSION_SECRET` con ese
valor en el `.env` local. Puedes generar el valor con
`node -p "require('node:crypto').randomBytes(32).toString('hex')"` en tu terminal
privada. Conserva el mismo secreto entre reinicios. En producción,
`APP_ORIGIN` debe contener el origen HTTPS exacto de la aplicación, sin barra
final. Durante el desarrollo se admite HTTP en la interfaz de loopback.

Con PostgreSQL activo y el backend compilado, aplica las migraciones y crea la
primera cuenta administrativa desde una terminal de confianza:

```powershell
npm.cmd run db:migrate
$env:BOOTSTRAP_ADMIN_USERNAME = Read-Host 'Usuario administrativo'
$env:BOOTSTRAP_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new(
    '', (Read-Host 'Contraseña de al menos 12 caracteres' -AsSecureString)
).Password
try {
    npm.cmd run auth:bootstrap-admin
} finally {
    Remove-Item Env:BOOTSTRAP_ADMIN_USERNAME, Env:BOOTSTRAP_ADMIN_PASSWORD
}
npm.cmd start
```

El comando permite crear un solo administrador inicial, guarda su contraseña
con Argon2id y rechaza la repetición sin actualizar la cuenta existente.
PostgreSQL admite los roles `ADMIN_TI`, `MEDICO` y `ENFERMERIA`.

| Método y ruta | Comportamiento |
| --- | --- |
| `POST /api/v1/auth/login` | Recibe `{username,password}` y establece una cookie de sesión si las credenciales son válidas. |
| `GET /api/v1/auth/me` | Devuelve `{user:{id,username,role}}` para una sesión activa o HTTP 401. |
| `POST /api/v1/auth/logout` | Recibe `{}`, revoca la sesión y borra la cookie. Devuelve HTTP 204. |
| `POST /api/v1/auth/recovery` | Recibe `{username}` y confirma la simulación con HTTP 202. No envía correo ni cambia la contraseña. |

Los POST requieren JSON y el encabezado `Origin` del mismo origen de la
aplicación. Angular envía las peticiones al monolito y el navegador gestiona la
cookie `HttpOnly`, `SameSite=Strict` y `Secure` bajo HTTPS. Las sesiones duran
ocho horas de forma predeterminada. `SESSION_TTL_SECONDS` permite acortar la
duración. PostgreSQL guarda únicamente el HMAC del token, su vencimiento y
estado de revocación. Redis aplica el límite de intentos y cachea revocaciones.
PostgreSQL sigue siendo la fuente de verdad tras reiniciar Express o Redis.

`npm.cmd run verify` ejecuta también las pruebas de autenticación con cuentas
ficticias temporales.

## Dashboard y permisos de T005

El ingreso válido lleva a `/inicio`. El menú lateral y las tarjetas se
construyen según el rol de la sesión. Al recargar, Angular consulta
`GET /api/v1/auth/me`. Los guards redirigen a `/login` si falta una sesión y
a `/acceso-denegado` si el rol carece de acceso. El botón **Cerrar sesión**
revoca la sesión mediante el endpoint de T004.

| Rutas Angular | ADMIN_TI | MEDICO | ENFERMERIA |
| --- | --- | --- | --- |
| `/inicio`, `/pacientes`, `/historial-clinico`, `/laboratorio`, `/imagenes`, `/seguros`, `/recetas`, `/farmacia` | Sí | Sí | Sí |
| `/ordenes` | Sí | Sí | — |
| `/usuarios`, `/auditoria` | Sí | — | — |

Las vistas de los módulos pendientes son provisionales. Express verifica la sesión y el
rol en cada prefijo reservado bajo `/api/v1` antes de ejecutar cualquier
handler del módulo. Devuelve HTTP 401 sin sesión válida y 403 ante permisos
insuficientes. Una operación autorizada devuelve 404 hasta que se implemente.
La matriz y los prefijos se definen en `backend/src/access/modules.ts`.

`npm.cmd run verify` comprueba en Chrome los menús y tarjetas de los tres roles,
las rutas directas, la recarga, el cierre de sesión y el diseño móvil. También
comprueba desde HTTP que Express respete la misma matriz.

## Gestión de usuarios de T006

`/usuarios` ofrece registro, listado, búsqueda por nombre o usuario, filtros por
rol y estado, detalle, edición y baja lógica. Solo `ADMIN_TI` puede acceder.

| Método y ruta | Operación |
| --- | --- |
| `GET /api/v1/users` | Lista cuentas visibles. Admite `q`, `role` y `active=true\|false`. |
| `POST /api/v1/users` | Crea una cuenta con `username`, `displayName`, `role` y `password`. |
| `GET /api/v1/users/{id}` | Recupera el detalle de una cuenta. |
| `PATCH /api/v1/users/{id}` | Actualiza `displayName`, `role`, `active` o una nueva `password`. |
| `DELETE /api/v1/users/{id}` | Desactiva y oculta la cuenta. Conserva su identificador y nombre de usuario reservado. |

Las escrituras verifican el origen. Las contraseñas iniciales o nuevas requieren
al menos 12 caracteres y quedan almacenadas con Argon2id. Las respuestas
devuelven `id`, `username`, `displayName`, `role` y `active`. Los cambios
de rol, contraseña o desactivación revocan las sesiones existentes.

## Consulta de identidad de T007

El botón **Consultar DNI** de Pacientes usa `POST /api/v1/patients/preview`
para consultar nombres y apellidos. El formulario consulta Seguro e Historial simulados en paralelo al completar ocho dígitos, tras 300 ms de espera. `POST /api/v1/identity/lookup`
también permite consultar la identidad con sesión y origen de confianza. En
el modo Endpoint.pe, la respuesta de identidad contiene `dni`, `names` y
`surnames`. El formulario exige nacimiento y sexo manuales, y guarda la
procedencia de los nombres. Los errores explican la causa sin reproducir el
cuerpo de la respuesta del proveedor.

El selector consulta Endpoint.pe por defecto o ApiPeruDev directamente. Solo el principal
usa respaldo, limitado a fallos recuperables como timeout, conexión, HTTP 429, créditos agotados y HTTP 5xx. No se activa ante DNI inválido o ausencia definitiva. La consulta completa tiene un límite de 12 segundos. Los
resultados se separan en Redis por proveedor efectivo, con una referencia HMAC del DNI
y una vigencia de cinco minutos. Auditoría registra cada intento, su resultado y si
se obtuvo desde caché o mediante respaldo, sin incluir datos personales en el evento.

Para ApiPeruDev, revisa sus [condiciones](https://apiperu.dev/terms/) y genera el token
en **Api Tokens** de tu panel. El [plan gratuito](https://docs.apiperu.dev/referencia/consultar-dni/)
incluye la consulta DNI, que consume una consulta del plan al llegar al proveedor.
Agrega el token solo a `.env` local como `APIPERU_API_TOKEN`, junto con
`APIPERU_API_URL=https://api.apiperu.dev/dni` y `APIPERU_API_TIMEOUT_MS=5000`.
Para una prueba privada expresamente autorizada, configura `APIPERU_ENABLED=true`
y selecciona **ApiPeruDev — Secundario** en el formulario. El cambio de selector no inicia una consulta. La selección directa no llama a Endpoint.pe ni aplica respaldo inverso.

Para la prueba LIVE privada, revisa los [términos de Endpoint.pe](https://endpoint.pe/terms)
y agrega a `.env` local `ENDPOINT_API_URL=https://api.endpoint.pe/v1/dni/`,
`ENDPOINT_API_TIMEOUT_MS=5000` y tu clave como `ENDPOINT_API_TOKEN`.
Conserva el modo deshabilitado en el archivo. Actívalo temporalmente en una
terminal PowerShell privada, con la configuración local de PostgreSQL, Redis y sesión:

```powershell
docker compose up -d --wait
npm.cmd run build
npm.cmd run db:migrate
$env:NODE_ENV = 'development'
$env:IDENTITY_MODE = 'endpoint-live'
$env:IDENTITY_REAL_AUTHORIZED = 'true'
$env:APP_ORIGIN = 'http://127.0.0.1:3000'
try {
    npm.cmd start
} finally {
    Remove-Item Env:NODE_ENV, Env:IDENTITY_MODE, Env:IDENTITY_REAL_AUTHORIZED, Env:APP_ORIGIN
}
```

Abre `http://127.0.0.1:3000/pacientes`, inicia sesión y pulsa **Consultar DNI**
con tu DNI autorizado. Comprueba el autocompletado y que nacimiento y sexo
sigan vacíos. Para probar la consulta basta con revisar el formulario.
El modo LIVE local escucha únicamente en loopback. Un futuro entorno de Cloud Run privado
con acceso restringido por IAM requiere además `IDENTITY_PRIVATE_DEPLOYMENT=true`.
Los entornos públicos conservan las opciones LIVE deshabilitadas.

## Gestión de pacientes de T008

`/pacientes` está disponible para ADMIN_TI, MEDICO y ENFERMERIA. El DNI
es único y se conserva al dar de baja un registro. El alta inicia en
**Internado**. La condición solo se modifica desde **Editar**.

| Método y ruta | Operación |
| --- | --- |
| `GET /api/v1/patients` | Lista la primera página de pacientes. |
| `POST /api/v1/patients/search` | Busca por nombre o DNI con `q`. Admite `severity`, `condition` y `page`. |
| `POST /api/v1/patients/preview` | Consulta por DNI con `scope: "profiles"` para Seguro e Historial o `scope: "identity"` para nombres y apellidos. Sin alcance explícito devuelve ambos. |
| `POST /api/v1/patients` | Registra `dni`, `names`, `surnames`, `birthDate`, `sex`, `severity` y `phone` opcional. |
| `GET /api/v1/patients/{id}` | Consulta el detalle e historial simulado cuando está disponible. |
| `PATCH /api/v1/patients/{id}` | Edita los campos de registro salvo el DNI y permite actualizar `condition`. |
| `DELETE /api/v1/patients/{id}` | Da de baja el registro. Devuelve 409 si tiene dependencias. |

Para probar el autocompletado parcial en desarrollo, usa
`IDENTITY_MODE=endpoint-stub` y el DNI ficticio `00000001`. El stub queda
identificado como simulado y la identidad permanece sin verificar. Para consultar el
simulador, configura `MOCK_BASE_URL`, el `MOCK_INTERNAL_TOKEN` compartido
y un `MOCK_HMAC_SECRET` estable de al menos 32 bytes. El simulador recibe
un identificador derivado del DNI. **No disponible** indica ausencia de
datos. Los fallos de conexión o respuesta se muestran por separado.

## Consultas externas de T009

Historial clínico muestra el mismo perfil que **Ver historial** en Pacientes, con código sintético, grupo y Rh, alergias, revisiones, medicaciones ficticias y antecedentes. La consulta acepta cualquier DNI válido de ocho dígitos y utiliza exclusivamente el simulador. Los registros anteriores sin resumen ampliado siguen mostrando sus revisiones. Los datos carecen de validez clínica.

Laboratorio consulta cualquier DNI válido y presenta los perfiles de catálogo en cinco tablas, identificados como datos sintéticos sin validez clínica. Los registros anteriores de origen confirmado como automático reciben un panel LAB-SIM. Si se conserva un registro sin panel, la consulta identifica su formato anterior.

Imágenes muestra informes simulados con referencias académicas MedMNIST+ y Figshare cuando el perfil tiene una imagen asignada. Indica un DNI válido y selecciona de una a cuatro modalidades. La consulta conserva una imagen distinta por modalidad para ese DNI. El PNG se solicita a través del monolito con sesión y se mantiene la atribución CC BY 4.0. La imagen de referencia del catálogo no corresponde al DNI consultado y carece de validez clínica en el sistema.

Historial clínico, Laboratorio, Imágenes y Seguros ofrecen una consulta por
DNI, las últimas diez consultas por servicio y la gestión de perfiles
simulados. Los tres roles tienen acceso. El monolito usa la configuración
`MOCK_*` de T008 para conectarse al simulador en `127.0.0.1:3001`. Las
consultas de Pacientes y de estos módulos leen el mismo perfil del simulador.
Las lecturas usan `no-store` y las vistas se actualizan tras los cambios.

| Método y ruta bajo `/api/v1/services/{hc\|lab\|img\|insurance}` | Operación |
| --- | --- |
| `POST /query` | Consulta con `{"dni":"00000001"}`. Devuelve disponibilidad o 503 por fallo de integración. |
| `GET /consultations?limit=10` | Consulta el historial reciente del servicio. |
| `GET/PATCH/DELETE /consultations/{id}` | Consulta, edita el resumen visible o elimina una entrada del historial. |
| `GET/POST /records` | Lista perfiles o crea uno con `dni`, `available` y `data`. |
| `GET/PATCH/DELETE /records/{id}` | Consulta, actualiza `available` y `data`, o elimina un perfil. |

La prueba automatizada de T009 usa un doble HTTP de forma predeterminada.
Necesita una cuenta PostgreSQL de desarrollo que pueda crear y eliminar su
base de pruebas temporal. Con `T009_LIVE=1` usa el simulador local
configurado, con un secreto HMAC exclusivo de la prueba y DNI ficticio.

## Órdenes de T011

`/ordenes` permite a ADMIN_TI y MEDICO registrar y gestionar órdenes
simuladas. La API usa `/api/v1/orders` con `GET` y `POST` en la raíz,
`POST /search`, `POST /patient-lookup`, `GET/PATCH/DELETE /{id}` y
`POST /{id}/retry`. El alta requiere `Idempotency-Key` en formato UUID.
El paciente y el destino se fijan al registrar la orden porque el
simulador solo admite cambios de estado para una orden existente.

Si el simulador no confirma una operación, la orden conserva el último
estado confirmado junto con la operación pendiente. **Reintentar** recupera
esa operación desde PostgreSQL y reutiliza la clave original en el alta.
La bitácora de órdenes registra las acciones y su resultado.

## Solicitudes de farmacia de T012

`/farmacia` permite a los tres roles gestionar solicitudes simuladas.
Bajo `/api/v1/pharmacy-requests` están `GET` y `POST` en la raíz,
`POST /search`, `POST /patient-lookup`, `GET/PATCH/DELETE /{id}` y
`POST /{id}/retry`. El alta exige `Idempotency-Key` en formato UUID.
`POST /api/v1/services/pharmacy/query` recibe el DNI en JSON y devuelve
los registros remotos y las operaciones locales pendientes por separado.

El simulador recibe el identificador derivado del DNI, sección, sala,
cama, medicamento y cantidad. En edición también admite cambios de estado.
La referencia, la prioridad y las observaciones se guardan en el monolito.
La cantidad admite enteros de 1 a 9999 según el prototipo. Los cambios
remotos pendientes conservan los valores confirmados hasta el reintento.

## Auditoría de T013

`/auditoria` muestra la bitácora de solo lectura a ADMIN_TI.
`GET /api/v1/audit` lista eventos y admite filtros de módulo, rol, acción,
resultado y fechas UTC. `POST /api/v1/audit/search` admite esos mismos
filtros y búsqueda de texto en JSON. Ambos aceptan `page` y `limit`.
`POST /api/v1/navigation/{module}` registra accesos permitidos o
denegados según la sesión y los permisos aplicados por Express.

La bitácora conserva el actor, su rol en el momento del evento, el
resultado, un identificador de correlación y una referencia HMAC cuando
corresponde. No guarda cuerpos de solicitud, contraseñas, tokens ni DNI
completos. Si el nombre del actor contiene una secuencia de ocho
dígitos, la vista muestra el identificador de la cuenta. PostgreSQL
impide editar, eliminar y truncar los eventos. El historial editable de
consultas se mantiene aparte.

Para conservar separados los eventos de pruebas, ejecuta `npm.cmd run
verify` contra una base PostgreSQL temporal.

## Validación integral local de T014

Con ambos proyectos compilados y sus archivos `.env` locales configurados,
ejecuta desde `siae-hra`:

```powershell
node.exe --env-file-if-exists=.env tests/mvp-live.mjs
```

La prueba necesita que los puertos 3000 y 3001 estén libres. Usa bases de
prueba temporales, cuentas ficticias y el stub de identidad. Reinicia los
PostgreSQL y Redis de Docker Compose para comprobar la persistencia y
cierra los procesos y bases temporales al terminar.

## Preparación de despliegue de T015

`docker build --platform linux/amd64 -t siae-hra:local .` compila Angular y
Express en una imagen. El contenedor escucha en `PORT` y usa
`DATABASE_URL` y `REDIS_URL` para conexiones gestionadas. La misma imagen
ejecuta las migraciones con `node dist/backend/migrate.js`.

Recursos, comandos y activación reservada para T016 en
[Preparación de Cloud Run](deploy/README.md).

## Seguros simulados

La API del monolito expone `GET /api/v1/services/insurance/catalog`. El formulario de Pacientes consulta `POST /api/v1/patients/preview` con `scope: "insurance"` independientemente de identidad e historial. Al registrar se almacena una instantánea fechada del resultado, separada de la consulta actual.

### Inicio por rol

El inicio de ADMIN_TI consulta `/api/v1/dashboard/summary` mediante una sesión administrativa. Los totales se calculan en PostgreSQL al cargar y al pulsar Actualizar. Las consultas completadas se cuentan desde Auditoría. Para Recetas, Órdenes y Farmacia se cuentan los registros vigentes. El estado de seguro usa la instantánea del registro del paciente.

La migración `012_dashboard_discharges.sql` contabiliza las transiciones reales a En alta por día, en hora de Lima. Los días anteriores a la migración figuran como No disponible.

Médico y Enfermería disponen de accesos directos a sus tareas y conservan la matriz de permisos de los módulos.
