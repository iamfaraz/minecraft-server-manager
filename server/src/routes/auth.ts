import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  changePassword,
  checkLogin,
  clearSessionCookie,
  consumeSecondFactor,
  issueMfaToken,
  issueToken,
  principalFromRequest,
  regenerateRecoveryCodes,
  rotateSessionKey,
  requireSession,
  setSessionCookie,
  setupAdmin,
  setupRequired,
  totpBeginSetup,
  totpConfirm,
  totpDisable,
  totpEnabled,
  totpStatus,
  verifyMfaToken,
} from '../auth.js';
import { audit } from '../audit.js';
import { users } from '../users.js';
import { HttpError } from '../util.js';

const me = (req: FastifyRequest) => (req as any).user as string;

export async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/status', async (req) => {
    const p = principalFromRequest(req);
    return { setupRequired: setupRequired(), user: p?.username ?? null, owner: p?.owner ?? false, role: p?.role ?? null, scopes: p?.scopes ?? [], servers: p?.servers ?? null };
  });

  app.post<{ Body: { username: string; password: string } }>('/api/auth/setup', async (req, reply) => {
    await setupAdmin(req.body?.username, req.body?.password);
    setSessionCookie(reply, issueToken(req.body.username));
    return { ok: true, user: req.body.username };
  });

  // Brute-force limits. Failures are counted per IP and per account for 15 minutes: past 5 each try is slowed
  // down, past the limit the endpoint answers 429 until the window passes. Two-factor codes get a tighter limit
  // per account, since a 6-digit code falls to enough parallel guesses.
  const WINDOW = 15 * 60_000;
  const counters = new Map<string, { n: number; at: number }>();
  const count = (key: string) => {
    const f = counters.get(key);
    return f && Date.now() - f.at < WINDOW ? f : null;
  };
  const fail = (...keys: string[]) => {
    if (counters.size > 10_000) for (const [k, v] of counters) if (Date.now() - v.at >= WINDOW) counters.delete(k);
    for (const key of keys) {
      const f = count(key);
      counters.set(key, { n: (f?.n ?? 0) + 1, at: f?.at ?? Date.now() });
    }
  };
  const guard = async (limits: Array<[string, number]>) => {
    for (const [key, max] of limits) {
      const f = count(key);
      if (f && f.n >= max) throw new HttpError(429, 'Too many failed attempts. Try again later.', { retryAfter: Math.ceil((f.at + WINDOW - Date.now()) / 1000) });
    }
    const worst = Math.max(0, ...limits.map(([k]) => count(k)?.n ?? 0));
    if (worst >= 5) await new Promise((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (worst - 5))));
  };
  const userKey = (name: string) => `u:${String(name || '').toLowerCase().slice(0, 64)}`;
  const loggedIn = async (user: string, ip: string) => {
    await users.touchLogin(user);
    audit.record({ actor: user, via: 'session', action: 'Logged in', method: 'POST', route: '/api/auth/login', path: '/api/auth/login', status: 200, ip });
  };

  app.post<{ Body: { username: string; password: string } }>('/api/auth/login', async (req, reply) => {
    await guard([[`ip:${req.ip}`, 20], [userKey(req.body?.username), 10]]);
    const user = await checkLogin(req.body?.username || '', req.body?.password || '');
    if (!user) {
      fail(`ip:${req.ip}`, userKey(req.body?.username));
      audit.record({ actor: String(req.body?.username || '').slice(0, 40), via: 'session', action: 'Failed login', method: 'POST', route: '/api/auth/login', path: '/api/auth/login', status: 401, ip: req.ip });
      throw new HttpError(401, 'Invalid username or password');
    }
    counters.delete(`ip:${req.ip}`);
    if (totpEnabled(user)) return { ok: false, mfaRequired: true, mfaToken: issueMfaToken(user) };
    setSessionCookie(reply, issueToken(user));
    await loggedIn(user, req.ip);
    return { ok: true, user };
  });

  /** Second step: TOTP or recovery code + the short-lived token from step one. */
  app.post<{ Body: { mfaToken: string; code: string } }>('/api/auth/login/2fa', async (req, reply) => {
    const user = verifyMfaToken(req.body?.mfaToken);
    if (!user) throw new HttpError(401, 'Your login expired, start again');
    await guard([[`ip:${req.ip}`, 20], [`2fa:${userKey(user)}`, 5]]);
    if (!(await consumeSecondFactor(user, req.body?.code || ''))) {
      fail(`ip:${req.ip}`, `2fa:${userKey(user)}`);
      throw new HttpError(401, 'Invalid authentication code');
    }
    counters.delete(`ip:${req.ip}`);
    counters.delete(`2fa:${userKey(user)}`);
    setSessionCookie(reply, issueToken(user));
    await loggedIn(user, req.ip);
    return { ok: true, user };
  });

  app.get('/api/auth/2fa', { preHandler: requireSession }, async (req) => totpStatus(me(req)));
  app.post<{ Body: { code?: string } }>('/api/auth/2fa/setup', { preHandler: requireSession }, async (req) => totpBeginSetup(me(req), String(req.body?.code ?? '')));
  // Turning 2FA on or off ends the account's other sessions; this one gets a fresh cookie.
  app.post<{ Body: { code: string } }>('/api/auth/2fa/confirm', { preHandler: requireSession }, async (req, reply) => {
    const recoveryCodes = await totpConfirm(me(req), req.body?.code || '');
    setSessionCookie(reply, issueToken(me(req)));
    return { recoveryCodes };
  });
  app.post<{ Body: { password: string; code: string } }>('/api/auth/2fa/disable', { preHandler: requireSession }, async (req, reply) => {
    await totpDisable(me(req), req.body?.password || '', req.body?.code || '');
    setSessionCookie(reply, issueToken(me(req)));
    return { ok: true };
  });
  app.post<{ Body: { code: string } }>('/api/auth/2fa/recovery-codes', { preHandler: requireSession }, async (req) => ({ recoveryCodes: await regenerateRecoveryCodes(me(req), req.body?.code || '') }));

  app.post('/api/auth/logout', async (_req, reply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });

  /** End every session of this account, on every device, including this one. */
  app.post('/api/auth/logout-all', { preHandler: requireSession }, async (req, reply) => {
    await rotateSessionKey(me(req));
    clearSessionCookie(reply);
    audit.record({ actor: me(req), via: 'session', action: 'Logged out everywhere', method: 'POST', route: '/api/auth/logout-all', path: '/api/auth/logout-all', status: 200, ip: req.ip });
    return { ok: true };
  });

  // A new password ends the account's other sessions; this one gets a fresh cookie.
  app.post<{ Body: { current: string; next: string } }>('/api/auth/password', { preHandler: requireSession }, async (req, reply) => {
    await changePassword(me(req), req.body?.current || '', req.body?.next || '');
    setSessionCookie(reply, issueToken(me(req)));
    return { ok: true };
  });
}
