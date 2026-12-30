import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { loadAppConfig } from './store.js';
import { registerApi } from './app.js';
import { manager } from './servers/manager.js';
import { playit } from './playit.js';
import { init as initInventory } from './inventory/index.js';
import { broadcaster } from './broadcaster.js';
import { downloads, sweepPartials, wireBus } from './downloads.js';
import { notifier } from './notify.js';
import { perf, startPerf } from './servers/perfMonitor.js';
import { scheduler } from './servers/scheduler.js';
import { offsite } from './offsite.js';
import { startChatBridge } from './chatBridge.js';
import { startLiveMap } from './map.js';
import { startWorldMap } from './worldmap/service.js';
import { pregen } from './servers/worldTools.js';
import { users } from './users.js';
import { audit } from './audit.js';
import { trustProxySetting } from './security.js';
import { bus } from './events.js';

async function main() {
  await loadAppConfig();
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, bodyLimit: 10 * 1024 * 1024, trustProxy: trustProxySetting() });

  await app.register(cookie);
  // preservePath keeps "folder/sub/file" names for folder uploads (world imports); other routes basename() what they need.
  await app.register(multipart, { limits: { fileSize: 4 * 1024 * 1024 * 1024, files: 50_000 }, preservePath: true } as any);
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });

  await registerApi(app);

  if (fs.existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: config.webDist, prefix: '/', wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
      return reply.type('text/html').send(fs.createReadStream(path.join(config.webDist, 'index.html')));
    });
  } else {
    app.log.warn(`Web UI build not found at ${config.webDist}; API only (run the Vite dev server for the UI)`);
  }

  await sweepPartials(config.cacheDir);
  // Pack files download straight into the server folder (<servers>/<id>/root/mods/…).
  await sweepPartials(config.serversDir, 3);
  wireBus(downloads, bus);
  await notifier.load();
  await users.load();
  await audit.load();
  notifier.attach();
  await manager.init();
  audit.resolveName = (id) => manager.instances.get(id)?.rec.name;
  broadcaster.init((id) => manager.instances.get(id), () => [...manager.instances.values()]);
  initInventory((id) => manager.instances.get(id));
  await playit.init();
  await startPerf();
  await offsite.load();
  offsite.attach();
  const chat = startChatBridge(() => manager.all());
  await chat.load();
  startLiveMap(() => manager.all());
  startWorldMap(() => manager.all());
  pregen.init();
  scheduler.start();

  await app.listen({ port: config.port, host: config.host, listenTextResolver: (addr) => `listening on ${addr}` });
  app.log.info(`Blockhost ready on http://${config.host}:${config.port} (data: ${config.dataDir})`);

  let shuttingDown = false;
  const shutdown = async (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`${sig} received; stopping servers gracefully`);
    const force = setTimeout(() => process.exit(1), config.stopTimeoutMs + 30_000);
    try {
      scheduler.stop();
      chat.stop();
      await broadcaster.shutdown();
      await manager.shutdown();
      await perf.stop();
      await playit.stop();
      await app.close();
    } finally {
      clearTimeout(force);
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
