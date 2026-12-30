import { Hono } from 'hono';
import { describeRoute } from 'hono-openapi';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { verifyToken } from '@/middleware/auth';
import { requireRole } from '@/middleware/requireRole';
import { importPlan } from '@/services/roadmap/importPlan';
import { validatePlanFile } from '@/services/roadmap/planFile';
import { PlanImportResultSchema } from '@/schemas';
import { json, errors, bearerAuth } from '@/openapi/helpers';
import type { AppContext } from '@/types';

const app = new Hono<AppContext>();
const adminGuard = [verifyToken, requireRole('admin')] as const;

// Sin default: escribir o no escribir se pide siempre explícito.
const importQuerySchema = z.object({ dryRun: z.enum(['true', 'false']) });

app.post(
  '/plans/:planId/import',
  describeRoute({
    tags: ['Admin'],
    summary: 'Importar un Archivo de plan',
    description:
      'El cuerpo es el Archivo de plan (formato en `data/plans/README.md`). Reemplaza las correlativas, reglas y completitud del plan; no crea ni modifica materias. `dryRun=true` devuelve el diff sin escribir; `dryRun` es obligatorio. Las materias del archivo tienen que estar en el plan y ninguna puede requerir una posterior.',
    security: bearerAuth,
    parameters: [
      {
        name: 'dryRun',
        in: 'query',
        required: true,
        schema: { type: 'string', enum: ['true', 'false'] },
      },
    ],
    responses: {
      200: json(PlanImportResultSchema, 'Cambios aplicados, o por aplicar'),
      ...errors(400, 401, 403, 404),
    },
  }),
  ...adminGuard,
  zValidator('query', importQuerySchema, (result, c) => {
    if (!result.success) return c.json({ error: 'dryRun tiene que ser true o false' }, 400);
  }),
  async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'El cuerpo no es JSON válido' }, 400);
    }

    const file = validatePlanFile(body);
    if (!file.ok) return c.json({ error: file.errors.join('; ') }, 400);

    const planId = c.req.param('planId');
    if (file.plan.planId !== planId) {
      return c.json({ error: `El archivo es del plan ${file.plan.planId}, no de ${planId}` }, 400);
    }

    const outcome = await importPlan(file.plan, c.req.valid('query').dryRun === 'true');
    if (outcome.status !== 200) return c.json({ error: outcome.error }, outcome.status);
    return c.json(outcome.result);
  },
);

export default app;
