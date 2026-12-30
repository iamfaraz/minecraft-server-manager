/** Clone and templates, world tools (dropped items, ticking areas) and Chunky pre-generation. */
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth.js';
import { manager } from '../servers/manager.js';
import { cloneServer, createFromTemplate, deleteTemplate, listTemplates, saveTemplate } from '../servers/templates.js';
import { addTickingArea, clearItems, listTickingAreas, pregen, removeTickingArea, type Dimension } from '../servers/worldTools.js';

export async function toolRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  app.post<{ Params: { id: string }; Body: { name?: string; withWorld?: boolean } }>('/api/servers/:id/clone', async (req, reply) => {
    reply.code(201);
    return cloneServer(req.params.id, req.body ?? {});
  });
  app.get('/api/templates', async () => ({ templates: await listTemplates() }));
  app.post<{ Params: { id: string }; Body: { name?: string; description?: string; withWorld?: boolean } }>('/api/servers/:id/template', async (req, reply) => {
    reply.code(201);
    return saveTemplate(req.params.id, req.body ?? {});
  });
  app.post<{ Params: { tid: string }; Body: { name?: string } }>('/api/templates/:tid/create', async (req, reply) => {
    reply.code(201);
    return createFromTemplate(req.params.tid, req.body ?? {});
  });
  app.delete<{ Params: { tid: string } }>('/api/templates/:tid', async (req) => {
    await deleteTemplate(req.params.tid);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/servers/:id/world-tools/clear-items', async (req) => clearItems(manager.get(req.params.id)));
  app.get<{ Params: { id: string } }>('/api/servers/:id/world-tools/ticking-areas', async (req) => listTickingAreas(manager.get(req.params.id)));
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/servers/:id/world-tools/ticking-areas', async (req) => addTickingArea(manager.get(req.params.id), req.body ?? {}));
  app.delete<{ Params: { id: string; name: string } }>('/api/servers/:id/world-tools/ticking-areas/:name', async (req) => removeTickingArea(manager.get(req.params.id), req.params.name));

  app.get<{ Params: { id: string } }>('/api/servers/:id/pregen', async (req) => pregen.status(manager.get(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/servers/:id/pregen/install', async (req) => {
    const inst = manager.get(req.params.id);
    await pregen.install(inst);
    return pregen.status(inst);
  });
  app.post<{ Params: { id: string }; Body: { dimension?: Dimension; x?: number; z?: number; radius?: number; shape?: 'square' | 'circle' } }>('/api/servers/:id/pregen/start', async (req) => pregen.start(manager.get(req.params.id), req.body ?? {}));
  app.post<{ Params: { id: string; action: 'pause' | 'continue' | 'cancel' } }>('/api/servers/:id/pregen/:action', async (req) => pregen.control(manager.get(req.params.id), req.params.action));
}
