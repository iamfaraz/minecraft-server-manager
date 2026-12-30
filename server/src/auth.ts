import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { getAppConfig, saveAppConfig } from './store.js';
import { HttpError } from './util.js';
import { generateRecoveryCodes, generateSecret, hashRecovery, otpauthUrl, verifyTotp } from './totp.js';
import QRCode from 'qrcode';
import { bearerFrom, scopeFor, serverParam, tokenAuth } from './api/guard.js';
import { GLOBAL_SCOPES } from './api/scopes.js';
import { accountFor, principalFor, users, type Account, type Principal } from './users.js';

let dummyHash: string | null = null;
/** Compare against a throwaway hash so unknown usernames take as long as wrong passwords. */
const burn = async (password: string) => {
  dummyHash ??= await bcrypt.hash('not-a-real-password', 10);
  await bcrypt.compare(password, dummyHash);
};

const COOKIE = 'mcsm_session';
const TTL_MS = 1000 * 60 * 60 * 24 * 14;
const MFA_TTL_MS = 5 * 60 * 1000;
const ISSUER = 'Blockhost';

function sign(payload: string): string {
  return crypto.createHmac('sha256', getAppConfig().secret).update(payload).digest('base64url');
}

const keyOf = (username: string) => accountFor(username)?.account.sessionKey ?? '';

/** Tokens: scope.user.expiry.key.signature; the key is the account's sessionKey when issued. */
function issue(scope: 's' | 'mfa', username: string, ttl: number): string {
  const exp = Date.now() + ttl;
  const payload = `${scope}.${Buffer.from(username).toString('base64url')}.${exp}.${keyOf(username)}`;
  return `${payload}.${sign(payload)}`;
}
function verify(scope: 's' | 'mfa', token: string | undefined): string | null {
  if (!token) return null;
  const parts = token.split('.');
  // 4 parts: tokens from before session keys existed (accepted only while the account has no key yet)
  if ((parts.length !== 4 && parts.length !== 5) || parts[0] !== scope) return null;
  const sig = parts[parts.length - 1];
  const payload = parts.slice(0, -1).join('.');
  const expected = sign(payload);
  if (expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
  if (!(Number(parts[2]) >= Date.now())) return null;
  const username = Buffer.from(parts[1], 'base64url').toString();
  const key = parts.length === 5 ? parts[3] : '';
  if (key !== keyOf(username)) return null;
  return username;
}

/** End every session (and pending 2FA login) of an account. Call before issuing the caller a fresh cookie. */
export async function rotateSessionKey(username: string): Promise<void> {
  const a = accountFor(username);
  if (!a) return;
  a.account.sessionKey = crypto.randomBytes(12).toString('base64url');
  await saveAccount(username);
}

export const issueToken = (username: string) => issue('s', username, TTL_MS);
export const verifyToken = (token: string | undefined) => verify('s', token);
/** Short-lived token proving the password step passed; exchanged for a session after the TOTP step. */
export const issueMfaToken = (username: string) => issue('mfa', username, MFA_TTL_MS);
export const verifyMfaToken = (token: string | undefined) => verify('mfa', token);

/* ---------------------------- Accounts ---------------------------- */

/** The owner's or a user's account record; 404-style error when there is none. */
function account(username: string): Account {
  const a = accountFor(username);
  if (!a) throw new HttpError(401, 'Not authenticated');
  return a.account;
}

/** Save whichever store holds this account. */
async function saveAccount(username: string): Promise<void> {
  if (accountFor(username)?.owner) await saveAppConfig();
  else await users.save();
}

/* ---------------------------- Two-factor (TOTP) ---------------------------- */

export function totpEnabled(username: string): boolean {
  return !!accountFor(username)?.account.totp?.enabled;
}

/** Start enrolment: generate a pending secret and return QR + manual key. Not active until confirmed. */
export async function totpBeginSetup(username: string, currentCode = ''): Promise<{ secret: string; otpauthUrl: string; qrDataUrl: string; issuer: string; account: string }> {
  const acc = account(username);
  // replacing a working authenticator needs a code from it, so a stolen session can't swap in its own
  if (acc.totp?.enabled && !(await consumeSecondFactor(username, currentCode))) throw new HttpError(403, 'Enter a code from your current authenticator to set up a new one');
  const secret = generateSecret();
  acc.totp = { ...(acc.totp || { secret: '', enabled: false, recoveryHashes: [] }), pendingSecret: secret };
  await saveAccount(username);
  const url = otpauthUrl(ISSUER, acc.username, secret);
  const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 240, color: { dark: '#e6edf3', light: '#0f141b' } });
  return { secret, otpauthUrl: url, qrDataUrl, issuer: ISSUER, account: acc.username };
}

/** Confirm enrolment with a code from the app; returns one-time recovery codes. */
export async function totpConfirm(username: string, code: string): Promise<string[]> {
  const acc = account(username);
  const pending = acc.totp?.pendingSecret;
  if (!pending) throw new HttpError(409, 'Start the 2FA setup first');
  const counter = verifyTotp(pending, code);
  if (counter === null) throw new HttpError(400, 'That code is not valid. Check the time on your device and try again.');
  const codes = generateRecoveryCodes();
  acc.totp = { secret: pending, enabled: true, recoveryHashes: codes.map(hashRecovery), lastCounter: counter, enabledAt: new Date().toISOString() };
  acc.sessionKey = crypto.randomBytes(12).toString('base64url');
  await saveAccount(username);
  return codes;
}

export async function totpDisable(username: string, password: string, code: string): Promise<void> {
  const acc = account(username);
  if (!(await bcrypt.compare(password, acc.passwordHash))) throw new HttpError(403, 'Password is incorrect');
  if (acc.totp?.enabled && !(await consumeSecondFactor(username, code))) throw new HttpError(403, 'Invalid authentication code');
  delete acc.totp;
  acc.sessionKey = crypto.randomBytes(12).toString('base64url');
  await saveAccount(username);
}

/** Accepts a TOTP code (replay-protected) or an unused recovery code. */
export async function consumeSecondFactor(username: string, code: string): Promise<boolean> {
  const acc = accountFor(username)?.account;
  const t = acc?.totp;
  if (!acc || !t?.enabled) return false;
  const trimmed = (code || '').trim();
  if (/^\d{6}$/.test(trimmed.replace(/\s+/g, ''))) {
    const counter = verifyTotp(t.secret, trimmed);
    if (counter === null) return false;
    if (t.lastCounter !== undefined && counter <= t.lastCounter) return false; // replay within the window
    t.lastCounter = counter;
    await saveAccount(username);
    return true;
  }
  const h = hashRecovery(trimmed);
  const idx = t.recoveryHashes.indexOf(h);
  if (idx === -1) return false;
  t.recoveryHashes.splice(idx, 1);
  await saveAccount(username);
  return true;
}

export function totpStatus(username: string): { enabled: boolean; recoveryCodesLeft: number; enabledAt?: string } {
  const t = accountFor(username)?.account.totp;
  return { enabled: !!t?.enabled, recoveryCodesLeft: t?.enabled ? t.recoveryHashes.length : 0, enabledAt: t?.enabledAt };
}

export async function regenerateRecoveryCodes(username: string, code: string): Promise<string[]> {
  const acc = account(username);
  if (!acc.totp?.enabled) throw new HttpError(409, '2FA is not enabled');
  if (!(await consumeSecondFactor(username, code))) throw new HttpError(403, 'Invalid authentication code');
  const codes = generateRecoveryCodes();
  acc.totp.recoveryHashes = codes.map(hashRecovery);
  await saveAccount(username);
  return codes;
}

export function setupRequired(): boolean {
  return !getAppConfig().admin;
}

export async function setupAdmin(username: string, password: string): Promise<void> {
  if (!setupRequired()) throw new HttpError(409, 'Already set up');
  if (!username || username.length < 2) throw new HttpError(400, 'Username too short');
  if (!password || password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  getAppConfig().admin = { username, passwordHash: await bcrypt.hash(password, 10) };
  await saveAppConfig();
}

/** The canonical username when the password is right and the account may log in, else null. */
export async function checkLogin(username: string, password: string): Promise<string | null> {
  const a = accountFor(username) ?? (username ? accountFor(users.byName(username)?.username ?? '') : null);
  if (!a || (a.user && a.user.disabled)) {
    await burn(password);
    return null;
  }
  return (await bcrypt.compare(password, a.account.passwordHash)) ? a.account.username : null;
}

export async function changePassword(username: string, current: string, next: string): Promise<void> {
  const acc = account(username);
  if (!(await bcrypt.compare(current, acc.passwordHash))) throw new HttpError(403, 'Current password is incorrect');
  if (!next || next.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  acc.passwordHash = await bcrypt.hash(next, 10);
  acc.sessionKey = crypto.randomBytes(12).toString('base64url');
  await saveAccount(username);
}

export function cookieName(): string {
  return COOKIE;
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    // over HTTPS (directly or through a trusted proxy) the cookie is never sent in clear
    secure: reply.request.protocol === 'https',
    maxAge: TTL_MS / 1000,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE, { path: '/' });
}

/** The username in a valid session cookie (whether or not the account still exists). */
export function userFromRequest(req: FastifyRequest): string | null {
  const token = (req.cookies as Record<string, string | undefined>)?.[COOKIE];
  return verifyToken(token);
}

export function userFromCookieHeader(header: string | undefined): string | null {
  if (!header) return null;
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(header);
  return verifyToken(m ? decodeURIComponent(m[1]) : undefined);
}

/** The logged-in account behind a request: owner or an enabled user. */
export function principalFromRequest(req: FastifyRequest): Principal | null {
  return principalFor(userFromRequest(req));
}

export const requestPrincipal = (req: FastifyRequest): Principal | undefined => (req as any).principal;

/** A user (not the owner) may only use routes their role allows, on the servers they may see. */
function authorizeUser(p: Principal, scope: string | undefined, serverId?: string): void {
  if (p.owner) return;
  if (!scope) throw new HttpError(403, 'Only the owner can do this');
  if (scope === '*') return;
  if (!p.scopes.includes(scope)) throw new HttpError(403, `Your role does not allow this ("${scope}")`);
  if (p.servers) {
    if (GLOBAL_SCOPES.has(scope)) throw new HttpError(403, `Accounts limited to some servers cannot do this ("${scope}")`);
    if (serverId && !p.servers.includes(serverId)) throw new HttpError(403, 'You do not have access to that server');
  }
}

/**
 * Fastify preHandler: the session cookie, or an access token with the permission the route needs. A request with an
 * Authorization header is judged by its token alone. Users other than the owner are held to their role, like tokens.
 */
export async function requireAuth(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  const bearer = bearerFrom(req.headers.authorization);
  if (bearer !== null) {
    await tokenAuth(req, bearer);
    return;
  }
  const p = principalFromRequest(req);
  if (!p) throw new HttpError(401, 'Not authenticated');
  (req as any).user = p.username;
  (req as any).principal = p;
  authorizeUser(p, scopeFor(req.method, req.routeOptions.url, req.routeOptions.config?.scope), serverParam(req.routeOptions.url, req.params));
}

/** Fastify preHandler for one's own account security (password, 2FA): any logged-in account, never a token. */
export async function requireSession(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (req.headers.authorization !== undefined) throw new HttpError(403, 'Access tokens cannot manage accounts or tokens');
  const p = principalFromRequest(req);
  if (!p) throw new HttpError(401, 'Not authenticated');
  (req as any).user = p.username;
  (req as any).principal = p;
}

/** Fastify preHandler for users, access tokens, notifications and the audit log: the owner only, never a token. */
export async function requireOwner(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireSession(req, reply);
  if (!requestPrincipal(req)?.owner) throw new HttpError(403, 'Only the owner can do this');
}
