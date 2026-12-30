# Settings and files

## Settings tab

- **General:** name, world folder, start when Blockhost starts, restart on crash. Bedrock also has the network transport (NetherNet or RakNet) and the advertised IP for NetherNet.
- **Java runtime:** memory (`-Xmx` and `-Xms`), a JVM flag preset, extra JVM flags and the Java version (automatic, or pick one).
- **Cross-play (Geyser + Floodgate):** on Paper, Purpur, Fabric and NeoForge; see [Add-ons](Addons-and-updates.md#java-plugins-and-mods).
- **Console players:** show a Bedrock (or cross-play Java) server in the Xbox Friends tab; see [Bedrock](Bedrock.md#console-players-switch-xbox-playstation).
- **Scheduled backups:** see [Backups](Backups.md).
- **server.properties:** the common settings as fields, each with a short explanation and, where it helps, a recommended value you can apply with one click. Every other key is in the full table below them.
- **Remote play:** the server's playit.gg tunnel; see [Sharing](Sharing.md#remote-play-playitgg).
- **Copy this server:** clone or save as a template; see [Creating servers](Creating-servers.md#templates-and-clones).
- **Danger zone:** remove the server but keep its files (moved to `servers/.deleted-…`), or delete everything including backups.

Most `server.properties` changes take effect at the next restart.

## Files tab

A file manager limited to the server's own folder: browse, upload (up to 2 GB), download, create folders, rename, delete, and edit text files (configs, `server.properties`, JSON, YAML) in the browser. Paths are checked so nothing outside the server's folder can be reached.

## System page

- **Memory budget:** each server's memory against the container limit, with a warning when you're close to the out-of-memory killer.
- **Published ports**, **Java runtimes**, **Host** (CPU, load, memory, disk, timezone) and **Where things live** (data folders).

## Storage page

What the data folder holds and what is safe to clear:

- **Servers:** world and files, plus each server's backups (with a button to delete all of a server's backups).
- **Downloaded server files:** cached jars, Bedrock archives and item pictures; fetched again when needed.
- **Runtimes:** downloaded Java versions and the console broadcaster; ones a running server may use can't be removed.
- **World imports:** uploaded worlds waiting to be imported.
- **Off-site backups:** see [Backups](Backups.md#off-site-copies).
