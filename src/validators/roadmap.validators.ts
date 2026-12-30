import { z } from 'zod';

// Formato del Archivo de plan (data/plans/README.md). No define año ni
// cuatrimestre: salen de `career_subjects`. Por eso todo es `strict`, para que
// un campo de más falle en vez de ignorarse en silencio.

const text = z.string().trim().min(1);

const planSubject = z
  .object({
    code: text,
    subjectId: text,
    name: text.optional(),
  })
  .strict();

const prerequisite = z
  .object({
    subject: text,
    requires: text,
    appliesTo: z.enum(['cursar', 'rendir']),
    kind: z.enum(['cursada', 'final']),
    source: text,
  })
  .strict();

const blockRule = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('finales_previos'),
      offset: z.number().int().nonnegative(),
      source: text,
    })
    .strict(),
  z
    .object({
      type: z.literal('porcentaje_cursadas'),
      subject: text,
      pct: z.number().int().min(1).max(100),
      source: text,
    })
    .strict(),
]);

export const planFileSchema = z
  .object({
    planId: text,
    completeness: z.enum(['complete', 'partial', 'absent']),
    rendirConfirmed: z.boolean(),
    subjects: z.array(planSubject).min(1),
    prerequisites: z.array(prerequisite),
    blockRules: z.array(blockRule),
  })
  .strict();

export type PlanFile = z.infer<typeof planFileSchema>;
