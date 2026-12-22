import { z } from 'zod';

export const uploadResourceSchema = z
  .object({
    subjectId: z.string().min(1),
    title: z.string().min(1).max(255).optional(),
    type: z.enum(['resumen', 'parcial', 'final']),
    subtype: z.enum(['parcial', 'recuperatorio', 'prefinal', 'parcialito']).optional(),
    examYear: z.coerce.number().int().min(1900).max(2100).optional(),
    examMonth: z.coerce.number().int().min(1).max(12).optional(),
    topic: z.coerce.number().int().min(1).max(5).optional(),
    examDay: z.coerce.number().int().min(1).max(31).optional(),
    notes: z.string().max(2000).optional(),
  })
  .refine((d) => d.type !== 'resumen' || (d.title !== undefined && d.title.length > 0), {
    message: 'title es requerido para resúmenes',
  })
  .refine((d) => d.type !== 'parcial' || d.subtype !== undefined, {
    message: 'subtype es requerido para recursos de tipo parcial',
  })
  .refine((d) => d.type === 'parcial' || d.subtype === undefined, {
    message: 'subtype solo aplica a recursos de tipo parcial',
  })
  // The exam date is optional (old exams often have none), but it can't have gaps.
  .refine((d) => d.examMonth === undefined || d.examYear !== undefined, {
    message: 'examMonth requiere examYear',
  })
  .refine((d) => d.examDay === undefined || d.examMonth !== undefined, {
    message: 'examDay requiere examMonth',
  });
