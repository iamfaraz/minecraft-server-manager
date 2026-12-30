# Overview, console and live controls

## Overview

The Overview tab shows the server's state, address (with a copy button), version, players, CPU and memory graphs, and the ping from Blockhost's own status check (Server List Ping on Java, RakNet ping or a NetherNet probe on Bedrock).

The power buttons are at the top of every server page: **Start**, **Stop**, **Restart** and, when a server hangs, **Kill**. Stopping sends `stop`, waits, then SIGTERM and finally SIGKILL.

If a crash happens, Blockhost says why when it can (for example running out of memory) and restarts the server a limited number of times if *Restart on crash* is on.

## Live controls

While the server runs, **Live controls** on the Overview tab let you:

- set the **time** (day, noon, night, midnight) and **weather** (clear, rain, thunder),
- change **difficulty** (also saved to `server.properties`),
- **broadcast** a chat message,
- **save the world** now (Java),
- switch **game rules**, grouped as Display, Gameplay, World, Mobs, Damage and Drops.

Game rule values are read back from the server every minute or on demand, and those queries are kept out of the console. Rule names follow the server: snake_case on Java 26.x / 1.21.11+ (`keep_inventory`), camelCase on older Java and on Bedrock. On Bedrock, the display rules (`showCoordinates`, `showDaysPlayed`, `showTags`) live here, and *Locator bar* drives `playerWaypoints`.

## Console

- Live output with the server's own timestamps; Blockhost's messages are shown in blue.
- Type commands without the slash. Suggestions and Tab completion cover commands, arguments, game rules and online player names for the server's edition and version.
- Repeated lines fold into two: the first one, then the newest with a count, such as `Running AutoCompaction... [x3]`.
- Background queries Blockhost makes (tick rate, game rules, the Bedrock Bridge) are hidden from the console.

Reading the console needs *Read the console*; sending commands needs *Run console commands*.
