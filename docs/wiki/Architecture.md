# How Blockhost works

## Components

```
Browser / phone app ──┐                    ┌── Minecraft server processes (Java, Bedrock)
HTTP API clients ─────┼── Fastify server ──┼── MCXboxBroadcast, playit agent, rclone
MCP clients ──────────┘   (Node, one       └── Docker volume ./data
                           container)
```

- **`server/`**, Node + TypeScript on Fastify: the REST API (`/api`), the token API (`/api/v1`), MCP (`/api/mcp`), websockets for live events and consoles, and the web app's static files. It supervises every Minecraft process.
- **`web/`**, React + Vite + Tailwind: the web app. It talks only to the API and websocket. `web/public/` holds the service worker (`sw.js`), app manifest and icons.
- **`addons/`**: the Blockhost Bridge and Armor HUD Bedrock add-ons.
- **`native/reuseaddr.c`**: a tiny library preloaded into Bedrock so it can reopen its NetherNet port while old connections close.

Everything runs in one container. The entrypoint fixes `/data` permissions and drops to `PUID:PGID`.

## Data layout

```
data/
  config.json            owner account, settings
  api-tokens.json        API tokens (hashed)
  users.json, audit.jsonl
  notifications.json, vapid.json, discord.json, offsite.json, rclone/rclone.conf
  servers/<id>/
    server.json          the server's record (type, version, ports, schedules, settings)
    root/                the Minecraft server folder (world, server.properties, mods…)
    backups/             .tar.gz backups and their .json metadata
    players.json         players seen (id, last seen, last device)
    perf.json            performance history and lag incidents
    inventories/         Bedrock inventory snapshots and queued changes
    broadcaster/         MCXboxBroadcast config and login cache
    map/                 Bedrock map tiles (<dim>/<zoom>/<x>_<z>.png) and manifest.json
  templates/<id>/        saved templates
  imports/               worlds waiting to be imported
  cache/                 downloaded server files, item icons
  runtimes/              Java runtimes and other downloaded tools
  playit/                playit agent secret
```

## Bedrock map renderer

`server/src/worldmap/` draws Bedrock worlds without native modules:

1. **Snapshot** (`worldsnap.ts`, shared with backups): `save hold`, poll `save query` for the consistent file lengths, copy the LevelDB files truncated to them, `save resume`. A per-server lock keeps a backup and a render from freezing the world at once. A stopped server's files are copied as they are.
2. **Read** (`leveldb.ts`): every `.ldb` table and `.log` is scanned; the entry with the highest sequence number wins, and deletions hide keys. Blocks are raw deflate or zlib (Mojang's fork).
3. **Decode** (`subchunk.ts`): sub-chunk records (key tag 47, versions 8 and 9) with little-endian NBT palettes; Data3D (tag 43) for biomes.
4. **Draw** (`render.ts`) in a child process at nice 19 (`worker.ts`): 512-block tiles, one pixel per block, with height shading, water depth and see-through plants. Colours come from `block-colors.ts`, generated from Mojang's bedrock-samples textures by `server/scripts/generate-block-colors.mjs`. Each tile also gets a data image (R = biome id, G/B = surface y + 64) for the biome and height under the cursor. Zoomed-out levels are made by halving.
5. **Incremental:** each tile's chunks are fingerprinted; unchanged tiles (and their structure scans) are reused from the last `manifest.json`.
6. **Places** (`structures.ts`): villages from `VILLAGE_*_INFO` records and portals from the `portals` record; other structures from signature blocks, clustered across nearby chunks.

The source is described by a `WorldSource` (`types.ts`) so a Java (Anvil) reader can be added later for Vanilla servers; other Java servers use BlueMap.

## Server lifecycle

Each server is a `ServerInstance` (`server/src/servers/instance.ts`) owned by the `manager`:

1. **Install:** resolve the download (Mojang, PaperMC, PurpurMC, FabricMC, Forge, NeoForge, Bedrock download API), cache it, install it into `root/`.
2. **Start:** write `server.properties` to match the record (ports, transport, advertised IP), pick the Java runtime, check ports, spawn the process (Bedrock with the preload library), and parse its output line by line.
3. **Run:** log lines become events (started, player joined/left, lag warnings, out of memory). Stats are sampled every 5 seconds; status pings check reachability.
4. **Stop:** `stop`, wait, SIGTERM, SIGKILL. Crashes trigger bounded auto-restart. Servers that were running start again after a container restart.

## Events and alerts

An internal event bus carries server state, players, log lines, backups and alerts. The websocket forwards these to the web app (filtered by permission). Notification channels, the audit log, the chat bridge, the scheduler and lag tracking all listen on it.

## The Blockhost Bridge protocol

Bedrock scripts can't open network connections, so the Bridge talks through the console:

- **Blockhost → script:** a hidden console command, `scriptevent blockhost:rpc {"id":"ab12","op":"get","player":"Steve"}`.
- **Script → Blockhost:** log lines through the content log, split into parts because lines have a length limit:
  - `BHRPC ab12 1/3 <part of a JSON reply>` answers a request;
  - `BHEVT 0 1/1 {"event":"spawn","player":"Steve","device":{…}}` reports something unasked.

| Operation or event | Bridge | Purpose |
| --- | --- | --- |
| `get`, `give`, `set`, `clear`, `count`, `xp` | 1.0 | Inventories and experience |
| `snapshot` event | 1.0 | Inventory as a player leaves and every few minutes |
| `perf`, `lag` event | 1.1 | Tick timing, stalls, entity counts |
| `players` | 1.2 | Positions for the live map |
| `devices`, `device` event, `device` in `spawn` | 1.3 | Player devices |
| `ready` event (`version`) | all | Tells Blockhost which features the script has |

These lines are removed from the console view. Replies time out after 5 seconds.

## Scheduler, stop when empty and the waker

The scheduler checks every 20 seconds for due tasks and for empty servers. When a Java server sleeps, `waker.ts` listens on its port, speaks enough of the Minecraft protocol to answer the server list (shown as sleeping) and, when someone tries to join, disconnects them with a message and starts the server.

## Notifications and push

Alerts go to each matching channel, retried once on rate limits or server errors. Browser push follows the Web Push standards: the payload is encrypted for the device (RFC 8291, aes128gcm) and the request signed with a VAPID key (ES256 JWT). A 404 or 410 from the push service disables the channel.

## Permissions

Every route maps to one permission (`server/src/api/scopes.ts`); a test fails if a route is missing. Users' roles, API tokens and MCP tools all use the same list, plus per-server limits.

## Themes

Colours are CSS variables (Tailwind v4 theme tokens). Each theme overrides them under `[data-theme="…"]` in `web/src/index.css`; a small script in `index.html` applies the saved theme before the page paints, and `web/src/lib/theme.tsx` handles the picker, the System option and chart colours.
