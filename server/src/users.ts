/**
 * Accounts besides the owner. The owner is the admin created at setup (config.json); only the owner manages users,
 * access tokens, notifications and the audit log. Every other account has a role, which is a set of the same
 * permissions access tokens use (api/scopes.ts), optionally limited to some servers, so every route already says what
 * it needs.
 *
 * Stored in <data>/users.json with bcrypt password hashes.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { cleanScopes, GLOBAL_SCOPES, SCOPES } from './api/scopes.js';
import { getAppConfig } from './store.js';
import { HttpError, readJson, writeJson } from './util.js';

export interface TotpState {
  secret: string;
  enabled: boolean;
  pendingSecret?: string;
  recoveryHashes: string[];
  lastCounter?: number;
  enabledAt?: string;
}

/** What the login and 2FA code needs from any account (the owner's record has the same shape). */
export interface Account {
  username: string;
  passwordHash: string;
  totp?: TotpState;
  /** Part of every session token; replacing it logs the account out everywhere (password or 2FA changes). */
  sessionKey?: string;
}

export type RoleId = 'admin' | 'moderator' | 'starter' | 'viewer' | 'custom';

export interface User extends Account {
  id: string;
  role: RoleId;
  /** Permissions for the custom role. */
  scopes?: string[];
  /** Only these servers; absent = all. */
  servers?: string[];
  disabled?: boolean;
  createdAt: string;
  lastLoginAt?: string;
}

export type UserView = Omit<User, 'passwordHash' | 'totp'> & { twoFactor: boolean; effectiveScopes: string[] };

const ALL = SCOPES.map((s) => s.id);

export const ROLES: { id: RoleId; label: string; description: string; scopes: string[] }[] = [
  { id: 'admin', label: 'Admin', description: 'Everything on the servers they can see, including files, versions and deleting. Cannot manage users, access tokens or notifications.', scopes: ALL },
  {
    id: 'moderator',
    label: 'Moderator',
    description: 'Run the servers day to day: start and stop, console, players and backups. No settings, files, versions or deleting.',
    scopes: ['servers:read', 'servers:power', 'console:read', 'console:write', 'players:read', 'players:manage', 'backups:read', 'backups:create', 'content:read', 'downloads:read', 'network:read'],
  },
  { id: 'starter', label: 'Starter', description: 'See servers and who is online, and start or stop them. Good for friends who just want to play.', scopes: ['servers:read', 'servers:power', 'players:read'] },
  { id: 'viewer', label: 'Viewer', description: 'See servers, players, performance and the console. Cannot change anything.', scopes: ['servers:read', 'players:read', 'console:read', 'content:read', 'backups:read', 'downloads:read'] },
  { id: 'custom', label: 'Custom', description: 'Pick the permissions yourself.', scopes: [] },
];

export interface UserInput {
  username?: string;
  password?: string;
  role?: RoleId;
  scopes?: string[];
  servers?: string[] | null;
  disabled?: boolean;
}

/** Who is making a request: the owner, or a user with their permissions. */
export interface Principal {
  username: string;
  owner: boolean;
  role: RoleId | 'owner';
  scopes: string[];
  servers?: string[];
}

export function effectiveScopes(u: Pick<User, 'role' | 'scopes' | 'servers'>): string[] {
  const base = u.role === 'custom' ? (u.scopes ?? []) : (ROLES.find((r) => r.id === u.role)?.scopes ?? []);
  // A user limited to some servers cannot hold permissions that apply to the whole manager.
  return u.servers ? base.filter((s) => !GLOBAL_SCOPES.has(s)) : base;
}

const view = (u: User): UserView => {
  const { passwordHash: _p, sessionKey: _k, totp, ...rest } = u;
  return { ...rest, twoFactor: !!totp?.enabled, effectiveScopes: effectiveScopes(u) };
};

export class UserStore {
  private users: User[] = [];
  private loaded = false;

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    if (this.loaded) return;
    this.users = (await readJson<{ users: User[] }>(this.file, { users: [] })).users ?? [];
    this.loaded = true;
  }

  async save(): Promise<void> {
    await writeJson(this.file, { users: this.users });
  }

  list(): UserView[] {
    return this.users.map(view);
  }

  byName(username: string): User | undefined {
    const k = username.toLowerCase();
    return this.users.find((u) => u.username.toLowerCase() === k);
  }

  private byId(id: string): User {
    const u = this.users.find((x) => x.id === id);
    if (!u) throw new HttpError(404, 'No such user');
    return u;
  }

  async create(input: UserInput, ownerName: string | undefined, serverIds: string[]): Promise<UserView> {
    const username = (input.username ?? '').trim();
    if (!/^[A-Za-z0-9_.-]{2,32}$/.test(username)) throw new HttpError(400, 'Usernames are 2-32 letters, digits, dots, dashes or underscores');
    if (this.byName(username) || (ownerName && ownerName.toLowerCase() === username.toLowerCase())) throw new HttpError(409, 'That username is taken');
    checkPassword(input.password);
    const u: User = { id: crypto.randomBytes(6).toString('hex'), username, passwordHash: await bcrypt.hash(input.password!, 10), sessionKey: crypto.randomBytes(12).toString('base64url'), role: 'viewer', createdAt: new Date().toISOString() };
    this.apply(u, input, serverIds);
    this.users.push(u);
    await this.save();
    return view(u);
  }

  async update(id: string, input: UserInput, serverIds: string[]): Promise<UserView> {
    const u = this.byId(id);
    this.apply(u, input, serverIds);
    if (input.password !== undefined) {
      checkPassword(input.password);
      u.passwordHash = await bcrypt.hash(input.password, 10);
      u.sessionKey = crypto.randomBytes(12).toString('base64url'); // the old password's sessions end
    }
    await this.save();
    return view(u);
  }

  async remove(id: string): Promise<void> {
    this.byId(id);
    this.users = this.users.filter((u) => u.id !== id);
    await this.save();
  }

  /** Turn off a user's 2FA (when they lost their device); the owner does this. */
  async resetTwoFactor(id: string): Promise<UserView> {
    const u = this.byId(id);
    delete u.totp;
    await this.save();
    return view(u);
  }

  async touchLogin(username: string): Promise<void> {
    const u = this.byName(username);
    if (!u) return;
    u.lastLoginAt = new Date().toISOString();
    await this.save().catch(() => {});
  }

  private apply(u: User, input: UserInput, serverIds: string[]): void {
    if (input.role !== undefined) {
      if (!ROLES.some((r) => r.id === input.role)) throw new HttpError(400, 'Unknown role');
      u.role = input.role;
    }
    if (input.scopes !== undefined) u.scopes = cleanScopes(input.scopes, false);
    if (u.role !== 'custom') delete u.scopes;
    if (input.servers !== undefined) {
      if (input.servers === null || !input.servers.length) delete u.servers;
      else {
        const unknown = input.servers.filter((s) => !serverIds.includes(s));
        if (unknown.length) throw new HttpError(400, `Unknown servers: ${unknown.join(', ')}`);
        u.servers = [...new Set(input.servers)];
      }
    }
    if (input.disabled !== undefined) u.disabled = !!input.disabled;
  }
}

function checkPassword(p: string | undefined): void {
  if (!p || p.length < 8) throw new HttpError(400, 'Passwords must be at least 8 characters');
}

export const users = new UserStore(path.join(config.dataDir, 'users.json'));

/** The account record for a username: the owner's or a user's (enabled or not). */
export function accountFor(username: string): { account: Account; owner: boolean; user?: User } | null {
  const admin = getAppConfig().admin;
  if (admin && admin.username === username) return { account: admin, owner: true };
  const u = users.byName(username);
  return u ? { account: u, owner: false, user: u } : null;
}

/** Who a logged-in username is, with what they may do; null for unknown or disabled accounts. */
export function principalFor(username: string | null): Principal | null {
  if (!username) return null;
  const a = accountFor(username);
  if (!a) return null;
  if (a.owner) return { username, owner: true, role: 'owner', scopes: ALL };
  if (a.user!.disabled) return null;
  return { username: a.user!.username, owner: false, role: a.user!.role, scopes: effectiveScopes(a.user!), servers: a.user!.servers };
}
