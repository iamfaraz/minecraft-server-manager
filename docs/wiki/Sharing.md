# Sharing: status page, Discord chat, live map and remote play

## Public status page

On a server's **Share** tab, turn on the public page to get a link anyone can open without logging in. It shows:

- whether the server is online, offline or sleeping,
- who is online (you can hide names),
- an optional message,
- how to join from Java, Bedrock and consoles, with the address you enter (for example your domain or playit address).

The link holds a random token. **New link** retires the old one. The page uses the visitor's chosen theme.

## Discord chat bridge

1. **Create a bot (owner, once).** At discord.com/developers → New Application → Bot, copy the token and turn on **Message Content Intent**. Invite the bot to your Discord server with *Send Messages* and *Read Message History*. Paste the token under **Notifications → Discord chat bridge bot**.
2. **Per server.** On the **Share** tab, paste the channel's ID (turn on Developer Mode in Discord, then right-click the channel → *Copy Channel ID*), click **Test** to check the bot can post, **Save channel**, and turn on **Relay chat**. **Post joins and leaves** is a separate switch.

What is relayed:

| | Java | Bedrock |
| --- | --- | --- |
| Discord → game | Yes | Yes |
| Game chat → Discord | Yes | No (Bedrock doesn't print chat to its console) |
| Joins and leaves → Discord (if switched on), starts and stops | Yes | Yes |

Mentions and formatting are cleaned in both directions.

## Live map

On a server's **Map** tab:

- **Java:** **Install BlueMap** adds the [BlueMap](https://bluemap.bluecolored.de) plugin or mod, accepts its resource download, and keeps its web server on `127.0.0.1`. Blockhost shows the 3D map in the page behind your login. Rendering starts after the next restart and takes a while on big worlds.
- **Bedrock:** a top-down view of where each player is, with the direction they face, updated live from the [Blockhost Bridge](Bedrock.md#the-blockhost-bridge) 1.2+. There is no terrain.

## Remote play (playit.gg)

Let friends join without port forwarding:

1. **Remote play → Enable playit tunnels.** The bundled agent starts.
2. **Open claim page**, sign in to playit.gg (free) and approve the agent. The secret is stored in `data/playit/playit.toml`.
3. Pick a server and **Create tunnel**. An address appears here and on the server's page. Java tunnels are TCP; Bedrock and Geyser tunnels are UDP.

Tunnels made on the playit website show up too if they point at `127.0.0.1:<server port>`. The agent is pinned to playit 0.15.26 (`PLAYIT_VERSION` build arg / `MCSM_PLAYIT_VERSION`). Other tunnels (Tailscale, Cloudflare Tunnel, ngrok TCP) can target the same ports from a sidecar container.
