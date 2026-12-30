# Bedrock guide

## NetherNet and RakNet

Bedrock Dedicated Server moved to **NetherNet**, Mojang's WebRTC-based transport. Current versions accept players only over NetherNet: a server set to the classic **RakNet** still starts, but prints a `TRANSPORT TYPE ERROR` and nobody can join. New servers use NetherNet, and Blockhost adds a console message if a server hits that error. RakNet is still selectable for older versions (wizard and Settings).

| | RakNet (older versions only) | NetherNet (default) |
| --- | --- | --- |
| Ports | 2 UDP (IPv4 + IPv6) | 1 port: UDP (WebRTC data) **and TCP** (signaling) |
| Status ping, MOTD, player count | Yes | Reachability and latency only |
| LAN discovery | Only the server on 19132 | Yes |
| Behind NAT, Docker bridge, playit | Works as is | Needs `server-udp-ports=publicIP:publicPort:localPort` |

Blockhost writes `transport`, `server-port`, `server-portv6`, `server-udp-ports` and `enable-lan-visibility` to match. Transport changes apply on the next start.

**NetherNet and Docker.** NetherNet negotiates addresses inside the protocol, so in Docker's bridge network the server would advertise its internal address and clients fail. Use host networking (Linux), or let Blockhost advertise `MCSM_ADVERTISE_IP` (per server: Settings → *Advertised IP for NetherNet*; `public` resolves your public IP on every start). See [Installation](Installation.md#networking-host-or-bridge).

**Restarts.** Bedrock can't open its NetherNet port while connections from the previous run are still closing (up to 60 seconds), and would start without NetherNet. Blockhost starts Bedrock with a small helper library that lets it reuse the port while those connections close, so restarts are immediate (the first start after updating Blockhost may still wait once). As a safety net, Blockhost waits for the port when needed and checks after "Server started" that NetherNet is listening, restarting the server (at most twice) if it isn't. On ARM hosts the helper isn't used and the wait applies.

## Console players (Switch, Xbox, PlayStation)

Consoles can't type a server address. Under **Settings → Console players**, turn on *Show this server in the Xbox Live Friends tab*:

1. The server switches to NetherNet if needed (restart it once).
2. While it runs, a sign-in box appears: open `microsoft.com/link`, enter the code and sign in with a **spare** Microsoft account (the broadcaster emulates parts of a game client).
3. On the console, add that account's gamertag as a friend. Requests are accepted automatically and the server appears under Play → Friends. Switch needs a linked Microsoft account and Nintendo Switch Online.

The same card is on Java servers with Cross-play on; joins go to Geyser's NetherNet signaling.

This uses [MCXboxBroadcast](https://github.com/MCXboxBroadcast/Broadcaster), which holds an Xbox Live session for that account and relays joins to the server. LAN consoles work out of the box; remote consoles also need the UDP port reachable from the internet and the advertised IP set to `public`. To reuse a login from a standalone MCXboxBroadcast, copy its `config/cache/` into `data/servers/<id>/broadcaster/` before turning the switch on.

## The Blockhost Bridge

Bedrock has no commands for inventories, tick rate or device info, so Blockhost installs a small script-only behaviour pack, **Blockhost Bridge**, into the server. It runs on the server only; players download nothing.

| Bridge | Adds |
| --- | --- |
| 1.0 | Inventories and experience, online and offline |
| 1.1 | Tick rate, stalls (lag spikes) and entity counts |
| 1.2 | Player positions for the live map |
| 1.3 | Each player's device: platform, input, memory tier, render-distance limit, graphics mode |

**Install or update:** open a player's Inventory (first install), or use the Bridge notice (on the Overview, Performance, Map, Addons and Versions tabs) when it says a newer version is available. Restart the server afterwards. AI assistants with the right permission can do it with the `install_bedrock_bridge` MCP tool.

It needs Bedrock 1.21.90 or newer (Script API `@minecraft/server` 2.0.0) and `content-log-console-output-enabled=true`, which Blockhost sets. How it talks to Blockhost is described in [How Blockhost works](Architecture.md#the-blockhost-bridge-protocol).

## Ticking areas

See [Performance → World tools](Performance.md#world-tools).

## Armor HUD add-on

`addons/armor-hud/blockhost-armor-hud.mcaddon` shows each player a HUD on both sides of the hotbar:

| Left of the hotbar | Right of the hotbar |
| --- | --- |
| Main hand: durability, or how many of that item you carry | Off hand: durability or count |
| Helmet durability | Leggings durability |
| Chestplate durability | Boots durability |
| Arrows carried (with arrows or a bow) | Free inventory slots |

Durability is a percentage coloured from green to red.

**Install:** on the server's **Addons** tab upload the `.mcaddon`, then restart. Players download the resource pack when they join; set `texturepack-required=true` so everyone has it. Works on every Bedrock client, consoles included.

**How it works:** a server script (Script API 2.0, Bedrock 1.21.90+) reads equipment ten times a second and, when something changes, sends that player a hidden title holding the icons and numbers. The resource pack keeps the title off screen and draws it next to the hotbar using the game's own item textures. It repeats after spawning and every 30 seconds so a missed update corrects itself.

**Good to know:** an ordinary `/title` disappears early if the HUD updates while it shows. Icons cover all vanilla items of Bedrock 1.26.70 (blocks drawn as one flat face; shields, heads and banners cut from their models; add-on items show a question mark). On touch screens the right column sits past the hotbar's "..." button.

**Update:** upload the new `.mcaddon` and restart; each release has a higher pack version so devices download it again.

**Rebuild** (Node 22+):

```bash
node addons/armor-hud/generate-icons.mjs --refresh   # after a game update: rebuild the icon table
node addons/armor-hud/build.mjs                       # writes the .mcaddon (needs zip)
node addons/armor-hud/test.mjs                        # checks the script and HUD expressions
```
