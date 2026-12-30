import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { AlertKindInfo, NotifyChannel } from '../lib/types';
import { Card, Spinner } from './ui';
import { useToast } from './Toast';

const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (b64url + '='.repeat((4 - (b64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${br} on ${os}`;
}

/** Turns on push notifications for this browser: a 'webpush' channel tied to its subscription. */
export function PushCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const data = qc.getQueryData<{ channels: NotifyChannel[]; kinds: AlertKindInfo[] }>(['notifications']);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ channels: NotifyChannel[]; kinds: AlertKindInfo[] }>('/api/notifications'), initialData: data });
  const [endpoint, setEndpoint] = useState<string | null>(null);

  useEffect(() => {
    if (!supported || !isSecureContext) return;
    navigator.serviceWorker.register('/sw.js').then((reg) => reg.pushManager.getSubscription()).then((s) => setEndpoint(s?.endpoint ?? null)).catch(() => undefined);
  }, []);

  const mine = q.data?.channels.find((c) => c.kind === 'webpush' && endpoint && c.url === endpoint);

  const on = useMutation({
    mutationFn: async () => {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in the browser settings, then try again.');
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const { publicKey } = await api.get<{ publicKey: string }>('/api/notifications/push-key');
      let sub = await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe(); // a subscription made with another key would be refused
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const events = (q.data?.kinds ?? []).filter((k) => k.default).map((k) => k.kind);
      await api.post('/api/notifications/channels', { kind: 'webpush', name: deviceName(), push: sub.toJSON(), events });
      return sub.endpoint;
    },
    onSuccess: (ep) => {
      setEndpoint(ep);
      qc.invalidateQueries({ queryKey: ['notifications'] });
      toast.success('Push notifications are on for this browser');
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const off = useMutation({
    mutationFn: async () => {
      if (mine) await api.del(`/api/notifications/channels/${mine.id}`);
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      await sub?.unsubscribe();
    },
    onSuccess: () => {
      setEndpoint(null);
      qc.invalidateQueries({ queryKey: ['notifications'] });
      toast.success('Push notifications are off for this browser');
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <Card title={<span className="flex items-center gap-2"><Smartphone className="size-4 text-emerald-300" /> Push notifications on this device</span>}>
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          Get alerts as phone or desktop notifications, even with Blockhost closed. On a phone, first add Blockhost to the home screen (iPhone: Share → Add to Home Screen; Android: menu → Install app), open it from there, then turn push on. Each device you turn on shows up as a channel above, where you can pick its events.
        </p>
        {!supported ? (
          <p className="text-amber-300">This browser can&apos;t receive push notifications.</p>
        ) : !isSecureContext ? (
          <p className="text-amber-300">Push needs Blockhost to be opened over HTTPS (or on localhost). Put it behind a reverse proxy with a certificate, or use a tunnel such as Tailscale or Cloudflare Tunnel.</p>
        ) : mine ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-emerald-300">On for this browser ({mine.name}).</span>
            <button className="btn-ghost btn-sm text-rose-300" disabled={off.isPending} onClick={() => off.mutate()}>{off.isPending && <Spinner />} Turn off</button>
          </div>
        ) : (
          <button className="btn-primary btn-sm" disabled={on.isPending || !q.data} onClick={() => on.mutate()}>{on.isPending && <Spinner />} Turn on for this browser</button>
        )}
      </div>
    </Card>
  );
}
