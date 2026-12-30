# Creating servers

Click **New server**. The wizard has a few steps: what to run, the version, the world, and settings.

## Server types

| Type | Edition | Notes |
| --- | --- | --- |
| Vanilla | Java | Mojang's server |
| Paper, Purpur | Java | Plugins (Bukkit/Spigot/Paper), better performance |
| Fabric, Quilt | Java | Mods |
| Forge, NeoForge | Java | Mods; installed headless, started from `unix_args.txt` |
| Bedrock | Bedrock | Official Bedrock Dedicated Server, release or preview |

Version lists come from Mojang, PaperMC, PurpurMC, FabricMC, Forge and NeoForge. Bedrock versions come from Mojang's download API.

**Java version.** The required Java is read from Mojang's metadata (26.x → Java 25, 1.21 → 21, 1.20.4 → 17, 1.16 and older → 8). Java 21 and 25 are in the image; others download from Adoptium when needed. You can override it per server.

## Modpacks

Choose **From a modpack**, then upload a `.mrpack` or pick a pack on Modrinth. The pack sets the loader, version and mods; you can leave out its optional files.

## Worlds

- **New world:** with an optional seed.
- **Import existing world:** upload a `.zip` or `.mcworld`, upload a folder from your browser, or drop a world into `data/imports/` on the host. Java and Bedrock worlds are detected automatically, including Paper-style nether/end folders. You can also copy the world from another server or from one of its backups. Worlds can't be converted between editions.

## Templates and clones

- **Clone:** on a server's **Settings → Copy this server → Clone**. The new server gets the same type, version, settings, plugins, mods and add-ons, with or without the world. It gets new ports and starts stopped. The share link, chat bridge and schedule history are not copied. Copying the world while the server runs can miss the last few seconds of changes; stop it first for an exact copy.
- **Save as template:** the same copy, stored under `data/templates/`. Templates appear at the top of **New server**; pick one, name the server and create it. Delete templates there too (needs the *Delete servers* permission).

## Changing version later

On the **Versions** tab you can update in place (the world is backed up first) or create a new server on another version and import the world. See [Add-ons, mods and updates](Addons-and-updates.md).
