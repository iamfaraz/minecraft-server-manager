import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, ShieldCheck, ShieldOff, Trash2, Users as UsersIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import type { RoleId, RoleInfo, ScopeDef, UserAccount } from '../lib/types';
import { Card, ConfirmModal, EmptyState, Field, Modal, Spinner, Toggle } from '../components/ui';
import { useToast } from '../components/Toast';
import { useServers } from '../hooks/useServers';

type UsersResponse = { owner: string | null; users: UserAccount[]; roles: RoleInfo[]; scopes: ScopeDef[] };
type Draft = { id?: string; username: string; password: string; role: RoleId; scopes: string[]; servers: string[]; disabled: boolean };

const RISK_CLS: Record<ScopeDef['risk'], string> = { harmless: 'text-muted', sensitive: 'text-amber-300', changes: 'text-sky-300', destructive: 'text-rose-300' };

function UserEditor({ draft, data, onClose }: { draft: Draft; data: UsersResponse; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: servers = [] } = useServers();
  const [d, setD] = useState<Draft>(draft);
  const groups = useMemo(() => [...new Set(data.scopes.map((s) => s.group))], [data.scopes]);
  const role = data.roles.find((r) => r.id === d.role);
  const limited = d.servers.length > 0;
  const shown = d.role === 'custom' ? d.scopes : (role?.scopes ?? []);

  const save = useMutation({
    mutationFn: () => {
      const body = { role: d.role, scopes: d.role === 'custom' ? d.scopes : undefined, servers: d.servers.length ? d.servers : null, disabled: d.disabled, ...(d.password ? { password: d.password } : {}) };
      return d.id ? api.put<UserAccount>(`/api/users/${d.id}`, body) : api.post<UserAccount>('/api/users', { ...body, username: d.username, password: d.password });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      toast.success(d.id ? 'User updated' : 'User created');
      onClose();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={d.id ? `Edit ${d.username}` : 'Add a user'}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending || (!d.id && (!d.username || d.password.length < 8)) || (!!d.password && d.password.length < 8)} onClick={() => save.mutate()}>
            {save.isPending && <Spinner />} {d.id ? 'Save' : 'Create user'}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Username" hint={d.id ? 'Usernames cannot be changed.' : 'Letters, digits, dots, dashes or underscores.'}>
            <input className="input" value={d.username} disabled={!!d.id} onChange={(e) => setD({ ...d, username: e.target.value })} autoComplete="off" />
          </Field>
          <Field label={d.id ? 'New password' : 'Password'} hint={d.id ? 'Leave empty to keep the current one.' : 'At least 8 characters. They can change it later.'}>
            <input className="input" type="password" value={d.password} onChange={(e) => setD({ ...d, password: e.target.value })} autoComplete="new-password" />
          </Field>
        </div>

        <div>
          <span className="label">Role</span>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {data.roles.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setD({ ...d, role: r.id, scopes: r.id === 'custom' && !d.scopes.length ? (role?.scopes ?? []) : d.scopes })}
                className={`rounded-xl border p-3 text-left text-sm transition ${d.role === r.id ? 'border-accent/60 bg-accent/10' : 'border-line hover:border-white/20'}`}
              >
                <p className="font-medium">{r.label}</p>
                <p className="mt-0.5 text-xs text-muted">{r.description}</p>
              </button>
            ))}
          </div>
        </div>

        <div>
          <span className="label">Permissions</span>
          <div className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {groups.map((g) => (
              <div key={g}>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted">{g}</p>
                {data.scopes
                  .filter((s) => s.group === g)
                  .map((s) => {
                    const blocked = limited && s.global;
                    return (
                      <label key={s.id} className={`flex items-start gap-2 py-0.5 text-sm ${blocked ? 'opacity-40' : ''}`} title={blocked ? 'Not available to a user limited to some servers' : s.description}>
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={shown.includes(s.id) && !blocked}
                          disabled={d.role !== 'custom' || blocked}
                          onChange={() => setD({ ...d, scopes: toggle(d.scopes, s.id) })}
                        />
                        <span className={RISK_CLS[s.risk]}>{s.label}</span>
                      </label>
                    );
                  })}
              </div>
            ))}
          </div>
          {d.role !== 'custom' && <p className="mt-2 text-xs text-muted">Choose the Custom role to pick permissions one by one.</p>}
        </div>

        <div>
          <span className="label">Servers</span>
          <p className="mt-1 text-xs text-muted">Leave all unticked to give access to every server, including new ones. Ticking some limits the user to those, and removes permissions that apply to the whole manager.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {servers.map((s) => (
              <label key={s.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${d.servers.includes(s.id) ? 'border-accent/60 bg-accent/10' : 'border-line'}`}>
                <input type="checkbox" checked={d.servers.includes(s.id)} onChange={() => setD({ ...d, servers: toggle(d.servers, s.id) })} />
                {s.name}
              </label>
            ))}
          </div>
        </div>

        {d.id && <Toggle checked={d.disabled} onChange={(v) => setD({ ...d, disabled: v })} label="Disabled" description="Signs them out at once and blocks sign-in until turned back on." />}
      </div>
    </Modal>
  );
}

export function Users() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: servers = [] } = useServers();
  const { data } = useQuery({ queryKey: ['users'], queryFn: () => api.get<UsersResponse>('/api/users') });
  const [editing, setEditing] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<UserAccount | null>(null);
  const [resetting, setResetting] = useState<UserAccount | null>(null);

  const remove = useMutation({
    mutationFn: (u: UserAccount) => api.del(`/api/users/${u.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      setRemoving(null);
      toast.success('User removed');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const reset = useMutation({
    mutationFn: (u: UserAccount) => api.post(`/api/users/${u.id}/reset-2fa`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      setResetting(null);
      toast.success('Two-factor authentication turned off for this user');
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!data)
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );

  const serverName = (id: string) => servers.find((s) => s.id === id)?.name ?? id;
  const roleLabel = (id: RoleId) => data.roles.find((r) => r.id === id)?.label ?? id;
  const blank: Draft = { username: '', password: '', role: 'viewer', scopes: [], servers: [], disabled: false };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
          <p className="mt-1 text-sm text-muted">Give friends their own login with only the access they need. You ({data.owner}) are the owner and can always do everything.</p>
        </div>
        <button className="btn-primary" onClick={() => setEditing(blank)}>
          <Plus className="size-4" /> Add user
        </button>
      </div>

      <Card padded={false}>
        {data.users.length ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wider text-muted">
                <th className="px-5 py-3 font-medium">User</th>
                <th className="px-3 py-3 font-medium">Role</th>
                <th className="px-3 py-3 font-medium">Servers</th>
                <th className="px-3 py-3 font-medium">Last sign-in</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id} className="border-b border-line/60 last:border-0">
                  <td className="px-5 py-3">
                    <span className="flex items-center gap-2 font-medium">
                      {u.username}
                      {u.twoFactor && <ShieldCheck className="size-3.5 text-emerald-300" aria-label="Two-factor on" />}
                      {u.disabled && <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-rose-300">Disabled</span>}
                    </span>
                  </td>
                  <td className="px-3 py-3">{roleLabel(u.role)}</td>
                  <td className="px-3 py-3 text-muted">{u.servers?.length ? u.servers.map(serverName).join(', ') : 'All'}</td>
                  <td className="px-3 py-3 text-muted">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'}</td>
                  <td className="px-5 py-3">
                    <div className="flex justify-end gap-1">
                      {u.twoFactor && (
                        <button className="btn-ghost btn-sm" title="Turn off two-factor (lost device)" onClick={() => setResetting(u)}>
                          <ShieldOff className="size-4" />
                        </button>
                      )}
                      <button className="btn-ghost btn-sm" title="Edit" onClick={() => setEditing({ id: u.id, username: u.username, password: '', role: u.role, scopes: u.scopes ?? [], servers: u.servers ?? [], disabled: !!u.disabled })}>
                        <Pencil className="size-4" />
                      </button>
                      <button className="btn-ghost btn-sm text-rose-300" title="Remove" onClick={() => setRemoving(u)}>
                        <Trash2 className="size-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState icon={UsersIcon} title="No other users yet" description="Add a user so a friend can start the server or moderate players without your password." action={<button className="btn-primary" onClick={() => setEditing(blank)}><Plus className="size-4" /> Add user</button>} />
        )}
      </Card>

      <Card title="Roles">
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          {data.roles.map((r) => (
            <div key={r.id}>
              <dt className="font-medium">{r.label}</dt>
              <dd className="text-muted">{r.description}</dd>
            </div>
          ))}
        </dl>
      </Card>

      {editing && <UserEditor draft={editing} data={data} onClose={() => setEditing(null)} />}
      <ConfirmModal open={!!removing} onClose={() => setRemoving(null)} onConfirm={() => removing && remove.mutate(removing)} title={`Remove ${removing?.username}?`} body="They are signed out at once and can no longer sign in. The audit log keeps what they did." confirmLabel="Remove user" danger busy={remove.isPending} />
      <ConfirmModal open={!!resetting} onClose={() => setResetting(null)} onConfirm={() => resetting && reset.mutate(resetting)} title={`Turn off two-factor for ${resetting?.username}?`} body="Use this when they lost their authenticator. They can sign in with only their password and set it up again on their account page." confirmLabel="Turn off" busy={reset.isPending} />
    </div>
  );
}
