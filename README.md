# Blockhost — Minecraft server manager (Java + Bedrock)

Blockhost runs and manages any number of Minecraft servers, Java **and** Bedrock, from a single Docker container, with a web app you can install on your phone, an HTTP API, and an MCP endpoint so AI assistants can monitor and tune your servers.

**Documentation:** the [wiki](docs/wiki/Home.md) has a guide for every feature. This page summarises them.

## Features

### Servers
- **Java:** Vanilla, Paper, Purpur, Fabric, Quilt, Forge and NeoForge. **Bedrock:** the official Bedrock Dedicated Server, release or preview. Version lists come straight from Mojang and each project. → [Creating servers](docs/wiki/Creating-servers.md)
- **The right Java every time:** the required version is read from Mojang's metadata; Java 21 and 25 are bundled, others download on demand.
- **Modpacks** from Modrinth or a `.mrpack`; **import any world** (zip, `.mcworld`, folder upload, or from another server or backup).
- **Clone a server or save it as a template**, then create new servers from templates.
- **Update in place or branch off:** change version or type while keeping the world (backed up first), with build and version update checks. → [Add-ons and updates](docs/wiki/Addons-and-updates.md)
- **Graceful lifecycle:** clean stop, crash detection with out-of-memory hints, bounded auto-restart, servers resume after the container restarts.

### Running them
- **Live console** with command suggestions and Tab completion; repeated lines fold. → [Overview and console](docs/wiki/Overview-and-console.md)
- **Live controls:** time, weather, difficulty, broadcast, save, and every **game rule** as a switch, read back from the server.
- **Players:** one roster with allowlist, permissions, block and kick, online or offline; an **inventory and experience editor** laid out like Minecraft's, for Java and Bedrock; and on Bedrock each player's **device** (platform, input, memory tier, render-distance limit). → [Players](docs/wiki/Players.md)
- **Add-ons:** Modrinth search and one-click install with dependencies, update checks by file hash, a client mod pack for players, Bedrock `.mcpack`/`.mcaddon` install, and Geyser + Floodgate **cross-play**.
- **Backups:** consistent hot backups without kicking anyone; hourly/6-hourly/daily schedules with daily and weekly retention; restore everything or **single files**; **off-site copies** through rclone (B2, S3, Google Drive, SFTP…). → [Backups](docs/wiki/Backups.md)
- **Scheduled tasks:** restarts and stops with an in-game countdown, starts, backups, commands and announcements; **stop when empty**, and on Java **start again when someone joins**. → [Schedule](docs/wiki/Schedule.md)
- **Settings** with explanations and one-click recommended values, a **file manager** with editor, a **port manager**, and a **storage** page. → [Settings and files](docs/wiki/Settings-and-files.md)

### Performance
- **Performance tab:** tick rate and tick time, CPU, memory, players and entities, with 7 days of history; **lag incidents** with snapshots and alerts; crowded-area finder; per-thread CPU sampling. → [Performance](docs/wiki/Performance.md)
- **World tools:** clear dropped items, Bedrock **ticking areas**, and Java world **pre-generation** with Chunky.
- **Fast Bedrock restarts:** a small preload library lets Bedrock reopen its NetherNet port immediately.

### Bedrock
- **NetherNet or RakNet** per server, with the Docker networking handled for you. → [Bedrock](docs/wiki/Bedrock.md)
- **Console players** (Switch, Xbox, PlayStation) through the Xbox Friends tab, via MCXboxBroadcast.
- **Blockhost Bridge:** a server-side script that gives Blockhost inventories, tick rate, entity counts, player positions and devices.
- **Armor HUD add-on:** durability, arrows and free slots next to the hotbar for every Bedrock client.

### Friends and alerts
- **Public status page** with how-to-join steps, a **Discord chat bridge**, and a **live map** (BlueMap on Java; on Bedrock a built-in top-down map with biomes, villages, portals and structures, and live players). → [Sharing](docs/wiki/Sharing.md)
- **Remote play** without port forwarding through a built-in playit.gg agent.
- **Notifications** to Discord, ntfy, webhooks and **push notifications** on your phone or computer. → [Notifications](docs/wiki/Notifications.md)

### Access
- **Users with roles** (admin, moderator, starter, viewer, custom), per-server limits, an **audit log**, and **two-factor login**. → [Users and security](docs/wiki/Users-and-security.md)
- **HTTP API** with scoped access tokens, and an **MCP server** with read tools and permission-gated write tools, including a `diagnose_lag` prompt. → [API and MCP](docs/wiki/API-and-MCP.md)

### The web app
- **Seven themes:** System, Dark, Light, Ocean, Amethyst, Nether and Sakura, remembered per browser. → [Using the web app](docs/wiki/Using-the-web-app.md)
- **Installable** on phones and desktops, with push notifications.

Tested target: x86_64 Ubuntu (for example an i5 with 16 GB RAM). The image is also built for arm64 (Bedrock via box64).

## Quick start

```bash
git clone https://github.com/iamfaraz/minecraft-server-manager.git && cd minecraft-server-manager
./deploy.sh
```

`deploy.sh` checks Docker, picks a free web port, records your user ID so `./data` stays yours, sizes the memory limit, stores your LAN IP for Bedrock, offers host networking on Linux, writes `.env` and starts the container. Re-run it to update.

Open `http://<host>:8080`, create the owner account and click **New server**. Everything is kept in `./data`.

Prefer the published image? `docker compose pull && docker compose up -d` uses **`imfaraz/minecraft-server-manager`** (amd64 and arm64).

→ [Installation and configuration](docs/wiki/Installation.md): ports, networking, user IDs, timezone, memory, ARM, updating.

## First steps

1. **Create a server** with **New server**: pick the type and version, a new or imported world, and memory.
2. **Start it** and share the address shown on its Overview tab (or turn on **Remote play** or the **Share** page).
3. **Turn on scheduled backups** under Settings, and off-site copies under Storage if you want them.
4. **Add notifications** (Discord, ntfy or push) so you hear about crashes, lag and failed backups.
5. **Invite helpers** under Users with a role that fits.
6. On Bedrock, **install the Blockhost Bridge** (Overview notice or a player's Inventory) for tick rate, inventories, the map and devices.

## How it's built

- **`server/`**: Node + TypeScript on Fastify. REST API, token API (`/api/v1`), MCP (`/api/mcp`), websockets, and a supervisor that installs, starts, watches and stops every Minecraft process, parsing their output into events.
- **`web/`**: React + Vite + Tailwind, talking only to the API. Themes are CSS variables; the service worker handles push.
- **`addons/`**: the Blockhost Bridge (talks to Blockhost over `scriptevent` commands and content-log lines) and the Armor HUD.
- **`native/`**: the `SO_REUSEADDR` preload library for Bedrock.

One container holds the manager, every server process, the Java runtimes, rclone, the playit agent and MCXboxBroadcast, with one data volume. → [How Blockhost works](docs/wiki/Architecture.md)

## Development

```bash
cd server && npm install && npm run dev   # API on :8080
cd web && npm install && npm run dev      # web app on :5173 with hot reload
cd server && npm test                     # tests (Node 22+)
```

→ [Development](docs/wiki/Development.md)

## Security notes

- Owner account plus optional users with roles; bcrypt passwords, signed session cookies, optional TOTP two-factor login with recovery codes; every route needs a session or a scoped token.
- Put Blockhost behind HTTPS before exposing it beyond your LAN (push notifications need it anyway).
- The file manager and installers are confined to each server's folder; processes run as `PUID:PGID`, never root after startup; secrets are stored with mode 600 and never sent back to the browser.

→ [Users and security](docs/wiki/Users-and-security.md)

## Credits and third-party software

Blockhost orchestrates these projects; it does not include their source code and is not affiliated with or endorsed by them. Thank you to their authors and contributors.

| Project | What Blockhost uses it for | How it is obtained | License |
| --- | --- | --- | --- |
| [Geyser](https://geysermc.org) ([GeyserMC/Geyser](https://github.com/GeyserMC/Geyser)) by the GeyserMC team | Lets Bedrock clients join Java servers (the *Cross-play* toggle), including its built-in NetherNet signaling | Latest build downloaded from `download.geysermc.org` into the server's `plugins/` or `mods/` when you enable the toggle. Not bundled. | MIT |
| [Floodgate](https://github.com/GeyserMC/Floodgate) by the GeyserMC team | Lets Bedrock players join online-mode Java servers without a Java account | Downloaded alongside Geyser from `download.geysermc.org`. Not bundled. | MIT |
| [MCXboxBroadcast](https://github.com/MCXboxBroadcast/Broadcaster) by rtm516 and contributors | Advertises a server over Xbox Live so Switch, Xbox and PlayStation players can join from the Friends tab (the *Console players* toggle) | The unmodified `MCXboxBroadcastStandalone.jar` release (build 162) is included in the Docker image under `/opt/mcxboxbroadcast/` with its license, and run as a separate process. Source for that build: <https://github.com/MCXboxBroadcast/Broadcaster/tree/162>. | GPL-3.0 |

Notes:

- Geyser, Floodgate and MCXboxBroadcast keep their own licenses and copyrights. Blockhost only downloads, configures and supervises them; its own code is not derived from theirs.
- MCXboxBroadcast is distributed under the GNU General Public License v3.0. You may obtain, modify and redistribute it under that license from the repository above. Its authors recommend using an alternate Microsoft account, because the tool emulates parts of a game client.
- Blockhost also talks to services run by others: Mojang's version and download APIs, PaperMC, PurpurMC, FabricMC, Forge, NeoForge, Adoptium (Java runtimes), Modrinth (mods and plugins) and playit.gg (tunnels). Their terms apply to what you download through them.
- Minecraft is a trademark of Mojang AB / Microsoft. This project is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft.
