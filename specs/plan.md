# Plan MVP — aplicación principal
Angular + Express TypeScript en un contenedor Cloud Run; PostgreSQL y Redis administrados. Carpetas frontend/, backend/, database/, specs/, .github/workflows/. Repositorio independiente siae-hra. No contiene código del simulador. Endpoint.pe se configura en backend para uso privado. ApiPeruDev se configura en el backend como respaldo y para selección directa. El demo specs/SIAE-HRA-admin.html es referencia visual y funcional, no código de producción.
T006–T015 se ejecutan en local en `feat/mvp-final`, con un commit y pruebas locales por tarea. Se conservan el workflow de T003 y la protección de `main`. No se ejecutan pushes, PR ni GitHub Actions durante ese tramo. T015 prepara CD, Docker y despliegue. T016 incluye validación integral, publicación, PR final, CI/CD del monolito, merge protegido, despliegue y dominio HTTPS. El simulador se despliega manualmente mediante API-T007 y usa una URL Cloud Run autenticada. PostgreSQL puede compartir instancia con bases y usuarios separados. El monolito consume perfiles simulados mediante HTTP y reintenta operaciones con la misma clave de idempotencia.

## Modelo de datos lógico
| Tabla | Campos clave |
|---|---|
| users | id, username UNIQUE, display_name, password_hash, role, active, deleted_at |
| patients | id, dni UNIQUE, nombre, nacimiento, sexo, telefono, gravedad, condicion, identity_source, verified_at |
| mock_profiles | id, service, subject_key, available, payload JSONB, version, created_at; UNIQUE(service,subject_key) |
| consultations | id, service, subject_key, actor_id, result_summary, created_at, deleted_at |
| prescriptions | id, patient_id FK, prescriber_id FK, medication, instructions, status |
| orders | id, patient_id FK, actor_id FK, destination, detail, priority, notes, status, external_id |
| pharmacy_requests | id, patient_id FK, actor_id FK, section, room, bed, medication, quantity, reference, status, external_id |
| audit_events | id, timestamp, actor_id nullable, role, module, action, reference, outcome, correlation_id |

Agregar created_at/updated_at donde corresponda, índices de consulta, enums o CHECK, y borrado lógico en entidades vinculadas. Los perfiles mock tienen esquema JSON validado por servicio; registros editables pueden normalizarse en tablas hijas. El DNI se guarda únicamente cuando es necesario en pacientes, con controles de acceso. Los mocks reciben HMAC-SHA256 del DNI con secreto estable, no nombre ni nacimiento. El adaptador de API traduce la consulta del DNI a la clave opaca. No rotar el secreto sin migración de claves.

## Contratos REST propuestos (prefijo /api/v1)
| Método | Ruta | Propósito |
|---|---|---|
| POST | /auth/login, /auth/logout, /auth/recovery | autenticación y recuperación simulada |
| GET | /auth/me | sesión actual |
| GET/POST | /users, /patients, /prescriptions, /orders, /pharmacy-requests | listar/crear |
| GET/PATCH/DELETE | /{resource}/{id} | detalle/edición/borrado lógico |
| POST | /identity/lookup | DNI en body, identidad real o stub de pruebas |
| POST | /patients/preview | DNI en el cuerpo. `scope: "identity"` para nombres y apellidos, `scope: "profiles"` para Seguro e Historial, o ambos por defecto. |
| POST | /services/{hc|lab|img|insurance}/query | consulta por DNI en body |
| GET | /services/{service}/consultations?limit=10 | últimas diez consultas visibles |
| GET/POST | /services/{service}/records | gestión simulada |
| GET/PATCH/DELETE | /services/{service}/records/{id} | CRUD de registro simulado |
| GET/PATCH/DELETE | /services/{service}/consultations/{id} | CRUD del historial visible (creación mediante consulta) |
| POST | /services/pharmacy/query | solicitudes simuladas asociadas a DNI |
| GET | /audit | filtros y paginación, solo administrador |
| GET | /healthz, /readyz | salud y disponibilidad |

Servicio remoto independiente: POST /mock/v1/{service}/query con subjectKey; POST /mock/v1/orders y /mock/v1/pharmacy con idempotency key; PATCH/DELETE de recursos simulados con autorización interna. Respuestas incluyen simulated:true, available, data, version. Ausencia de perfil es distinta a fallo del servicio. Errores API: 400/422 validación, 401 sin sesión, 403 rol, 404 inexistente, 409 conflicto, 429 límite, 502/503 integración, 504 timeout. Nunca tratar fallo como ausencia de seguro.

## Flujo de consistencia
1. Validar DNI como string de 8 dígitos; autenticar y autorizar.
2. Consultar Endpoint.pe cuando el operador pulse Consultar DNI. Autocompletar nombres y apellidos con procedencia consultada; exigir nacimiento y sexo manuales. La edición de nombres o apellidos cambia su procedencia a manual. Compartir consultas en curso para el mismo DNI, con timeout configurable de cinco segundos y reintento explícito ante errores. ApiPeruDev se puede seleccionar directamente y funciona como respaldo secuencial de Endpoint.pe ante fallos recuperables. Redis y las solicitudes simultáneas se separan por proveedor. Presupuesto global de 12 segundos.
3. Consultar seguro y HC en paralelo; respuesta parcial explícita si un servicio falla.
4. Mock busca perfil por servicio y subjectKey. Si falta, genera candidato; inserta con UNIQUE y ON CONFLICT DO NOTHING; lee la fila ganadora. Guardar available=false también.
5. Devolver perfil persistido; caché Redis opcional con clave de versión; invalidar al editar. No regenerar al eliminar caché. Eliminar último resultado mantiene perfil vacío/tombstone.
6. Guardar paciente con condición Internado; backend valida datos y trazabilidad. Seguro y HC se leen desde fuente simulada única, no desde copias divergentes.
7. Auditar cada consulta lógica; una nueva consulta genera evento, no un nuevo perfil. Ordenar últimas diez por timestamp e id descendente.
8. Órdenes y farmacia: registro local pendiente y reintentos manuales idempotentes (sin outbox obligatorio), estados pendiente/atendida/cancelada simulados. No envío real.

## Seguridad de pruebas
Usar DNI ficticios en CI y demo pública. LIVE deshabilitado por defecto y habilitable solo en entorno privado autorizado. Separar perfil clínico ficticio de datos de identidad. Revisar contrato y términos antes de consultar y conservar solo los campos necesarios. Variables de Endpoint.pe: `ENDPOINT_API_URL`, `ENDPOINT_API_TOKEN` y `ENDPOINT_API_TIMEOUT_MS`, con `IDENTITY_MODE` e `IDENTITY_REAL_AUTHORIZED` para la activación local. Los secretos permanecen fuera de Git.

## Fases
1. Inventario y base técnica. 2. Autenticación/RBAC/auditoría. 3. Identidad y simulación estable. 4. Pacientes y servicios. 5. Recetas, órdenes, farmacia. 6. UI, pruebas y despliegue privado.
