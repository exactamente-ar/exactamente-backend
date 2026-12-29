import { z } from 'zod';

export const subjectFiltersSchema = z.object({
  careerId: z.string().optional(),
  facultyId: z.string().optional(),
  // 0 = ingreso. A blank `?year=` would coerce to 0, so it is read as absent.
  year: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(0).max(5).optional(),
  ),
  quadmester: z.coerce.number().int().min(1).max(2).optional(),
  search: z.string().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});
