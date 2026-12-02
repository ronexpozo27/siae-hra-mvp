# siae-hra
MVP académico. Repositorio y despliegue independientes. Leer AGENTS.md y specs/spec.md, plan.md, tasks.md, contract.md. Demo aprobado: specs/SIAE-HRA-admin.html. Dos proveedores reales pendientes de verificar.

Identidad: API A principal; API B únicamente como respaldo automático ante fallo recuperable o datos incompletos. No consultar ambas en paralelo ni combinar respuestas. Mantener simulaciones persistentes por sujeto y servicio.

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
