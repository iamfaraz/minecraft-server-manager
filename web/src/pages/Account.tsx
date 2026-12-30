import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, LogOut, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../lib/api';
import { copy } from '../lib/format';
import { useMe } from '../lib/me';
import { Card, Field, Modal, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { AppearanceCard } from '../components/ThemePicker';

/** The signed-in person's own password and two-factor settings: every account has this page. */
export function Account() {
  const me = useMe();
  const toast = useToast();
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [busy, setBusy] = useState(false);

  const changePw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw.next !== pw.confirm) return toast.error('Passwords do not match');
    setBusy(true);
    try {
      await api.post('/api/auth/password', { current: pw.current, next: pw.next });
      toast.success('Password updated');
      setPw({ current: '', next: '', confirm: '' });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const qc = useQueryClient();
  const tfa = useQuery({ queryKey: ['2fa'], queryFn: () => api.get<{ enabled: boolean; recoveryCodesLeft: number; enabledAt?: string }>('/api/auth/2fa') });
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string; qrDataUrl: string; account: string } | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [disable, setDisable] = useState<{ password: string; code: string } | null>(null);
  const [regenCode, setRegenCode] = useState<string | null>(null);
  const [tfaBusy, setTfaBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setTfaBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setTfaBusy(false);
    }
  };
  const beginSetup = () => run(async () => { setSetup(await api.post('/api/auth/2fa/setup')); setConfirmCode(''); });
  const confirmSetup = () =>
    run(async () => {
      const r = await api.post<{ recoveryCodes: string[] }>('/api/auth/2fa/confirm', { code: confirmCode });
      setSetup(null);
      setRecovery(r.recoveryCodes);
      qc.invalidateQueries({ queryKey: ['2fa'] });
      toast.success('Two-factor authentication enabled');
    });
  const doDisable = () =>
    run(async () => {
      await api.post('/api/auth/2fa/disable', disable);
      setDisable(null);
      qc.invalidateQueries({ queryKey: ['2fa'] });
      toast.success('Two-factor authentication disabled');
    });
  const doRegen = () =>
    run(async () => {
      const r = await api.post<{ recoveryCodes: string[] }>('/api/auth/2fa/recovery-codes', { code: regenCode });
      setRegenCode(null);
      setRecovery(r.recoveryCodes);
      qc.invalidateQueries({ queryKey: ['2fa'] });
    });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Your account</h1>
        <p className="mt-1 text-sm text-muted">Signed in as {me.user} · {me.owner ? 'owner' : `${me.role} role`}</p>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card title={<span className="flex items-center gap-2"><KeyRound className="size-4 text-accent" /> Change password</span>}>
          <form onSubmit={changePw} className="space-y-3">
            <Field label="Current password">
              <input className="input" type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="New password">
                <input className="input" type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" />
              </Field>
              <Field label="Confirm">
                <input className="input" type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} autoComplete="new-password" />
              </Field>
            </div>
            <button className="btn-primary" disabled={busy || !pw.current || !pw.next}>
              {busy && <Spinner />} Update password
            </button>
          </form>
        </Card>
        <Card title={<span className="flex items-center gap-2"><ShieldCheck className="size-4 text-sky-300" /> Two-factor authentication</span>}>
          {tfa.data?.enabled ? (
            <div className="space-y-3 text-sm">
              <p className="flex items-center gap-2 text-emerald-300">
                <ShieldCheck className="size-4" /> Enabled{tfa.data.enabledAt ? ` since ${new Date(tfa.data.enabledAt).toLocaleDateString()}` : ''}
              </p>
              <p className="text-muted">Logging in requires a code from your authenticator app. {tfa.data.recoveryCodesLeft} recovery code{tfa.data.recoveryCodesLeft === 1 ? '' : 's'} left.</p>
              <div className="flex flex-wrap gap-2">
                <button className="btn-secondary btn-sm" onClick={() => setRegenCode('')}>New recovery codes</button>
                <button className="btn-danger btn-sm" onClick={() => setDisable({ password: '', code: '' })}>Disable 2FA</button>
              </div>
            </div>
          ) : setup ? (
            <div className="space-y-4 text-sm">
              <p className="text-muted">Scan this QR code with Google Authenticator, Authy, 1Password, Bitwarden or any TOTP app, or enter the setup key manually.</p>
              <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                <img src={setup.qrDataUrl} alt="2FA QR code" className="size-44 rounded-xl border border-line" />
                <div className="min-w-0 flex-1 space-y-2">
                  <span className="label">Setup key</span>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 break-all rounded-lg border border-line bg-black/30 px-3 py-2 font-mono text-xs tracking-wider">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
                    <button className="btn-ghost btn-sm" onClick={() => copy(setup.secret).then(() => toast.success('Setup key copied'))}><Copy className="size-3.5" /></button>
                  </div>
                  <p className="text-xs text-muted">Type: time-based (TOTP) · SHA1 · 6 digits · 30 s · account {setup.account}</p>
                </div>
              </div>
              <Field label="Enter the 6-digit code shown in the app to confirm">
                <div className="flex gap-2">
                  <input className="input font-mono tracking-[0.3em]" inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={confirmCode} onChange={(e) => setConfirmCode(e.target.value)} />
                  <button className="btn-primary" disabled={tfaBusy || confirmCode.replace(/\s/g, '').length !== 6} onClick={confirmSetup}>{tfaBusy ? <Spinner /> : 'Enable'}</button>
                </div>
              </Field>
              <button className="btn-ghost btn-sm" onClick={() => setSetup(null)}>Cancel</button>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <p className="text-muted">Add a second step to sign-in with a time-based one-time code (TOTP) from an authenticator app. You will also get recovery codes in case you lose the device.</p>
              <button className="btn-primary" onClick={beginSetup} disabled={tfaBusy}>{tfaBusy ? <Spinner /> : <ShieldCheck className="size-4" />} Set up two-factor authentication</button>
            </div>
          )}
        </Card>
        <Card title={<span className="flex items-center gap-2"><LogOut className="size-4 text-accent" /> Sessions</span>}>
          <p className="text-sm text-muted">Signed in on a device you no longer use, or think someone else has your session? End every session of this account on every device, including this one. Changing your password or two-factor settings already does this for your other devices.</p>
          <button
            className="btn-secondary mt-4"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await api.post('/api/auth/logout-all');
                window.location.reload();
              } catch (err) {
                toast.error((err as Error).message);
                setBusy(false);
              }
            }}
          >
            <LogOut className="size-4" /> Log out everywhere
          </button>
        </Card>
      </div>
      <AppearanceCard />
      <Modal open={!!recovery} onClose={() => setRecovery(null)} title="Recovery codes" footer={<button className="btn-primary" onClick={() => setRecovery(null)}>I have saved them</button>}>
        <div className="space-y-3 text-sm">
          <p className="text-muted">Each code works once if you lose access to your authenticator. Store them somewhere safe; they are not shown again.</p>
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-line bg-black/30 p-3 font-mono text-sm">
            {recovery?.map((c) => <span key={c}>{c}</span>)}
          </div>
          <button className="btn-secondary btn-sm" onClick={() => copy((recovery || []).join('\n')).then(() => toast.success('Recovery codes copied'))}><Copy className="size-3.5" /> Copy all</button>
        </div>
      </Modal>
      <Modal open={!!disable} onClose={() => setDisable(null)} title="Disable two-factor authentication" footer={<><button className="btn-secondary" onClick={() => setDisable(null)}>Cancel</button><button className="btn-danger" disabled={tfaBusy || !disable?.password || !disable?.code} onClick={doDisable}>{tfaBusy ? <Spinner /> : 'Disable'}</button></>}>
        <div className="space-y-3">
          <Field label="Password"><input className="input" type="password" value={disable?.password || ''} onChange={(e) => setDisable({ ...disable!, password: e.target.value })} autoComplete="current-password" /></Field>
          <Field label="Authentication or recovery code"><input className="input font-mono" value={disable?.code || ''} onChange={(e) => setDisable({ ...disable!, code: e.target.value })} autoComplete="one-time-code" /></Field>
        </div>
      </Modal>
      <Modal open={regenCode !== null} onClose={() => setRegenCode(null)} title="Generate new recovery codes" footer={<><button className="btn-secondary" onClick={() => setRegenCode(null)}>Cancel</button><button className="btn-primary" disabled={tfaBusy || !regenCode} onClick={doRegen}>{tfaBusy ? <Spinner /> : 'Generate'}</button></>}>
        <Field label="Confirm with an authentication code" hint="Existing recovery codes stop working."><input className="input font-mono" value={regenCode || ''} onChange={(e) => setRegenCode(e.target.value)} autoComplete="one-time-code" /></Field>
      </Modal>
    </div>
  );
}
