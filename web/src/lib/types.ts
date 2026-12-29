export type Edition = 'java' | 'bedrock';
export type JavaType = 'VANILLA' | 'PAPER' | 'PURPUR' | 'FABRIC' | 'QUILT' | 'FORGE' | 'NEOFORGE';
export type ServerType = JavaType | 'BEDROCK';
export type ServerState = 'stopped' | 'installing' | 'starting' | 'running' | 'stopping' | 'crashed' | 'error';
export type JvmPreset = 'aikar' | 'zgc' | 'none';
export type BackupSchedule = 'off' | 'hourly' | '6h' | 'daily';
export type BackupScope = 'world' | 'full';

export const JAVA_TYPES: JavaType[] = ['VANILLA', 'PAPER', 'PURPUR', 'FABRIC', 'QUILT', 'FORGE', 'NEOFORGE'];
export const MOD_TYPES: ServerType[] = ['FABRIC', 'QUILT', 'FORGE', 'NEOFORGE'];
export const GEYSER_TYPES: ServerType[] = ['PAPER', 'PURPUR', 'FABRIC', 'QUILT', 'NEOFORGE'];
export const TYPE_LABEL: Record<ServerType, string> = {
  VANILLA: 'Vanilla',
  PAPER: 'Paper',
  PURPUR: 'Purpur',
  FABRIC: 'Fabric',
  QUILT: 'Quilt',
  FORGE: 'Forge',
  NEOFORGE: 'NeoForge',
  BEDROCK: 'Bedrock',
};
export const TYPE_BLURB: Record<ServerType, string> = {
  VANILLA: 'Official Mojang server. No plugins or mods.',
  PAPER: 'High-performance fork with plugin support. Best default.',
  PURPUR: 'Paper fork with extra gameplay toggles.',
  FABRIC: 'Lightweight mod loader for modern versions.',
  QUILT: 'Fabric-compatible mod loader; runs most Fabric mods.',
  FORGE: 'Classic mod loader with the largest mod library.',
  NEOFORGE: 'Modern Forge successor for 1.20.2+.',
  BEDROCK: 'Official Bedrock Dedicated Server for phones, consoles and Windows 10/11.',
};

export interface JavaSettings {
  major: number | 'auto';
  xmxMb: number;
  xmsMb: number;
  preset: JvmPreset;
  extraArgs: string;
}

export interface StatsSample {
  t: number;
  cpu: number;
  memMb: number;
  players: number;
  latencyMs: number | null;
}

export interface OnlinePlayer {
  name: string;
  id?: string;
  ip?: string;
  joinedAt: string;
}

export interface PingResult {
  ok: boolean;
  motd?: string;
  version?: string;
  online?: number;
  max?: number;
  latencyMs?: number;
  players?: string[];
  levelName?: string;
}

export interface ServerSummary {
  id: string;
  name: string;
  edition: Edition;
  type: ServerType;
  version: string;
  build?: { loaderVersion?: string; installedAt?: string; launch?: { kind: string } };
  port: number;
  portV6?: number;
  transport?: 'raknet' | 'nethernet';
  advertiseIp?: string;
  broadcast?: { enabled: boolean };
  levelName: string;
  java?: JavaSettings;
  /** Stopped by auto-stop; a Java server then starts when someone joins. */
  sleeping?: boolean;
  autoStart: boolean;
  restartOnCrash: boolean;
  geyser: boolean;
  geyserPort?: number;
  modpack?: ModpackRecord;
  /** Gave up its ports while stopped; it gets ports again at the next start. */
  portsReleased?: boolean;
  backup: { schedule: BackupSchedule; keep: number; scope: BackupScope; keepDaily?: number; keepWeekly?: number };
  installed: boolean;
  createdAt: string;
  updatedAt: string;
  state: ServerState;
  pid: number | null;
  startedAt: string | null;
  players: OnlinePlayer[];
  ping: PingResult | null;
  geyserPing: PingResult | null;
  lastExit: { code: number | null; signal: string | null; at: string; oom: boolean } | null;
  error?: string | null;
  diskBytes: number;
  lastStats: StatsSample | null;
  install: { pct: number | null; message: string } | null;
  address: { remote: string[] };
}

export interface SystemInfo {
  version: string;
  arch: string;
  platform: string;
  inDocker: boolean;
  dataDir: string;
  ports: { java: [number, number]; bedrock: [number, number] };
  network?: { advertiseIp: string | null; hostNetwork: boolean };
  cpu: { cores: number; load1: number };
  memory: { totalMb: number; freeMb: number; limitMb: number | null; allocatedXmxMb: number };
  javaRuntimes: { major: number; path: string; source: string; version?: string }[];
  bedrock: { supported: boolean; emulated: boolean; reason?: string };
  uptimeSec: number;
  timezone?: string;
  now?: string;
}

export interface BackupMeta {
  id: string;
  label: string;
  scope: BackupScope;
  createdAt: string;
  bytes: number;
  edition: Edition;
  type: ServerType;
  version: string;
  levelName: string;
  auto: boolean;
  hot: boolean;
  consistent: boolean;
  note?: string;
  offsite?: { uploadedAt?: string; error?: string; remote?: string };
}

export interface ArchiveEntry { path: string; size: number; dir: boolean }
export interface RemoteBackup { id: string; bytes: number; modTime: string; local: boolean }
export interface OffsiteSettings { enabled: boolean; remote: string; uploadAuto: boolean; uploadManual: boolean; keepRemote: number }
export interface OffsiteStatus { settings: OffsiteSettings; available: boolean; version: string | null; configured: boolean; remotes: string[]; uploading: number }

export interface PlayitTunnel {
  id: string;
  name: string;
  tunnelType: string | null;
  portType: string;
  localPort: number | null;
  localIp: string | null;
  address: string | null;
  active: boolean;
  disabledReason?: string | null;
}
export interface ServerPort {
  kind: 'game' | 'geyser';
  port: number;
  protocol: 'tcp' | 'udp';
  inUse: boolean;
  tunnel: PlayitTunnel | null;
}
export interface ServerTunnels {
  agent: { state: PlayitStatus['state']; enabled: boolean; claimUrl: string | null; error: string | null };
  tunnelsError: string | null;
  ports: ServerPort[];
}
export interface PlayitStatus {
  state: 'disabled' | 'installing' | 'starting' | 'claiming' | 'running' | 'stopped' | 'error';
  enabled: boolean;
  claimed: boolean;
  claimUrl: string | null;
  binary: string | null;
  error: string | null;
  tunnels: PlayitTunnel[];
  tunnelsError: string | null;
  log: string[];
  startedAt: string | null;
}

export type WsEvent =
  | { type: 'hello'; servers: ServerSummary[]; playit: PlayitStatus }
  | { type: 'server.state'; id: string; state: ServerState; detail?: string }
  | { type: 'server.log'; id: string; line: string }
  | { type: 'server.backlog'; id: string; lines: string[] }
  | { type: 'server.progress'; id: string; pct: number | null; message: string; done?: boolean; error?: string }
  | { type: 'server.stats'; id: string; sample: StatsSample }
  | { type: 'server.players'; id: string; players: OnlinePlayer[] }
  | { type: 'server.changed'; id?: string }
  | { type: 'playit'; status: PlayitStatus }
  | { type: 'backup.changed'; id: string }
  | { type: 'broadcast'; id: string; status: any }
  | { type: 'addon.progress'; id: string; key: string; pct: number | null; message: string; done?: boolean; error?: string; newFileName?: string }
  | { type: 'download.changed'; job?: DownloadJob; task?: DownloadTask }
  | { type: 'alert'; alert: Alert }
  | { type: 'pong' };

/* ---- notifications ---- */
export interface Alert {
  id: string;
  kind: string;
  level: 'info' | 'warning' | 'error';
  title: string;
  message: string;
  serverId?: string;
  serverName?: string;
  fields?: Record<string, string>;
  at: string;
}
export type ChannelKind = 'discord' | 'webhook' | 'ntfy' | 'webpush';
export interface NotifyChannel {
  id: string;
  name: string;
  kind: ChannelKind;
  url: string;
  enabled: boolean;
  events: string[];
  servers?: string[];
  createdAt: string;
  lastError?: { at: string; message: string };
  lastSentAt?: string;
}
export interface AlertKindInfo {
  kind: string;
  group: string;
  label: string;
  description: string;
  default: boolean;
}

/* ---- downloads ---- */
export type DownloadState = 'queued' | 'active' | 'verifying' | 'done' | 'failed' | 'cancelled';
export interface DownloadJob {
  id: string;
  url: string;
  label: string;
  kind: string;
  serverId?: string;
  taskId?: string;
  bytesDone: number;
  bytesTotal: number | null;
  speedBps: number;
  state: DownloadState;
  error?: string;
  attempt: number;
  indeterminate?: boolean;
  startedAt: string;
  /** When bytes first moved (startedAt is when it was queued). */
  activeAt?: string;
  finishedAt?: string;
}
export interface DownloadTask {
  id: string;
  label: string;
  serverId?: string;
  kind: string;
  state: 'active' | 'done' | 'failed' | 'cancelled';
  error?: string;
  startedAt: string;
  finishedAt?: string;
  canRetry: boolean;
  jobIds: string[];
  /** Kept by the server as jobs come and go, so they stay right after old jobs leave the history. */
  files?: { total: number; done: number; failed: number };
  bytesFinished?: number;
}

/* ---- ports ---- */
export type PortSlot = 'port' | 'geyserPort';

export interface PortUse {
  serverId: string;
  name: string;
  edition: Edition;
  state: ServerState;
  slot: PortSlot;
  /** The number the setting itself holds, as opposed to the second of a pair. */
  primary: boolean;
  role: string;
  protos: ('tcp' | 'udp')[];
  /** Bound by a running server right now. */
  inUse: boolean;
  /** Its server gave the port up. */
  released: boolean;
}

export interface PortMap {
  hostNetwork: boolean;
  ranges: { java: [number, number]; bedrock: [number, number] };
  ports: { port: number; uses: PortUse[] }[];
}

export interface PortConflict {
  port: number;
  proto: 'tcp' | 'udp';
  role: string;
  slot: PortSlot;
  /** The Blockhost server using the port, or null when a program outside Blockhost is. */
  holder: { id: string; name: string; state: ServerState } | null;
}

/** The body of a 409 from start/restart when a needed port is taken. */
export interface PortConflictError {
  code: 'PORT_CONFLICT';
  error: string;
  server: { id: string; name: string };
  conflicts: PortConflict[];
  /** A free port per affected setting; a setting is missing when its range is full. */
  suggestion: Partial<Record<PortSlot, number>>;
}

export type StartResolve = { mode: 'stop-others' } | { mode: 'auto' } | { mode: 'custom'; port?: number; geyserPort?: number };

/* ---- inventories ---- */
export interface InvItem {
  id: string;
  count: number;
  maxCount?: number;
  damage?: number;
  maxDamage?: number;
  name?: string;
  enchants?: { id: string; level: number }[];
  /** Carries data beyond what is listed (lore, contents...). */
  extra?: boolean;
}
export type WornSlot = 'head' | 'chest' | 'legs' | 'feet' | 'offhand';
/** 0-8 is the hotbar, 9-35 the rest of the inventory; names are the worn slots. */
export type SlotRef = number | WornSlot;

export interface PlayerInventory {
  player: string;
  online: boolean;
  /** live: from the running server. file: the saved player file (Java, offline). snapshot: as last seen (Bedrock, offline). */
  source: 'live' | 'file' | 'snapshot';
  at: string;
  slots: (InvItem | null)[];
  equipment: Record<WornSlot, InvItem | null>;
  xp: { level: number; progress: number };
  /** Changes waiting for the player to join. */
  pending?: number;
  note?: string;
}

export interface InventoryStatus {
  edition: Edition;
  /** Bedrock only: the helper script inside the server. */
  bridge: { installed: boolean; ready: boolean; outdated: boolean; running: boolean } | null;
}

export interface CatalogueItem {
  id: string;
  name: string;
  icon: boolean;
}

/* ---- updates and storage ---- */
export interface UpdateCheck {
  checkedAt: string;
  current: { type: string; version: string; build?: string; installedAt?: string };
  build: { available: boolean; unknown?: boolean; label: string } | null;
  version: { available: boolean; latest: string | null; label: string };
  modpack?: PackUpdateInfo | null;
}

/* ---- modpacks ---- */
export type SkipReason = 'pack-env' | 'modrinth-server-unsupported' | 'mod-metadata-client' | 'admin';
export interface PackLink { projectId: string; slug: string; title: string; icon?: string; versionId: string; versionNumber: string; confidence: 'exact' | 'name-version' }
export interface StagedPack {
  id: string;
  fileName: string;
  createdAt: string;
  index: { name: string; versionId: string; summary?: string };
  loader: { type: 'VANILLA' | 'FABRIC' | 'QUILT' | 'FORGE' | 'NEOFORGE'; mc: string; loaderVersion?: string };
  link: PackLink | null;
  files: { path: string; size: number; skip: boolean; reason?: SkipReason; projectId?: string }[];
  overrideCount: number;
  sidesChecked?: boolean;
  downloadBytes: number;
}
export interface PackHit { projectId: string; slug: string; title: string; icon?: string; downloads: number; mcVersions: string[]; loaders: string[] }
export interface PackVersion { id: string; name: string; versionNumber: string; type: string; mc: string[]; loaders: string[]; date: string; fileSize: number }
export interface PackUpdateInfo { available: boolean; latest?: { versionId: string; versionNumber: string; mc: string; loaders: string[] }; changesMcVersion: boolean }
export interface PackUpdateResult { added: number; updated: number; removed: number; configsUpdated: number; configsKept: string[]; adminKept: string[]; mcChanged: boolean; from: string; to: string; startError?: string }
export interface ModpackRecord {
  source: 'modrinth' | 'upload';
  projectId?: string;
  slug?: string;
  title: string;
  icon?: string;
  versionId?: string;
  versionNumber: string;
  files: { path: string; sha1: string; projectId?: string; adminOwned?: boolean }[];
  overrides: { path: string }[];
  updates: { mode: 'notify' | 'ignore'; skippedVersionId?: string };
}

export interface StorageOverview {
  disk: { free: number; total: number } | null;
  dataDir: string;
  total: number;
  servers: { id: string; name: string; edition: Edition; state: ServerState; files: number; backups: number; other: number; backupCount: number }[];
  cache: { bytes: number; files: { name: string; bytes: number; modifiedAt: string }[] };
  icons: number;
  runtimes: { name: string; key: string; bytes: number; inUse: boolean }[];
  imports: { id: string; name: string; edition: Edition; bytes: number; createdAt: string }[];
  playit: number;
}

/* ---- API access ---- */
export type ApiRisk = 'harmless' | 'sensitive' | 'changes' | 'destructive';
export interface ApiScope {
  id: string;
  group: string;
  label: string;
  description: string;
  risk: ApiRisk;
  global?: boolean;
  examples: string[];
}
export interface ApiPreset {
  id: string;
  label: string;
  description: string;
  scopes: string[];
}
export interface ApiTokenView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  servers?: string[];
  expiresAt?: string;
  createdAt: string;
  lastUsedAt?: string;
  lastUsedIp?: string;
  expired: boolean;
}
export interface ApiActivity {
  at: string;
  method: string;
  path: string;
  status: number;
  ip?: string;
}
export interface ApiEndpoint {
  method: 'GET' | 'POST';
  path: string;
  scope?: string;
  summary: string;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  websocket?: boolean;
}

export type RoleId = 'admin' | 'moderator' | 'starter' | 'viewer' | 'custom';
export interface RoleInfo { id: RoleId; label: string; description: string; scopes: string[] }
export interface ScopeDef { id: string; group: string; label: string; description: string; risk: 'harmless' | 'sensitive' | 'changes' | 'destructive'; global?: boolean }
export interface UserAccount {
  id: string;
  username: string;
  role: RoleId;
  scopes?: string[];
  servers?: string[];
  disabled?: boolean;
  createdAt: string;
  lastLoginAt?: string;
  twoFactor: boolean;
  effectiveScopes: string[];
}
export interface AuditEntry {
  at: string;
  actor: string;
  via: 'session' | 'token' | 'mcp' | 'system';
  action: string;
  method?: string;
  route?: string;
  path?: string;
  status?: number;
  serverId?: string;
  serverName?: string;
  ip?: string;
  detail?: string;
}

export type TaskAction = 'restart' | 'stop' | 'start' | 'backup' | 'command' | 'announce';
export type TaskWhen = { kind: 'daily'; time: string; days?: number[] } | { kind: 'interval'; minutes: number };
export interface ScheduledTask {
  id?: string;
  name: string;
  enabled: boolean;
  action: TaskAction;
  when: TaskWhen;
  command?: string;
  message?: string;
  warnMinutes?: number;
  onlyWhenEmpty?: boolean;
  lastRunAt?: string;
  lastResult?: 'ok' | 'skipped' | 'failed';
  lastMessage?: string;
  nextRunAt?: number | null;
  running?: boolean;
}
export interface AutoStopSettings { enabled: boolean; minutes: number; wakeOnJoin?: boolean }
export interface ScheduleView {
  tasks: ScheduledTask[];
  autoStop: AutoStopSettings;
  sleeping: boolean;
  waking: boolean;
  emptyForMs: number | null;
  canWakeOnJoin: boolean;
  timezone: string;
}

export interface TemplateMeta {
  id: string;
  name: string;
  description?: string;
  edition: Edition;
  type: ServerType;
  version: string;
  withWorld: boolean;
  createdAt: string;
  bytes: number;
}

export interface ChunkyProgress {
  world: string;
  percent: number;
  chunks: number;
  eta: string | null;
  rate: number | null;
  done: boolean;
  at: string;
}

export interface PregenStatus {
  supported: boolean;
  installed: boolean;
  progress: ChunkyProgress | null;
  running?: boolean;
}
