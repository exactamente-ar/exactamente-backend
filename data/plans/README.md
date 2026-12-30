# Archivos de plan

Un `.json` por plan de estudios, fuente de verdad de sus correlativas. Nombre:
`<universidad>-<facultad>-<carrera>-<año>.json`.

El schema está en `src/validators/roadmap.validators.ts`. `bun test` valida todos
los `.json` de esta carpeta, así que un archivo inválido pone la CI en rojo.

```json
{
  "planId": "id-del-plan-en-produccion",
  "completeness": "complete",
  "rendirConfirmed": false,
  "subjects": [
    { "code": "I111", "subjectId": "id-materia-1", "name": "Introducción a la Programación I" },
    { "code": "I122", "subjectId": "id-materia-2", "name": "Introducción a la Programación II" }
  ],
  "prerequisites": [
    {
      "subject": "I122",
      "requires": "I111",
      "appliesTo": "cursar",
      "kind": "cursada",
      "source": "https://exa.unicen.edu.ar/sistemas/#plan-2023"
    }
  ],
  "blockRules": [
    {
      "type": "finales_previos",
      "offset": 10,
      "source": "https://exa.unicen.edu.ar/sistemas/#plan-2023"
    }
  ]
}
```

| Campo                       | Qué es                                                                           |
| --------------------------- | -------------------------------------------------------------------------------- |
| `planId`                    | `career_plans.id` del plan                                                       |
| `completeness`              | Correlativas cargadas: `complete`, `partial` o `absent`                          |
| `rendirConfirmed`           | `false` si los requisitos para rendir no tienen fuente oficial                   |
| `subjects[].code`           | Código oficial. Solo existe acá; correlativas y reglas referencian por código    |
| `subjects[].subjectId`      | `subjects.id` de la materia ya cargada                                           |
| `subjects[].name`           | Opcional, para leer el archivo y los errores                                     |
| `prerequisites[]`           | `subject` requiere `requires`                                                    |
| `prerequisites[].appliesTo` | `cursar` o `rendir`                                                              |
| `prerequisites[].kind`      | `cursada` (regular o aprobada) o `final` (aprobada)                              |
| `blockRules[]`              | `finales_previos` (`offset`) o `porcentaje_cursadas` (`subject`, `pct`)          |
| `source`                    | URL o página del PDF de donde sale el dato. Obligatorio en correlativas y reglas |

El año y el cuatrimestre **no** van acá: salen de `career_subjects`, que se
administra en el panel. Un campo de más hace fallar la validación.

El validador rechaza ciclos, referencias inexistentes, y códigos, `subjectId`,
correlativas (mismas materias y `appliesTo`) o reglas duplicadas, y dos
archivos con el mismo `planId`.

## Importar

`POST /api/v1/admin/roadmap/plans/:planId/import?dryRun=true` con el archivo como
cuerpo y un token de admin. Muestra el diff sin escribir; con `dryRun=false`
reemplaza los datos del plan. El import además rechaza materias que no estén en
el plan y correlativas hacia una materia posterior.
