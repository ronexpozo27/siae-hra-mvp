# Tareas MVP

Ejecutar una tarea por vez. No avanzar sin autorización; registrar evidencia y actualizar checkbox. CI debe mantenerse verde.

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
- [x] Replicar demo; guards y middleware RBAC.
- Aceptación: Los tres roles ven solo módulos permitidos; API devuelve 403.
- Evidencia local: `npm run verify` pasó con 14 pruebas. Chrome validó los menús y tarjetas de los tres roles, el bloqueo de rutas directas, la recarga con sesión, el cierre de sesión y el diseño móvil. Express devolvió HTTP 401 sin sesión y 403 a los roles sin permiso. Se capturaron los tres dashboards con usuarios ficticios y el prototipo conservó su SHA-256.

## T006 — Usuarios
- [ ] CRUD y protección último administrador.
- Aceptación: Alta de cuenta permite login; restricciones verificadas.

## T007 — Dos APIs reales de identidad
- [ ] Adaptadores A principal y B respaldo secuencial; contratos, timeout y manejo de fallos; stubs para CI.
- Aceptación: A exitosa no invoca B; fallo recuperable de A activa B una vez; fallo doble controlado; DNI inválido no consulta; ambos proveedores reales verificados individualmente con autorización y campos completos.

## T008 — Pacientes
- [ ] CRUD, autocompletado, seguro y HC automáticos, gravedad; condición solo editable en edición.
- Aceptación: DNI único, HC visible si disponible y condición inicial Internado.

## T009 — Consultas externas
- [ ] HC, laboratorio, imágenes, seguros; últimos 10 y CRUD simulado.
- Aceptación: Mismo DNI devuelve mismos perfiles; caída no equivale a ausencia.

## T010 — Recetas
- [ ] CRUD de recetas ficticias.
- Aceptación: Paciente vinculado y etiqueta simulada.

## T011 — Órdenes
- [ ] CRUD y envío a laboratorio, sangre, imágenes y farmacia.
- Aceptación: Enfermería 403; reintento no duplica.

## T012 — Farmacia
- [ ] CRUD solicitudes por DNI, sección, sala, cama y cantidad.
- Aceptación: Ubicación obligatoria y solicitud remota consistente.

## T013 — Auditoría
- [ ] Registrar login, navegación, consultas y CRUD de todos los roles desde los módulos existentes.
- Aceptación: Solo admin consulta; sin modificación ni eliminación por API.

## T014 — Validar MVP
- [ ] Pruebas integradas, caché, permisos, errores y privacidad.
- Aceptación: Flujo de tres roles y persistencia comprobados.

## T015 — CD y Cloud Run
- [ ] Dockerfile, secretos, migraciones, CD main, smoke y rollback.
- Aceptación: Despliegue automático exitoso y URL HTTPS.

## T016 — Dominio y sustentación
- [ ] Configurar DNS/TLS del dominio comprado y validar ambas apps.
- Aceptación: Dominio HTTPS y guion de pruebas final aprobado.

