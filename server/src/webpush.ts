/**
 * Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291), using only node:crypto.
 * Blockhost makes one VAPID key pair on first use and keeps it in the data folder; browsers subscribe with its public
 * key and Blockhost sends encrypted notifications to the push service URL each browser gives it.
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { readJson } from './util.js';

export interface PushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface VapidKeys {
  publicKey: string; // base64url, uncompressed point (65 bytes)
  privateJwk: crypto.JsonWebKey;
}

const b64u = (b: Buffer) => b.toString('base64url');
const unb64u = (s: string) => Buffer.from(s, 'base64url');

let keys: VapidKeys | null = null;
const keyFile = () => path.join(config.dataDir, 'vapid.json');

export function generateVapid(): VapidKeys {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), unb64u(jwk.x!), unb64u(jwk.y!)]);
  return { publicKey: b64u(raw), privateJwk: privateKey.export({ format: 'jwk' }) };
}

export async function vapidKeys(): Promise<VapidKeys> {
  if (keys) return keys;
  const stored = await readJson<VapidKeys | null>(keyFile(), null);
  if (stored?.publicKey && stored.privateJwk) return (keys = stored);
  keys = generateVapid();
  await fsp.writeFile(keyFile(), JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

/** The Authorization header value for a push service (a signed ES256 JWT for its origin). */
export function vapidAuth(endpoint: string, k: VapidKeys, now = Math.floor(Date.now() / 1000)): string {
  const header = b64u(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: 'mailto:blockhost@localhost.invalid' })));
  const key = crypto.createPrivateKey({ key: k.privateJwk, format: 'jwk' });
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${k.publicKey}`;
}

/** Encrypt a payload for one subscription (aes128gcm, a single record). */
export function encrypt(payload: Buffer, sub: PushSubscription, salt = crypto.randomBytes(16), ecdh?: crypto.ECDH): Buffer {
  const uaPublic = unb64u(sub.keys.p256dh);
  const authSecret = unb64u(sub.keys.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error('Bad push subscription keys');
  const local = ecdh ?? crypto.createECDH('prime256v1');
  if (!ecdh) local.generateKeys();
  const asPublic = local.getPublicKey();
  const secret = local.computeSecret(uaPublic);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** The HTTP request that delivers one notification. */
export async function pushRequest(sub: PushSubscription, payload: unknown, urgency: 'normal' | 'high' = 'normal') {
  const k = await vapidKeys();
  const url = new URL(sub.endpoint);
  if (url.protocol !== 'https:') throw new Error('Push endpoints must be https');
  return {
    url: sub.endpoint,
    headers: { authorization: vapidAuth(sub.endpoint, k), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency },
    body: new Uint8Array(encrypt(Buffer.from(JSON.stringify(payload)), sub)),
  };
}

export function validSubscription(s: unknown): s is PushSubscription {
  const x = s as PushSubscription;
  try {
    return !!x && new URL(x.endpoint).protocol === 'https:' && unb64u(x.keys?.p256dh ?? '').length === 65 && unb64u(x.keys?.auth ?? '').length >= 16;
  } catch {
    return false;
  }
}
