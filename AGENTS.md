# Instrucciones para Codex
Leer README.md y todos los archivos specs/ antes de escribir código. Ejecutar solo tarea autorizada; validar criterios, informar archivos modificados y evidencias, actualizar tareas. No inventar resultados de pruebas ni publicar/desplegar sin autorización inicial. No guardar secretos ni DNI reales en Git. Replicar specs/SIAE-HRA-admin.html, no usar sus contraseñas ni localStorage en producción.

Identidad: Endpoint.pe consulta nombres y apellidos. Nacimiento y sexo son manuales y obligatorios. LIVE solo en desarrollo local privado autorizado. El proveedor de respaldo sigue pendiente. Mantener simulaciones persistentes por sujeto y servicio.

De T006 a T015 trabajar exclusivamente en local en `feat/mvp-final`, con pruebas locales y un commit por tarea completada. Durante ese tramo quedan suspendidos los pushes, los PR y GitHub Actions. Conserva el workflow CI y la protección de `main`. T015 solo prepara Docker, CD y despliegue. T016 reúne la validación integral, publicación, PR final, CI/CD, merge protegido, despliegue y dominio. Solo `siae-hra` usa CI/CD. `siae-hra-apis` se despliega manualmente.
