# Users, roles, audit log and security

## The owner and other users

The account created at first start is the **owner** and can always do everything. Under **Users** the owner adds logins for friends:

| Role | Can |
| --- | --- |
| Admin | Everything except managing users, tokens and notifications |
| Moderator | Start and stop, console, players and backups; no settings, files, versions or deleting |
| Starter | See servers and who is online; start, stop and restart |
| Viewer | See servers, players, performance and the console; change nothing |
| Custom | Pick permissions one by one (the same list as API tokens) |

- **Server limits:** a user can be limited to some servers. They then can't see the others, and lose manager-wide permissions (creating servers, network, system).
- **Disable** or **Remove** signs the user out at once. **Reset two-factor** helps someone who lost their phone.
- Pages and buttons a user may not use are hidden, and the server refuses those requests anyway.

### Permissions

| Permission | Allows |
| --- | --- |
| See servers | Server list, status, performance, map |
| Start and stop | Start, stop, restart, kill |
| Change settings | Settings, schedule, share page, chat bridge |
| Change versions | Versions tab |
| Create servers | New server, clone, templates, imports, modpacks |
| Delete servers | Removing servers and templates |
| Read the console / Run console commands | Console, live controls, world tools |
| See players / Manage players | Players tab, allowlist, permissions, kick, block, inventories |
| See mods and updates / Change mods and modpacks | Addons, updates, Bridge, BlueMap, Chunky |
| See and download / Take / Restore / Delete backups | Backups tab |
| Read files / Change files | Files tab |
| See downloads / Control downloads | Downloads panel |
| See network / Manage network | Ports, remote play |
| See system / Clean up storage | System and Storage pages |

## Audit log

**Audit log** (owner) records every change made through the web app, API tokens, MCP tools and scheduled tasks, and every sign-in: who, what, which server and whether it worked. Filter by user, server or action. Console commands, player actions and the names of changed settings are kept; passwords and file contents never are. Stored in `data/audit.jsonl`.

## Your account

Click your name at the bottom of the sidebar:

- **Change password.**
- **Two-factor authentication:** scan the QR code (or type the key) in Google Authenticator, Authy, 1Password, Bitwarden and similar, confirm a code, and save the 8 recovery codes. Codes can't be reused and failed logins are rate-limited per IP.
- **Appearance:** the theme (see [Using the web app](Using-the-web-app.md#themes)).

## Security notes

- Passwords are hashed with bcrypt; sessions are HMAC-signed cookies. Every API and websocket route needs a session or token.
- Put Blockhost behind HTTPS (a reverse proxy) before exposing it beyond your LAN. Push notifications need HTTPS anyway.
- The file manager and add-on installers are confined to each server's folder. Uploads are capped at 2 GB.
- Processes run as `PUID:PGID`, never as root after startup.
- Secrets (the rclone config, the Discord bot token and the push keys) are stored with mode 600 and not sent back to the browser.
- If sessions change format after an update, just sign in again.
