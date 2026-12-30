/**
 * Request hardening shared by the HTTP server and the tests: which proxies to trust, refusing cross-site requests
 * that ride on the session cookie (CSRF and cross-site WebSocket hijacking), and security headers.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from './util.js';

/**
 * Fastify's trustProxy value. By default only proxies on this machine or a private network are trusted, so someone
 * connecting straight from the internet can't pick their own IP with X-Forwarded-For (which would dodge login
 * limits and forge the audit log). MCSM_TRUST_PROXY: "true" (trust any), "false" (none), or a list of addresses,
 * CIDR ranges or the names loopback, linklocal, uniquelocal.
 */
export function trustProxySetting(env = process.env.MCSM_TRUST_PROXY): boolean | string {
  const v = (env ?? '').trim();
  if (!v) return 'loopback,linklocal,uniquelocal';
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

const extraOrigins = () =>
  (process.env.MCSM_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

type Headers = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Whether a browser sent this request from another site or origin. Sec-Fetch-Site is set by the browser from the
 * page and target URLs, so it is right behind any proxy; older browsers fall back to comparing Origin with Host.
 * Requests without either header (curl, scripts, the phone app with a token) are not browser cross-site requests.
 */
export function isCrossSite(headers: Headers, host: string | undefined): boolean {
  const origin = one(headers.origin);
  if (origin && extraOrigins().includes(origin.replace(/\/+$/, ''))) return false;
  const site = one(headers['sec-fetch-site']);
  if (site) return site === 'cross-site' || site === 'same-site';
  if (!origin) return false;
  if (origin === 'null') return true;
  try {
    const hosts = [host, one(headers['x-forwarded-host'])].filter(Boolean).map((h) => String(h).split(',')[0].trim().toLowerCase());
    return !hosts.includes(new URL(origin).host.toLowerCase());
  } catch {
    return true;
  }
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Refuse a WebSocket upgrade that a page on another site opened with the user's cookie. */
export function assertSameSiteSocket(req: FastifyRequest): void {
  if (req.headers.authorization) return;
  if (isCrossSite(req.headers, req.host)) throw new HttpError(403, 'Cross-site request refused');
}

export function registerSecurity(app: FastifyInstance): void {
  app.addHook('onRequest', async (req) => {
    // CSRF: a cookie-authenticated change must come from Blockhost's own pages. Token requests carry no cookie risk.
    if (SAFE.has(req.method) || req.headers.authorization !== undefined) return;
    if (!req.url.startsWith('/api/')) return;
    if (isCrossSite(req.headers, req.host)) throw new HttpError(403, 'Cross-site request refused');
  });
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'same-origin');
    if (!reply.hasHeader('x-frame-options')) reply.header('x-frame-options', 'SAMEORIGIN');
    if (!reply.hasHeader('content-security-policy')) reply.header('content-security-policy', "frame-ancestors 'self'");
    return payload;
  });
}
