# Preparación de Cloud Run

T015 deja lista la configuración local. La creación de recursos, el primer
despliegue, las pruebas contra Google Cloud y la activación del CD corresponden
a T016.

## Recursos para T016

- Un proyecto con facturación autorizada, Artifact Registry Docker con etiquetas
  inmutables, dos servicios Cloud Run y un Cloud Run Job de migración. El
  simulador se publica manualmente desde su repositorio. Para la demostración,
  usar cero instancias mínimas, límites bajos de escalado y una región común.
- Cloud SQL PostgreSQL. Una instancia puede alojar dos bases y usuarios
  separados. El monolito y el Job se conectan al socket de Cloud SQL. Otorgar
  `roles/cloudsql.client` a sus cuentas de ejecución y permisos DDL al usuario
  del Job. El usuario de la aplicación requiere acceso a tablas y secuencias
  del esquema con permisos de aplicación.
- Memorystore Redis en una VPC accesible mediante Direct VPC egress
  `private-ranges-only`. Usar autenticación y TLS con `REDIS_URL` en formato
  `rediss://`. Para una CA privada, montar su certificado PEM y establecer
  `NODE_EXTRA_CA_CERTS` a esa ruta. Cloud SQL y Redis siguen generando costes
  aunque Cloud Run escale a cero.
- Secret Manager, cuentas de servicio separadas para CD, aplicación y migración
  y un proveedor OIDC de Workload Identity Federation. Conceder a CD escritura
  en Artifact Registry, desarrollo en los recursos Cloud Run correspondientes,
  ejecución del Job y `iam.serviceAccountUser` en las cuentas que utiliza.
  Las cuentas de ejecución leen únicamente sus secretos. La cuenta del monolito
  recibe `roles/run.invoker` en el servicio privado del simulador.
- Un dominio propio con DNS y HTTPS para el monolito. Verificar en T016 la
  disponibilidad del mapeo directo en la región elegida para la sustentación.

## Configuración de revisión inicial y Job

En T016, tras CI exitoso en `main`, publicar la imagen inicial etiquetada
con el SHA aprobado. Usar el digest de Artifact Registry para configurar el
Job y establecer la revisión inicial del monolito. Usar versiones concretas
de Secret Manager. Las contraseñas y conexiones se ingresan en Secret Manager
desde un entorno privado.

El secreto `DATABASE_URL` usa una URI con formato
`postgresql://USUARIO:CLAVE_CODIFICADA@localhost/BASE?host=%2Fcloudsql%2FPROYECTO%3AREGION%3AINSTANCIA`.
Codificar los componentes reservados de la URI. El Job usa su propio secreto.
La aplicación requiere además `REDIS_URL`, `SESSION_SECRET`,
`MOCK_INTERNAL_TOKEN` y `MOCK_HMAC_SECRET`. Conservar estables los dos
secretos de firma y compartir el token interno solo con el simulador.

Configurar `APP_ORIGIN` con el origen HTTPS del dominio, sin barra final.
`MOCK_BASE_URL` y `MOCK_IAM_AUDIENCE` usan el origen HTTPS canónico del
simulador privado. Cloud Run valida el token OIDC en
`X-Serverless-Authorization` y Express del simulador valida el Bearer
interno en `Authorization`. Mantener `IDENTITY_MODE=disabled` e
`IDENTITY_REAL_AUTHORIZED=false` hasta la validación autorizada de T007.

Ejemplo de comandos para T016. Las variables apuntan a los recursos
autorizados y `IMAGE` a la imagen por digest:

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com sqladmin.googleapis.com \
  redis.googleapis.com compute.googleapis.com secretmanager.googleapis.com iamcredentials.googleapis.com \
  sts.googleapis.com --project "$PROJECT"
gcloud auth configure-docker "$REGION-docker.pkg.dev"
docker build --platform linux/amd64 -t "$IMAGE_TAG" .
docker push "$IMAGE_TAG"
# IMAGE_TAG es la ruta de Artifact Registry con el SHA aprobado como etiqueta.
# Obtén el digest con gcloud artifacts docker images describe "$IMAGE_TAG".

gcloud run jobs deploy "$JOB" --project "$PROJECT" --region "$REGION" \
  --image "$IMAGE" --service-account "$MIGRATION_SA" --set-cloudsql-instances "$SQL_INSTANCE" \
  --set-secrets "DATABASE_URL=$MIGRATION_SECRET_VERSION" \
  --command node --args dist/backend/migrate.js --tasks 1 --max-retries 0
gcloud run jobs execute "$JOB" --project "$PROJECT" --region "$REGION" --wait

# Concede al usuario de la aplicación los permisos del esquema y sus secuencias.
gcloud run deploy "$SERVICE" --project "$PROJECT" --region "$REGION" \
  --image "$IMAGE" --service-account "$APP_SA" --port 8080 --execution-environment gen2 \
  --add-cloudsql-instances "$SQL_INSTANCE" --network "$NETWORK" --subnet "$SUBNET" \
  --vpc-egress private-ranges-only --min-instances 0 --max-instances 2 \
  --set-env-vars "APP_ORIGIN=$APP_ORIGIN,MOCK_BASE_URL=$SIM_URL,MOCK_IAM_AUDIENCE=$SIM_URL,IDENTITY_MODE=disabled,IDENTITY_REAL_AUTHORIZED=false,NODE_EXTRA_CA_CERTS=/etc/redis/ca.pem" \
  --set-secrets "DATABASE_URL=$DATABASE_SECRET_VERSION,REDIS_URL=$REDIS_SECRET_VERSION,SESSION_SECRET=$SESSION_SECRET_VERSION,MOCK_INTERNAL_TOKEN=$MOCK_TOKEN_SECRET_VERSION,MOCK_HMAC_SECRET=$MOCK_HMAC_SECRET_VERSION,/etc/redis/ca.pem=$REDIS_CA_SECRET_VERSION" \
  --allow-unauthenticated
bash deploy/smoke.sh "$SERVICE_URL"
```

Las variables de secretos contienen referencias `NOMBRE:VERSIÓN`. La
invocación pública del monolito permite mostrar el formulario de acceso.
Express protege los módulos con sesión y RBAC. El simulador conserva IAM
privado. Configure el DNS según el mapeo autorizado y verifique el dominio
con el mismo smoke antes de habilitar el CD.

## Activación del CD

1. Crear el entorno `production` en GitHub. Configurar
   `GCP_PROJECT`, `GCP_REGION`, `ARTIFACT_REPOSITORY`, `RUN_SERVICE`,
   `MIGRATION_JOB`, `GCP_WIF_PROVIDER` y `GCP_DEPLOY_SERVICE_ACCOUNT`.
   En Google Cloud, limitar el proveedor por los identificadores numéricos
   del repositorio y propietario, `refs/heads/main`, el evento
   `workflow_run` y el `workflow_ref` exacto de `cd.yml`.
   Autorizar la impersonación federada de la cuenta de CD mediante
   `roles/iam.workloadIdentityUser`.
2. Cuando el Job y la revisión inicial estén comprobados, configurar
   `CD_ENABLED=true` como variable del repositorio. Para comprobar el CD
   del primer merge, volver a ejecutar el CI originado por el push a
   `main`. El CD exige ese evento, CI exitoso y el SHA vigente de `main`.
3. El CD ejecuta migraciones, publica una revisión etiquetada sin tráfico
   y comprueba salud, disponibilidad, Angular y rechazo sin sesión.
   Promueve la revisión si pasa y repite el smoke tras mover el tráfico.
   Si falla la promoción o el smoke final, restaura la asignación previa.
   Mantener las migraciones compatibles con la revisión anterior, porque
   el rollback mueve tráfico y conserva el esquema aplicado.

Referencias de Google Cloud:
[Cloud SQL con Cloud Run](https://docs.cloud.google.com/sql/docs/postgres/connect-run),
[Memorystore y Direct VPC](https://docs.cloud.google.com/memorystore/docs/redis/connect-redis-instance-cloud-run),
[autenticación entre servicios](https://docs.cloud.google.com/run/docs/authenticating/service-to-service),
[WIF desde GitHub](https://github.com/google-github-actions/auth),
[revisiones y rollback](https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration) y
[dominio propio](https://docs.cloud.google.com/run/docs/mapping-custom-domains).
