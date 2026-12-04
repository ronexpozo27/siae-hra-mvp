# Especificaciones funcionales y no funcionales

Fuente: specs/SIAE-HRA-admin.html (copia íntegra del demo v8-corregido) y ampliaciones solicitadas. La simulación no tiene validez clínica. La integración real se limita a identidad.

## SPEC-01 — Autenticación

**Requisito:** Login, logout, sesión, recuperación simulada sin envío real. Contraseñas hash Argon2id o bcrypt; cookie HttpOnly, Secure en HTTPS, SameSite, CSRF, limitación de intentos.

**Aceptación:** Credenciales inválidas devuelven 401 genérico; sesión revocada al cerrar; ningún secreto en respuestas.

## SPEC-02 — Roles y navegación

**Requisito:** ADMIN_TI: todos; ENFERMERIA: excepto usuarios, órdenes, auditoría; MEDICO: excepto usuarios, auditoría. Guards Angular y middleware backend.

**Aceptación:** Cada ruta restringida devuelve 403; menú y tarjetas coinciden con permisos.

## SPEC-03 — Usuarios

**Requisito:** Administrador registra, lista, consulta, edita y elimina/desactiva cuentas de los tres roles. Usuario único; contraseña opcional al editar. Proteger cuenta activa y último administrador activo.

**Aceptación:** Nuevas cuentas inician sesión. Se revocan sus sesiones al desactivar, eliminar o cambiar el rol o la contraseña. Las respuestas de gestión excluyen credenciales y hashes.

## SPEC-04 — Identidad real

**Requisito:** Endpoint.pe es el proveedor principal. Consultar desde el backend al pulsar **Consultar DNI** en Pacientes, con DNI válido y autorización para uso privado. Autocompletar nombres y apellidos y registrar su procedencia. Fecha de nacimiento y sexo son campos manuales obligatorios. Si los nombres o apellidos se editan manualmente, su procedencia pasa a manual. Manejar la inexistencia del DNI, credenciales inválidas, créditos agotados, tiempo de espera, fallos de red y respuestas incompletas sin inventar datos. Compartir consultas simultáneas al mismo DNI y reutilizar el resultado en el formulario. Mantener los secretos en backend y registrar únicamente metadatos de auditoría con referencia pseudonimizada. ApiPeruDev es el proveedor secundario y también puede elegirse directamente.

**Aceptación:** Los stubs verifican validación previa, campos consultados y manuales, procedencia persistente, deduplicación y errores controlados. El titular confirmó las consultas LIVE directas de Endpoint.pe y ApiPeruDev desde Registrar paciente en un entorno privado autorizado. El modo LIVE queda deshabilitado por defecto y fuera de ese entorno. ApiPeruDev se selecciona directamente o responde como respaldo secuencial de Endpoint.pe ante fallos recuperables. La caché y auditoría distinguen el proveedor efectivo. El respaldo automático se verifica con stubs.

## SPEC-05 — Pacientes

**Requisito:** Registro con DNI único, nombre, nacimiento, sexo, teléfono opcional, gravedad Leve/Medio/Grave. Seguro y HC de solo lectura, consultados en paralelo tras completar ocho dígitos del DNI y esperar 300 ms. La consulta a Endpoint.pe es manual e independiente. Condición inicial Internado; no aparece en alta de registro. En listado aparece como texto; solo editar permite Internado/En alta. Ver HC si disponible. CRUD con protección de dependencias.

**Aceptación:** Duplicados 409; datos de seguro y HC coinciden con módulos externos; condición no editable desde tabla.

## SPEC-06 — Simulación estable

**Requisito:** Simuladores HTTP en repositorio y servicio Cloud Run independientes. Perfil por servicio y sujeto pseudonimizado; generar una vez con PRNG/fixtures, persistir también ausencia de datos. UNIQUE(service,subject_key); transacción INSERT ON CONFLICT y lectura ganadora. Redis opcional; edición explícita versionada.

**Aceptación:** Mismo DNI produce mismo contenido tras reinicio, concurrencia y borrado de caché; diferentes DNI pueden coincidir; resultado negativo estable.

## SPEC-07 — Historial clínico

**Requisito:** Consultar DNI, devolver disponibilidad y atenciones ficticias; últimas diez consultas por servicio; gestión CRUD de registros simulados y de historial visible según demo.

**Aceptación:** Registro de pacientes y búsqueda HC devuelven misma disponibilidad; sin datos mostrar No disponible.

## SPEC-08 — Laboratorio

**Requisito:** Consultar DNI y resultados sintéticos (nombre de examen, fecha, resultado ficticio, estado); últimas diez consultas; CRUD simulado.

**Aceptación:** Resultados estables y etiquetados; ninguna interpretación diagnóstica real.

## SPEC-09 — Imágenes

**Requisito:** Consultar DNI, fecha, tipo de estudio e informe sintético; últimas diez consultas; CRUD simulado.

**Aceptación:** Resultados estables; no adjuntar imágenes reales ni fabricar informes presentados como reales.

## SPEC-10 — Seguros

**Requisito:** Consultar DNI; afiliación activa muestra aseguradora SIS, EsSalud, MAPFRE, Pacífico, Rímac, La Positiva o Sanitas; se conserva Otra en registros previos; sin activa solo No disponible. Últimas diez consultas; CRUD simulado.

**Aceptación:** Misma afiliación en registro, listado y servicio; ausencia no se regenera.

## SPEC-11 — Recetas

**Requisito:** CRUD de recetas ficticias asociadas a paciente registrado; prescriptor, medicamento e indicaciones. Acceso a los tres roles según demo; no constituye prescripción válida.

**Aceptación:** FK paciente; marcado visible SIMULADO; no salida hacia farmacias reales.

## SPEC-12 — Órdenes

**Requisito:** ADMIN_TI y MEDICO generan, ven, editan y cancelan/eliminan órdenes simuladas a laboratorio, banco de sangre, imágenes, farmacia; DNI registrado, detalle, prioridad, observaciones, estado.

**Aceptación:** Enfermería recibe 403; envío a mock idempotente; cambios auditados.

## SPEC-13 — Farmacia

**Requisito:** CRUD solicitud con DNI registrado, sección, sala/ubicación exacta, cama, medicamento, cantidad entera positiva, referencia opcional, prioridad y observación; estado simulado. Mock recibe solicitud y devuelve identificador/estado.

**Aceptación:** Rechazar datos de ubicación incompletos; reintentos no duplican; consulta consistente por DNI.

## SPEC-14 — Auditoría

**Requisito:** Registrar autenticación, accesos, consultas manuales/automáticas, CRUD, denegaciones y fallos de integraciones; actor, rol, timestamp UTC, módulo, acción, referencia pseudonimizada, resultado, correlation_id. Solo lectura admin, filtros y paginación. Historiales de últimas 10 consultas son editables según demo, pero auditoría independiente append-only.

**Aceptación:** Médico y enfermería 403; sin endpoint de edición/borrado; no claves ni payloads sensibles.

## SPEC-15 — Persistencia

**Requisito:** PostgreSQL con migraciones, FK, índices, constraints, timestamps y borrado lógico cuando corresponda. Redis para sesiones/caché, no fuente de verdad de simulaciones.

**Aceptación:** Reinicio conserva datos; FK impide huérfanos; migraciones y seeds reproducibles.

## SPEC-16 — Interfaz

**Requisito:** Replicar demo v8: azul #103952, turquesa #087e8b, sidebar, dashboard, formularios, tablas CRUD y filtros; responsive; estados carga, vacío y error.

**Aceptación:** Pruebas de navegación y formularios para los tres roles.

## SPEC-17 — Seguridad y privacidad

**Requisito:** Entorno académico restringido, datos clínicos ficticios señalizados; identidad real solo con autorización, minimización, retención limitada, TLS y acceso controlado. Separar identificadores reales de fixtures clínicos mediante HMAC secreto. No exponer DNI en URL del navegador ni logs; POST para consultas sensibles.

**Aceptación:** CI usa proveedor stub; revisión de secretos, CSRF, RBAC, validación de entradas; no datos personales en repositorio.

## SPEC-18 — Operación y calidad

**Requisito:** Docker Compose para desarrollo, health/readiness, pruebas unitarias/integración/E2E, OpenAPI, CI y despliegue obligatorio Cloud Run con DB/Redis gestionados.

**Aceptación:** Build y pruebas reproducibles. El workflow de T003 permanece intacto durante el desarrollo local de T006 a T015. La validación remota y la activación del CD del sistema principal se realizan en T016 con la infraestructura autorizada y dominio propio HTTPS.

## SPEC-19 — CI/CD, dominio y demostración
**Requisito:** Dos repositorios y dos servicios Cloud Run independientes. CI/CD se aplica únicamente a `siae-hra`. De T006 a T015 se trabaja en local en `feat/mvp-final`, con pruebas locales y un commit por tarea. Se conservan el CI y la protección de `main` sin ejecutar GitHub Actions durante esa etapa. T015 prepara CD, Docker y el despliegue. T016 publica el PR final, ejecuta CI, integra mediante merge protegido y activa CD con imagen etiquetada por commit, smoke y rollback. `siae-hra-apis` se despliega manualmente según API-T007 y puede conservar su URL Cloud Run autenticada. La aplicación principal usa dominio propio HTTPS. Los secretos quedan fuera del repositorio y el CD usa Workload Identity Federation.
**Aceptación:** CI y CD del sistema principal pasan en T016 y la aplicación responde en el dominio HTTPS. Se comprueban el despliegue manual independiente del simulador, los tres roles y la persistencia de simulaciones tras redespliegue. Las APIs reales de identidad y su respaldo se prueban con consentimiento en ambiente privado. La demostración pública usa datos ficticios.

## Decisiones propuestas
- Angular/Express/PostgreSQL/Redis; conservar arquitectura monolítica modular.
- Persistencia estable para todos los simuladores, no solo HC y seguros.
- CRUD del demo se conserva para datos ficticios; en producción clínica se requiere redefinir permisos de prescripción y retención.
- Endpoint.pe es el proveedor principal. ApiPeruDev es el respaldo. Ambos proveedores fueron validados mediante selección directa en un entorno privado.
