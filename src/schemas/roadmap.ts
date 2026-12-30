import { z } from 'zod/v4';

const prerequisite = z.object({
  subjectId: z.string(),
  requiredSubjectId: z.string(),
  appliesTo: z.enum(['cursar', 'rendir']),
  kind: z.enum(['cursada', 'final']),
});

export const PlanBlockRuleSchema = z
  .union([
    z.object({ type: z.literal('finales_previos'), offset: z.number().int() }),
    z.object({
      type: z.literal('porcentaje_cursadas'),
      subjectId: z.string(),
      pct: z.number().int(),
    }),
  ])
  .meta({ id: 'PlanBlockRule' });

const planSettings = z.object({
  completeness: z.enum(['complete', 'partial', 'absent']),
  rendirConfirmed: z.boolean(),
});

/** `POST /admin/roadmap/plans/:planId/import`. */
export const PlanImportResultSchema = z
  .object({
    dryRun: z.boolean(),
    prerequisites: z.object({
      added: z.array(prerequisite),
      modified: z.array(prerequisite.extend({ previousKind: z.enum(['cursada', 'final']) })),
      removed: z.array(prerequisite),
    }),
    blockRules: z.object({
      added: z.array(PlanBlockRuleSchema),
      modified: z.array(PlanBlockRuleSchema),
      removed: z.array(PlanBlockRuleSchema),
    }),
    settings: z.object({ previous: planSettings.nullable(), next: planSettings }),
    warnings: z.array(z.string()).describe('Cantidad de materias por año, para comparar'),
  })
  .meta({ id: 'PlanImportResult' });
