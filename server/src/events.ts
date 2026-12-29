import { EventEmitter } from 'node:events';

export type BusEvent =
  | { type: 'server.state'; id: string; state: string; detail?: string }
  | { type: 'server.log'; id: string; line: string }
  | { type: 'server.progress'; id: string; pct: number | null; message: string; done?: boolean; error?: string }
  | { type: 'server.stats'; id: string; sample: unknown }
  | { type: 'server.players'; id: string; players: unknown }
  | { type: 'server.changed'; id?: string }
  | { type: 'playit'; status: unknown }
  | { type: 'backup.changed'; id: string }
  | { type: 'broadcast'; id: string; status: unknown }
  | { type: 'addon.progress'; id: string; key: string; pct: number | null; message: string; done?: boolean; error?: string; newFileName?: string }
  | { type: 'download.changed'; job?: import('./downloads.js').DownloadJob; task?: import('./downloads.js').DownloadTask }
  | { type: 'toast'; level: 'info' | 'success' | 'error'; message: string }
  | { type: 'alert'; alert: Alert };

/** Something worth telling the admin about outside the web UI (Discord, webhooks, push). See notify.ts. */
export type AlertKind =
  | 'server.started'
  | 'server.stopped'
  | 'server.crashed'
  | 'server.oom'
  | 'player.joined'
  | 'player.left'
  | 'backup.completed'
  | 'backup.failed'
  | 'lag.detected'
  | 'lag.recovered'
  | 'update.available'
  | 'schedule.ran'
  | 'schedule.failed'
  | 'test';

export interface Alert {
  id: string;
  kind: AlertKind;
  level: 'info' | 'warning' | 'error';
  title: string;
  message: string;
  serverId?: string;
  serverName?: string;
  /** Extra facts shown as a list (Discord embed fields, webhook payload). */
  fields?: Record<string, string>;
  at: string;
}

let alertSeq = 0;
/** Publish an alert; notify.ts delivers it to every channel that wants it. */
export function raiseAlert(a: Omit<Alert, 'id' | 'at'>): Alert {
  const alert: Alert = { ...a, id: `${Date.now().toString(36)}-${(alertSeq++).toString(36)}`, at: new Date().toISOString() };
  bus.publish({ type: 'alert', alert });
  return alert;
}

class Bus extends EventEmitter {
  publish(ev: BusEvent) {
    this.emit('event', ev);
  }
}
export const bus = new Bus();

/**
 * Lines the Blockhost Bridge script prints on a Bedrock server: ('line', serverId, tag, id, part, parts, text).
 * They are protocol, not log output, so the instance routes them here instead of into the console.
 */
export const bridgeBus = new EventEmitter();
bus.setMaxListeners(100);
