import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { cleanAutoStop, cleanTasks, countdownMarks, countdownText, EmptyTracker, isDue, nextRun, type ScheduledTask } from './schedule.js';
import { isWaking, packet, readString, splitPackets, startWaker, stopWaker } from './waker.js';

const at = (y: number, mo: number, d: number, h: number, mi: number, s = 0) => new Date(y, mo - 1, d, h, mi, s);
const task = (t: Partial<ScheduledTask>): ScheduledTask => ({ id: 'abcd1234', name: 'x', enabled: true, action: 'restart', when: { kind: 'daily', time: '04:00' }, ...t });

test('daily tasks run once in their minute, on the chosen days', () => {
  const t = task({ when: { kind: 'daily', time: '04:00', days: [1, 3] } }); // Monday, Wednesday
  const mon = at(2026, 12, 28, 4, 0, 10); // a Monday
  assert.equal(isDue(t, mon, 0), true);
  assert.equal(isDue(t, at(2026, 12, 28, 4, 1), 0), false);
  assert.equal(isDue(t, at(2026, 12, 29, 4, 0), 0), false); // Tuesday
  t.lastRunAt = mon.toISOString();
  assert.equal(isDue(t, at(2026, 12, 28, 4, 0, 40), 0), false); // already ran this minute
  assert.equal(isDue({ ...t, enabled: false, lastRunAt: undefined }, mon, 0), false);
});

test('repeating tasks count from the last run, or from start-up', () => {
  const boot = at(2026, 12, 28, 10, 0).getTime();
  const t = task({ when: { kind: 'interval', minutes: 60 } });
  assert.equal(isDue(t, at(2026, 12, 28, 10, 59), boot), false);
  assert.equal(isDue(t, at(2026, 12, 28, 11, 0), boot), true);
  t.lastRunAt = at(2026, 12, 28, 11, 0).toISOString();
  assert.equal(isDue(t, at(2026, 12, 28, 11, 30), boot), false);
  assert.equal(nextRun(t, at(2026, 12, 28, 11, 30), boot), at(2026, 12, 28, 12, 0).getTime());
});

test('next run skips to the next allowed day', () => {
  const t = task({ when: { kind: 'daily', time: '04:00', days: [3] } });
  assert.equal(nextRun(t, at(2026, 12, 28, 12, 0), 0), at(2026, 12, 30, 4, 0).getTime()); // Monday noon → Wednesday 4:00
  assert.equal(nextRun(task({ when: { kind: 'daily', time: '23:30' } }), at(2026, 12, 28, 12, 0), 0), at(2026, 12, 28, 23, 30).getTime());
  assert.equal(nextRun({ ...t, enabled: false }, at(2026, 12, 28, 12, 0), 0), null);
});

test('tasks from the web app are checked and tidied', () => {
  const [t] = cleanTasks([{ action: 'command', when: { kind: 'daily', time: '4:05', days: [0, 1, 2, 3, 4, 5, 6] }, command: '/say hi\n\n  time set day ' }]);
  assert.deepEqual(t.when, { kind: 'daily', time: '04:05' }); // every day = no day list
  assert.equal(t.command, 'say hi\ntime set day');
  assert.equal(t.name, 'Run commands');
  assert.throws(() => cleanTasks([{ action: 'nope', when: { kind: 'daily', time: '04:00' } }]), /unknown action/);
  assert.throws(() => cleanTasks([{ action: 'restart', when: { kind: 'daily', time: '25:00' } }]), /HH:MM/);
  assert.throws(() => cleanTasks([{ action: 'restart', when: { kind: 'interval', minutes: 1 } }]), /5 minutes/);
  assert.throws(() => cleanTasks([{ action: 'announce', when: { kind: 'interval', minutes: 30 } }]), /message/);
  const [r] = cleanTasks([{ action: 'restart', when: { kind: 'interval', minutes: 30 }, warnMinutes: 99 }]);
  assert.equal(r.warnMinutes, 30);
});

test('editing keeps the run history of existing tasks', () => {
  const old = task({ lastRunAt: '2026-01-01T00:00:00.000Z', lastResult: 'ok' });
  const [t] = cleanTasks([{ ...old, name: 'renamed' }], [old]);
  assert.equal(t.lastResult, 'ok');
  assert.equal(t.name, 'renamed');
});

test('countdown warns at the full time, then 10, 5 and 1 minute and 10 seconds', () => {
  assert.deepEqual(countdownMarks(15), [900, 600, 300, 60, 10]);
  assert.deepEqual(countdownMarks(5), [300, 60, 10]);
  assert.deepEqual(countdownMarks(2), [120, 60, 10]);
  assert.deepEqual(countdownMarks(0), []);
  assert.equal(countdownText('restart', 60), 'Server restarting in 1 minute');
  assert.equal(countdownText('stop', 10), 'Server stopping in 10 seconds');
});

test('auto-stop fires after the server has been empty long enough', () => {
  const e = new EmptyTracker();
  assert.equal(e.update('a', true, 0, 10, 0), false);
  assert.equal(e.update('a', true, 0, 10, 9 * 60_000), false);
  assert.equal(e.update('a', true, 1, 10, 9.5 * 60_000), false); // someone joined: the clock restarts
  assert.equal(e.update('a', true, 0, 10, 10 * 60_000), false);
  assert.equal(e.update('a', true, 0, 10, 20 * 60_000), true);
  assert.equal(e.update('a', false, 0, 10, 30 * 60_000), false);
  assert.deepEqual(cleanAutoStop({ enabled: true, minutes: 20, wakeOnJoin: true }), { enabled: true, minutes: 20, wakeOnJoin: true });
  assert.throws(() => cleanAutoStop({ enabled: true, minutes: 0 }), /1 minute/);
});

/* ------------------------- start on join (Java protocol) ------------------------- */

const varInt = (n: number) => { const o: number[] = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return Buffer.from(o); };
const str = (s: string) => Buffer.concat([varInt(Buffer.byteLength(s)), Buffer.from(s)]);
const handshake = (next: number, port: number) => packet(0, varInt(767), str('localhost'), Buffer.from([port >> 8, port & 0xff]), varInt(next));

function talk(port: number, send: Buffer[]): Promise<{ id: number; data: Buffer }[]> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(Buffer.concat(send)));
    let buf: Buffer = Buffer.alloc(0);
    s.on('data', (c) => (buf = Buffer.concat([buf, c])));
    s.on('close', () => resolve(splitPackets(buf)[0]));
    s.on('error', reject);
    setTimeout(() => s.end(), 1500);
  });
}

async function freePort(): Promise<number> {
  return new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => r(p)); }); });
}

test('a sleeping server answers the server list and wakes on join', async () => {
  const port = await freePort();
  let woke: string | null | undefined;
  assert.equal(await startWaker('t1', { port, name: 'Gondor', onWake: (p) => (woke = p) }), true);
  try {
    const status = await talk(port, [handshake(1, port), packet(0), packet(1, Buffer.from([0, 0, 0, 0, 0, 0, 0, 42]))]);
    assert.equal(status[0].id, 0);
    const json = JSON.parse(readString(status[0].data, 0)![0]);
    assert.equal(json.version.protocol, 767);
    assert.match(json.description.extra[0].text, /Sleeping/);
    assert.equal(status[1].id, 1);
    assert.equal(status[1].data.readUInt8(7), 42);
    assert.equal(woke, undefined);

    const login = await talk(port, [handshake(2, port), packet(0, str('Steve'))]);
    assert.match(readString(login[0].data, 0)![0], /starting/);
    assert.equal(woke, 'Steve');
    assert.equal(isWaking('t1'), false);
  } finally {
    stopWaker('t1');
  }
});

test('the waker reports a port that is already taken', async () => {
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(0, '0.0.0.0', () => r()));
  const port = (blocker.address() as net.AddressInfo).port;
  try {
    assert.equal(await startWaker('t2', { port, name: 'x', onWake: () => {} }), false);
    assert.equal(isWaking('t2'), false);
  } finally {
    blocker.close();
  }
});
