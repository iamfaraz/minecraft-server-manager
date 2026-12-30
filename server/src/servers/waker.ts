/**
 * Start on join for Java servers stopped by auto-stop: while the server sleeps, Blockhost listens on its port, shows
 * "sleeping" in the multiplayer list, and starts the server when someone tries to join (they are told to rejoin in a
 * minute). Only the handshake, status and login-start packets of the Java protocol are understood.
 */
import net from 'node:net';

export interface WakeOptions {
  port: number;
  name: string;
  /** Called once when a player tries to join; the listener is already closed by then. */
  onWake: (player: string | null) => void;
}

const wakers = new Map<string, net.Server>();

function readVarInt(buf: Buffer, off: number): [number, number] | null {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (off + i >= buf.length) return null;
    const b = buf[off + i];
    value |= (b & 0x7f) << (7 * i);
    if (!(b & 0x80)) return [value, off + i + 1];
  }
  throw new Error('VarInt too long');
}

function varInt(n: number): Buffer {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
}

function str(s: string): Buffer {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([varInt(b.length), b]);
}

/** A framed packet: length, id, data. */
export function packet(id: number, ...data: Buffer[]): Buffer {
  const body = Buffer.concat([varInt(id), ...data]);
  return Buffer.concat([varInt(body.length), body]);
}

/** Split complete packets off the front of a buffer: [packets as {id, data}, rest]. */
export function splitPackets(buf: Buffer): [{ id: number; data: Buffer }[], Buffer] {
  const out: { id: number; data: Buffer }[] = [];
  let off = 0;
  for (;;) {
    const len = readVarInt(buf, off);
    if (!len || len[1] + len[0] > buf.length) break;
    const end = len[1] + len[0];
    const id = readVarInt(buf, len[1]);
    if (!id) break;
    out.push({ id: id[0], data: buf.subarray(id[1], end) });
    off = end;
  }
  return [out, buf.subarray(off)];
}

export function readString(buf: Buffer, off: number): [string, number] | null {
  const len = readVarInt(buf, off);
  if (!len || len[1] + len[0] > buf.length) return null;
  return [buf.toString('utf8', len[1], len[1] + len[0]), len[1] + len[0]];
}

function handle(sock: net.Socket, opts: WakeOptions, wake: (player: string | null) => void): void {
  let buf: Buffer = Buffer.alloc(0);
  let state = 0;
  let protocol = -1;
  sock.setTimeout(10_000, () => sock.destroy());
  sock.on('error', () => sock.destroy());
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > 4096) return sock.destroy();
    if (state === 0 && buf[0] === 0xfe) return sock.destroy(); // pre-1.7 server list ping
    let packets: { id: number; data: Buffer }[];
    try {
      [packets, buf] = splitPackets(buf);
    } catch {
      return sock.destroy();
    }
    for (const p of packets) {
      if (state === 0 && p.id === 0) {
        const proto = readVarInt(p.data, 0);
        if (!proto) return sock.destroy();
        protocol = proto[0];
        const addr = readString(p.data, proto[1]);
        if (!addr) return sock.destroy();
        const next = readVarInt(p.data, addr[1] + 2);
        state = next?.[0] === 1 ? 1 : next?.[0] === 2 || next?.[0] === 3 ? 2 : -1;
        if (state < 0) return sock.destroy();
      } else if (state === 1 && p.id === 0) {
        const status = {
          version: { name: 'Sleeping', protocol },
          players: { max: 0, online: 0 },
          description: { text: `${opts.name}\n`, extra: [{ text: 'Sleeping: join to wake it up', color: 'gold' }] },
        };
        sock.write(packet(0, str(JSON.stringify(status))));
      } else if (state === 1 && p.id === 1) {
        sock.end(packet(1, p.data));
      } else if (state === 2 && p.id === 0) {
        const name = readString(p.data, 0)?.[0] ?? null;
        const reason = { text: `${opts.name} is starting. Rejoin in about a minute.`, color: 'gold' };
        sock.end(packet(0, str(JSON.stringify(reason))));
        wake(name);
      }
    }
  });
}

/** Start listening for a sleeping server. Resolves false if the port is taken. */
export function startWaker(id: string, opts: WakeOptions): Promise<boolean> {
  stopWaker(id);
  return new Promise((resolve) => {
    let woken = false;
    const server = net.createServer((sock) =>
      handle(sock, opts, (player) => {
        if (woken) return;
        woken = true;
        stopWaker(id);
        opts.onWake(player);
      }),
    );
    server.once('error', () => {
      wakers.delete(id);
      resolve(false);
    });
    server.listen({ port: opts.port, host: '0.0.0.0', exclusive: true }, () => {
      wakers.set(id, server);
      resolve(true);
    });
  });
}

/** Stop listening (before the real server starts, or when auto-stop is turned off). */
export function stopWaker(id: string): void {
  const s = wakers.get(id);
  if (!s) return;
  wakers.delete(id);
  s.close();
  // close() waits for open connections; the status ping ones end within seconds anyway
}

export function isWaking(id: string): boolean {
  return wakers.has(id);
}

/** Resolves once the port can be bound again (the listener has fully closed). */
export async function waitForWakerClosed(port: number, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const free = await new Promise<boolean>((r) => {
      const t = net.createServer();
      t.once('error', () => r(false));
      t.listen({ port, host: '0.0.0.0', exclusive: true }, () => t.close(() => r(true)));
    });
    if (free) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}
