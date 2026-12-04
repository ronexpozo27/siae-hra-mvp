# Tareas MVP

Ejecutar una tarea por vez y registrar evidencia. De T006 a T015 usar solo la rama local `feat/mvp-final`, con pruebas locales y un commit por tarea. Posponer pushes, PR y GitHub Actions hasta T016. Conservar el workflow CI y las reglas de protección de `main`.

## T001 — Inicializar proyecto
- [x] Angular, Express TypeScript, revisar demo y repo existente; no sobrescribir trabajo.
- Aceptación: Frontend y /healthz ejecutan.
- Evidencia: Angular y TypeScript compilan con Node.js 26.14.0. Chrome renderiza el frontend y GET /healthz devuelve HTTP 200 con estado ok.

## T002 — Infraestructura local
- [x] Compose PostgreSQL y Redis, migraciones y configuración.
- Aceptación: Datos persisten tras reinicio.
- Evidencia: Compose validó la configuración y ambos contenedores quedaron saludables. PostgreSQL respondió a SELECT 1 y Redis a PING. La migración se ejecutó dos veces sin duplicar el registro. PostgreSQL conservó un dato de prueba y el registro de migración tras reiniciar ambos contenedores. Angular renderizó en Chrome y /healthz y /readyz devolvieron HTTP 200 con los servicios disponibles.

## T003 — CI
- [x] GitHub Actions lint, tipos, tests y build desde PR/push.
- Aceptación: Pipeline verde y merge condicionado a CI.
- Evidencia local: actionlint validó el workflow. npm ci y npm run verify pasaron con Node.js 26.14.0. La migración y las pruebas smoke pasaron con una base temporal vacía y Redis. Al detener Redis, /readyz devolvió HTTP 503 y npm test terminó con código 1.
- Evidencia en GitHub confirmada en la revisión de T003: la primera ejecución de `SIAE-HRA CI` terminó correctamente. [Historial del workflow CI](https://github.com/ronexpozo27/siae-hra-mvp/actions/workflows/ci.yml)
- Protección de `main` confirmada en la revisión: se exige un pull request, el check `SIAE-HRA CI` exitoso y que la rama esté actualizada antes del merge. Las reglas no admiten omisiones.

## T004 — Autenticación
- [x] Login/logout, sesiones, hash de claves y recuperación simulada.
- Aceptación: Login válido e inválido; logout revoca sesión.
- Evidencia local: `npm run verify` completó lint, tipos, compilación, migraciones y 10 pruebas. Los tres roles iniciaron sesión con contraseñas Argon2id. Se verificaron el rechazo genérico de credenciales incorrectas, expiración, continuidad tras reiniciar Express, revocación por logout, CSRF, cookies, límite de intentos en Redis y recuperación simulada. Se repitieron las migraciones y se comprobó el alta inicial y el rechazo de una segunda inicialización en una base desechable. Chrome renderizó el formulario Angular.

## T005 — Dashboard y roles
- Mejora local: inicios por rol, resumen administrativo RBAC con agregados de PostgreSQL y navegación con Lucide. El historial de altas se registra desde la migración 012.
- [x] Replicar demo; guards y middleware RBAC.
- Aceptación: Los tres roles ven solo módulos permitidos; API devuelve 403.
- Evidencia local: `npm run verify` pasó con 14 pruebas. Chrome validó los menús y tarjetas de los tres roles, el bloqueo de rutas directas, la recarga con sesión, el cierre de sesión y el diseño móvil. Express devolvió HTTP 401 sin sesión y 403 a los roles sin permiso. Se capturaron los tres dashboards con usuarios ficticios y el prototipo conservó su SHA-256.

## T006 — Usuarios
- [x] CRUD y protección último administrador.
- Aceptación: Alta de cuenta permite login; restricciones verificadas.
- Evidencia local: `npm run verify` pasó con 18 pruebas. Chrome verificó el alta y listado. Las cuentas de los tres roles iniciaron sesión. PostgreSQL rechazó duplicados, conservó un administrador ante bajas concurrentes y revocó las sesiones al cambiar rol o contraseña, desactivar o eliminar.

## T007 — Identidad por DNI
- [ ] Endpoint.pe como principal con autocompletado de nombres y apellidos; nacimiento y sexo obligatorios de ingreso manual; ApiPeruDev implementado como respaldo secuencial y como selección directa, con validación LIVE pendiente.
- Aceptación: Validación con stubs de consulta, procedencia, integración con Pacientes, deduplicación y errores. Prueba privada de Endpoint.pe por parte del titular tras revisar las condiciones. Validar en privado ApiPeruDev con autorización expresa y DNI propio o autorizado.
- Evidencia local: `npm.cmd run verify` aprobó 35 pruebas. Chrome comprobó el autocompletado y los campos manuales vacíos y obligatorios. Las pruebas de API confirmaron la procedencia persistente, el cambio a manual tras editar apellidos, los errores diferenciados, la deduplicación y los resultados simulados de seguro e historial.
- Evidencia LIVE privada: el titular confirmó que la consulta desde Pacientes autocompletó correctamente nombres y apellidos con Endpoint.pe. No se registraron datos personales.
- Verificación posterior: se restauraron la URL del simulador local, el Bearer compartido y el secreto para derivar `subjectKey` en el entorno privado. Las consultas con un DNI ficticio devolvieron HTTP 200 en ambos servicios, con historial disponible y seguro sin datos, de forma estable al repetirlas. `npm.cmd run verify` aprobó las 35 pruebas sin consultas a Endpoint.pe.
- Pendiente: integrar y validar el segundo proveedor. LIVE se mantiene deshabilitado por defecto.

- Evidencia de ApiPeruDev: los stubs cubren contrato, selección, respaldo y errores. `npm.cmd run verify` aprobó 40 pruebas, incluidas caché Redis, origen persistente, auditoría y formulario en Chrome. No se han ejecutado consultas LIVE de ApiPeruDev.

## T008 — Pacientes
- Mejora local: Seguro e Historial de solo lectura, con consulta automática en paralelo tras 300 ms e independiente de Endpoint.pe. `npm.cmd run verify`: 35 pruebas aprobadas, incluida la renderización en Chrome, los estados y el descarte de respuestas obsoletas.
- [x] CRUD, autocompletado, seguro y HC automáticos, gravedad; condición solo editable en edición.
- Aceptación: DNI único, HC visible si disponible y condición inicial Internado.
- Evidencia local: `npm.cmd run verify` pasó con 26 pruebas, lint, tipos, compilación y migraciones. Chrome verificó el autocompletado identificado como ficticio y la ausencia de Condición en el alta. La API verificó acceso de los tres roles, búsqueda y filtros, rechazo de DNI duplicado, condición inicial Internado, edición a En alta, acceso al HC y baja protegida por dependencias. Una prueba HTTP contra el simulador local confirmó que seguro e HC conservan el resultado por identificador opaco. Las pruebas también distinguieron la ausencia de datos de los fallos de conexión.

## T009 — Consultas externas
- La API del monolito expone `GET /api/v1/services/insurance/catalog`. El formulario de Pacientes consulta `POST /api/v1/patients/preview` con `scope: "insurance"` independientemente de identidad e historial. Al registrar se almacena una instantánea fechada del resultado, separada de la consulta actual.
- Imágenes: vista con ampliación de PNG de referencia de MedMNIST+ y Figshare, atribución y proxy autenticado. Selección múltiple, limpieza, carga y procedencia verificadas en Chrome usando datos ficticios.
- Mejora local de Laboratorio: panel sintético en cinco categorías con fecha, código, resultados y unidades. Se mantienen el CRUD, las diez consultas recientes y los tres roles.
- Mejora local de Historial clínico: vista sintética compartida con Pacientes. Verificada la igualdad por REST antes y después de reiniciar Express y PostgreSQL del simulador.
- [x] HC, laboratorio, imágenes, seguros; últimos 10 y CRUD simulado.
- Aceptación: Mismo DNI devuelve mismos perfiles; caída no equivale a ausencia.
- Evidencia local: `npm.cmd run verify` aprobó 27 pruebas, lint, tipos, compilación y migraciones. Chrome verificó las cuatro vistas y el formulario de gestión. La prueba HTTP de T009 pasó contra el simulador en 3001 y PostgreSQL en 25432. Se comprobaron permisos de los tres roles, Bearer y HMAC sin enviar DNI, consultas repetidas, CRUD versionado, consistencia con Pacientes y diez consultas por servicio aun con concurrencia. La ausencia persistió tras una baja y el reinicio del simulador conservó los cuatro perfiles. Con el simulador detenido el cliente devolvió un fallo de integración.

## T010 — Recetas
- [x] CRUD de recetas ficticias.
- Aceptación: Paciente vinculado y etiqueta simulada.
- Evidencia local: `npm.cmd run verify` aprobó 28 pruebas, lint, tipos, compilación y migraciones. Chrome mostró el formulario y la etiqueta de simulación con los tres roles. La API verificó CRUD, búsqueda por DNI y texto, filtro por fecha, campos obligatorios, rechazo sin sesión o con paciente inexistente y protección contra bajas concurrentes de pacientes vinculados. PostgreSQL rechazó referencias huérfanas. Las recetas se gestionan íntegramente en el monolito.

## T011 — Órdenes
- [x] CRUD y envío a laboratorio, sangre, imágenes y farmacia.
- Aceptación: Enfermería 403; reintento no duplica; cambios auditados.
- Evidencia local: `npm.cmd run verify` aprobó 29 pruebas, lint, tipos, compilación y migraciones. Chrome verificó el formulario y los cuatro destinos para ADMIN_TI y MEDICO, y el bloqueo de ENFERMERIA. La prueba REST contra el simulador en 3001 y PostgreSQL en 25432 verificó cambios y bajas remotas, cuatro destinos, persistencia tras reiniciar Express y el simulador, conciliación de respuestas perdidas con la misma clave y rechazo de una conexión caída. PostgreSQL conservó exactamente cinco órdenes para las cinco solicitudes ficticias. La auditoría local registró acciones y confirmaciones o fallos.

## T012 — Farmacia
- [x] CRUD solicitudes por DNI, sección, sala, cama y cantidad.
- Aceptación: Ubicación obligatoria y solicitud remota consistente.
- Evidencia local: `npm.cmd run verify` aprobó 30 pruebas, lint, tipos, compilación y migraciones. Chrome verificó el formulario y la etiqueta de simulación con los tres roles. La prueba REST contra el simulador en 3001 y PostgreSQL en 25432 confirmó CRUD, rechazo de ubicación incompleta y cantidades inválidas, consulta por DNI, correspondencia de identificadores y estados, persistencia tras reiniciar Express y el simulador, y recuperación de altas, cambios y bajas tras respuestas perdidas. Dos reintentos concurrentes conservaron la misma solicitud. Se comprobó el fallo de conexión con el simulador detenido.

## T013 — Auditoría
- [x] Registrar login, navegación, consultas y CRUD de todos los roles desde los módulos existentes.
- Aceptación: Solo admin consulta; sin modificación ni eliminación por API.
- Evidencia local: `npm.cmd run verify` aprobó 31 pruebas, lint, tipos, compilación y migraciones en una base temporal. Chrome verificó la vista de solo lectura. Las pruebas confirmaron eventos de los tres roles, HTTP 401/403, filtros y paginación, persistencia al reiniciar Express, correlación de consultas y fallos del proveedor principal, referencias HMAC y exclusión de secretos y DNI completos incluso en nombres de usuario. La edición y baja del historial de consultas conservaron sus eventos. PostgreSQL rechazó UPDATE, DELETE y TRUNCATE sobre la bitácora.

## T014 — Validar MVP
- [x] Pruebas integradas, caché, permisos, errores y privacidad.
- Aceptación: Flujo de tres roles y persistencia comprobados.
- Evidencia local: `npm.cmd run verify` aprobó 31 pruebas del monolito. Compilación, migraciones y `npm.cmd test` aprobaron 22 pruebas del simulador. El flujo HTTP con datos ficticios verificó los tres roles y permisos de 11 módulos, alta de cuentas y paciente, los seis servicios REST, CRUD, auditoría, CSRF y recuperación idempotente tras una caída. Reiniciar ambos procesos Express, ambos PostgreSQL y Redis conservó los datos y las revocaciones. Redis respondió PONG, aplicó el límite de intentos y almacenó la revocación hasta el reinicio. Chrome contrastó paleta, tipografía, sidebar, panel y botones con el prototipo y verificó la vista móvil. Se confirmó el SHA-256 original y la exclusión de artefactos y secretos conocidos en Git.
- Límite de T007: el modo real sigue deshabilitado. El autocompletado del flujo usó un stub marcado como simulado y sin verificación de identidad. La validación de ambos proveedores reales requiere autorización y datos autorizados en un entorno privado antes de la aceptación final del MVP.

## T015 — CD y Cloud Run
- [x] Preparar en local Dockerfile, secretos, migraciones, configuración de CD, smoke y rollback.
- Aceptación: Configuración y compilación local verificadas. Activación y despliegue reservados para T016.
- Evidencia local: Docker construyó la imagen Linux amd64 y sirvió Angular y Express como usuario no root en el puerto 8091. La imagen aplicó nueve migraciones dos veces con PostgreSQL y verificó el healthcheck. Al detener y reiniciar Redis, `/readyz` devolvió 200/503/200 y `/healthz` continuó operativo. `npm.cmd run verify` aprobó 32 pruebas, incluida la autenticación IAM más Bearer con metadatos simulados. Actionlint y ShellCheck pasaron. El ensayo con herramientas simuladas confirmó promoción, conservación de la revisión previa ante fallo de la candidata, rollback tras fallo final y rechazo de un SHA obsoleto.
- Pendiente para T016: aprovisionar recursos autorizados, configurar WIF y secretos reales, publicar el simulador manualmente, desplegar y verificar el CD y el dominio HTTPS. La identidad real permanece deshabilitada hasta completar T007.

## T016 — Dominio y sustentación
- [ ] Validación integral, publicación de la rama, PR final, CI/CD del monolito, merge protegido, despliegue y DNS/TLS del dominio. Coordinar el despliegue manual del simulador en API-T007.
- Aceptación: CI y CD verdes, ambos servicios verificados, dominio HTTPS y guion de pruebas final aprobado.

