import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth.js';
import { requestToken } from '../api/guard.js';
import { bridgeCanMeasure, bridgePerf, bridgeStatus } from '../inventory/bedrock.js';
import { manager } from '../servers/manager.js';
import { BIG_STALL_MS, hotspots, LAG_TPS, OK_TPS, tickSource, topEntities, totalEntities } from '../servers/perf.js';
import { perf } from '../servers/perfMonitor.js';
import { sampleThreads } from '../servers/threads.js';
import { HttpError } from '../util.js';

const RANGES: Record<string, number> = { '15m': 15 * 60_000, '1h': 3600_000, '6h': 6 * 3600_000, '24h': 24 * 3600_000, '7d': 7 * 24 * 3600_000 };

export async function perfRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth);

  app.get<{ Params: { id: string }; Querystring: { range?: string } }>('/api/servers/:id/perf', async (req) => {
    const inst = manager.get(req.params.id);
    const range = RANGES[req.query.range ?? '1h'] ? (req.query.range ?? '1h') : '1h';
    const h = perf.history(inst.id);
    const ready = bridgeCanMeasure(inst);
    const src = tickSource(inst, ready);
    const bridge = inst.rec.edition === 'bedrock' ? await bridgeStatus(inst) : null;
    return {
      range,
      source: src.source,
      note: src.note,
      bridge,
      thresholds: { lagTps: LAG_TPS, okTps: OK_TPS, bigStallMs: BIG_STALL_MS, budgetMs: 50 },
      current: inst.state === 'running' ? (h.fine[h.fine.length - 1] ?? null) : null,
      samples: h.range(RANGES[range]),
      incidents: h.incidentsSince(RANGES[range]),
    };
  });

  /** Count entities now (Bedrock, through the Bridge): per type and around each player. */
  app.get<{ Params: { id: string }; Querystring: { radius?: string } }>('/api/servers/:id/perf/entities', async (req) => {
    const inst = manager.get(req.params.id);
    if (inst.rec.edition !== 'bedrock') throw new HttpError(400, 'Entity counts are available on Bedrock, through the Blockhost Bridge');
    if (inst.state !== 'running') throw new HttpError(409, 'The server is not running');
    const radius = Math.max(8, Math.min(128, Number(req.query.radius) || 64));
    const r = await bridgePerf(inst, { entities: true, radius });
    const token = requestToken(req);
    const names = !token || token.scopes.includes('players:read');
    const spots = hotspots(r.entities, 10);
    return {
      at: new Date().toISOString(),
      radius,
      tick: r.tick?.last10s ?? null,
      total: totalEntities(r.entities),
      dimensions: r.entities?.dimensions ?? [],
      top: topEntities(r.entities, 15),
      hotspots: names ? spots : spots.map((s, k) => ({ ...s, player: `Player ${k + 1}`, location: [] })),
    };
  });

  /** Sample the busiest threads for a few seconds. */
  app.get<{ Params: { id: string }; Querystring: { seconds?: string } }>('/api/servers/:id/perf/threads', async (req) => {
    const inst = manager.get(req.params.id);
    const pid = inst.proc?.pid;
    if (!pid || !inst.isActive) throw new HttpError(409, 'The server is not running');
    const seconds = Math.max(1, Math.min(10, Number(req.query.seconds) || 3));
    return { at: new Date().toISOString(), cores: os.cpus().length, players: inst.players.size, ...(await sampleThreads(pid, seconds)) };
  });
}
