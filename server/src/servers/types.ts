import type { PlayerDevice } from './device.js';
export type Edition = 'java' | 'bedrock';
export type JavaType = 'VANILLA' | 'PAPER' | 'PURPUR' | 'FABRIC' | 'QUILT' | 'FORGE' | 'NEOFORGE';
export type ServerType = JavaType | 'BEDROCK';
export type ServerState = 'stopped' | 'installing' | 'starting' | 'running' | 'stopping' | 'crashed' | 'error';
export type JvmPreset = 'aikar' | 'zgc' | 'none';
export type BackupSchedule = 'off' | 'hourly' | '6h' | 'daily';
export type BackupScope = 'world' | 'full';
export type BedrockTransport = 'raknet' | 'nethernet';

export const JAVA_TYPES: JavaType[] = ['VANILLA', 'PAPER', 'PURPUR', 'FABRIC', 'QUILT', 'FORGE', 'NEOFORGE'];
export const PLUGIN_TYPES: ServerType[] = ['PAPER', 'PURPUR'];
export const MOD_TYPES: ServerType[] = ['FABRIC', 'QUILT', 'FORGE', 'NEOFORGE'];
/** Server types Geyser can be installed on (Quilt uses the Fabric build). */
export const GEYSER_TYPES: ServerType[] = ['PAPER', 'PURPUR', 'FABRIC', 'QUILT', 'NEOFORGE'];
export const TYPE_NAMES: Record<ServerType, string> = { VANILLA: 'Vanilla', PAPER: 'Paper', PURPUR: 'Purpur', FABRIC: 'Fabric', QUILT: 'Quilt', FORGE: 'Forge', NEOFORGE: 'NeoForge', BEDROCK: 'Bedrock' };

export type LaunchSpec =
  | { kind: 'jar'; jar: string }
  | { kind: 'argsfile'; file: string }
  | { kind: 'bedrock' };

export interface JavaSettings {
  /** Java major version; 'auto' picks based on the Minecraft version. */
  major: number | 'auto';
  xmxMb: number;
  xmsMb: number;
  preset: JvmPreset;
  extraArgs: string;
}

export interface ServerRecord {
  id: string;
  name: string;
  edition: Edition;
  type: ServerType;
  /** Minecraft version, e.g. 1.21.4 (Java) or 1.21.100.7 (Bedrock). */
  version: string;
  /** Resolved build info from the last install. */
  build?: {
    loaderVersion?: string;
    /** Exact loader version to install (set by modpacks); otherwise the newest stable one is used. */
    pinnedLoaderVersion?: string;
    installerVersion?: string;
    downloadUrl?: string;
    launch?: LaunchSpec;
    installedAt?: string;
  };
  port: number;
  /** Bedrock IPv6 port (RakNet only). */
  portV6?: number;
  /** Bedrock network transport. RakNet is the classic UDP protocol; NetherNet is Mojang's WebRTC transport (BDS default since 2025). */
  transport?: BedrockTransport;
  /** Overrides MCSM_ADVERTISE_IP for this server's NetherNet WebRTC candidates. */
  advertiseIp?: string;
  /** Xbox Live broadcast (MCXboxBroadcast) so console players can join from the Friends tab. */
  broadcast?: { enabled: boolean };
  levelName: string;
  java?: JavaSettings;
  autoStart: boolean;
  restartOnCrash: boolean;
  geyser: boolean;
  geyserPort?: number;
  /** Set when the server was created from a modpack and still follows it. */
  modpack?: import('../modpacks/install.js').ModpackRecord;
  /**
   * The server gave up its ports while stopped, so other servers may take them. It keeps the old numbers as a
   * preference: at the next start it gets them back if they are still free, and new ones otherwise.
   */
  portsReleased?: boolean;
  backup: { schedule: BackupSchedule; keep: number; scope: BackupScope; keepDaily?: number; keepWeekly?: number };
  /** Timed restarts, commands, announcements and backups. */
  schedules?: import('./schedule.js').ScheduledTask[];
  /** Stop the server after it has been empty for a while (and, on Java, start it again when someone joins). */
  autoStop?: import('./schedule.js').AutoStop;
  /** Stopped by auto-stop and waiting for a player to join. */
  sleeping?: boolean;
  /** A page anyone with the link can open: status, players and how to join. */
  publicPage?: { enabled: boolean; token: string; showPlayers: boolean; address?: string; message?: string };
  /** Relay chat between the game and a Discord channel (the bot is set up once, by the owner). */
  chatBridge?: { enabled: boolean; channelId: string; joins: boolean };
  /** Live map: BlueMap on Java (served through Blockhost), player positions on Bedrock. */
  /** bluemapPort: Java BlueMap. renderEveryHours: built-in Bedrock map renderer schedule (0 or unset = only on demand). */
  map?: { bluemapPort?: number; renderEveryHours?: number };
  installed: boolean;
  lastRunning: boolean;
  /** The updates the last "update available" alert was about, so each is announced once. */
  lastUpdateAlert?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OnlinePlayer {
  name: string;
  id?: string; // uuid or xuid
  ip?: string;
  joinedAt: string;
  /** Bedrock, through the Blockhost Bridge 1.3+: what kind of device the player is on. */
  device?: PlayerDevice;
}

export interface StatsSample {
  t: number;
  cpu: number; // percent of one core
  memMb: number; // RSS
  players: number;
  latencyMs: number | null;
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

export interface ServerSummary extends ServerRecord {
  state: ServerState;
  pid: number | null;
  startedAt: string | null;
  players: OnlinePlayer[];
  ping: PingResult | null;
  geyserPing: PingResult | null;
  lastExit: { code: number | null; signal: string | null; at: string; oom: boolean } | null;
  /** Why the server is in the error or crashed state (e.g. why its install failed). */
  error: string | null;
  diskBytes: number;
  lastStats: StatsSample | null;
  install: { pct: number | null; message: string } | null;
  address: { remote: string[] };
}

export interface CreateServerInput {
  name: string;
  edition: Edition;
  type: ServerType;
  version: string;
  port?: number;
  levelName?: string;
  java?: Partial<JavaSettings>;
  properties?: Record<string, string>;
  geyser?: boolean;
  transport?: BedrockTransport;
  autoStart?: boolean;
  restartOnCrash?: boolean;
  importWorld?: { sourceServerId?: string; backupId?: string; importId?: string };
  startAfterInstall?: boolean;
  /** Create from a staged modpack: its Minecraft version and loader replace `type`/`version`. */
  modpack?: { packId: string; skipOverrides?: Record<string, boolean>; link?: boolean };
}
