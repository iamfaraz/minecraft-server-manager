# API access and AI assistants (MCP)

## Access tokens

Under **API access** (owner), create a token for a script, bot, smart-home system or AI assistant:

1. Pick a preset or tick permissions one by one (same list as [user permissions](Users-and-security.md#permissions)).
2. Optionally limit it to some servers and set an expiry.
3. Copy the token (`bh_…`); it is shown once.

| Preset | Permissions |
| --- | --- |
| Discord bot | See servers and players, start and stop |
| Home Assistant | The above plus See system |
| Script | Nothing ticked: choose what it needs |
| AI assistant (MCP) | Read only: servers, players, console, mods, files, system |
| AI assistant that can act (MCP) | The above plus start/stop, console commands, settings, take backups, manage players, change mods |

Tokens can't manage users, tokens or notifications, and can't use the browser-only routes.

## HTTP API (`/api/v1`)

Send `Authorization: Bearer bh_…`. The **API access** page lists every route with an example.

| Method and path | Permission | What it does |
| --- | --- | --- |
| `GET /api/v1/me` | any | The token's name, permissions, server limit and expiry |
| `GET /api/v1/servers`, `GET /api/v1/servers/:id` | See servers | Status, players, address, resource use |
| `POST /api/v1/servers/:id/start`, `stop`, `restart`, `kill` | Start and stop | Power actions |
| `GET /api/v1/servers/:id/players` | See players | Online players, whitelist, operators, bans |
| `POST /api/v1/servers/:id/players/:name/:action` | Manage players | Allowlist, op, kick, ban and so on |
| `GET /api/v1/servers/:id/logs?lines=100` | Read the console | Latest console lines |
| `POST /api/v1/servers/:id/command` | Run console commands | `{"command": "say hi"}` |
| `GET /api/v1/servers/:id/backups`, `POST …/backups`, `POST …/backups/:backupId/restore` | Backups | List, take, restore |
| `GET /api/v1/servers/:id/updates` | See mods and updates | Server, modpack and mod updates |
| `GET /api/v1/downloads` | See downloads | Download progress |
| `GET /api/v1/system` | See system | Host CPU, memory, uptime |
| `GET /api/v1/events` (websocket) | any | Live events filtered to what the token may see; send `{"type":"subscribe","serverId":"…"}` for console lines |

```bash
curl -H "Authorization: Bearer bh_…" https://your-host/api/v1/servers
```

## AI assistants (MCP)

Blockhost is a [Model Context Protocol](https://modelcontextprotocol.io) server at `/api/mcp` (Streamable HTTP). It takes a token, never the browser login. Each tool needs a permission, checked per server; tools that change things are listed only when the token allows them, and MCP clients ask before each one.

**Connect** (Claude Code example):

```sh
claude mcp add --transport http blockhost https://your-host/api/mcp --header "Authorization: Bearer bh_…"
```

Then ask, for example, "why does Gondor lag?" or use the `diagnose_lag` prompt.

### Tools that read

| Tool | Returns |
| --- | --- |
| `list_servers` | Every server: state, uptime, players, CPU, memory, heap limit, disk, recent lag |
| `list_players` | Who is online and for how long; on Bedrock each player's device (platform, input, memory tier, max render distance, graphics). No IP addresses. Needs *See players* |
| `get_server_stats` | The last 15 minutes of CPU, memory, players and ping, with averages, p95 and peaks |
| `get_tick_health` | TPS and time per tick, plus recorded lag spikes |
| `get_thread_cpu` | The busiest threads: is the main thread maxing out a core? |
| `get_entity_counts` | Bedrock: entities per dimension and type, and around each player |
| `get_logs` | Console lines, filtered to warnings or known problems, each explained |
| `get_server_settings` | Heap, JVM flags, auto-restart, backups and `server.properties` (secrets hidden) |
| `get_config_files` | Java: `bukkit.yml`, `spigot.yml`, Paper, Purpur, Forge and performance-mod configs |
| `list_addons` | Mods and plugins, or Bedrock packs |
| `get_system` | Host CPU, load, memory, container limits, disk |

### Tools that change things

| Tool | What it does | Permission |
| --- | --- | --- |
| `start_server`, `stop_server`, `restart_server` | Power, waiting until done | Start and stop |
| `run_command` | Run a console command, return the next 2 seconds of output | Run console commands |
| `update_server_properties` | Change `server.properties` (ports and level name refused), returning old and new values | Change settings |
| `create_backup` | Take a world or full backup | Take backups |
| `manage_player` | Allowlist, op, deop, kick, ban or pardon | Manage players |
| `install_bedrock_bridge` | Install or update the Blockhost Bridge | Change mods and modpacks |

Every MCP change is written to the audit log.

### The `diagnose_lag` prompt

Walks the assistant through tick health, thread CPU, stats, entity counts, player devices, logs and settings, then asks for concrete changes, most impactful first, without changing anything until you agree.
