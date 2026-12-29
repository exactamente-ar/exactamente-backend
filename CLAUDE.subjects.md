# Subjects

**Endpoints, request/response y códigos de error:** `/docs` (o `openapi.json`).

## ⚠️ El listado y el detalle devuelven formas distintas

|                     | `careers[]` | `resourceCounts` |
| ------------------- | ----------- | ---------------- |
| `GET /subjects`     | ✅          | ✅               |
| `GET /subjects/:id` | ✅          | ❌               |

No es un descuido del tipado: son dos schemas distintos (`SubjectWithCareers` y
`SubjectDetail`). Ya causó un bug en el servidor MCP, que leía `resourceCounts`
del detalle y siempre obtenía `undefined`.

Si necesitás los conteos, usá el listado filtrado o contá con `GET /resources`.

## Una materia pertenece a varias carreras

Relación N:M vía `career_subjects`. Consecuencia importante:

- `year` y `quadmester` de la **materia** son sus valores originales.
- `year` y `quadmester` dentro de `careers[]` son los de **ese plan concreto**, y
  pueden diferir.

Para "en qué año se cursa esto", el valor correcto es el del plan, no el de la
materia.

## Rangos

`year` va de 0 a 5 (0 = ingreso) y `quadmester` es 1, 2 o `null` — lo impone el validator de
entrada. `null` es "sin cuatrimestre fijo" (talleres, prácticas profesionales):
el campo sigue siendo requerido al crear, pero acepta `null`, y en las
respuestas viene siempre, a lo sumo en `null`. Ojo: las columnas son `smallint`
**sin CHECK constraint**, así que un seed o un script podrían meter otro valor.
Por eso el contrato declara un rango y no una unión literal.

- `GET /subjects?quadmester=1` es igualdad exacta: deja afuera las materias sin
  cuatrimestre fijo.
- En los listados, las de `quadmester: null` van al final de su año
  (`NULLS LAST` explícito).

## Ingreso

`year: 0` es ingreso. Invariantes:

- Nunca tiene cuatrimestre (`quadmester: null`), ni en la materia ni en el plan.
- Si la materia es de ingreso, lo es en **todos** sus planes, y al revés. El
  `PUT` de materias del plan lo exige y el `PATCH` de la materia arrastra los
  planes cuando entra o sale de 0.
- No tiene finales: subir o editar un recurso a `final` da `400`, y pasar a
  ingreso una materia con finales sin rechazar da `409`.
- Cada carrera define su ingreso eligiendo materias en `career_subjects`.
- Los dos endpoints que lo garantizan leen la materia con lock dentro de la
  transacción (`FOR NO KEY UPDATE` el `PATCH`, `FOR SHARE` el `PUT` del plan).
  Cualquier escritura nueva de `year` tiene que hacer lo mismo.

## Asignación a planes y correlativas (admin)

- `PUT /admin/career-plans/:id/subjects` hace upsert de `year`/`quadmester`
  **del plan** en `career_subjects`. No saca las que no vienen: para eso está
  `DELETE /admin/career-plans/:id/subjects/:subjectId`.
- ⚠️ `GET /admin/career-plans/:id/subjects` devuelve el `year`/`quadmester`
  **de la materia**, no los del plan. Los del plan salen en `careers[]` de
  `GET /subjects`.
- `PUT /admin/subjects/:id/prerequisites` reemplaza el conjunto entero de
  correlativas. Rechaza autorreferencia, otra facultad y ciclos directos
  (A↔B); ciclos más largos no se detectan. Hoy ningún endpoint público expone
  las correlativas.

## Otros

- El `slug` se regenera solo si cambia el `title` vía PATCH.
- `urlMoodle` y `urlPrograma` pueden ser cadena vacía `""`, nunca `null`.
- No se puede eliminar una materia con recursos `published` → `409`. Hay que
  rechazarlos o borrarlos primero.
- La búsqueda por `search` es case-insensitive y sin acentos: necesita la
  extensión `unaccent` habilitada en la base (ver el README).
