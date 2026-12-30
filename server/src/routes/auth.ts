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

  // Basic brute-force damping: per-IP failures slow the endpoint down.
  const failures = new Map<string, { n: number; at: number }>();
  const damp = async (ip: string) => {
    const f = failures.get(ip);
    if (f && Date.now() - f.at < 15 * 60_000 && f.n >= 5) await new Promise((r) => setTimeout(r, Math.min(8000, 500 * 2 ** (f.n - 5))));
  };
  const fail = (ip: string) => {
    const f = failures.get(ip);
    failures.set(ip, { n: f && Date.now() - f.at < 15 * 60_000 ? f.n + 1 : 1, at: Date.now() });
  };
  const loggedIn = async (user: string, ip: string) => {
    await users.touchLogin(user);
    audit.record({ actor: user, via: 'session', action: 'Logged in', method: 'POST', route: '/api/auth/login', path: '/api/auth/login', status: 200, ip });
  };

  app.post<{ Body: { username: string; password: string } }>('/api/auth/login', async (req, reply) => {
    await damp(req.ip);
    const user = await checkLogin(req.body?.username || '', req.body?.password || '');
    if (!user) {
      fail(req.ip);
      audit.record({ actor: String(req.body?.username || '').slice(0, 40), via: 'session', action: 'Failed login', method: 'POST', route: '/api/auth/login', path: '/api/auth/login', status: 401, ip: req.ip });
      throw new HttpError(401, 'Invalid username or password');
    }
    failures.delete(req.ip);
    if (totpEnabled(user)) return { ok: false, mfaRequired: true, mfaToken: issueMfaToken(user) };
    setSessionCookie(reply, issueToken(user));
    await loggedIn(user, req.ip);
    return { ok: true, user };
  });

  /** Second step: TOTP or recovery code + the short-lived token from step one. */
  app.post<{ Body: { mfaToken: string; code: string } }>('/api/auth/login/2fa', async (req, reply) => {
    await damp(req.ip);
    const user = verifyMfaToken(req.body?.mfaToken);
    if (!user) throw new HttpError(401, 'Your login expired, start again');
    if (!(await consumeSecondFactor(user, req.body?.code || ''))) {
      fail(req.ip);
      throw new HttpError(401, 'Invalid authentication code');
    }
    failures.delete(req.ip);
    setSessionCookie(reply, issueToken(user));
    await loggedIn(user, req.ip);
    return { ok: true, user };
  });

  app.get('/api/auth/2fa', { preHandler: requireSession }, async (req) => totpStatus(me(req)));
  app.post('/api/auth/2fa/setup', { preHandler: requireSession }, async (req) => totpBeginSetup(me(req)));
  app.post<{ Body: { code: string } }>('/api/auth/2fa/confirm', { preHandler: requireSession }, async (req) => ({ recoveryCodes: await totpConfirm(me(req), req.body?.code || '') }));
  app.post<{ Body: { password: string; code: string } }>('/api/auth/2fa/disable', { preHandler: requireSession }, async (req) => {
    await totpDisable(me(req), req.body?.password || '', req.body?.code || '');
    return { ok: true };
  });
  app.post<{ Body: { code: string } }>('/api/auth/2fa/recovery-codes', { preHandler: requireSession }, async (req) => ({ recoveryCodes: await regenerateRecoveryCodes(me(req), req.body?.code || '') }));

  app.post('/api/auth/logout', async (_req, reply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.post<{ Body: { current: string; next: string } }>('/api/auth/password', { preHandler: requireSession }, async (req) => {
    await changePassword(me(req), req.body?.current || '', req.body?.next || '');
    return { ok: true };
  });
}
