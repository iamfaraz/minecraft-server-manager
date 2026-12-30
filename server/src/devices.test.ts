import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { bridgeBus } from './events.js';
import { deviceSupport, fillMissingDevices, init } from './inventory/bedrock.js';
import { mcpTools } from './mcp/tools.js';
import { getPlayers } from './players.js';
import { cleanDevice, describeDevice } from './servers/device.js';
import { ServerInstance } from './servers/instance.js';
import { manager } from './servers/manager.js';
import type { ServerRecord } from './servers/types.js';

const rec = (id: string, edition: 'java' | 'bedrock'): ServerRecord => ({
  id, name: id, edition, type: edition === 'java' ? 'PAPER' : 'BEDROCK', version: '1.26.71.1', port: 19132, levelName: 'world', autoStart: false, restartOnCrash: true, geyser: false,
  backup: { schedule: 'off', keep: 5, scope: 'world' }, installed: true, lastRunning: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

/** What the bridge prints, as the instance hands it on. */
const line = (serverId: string, tag: 'BHEVT' | 'BHRPC', id: string, body: unknown) => bridgeBus.emit('line', serverId, tag, id, 1, 1, JSON.stringify(body));

let bed: ServerInstance;
let java: ServerInstance;
before(() => {
  bed = new ServerInstance(rec('dev-bed', 'bedrock'));
  java = new ServerInstance(rec('dev-java', 'java'));
  for (const i of [bed, java]) {
    i.save = async () => {};
    (manager as unknown as { instances: Map<string, ServerInstance> }).instances.set(i.id, i);
  }
  init((id) => manager.instances.get(id));
});

test('device reports keep only known fields with sane values', () => {
  const d = cleanDevice({ platform: 'Mobile', memoryTier: 1, maxRenderDistance: 12.4, graphicsMode: 'Fancy', inputMode: 'Touch', touchOnlyAffectsHotbar: false, model: 'iPhone 15', ram: 8 }, 'now');
  assert.deepEqual(d, { at: 'now', platform: 'Mobile', memoryTier: 1, maxRenderDistance: 12, graphicsMode: 'Fancy', inputMode: 'Touch', touchOnlyAffectsHotbar: false });
  assert.equal(describeDevice(d!), 'Mobile, touch, memory tier Low, render distance up to 12 chunks, Fancy graphics');
  assert.deepEqual(cleanDevice({ platform: 'Fridge', memoryTier: 9, maxRenderDistance: -1, inputMode: 'Mind' }), null);
  assert.equal(cleanDevice(null), null);
  assert.equal(cleanDevice('Mobile'), null);
});

test('the bridge reports a device on join and when input changes; players and the roster show it', async () => {
  bed.state = 'running';
  assert.equal(deviceSupport(bed), 'no-bridge');
  line(bed.id, 'BHEVT', '0', { event: 'ready', version: 3 });
  assert.equal(deviceSupport(bed), 'outdated');
  line(bed.id, 'BHEVT', '0', { event: 'ready', version: 4 });
  assert.equal(deviceSupport(bed), 'ok');

  bed.players.set('steve', { name: 'Steve', joinedAt: new Date().toISOString() });
  bed.seen.set('steve', { name: 'Steve', lastSeen: new Date().toISOString() });
  line(bed.id, 'BHEVT', '0', { event: 'spawn', player: 'Steve', device: { platform: 'Mobile', inputMode: 'Touch', memoryTier: 1, maxRenderDistance: 10 } });
  assert.equal(bed.players.get('steve')?.device?.platform, 'Mobile');
  line(bed.id, 'BHEVT', '0', { event: 'device', player: 'Steve', device: { platform: 'Mobile', inputMode: 'Gamepad', memoryTier: 1, maxRenderDistance: 10 } });
  assert.equal(bed.players.get('steve')?.device?.inputMode, 'Gamepad');
  // Someone who is not online is ignored.
  line(bed.id, 'BHEVT', '0', { event: 'device', player: 'Ghost', device: { platform: 'Console' } });
  assert.equal(bed.players.has('ghost'), false);

  const view = await getPlayers(bed);
  assert.equal(view.devices, 'ok');
  assert.equal(view.online[0].device?.inputMode, 'Gamepad');
  assert.equal(view.roster.find((r) => r.name === 'Steve')?.device?.platform, 'Mobile');
  // After they leave, the roster still shows the device they were last on.
  bed.players.delete('steve');
  assert.equal((await getPlayers(bed)).roster.find((r) => r.name === 'Steve')?.device?.inputMode, 'Gamepad');
});

test('devices Blockhost missed are asked for, at most every 30 seconds', async () => {
  bed.players.set('alex', { name: 'Alex', joinedAt: new Date().toISOString() });
  const sent: string[] = [];
  bed.sendSilent = (cmd: string) => {
    sent.push(cmd);
    const req = JSON.parse(cmd.slice('scriptevent blockhost:rpc '.length));
    setImmediate(() => line(bed.id, 'BHRPC', req.id, { ok: true, players: [{ name: 'Alex', device: { platform: 'Console', inputMode: 'Gamepad', memoryTier: 3, maxRenderDistance: 22 } }] }));
  };
  await fillMissingDevices(bed);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /"op":"devices"/);
  assert.equal(bed.players.get('alex')?.device?.platform, 'Console');
  const kept = bed.players.get('alex')!.device;
  bed.players.get('alex')!.device = undefined;
  await fillMissingDevices(bed);
  assert.equal(sent.length, 1, 'not asked again within 30 s');
  bed.players.get('alex')!.device = kept;
});

test('MCP list_players shows devices on Bedrock and explains Java', async () => {
  const tool = mcpTools.find((t) => t.name === 'list_players')!;
  const b = (await tool.run({ server: bed.id }, {})) as any;
  const alex = b.online.find((p: any) => p.name === 'Alex');
  assert.equal(alex.device.platform, 'Console');
  assert.equal(alex.device.memoryTier, 'High');
  assert.equal(alex.device.maxRenderDistanceChunks, 22);
  assert.equal(b.note, undefined);
  assert.equal(JSON.stringify(b).includes('"ip"'), false);

  java.state = 'running';
  java.players.set('notch', { name: 'Notch', joinedAt: new Date().toISOString(), ip: '10.0.0.5' });
  const j = (await tool.run({ server: java.id }, {})) as any;
  assert.equal(j.online[0].name, 'Notch');
  assert.equal(j.online[0].device, undefined);
  assert.match(j.note, /Java servers do not report/);
  assert.equal(JSON.stringify(j).includes('10.0.0.5'), false);
  assert.equal((await getPlayers(java)).devices, 'java');
});
