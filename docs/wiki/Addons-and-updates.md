# Add-ons, mods and updates

## Java: plugins and mods

On the **Addons** tab:

- **Search Modrinth** and install with one click; required dependencies come too. Results are filtered to your loader and Minecraft version.
- **Upload** a `.jar` by hand.
- Switch an add-on off without deleting it, or remove it.

**Updates.** Every jar, including uploaded ones, is identified on Modrinth by file hash and compared with the newest build for your loader and version. Update one or all at once.

**Client pack (Fabric, Forge, NeoForge).** The same check tells you which mods players must also install on their own game. Blockhost builds a downloadable zip with those mods, the loader installer and a README with install steps and the server address.

**Cross-play.** On Paper, Purpur, Fabric and NeoForge, the *Cross-play* switch in Settings installs [Geyser](https://geysermc.org) and Floodgate so Bedrock players can join. Geyser gets its own port and its Bedrock side is health-checked.

## Bedrock: packs

Upload a `.mcpack` or `.mcaddon`. Packs are unpacked into `behavior_packs/` or `resource_packs/` and enabled for the world. A switch can require players to use the server's resource packs (`texturepack-required`). Restart the server to load new packs.

## Server versions

The **Versions** tab:

- **Check for updates** (only when you ask) reports separately:
  - **a newer build of the same version** (Paper build, Fabric loader, Forge/NeoForge). Installing keeps the world as is. Purpur has no build numbers, so its button reinstalls the newest build.
  - **a newer Minecraft version.** Installing takes a world backup first, because the game upgrades the world on first start and that can't be undone.
- **Change version or type** in place, keeping the world, configs, plugins and mods (a backup is taken first).
- If the server is running, installing stops it (disconnecting everyone) and starts it again afterwards.

## How installs work

- **Java:** the installer fetches the files for the type and version, removes only the old binaries (`server.jar`, the Fabric launcher, Forge/NeoForge libraries) and installs the new ones. Worlds, `server.properties`, whitelist and ops, `plugins/` and `mods/` are untouched.
- **Bedrock:** the current release and preview come from Mojang's download-links API, with the known CDN pattern for explicit versions. Updates extract the zip while leaving `server.properties`, `allowlist.json`, `permissions.json`, `worlds/`, `behavior_packs/` and `resource_packs/` alone.

Downloads are cached in `data/cache`, so creating another server on the same version is instant. Clear the cache on the **Storage** page.
