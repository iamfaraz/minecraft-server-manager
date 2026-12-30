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

- **Change password.** Your other devices are logged out; this one stays signed in.
- **Two-factor authentication:** scan the QR code (or type the key) in Google Authenticator, Authy, 1Password, Bitwarden and similar, confirm a code, and save the 8 recovery codes. Codes can't be reused. Turning 2FA on or off also logs out your other devices.
- **Log out everywhere:** ends every session of your account on every device, including this one.
- **Appearance:** the theme (see [Using the web app](Using-the-web-app.md#themes)).

## Security notes

- Passwords are hashed with bcrypt; sessions are HMAC-signed cookies tied to a per-account key, so a password change, a 2FA change, an owner resetting a user's password, or *Log out everywhere* ends them. Every API and websocket route needs a session or token (a test checks every route).
- **Login limits:** after 5 failures (per IP or per account) each attempt is slowed down; after 20 per IP or 10 per account within 15 minutes, logins answer 429 until the window passes. Two-factor codes allow 5 wrong tries per account per 15 minutes.
- **Cross-site requests:** changes made with the session cookie must come from Blockhost's own pages (checked with the browser's `Sec-Fetch-Site`, or `Origin` on older browsers), and websockets refuse pages on other sites. This stops other sites, and other services on the same host, from acting as you. Access tokens are not affected. If you open the web app from an extra origin that a proxy rewrites in an unusual way, list it in `MCSM_ALLOWED_ORIGINS` (comma-separated, e.g. `https://mc.example.com`).
- **Proxies:** `X-Forwarded-For` is only believed from proxies on this machine or a private network (`MCSM_TRUST_PROXY`, default `loopback,linklocal,uniquelocal`; `true`, `false` or a list of addresses/CIDRs). Otherwise anyone could pick their own IP to dodge login limits or forge the audit log. Behind HTTPS the session cookie is marked `Secure`.
- Responses carry `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` and `frame-ancestors 'self'` (no framing by other sites).
- Text sent to a server console (player names, kick reasons, messages) is kept on one line, so it can't start a second command.
- Modpack files download only from the hosts the Modrinth format allows (`cdn.modrinth.com`, `github.com`, `raw.githubusercontent.com`, `gitlab.com`).
- Permissions that can change files, mods, plugins or Java settings (*Change files*, *Change mods and modpacks*, *Change server settings*) can run code inside the container, as any server plugin can. Give them only to people you trust with the machine.
- Put Blockhost behind HTTPS (a reverse proxy) before exposing it beyond your LAN. Push notifications need HTTPS anyway.
- The file manager and add-on installers are confined to each server's folder. Uploads are capped at 2 GB.
- Processes run as `PUID:PGID`, never as root after startup.
- Secrets (the rclone config, the Discord bot token and the push keys) are stored with mode 600 and not sent back to the browser.
- If sessions change format after an update, just sign in again.
- Set `MCSM_TRUST_PROXY` and `MCSM_ALLOWED_ORIGINS` under `environment:` in `docker-compose.yml` if you need them; the defaults suit a LAN or a reverse proxy on the same machine or network.
