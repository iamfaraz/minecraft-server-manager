# Players, inventories and devices

## The roster

The **Players** tab lists everyone the server knows about: online now, seen before, allowlisted, operators and blocked. Filter with the chips at the top or search by name or ID. Everything works while the server runs or is stopped.

| Action | Java | Bedrock |
| --- | --- | --- |
| Allowlist switch | `whitelist add/remove`, or `whitelist.json` when stopped | `allowlist add/remove`, or `allowlist.json` when stopped |
| Permission | Player / Operator (`op`, `deop`, `ops.json`) | Default / Visitor / Member / Operator (`permissions.json` + `permission reload`); the player must have joined once so their Xbox ID is known |
| Block / Unblock | The server's ban list (`ban`, `pardon`) | A blocklist Blockhost keeps (`data/servers/<id>/blocklist.json`); blocked players are removed as they join |
| Kick | `kick` | `kick` |

**Add a player** at the top takes a Java username or an Xbox gamertag. Offline Java usernames are resolved through Mojang (or as offline-mode IDs when `online-mode=false`).

## Device info

On Bedrock servers the roster has a **Device** column, reported by the [Blockhost Bridge](Bedrock.md#the-blockhost-bridge) 1.3 or newer:

| Shown | Where it comes from | Values |
| --- | --- | --- |
| Platform | `Player.clientSystemInfo.platformType` | Desktop, Mobile, Console |
| Input | `Player.inputInfo.lastInputModeUsed` | Touch, Keyboard and mouse, Controller, Controller and mouse, VR controllers |
| Memory | `clientSystemInfo.memoryTier` | Super low, Low, Mid, High, Super high (Bedrock's rough measure of the device's memory) |
| Render distance limit | `clientSystemInfo.maxRenderDistance` | The furthest the device allows, in chunks |
| Graphics (tooltip) | `Player.graphicsMode` | Simple, Fancy, Vibrant Visuals, Ray tracing |

It is reported when a player joins and again when they switch input (for example plugging in a controller). Hover the cell for all the details. Offline players show the device they last used, faded.

**What it can't show:** Bedrock does not give scripts the device model (for example which phone) or its hardware (CPU, exact RAM, GPU), so neither does Blockhost. The player's language setting needs a newer Script API than the Bridge uses, so it isn't shown. **Java servers report nothing** about the player's device, so Java servers have no Device column.

If the Bridge is older than 1.3, a notice on the Players tab says to update it (Overview page → update the Bridge, then restart the server). Device info is also available to AI assistants through the `list_players` MCP tool.

**Using it:** when only one player lags, a Mobile device with a Low memory tier, or a render-distance limit far below the server's `view-distance`, points at the device rather than the server.

## Inventories and experience

Every player has an **Inventory** button. It opens an editor laid out like Minecraft's own: skin, armour, off hand, 27 inventory slots and the hotbar. You can:

- give items (search the list, or type any id for modded items),
- put an item in a slot, change a stack's count, or remove it,
- set the experience level.

| | Online | Offline |
| --- | --- | --- |
| **Java** | Read with `data get`, changed with `give`, `item replace` and `xp` (visible in the console) | The player's data file is edited directly; a copy of the old file is kept next to it |
| **Bedrock** | Through the Blockhost Bridge script | Shown as it was when they left; changes are queued and applied the moment they join |

The first time you open an inventory on Bedrock, Blockhost offers to install the Bridge (one click, then a restart). It turns on `content-log-console-output-enabled`, because the script answers through the content log; those lines are hidden from the console.

**Limits**

- On Java, an online player's enchanted, renamed or damaged stack can't have its count changed (replacing it would lose that data). Offline edits keep everything.
- Items you add are plain: no enchantments or custom names yet. Existing ones are kept.
- Bedrock players who haven't joined since the Bridge was installed have nothing on record yet; changes can still be queued.
- Item pictures come from Mojang's public resource pack samples and are cached in `data/cache/icons`. Skins come from Mojang, or GeyserMC's skin service for Bedrock accounts (the account id is sent there). Without internet, initials are shown.
