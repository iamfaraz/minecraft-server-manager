# Performance, lag and world tools

## The Performance tab

- **Now:** tick rate (TPS, 20 is full speed), milliseconds per tick (50 ms is the budget), CPU, memory, players and, on Bedrock, loaded entities.
- **History:** graphs for the last hour, 6 hours, 24 hours or 7 days. Blockhost keeps 15-second samples for a day and 5-minute summaries (average, worst and peak) for a week, in `data/servers/<id>/perf.json`.
- **Lag incidents:** a list of slow periods with when, how long, the worst tick rate and what was going on.
- **Where are the entities? → Count now** (Bedrock): counts entities around each player and lists the busiest spots and the mob types there.
- **Sample threads:** watches the server's threads for 3 seconds. If the game thread is near 100% of a core, the server has too much to simulate and more cores won't help.

### How the tick rate is measured

- **Java:** Blockhost asks the server (`tps`/`mspt` on Paper and Purpur, `tick query` on vanilla, Fabric and Quilt 1.20.3+, `forge tps`/`neoforge tps`), keeps the replies out of the console, and counts every *Can't keep up!* warning.
- **Bedrock** has no tick-rate command, so the [Blockhost Bridge](Bedrock.md#the-blockhost-bridge) times every tick from inside the game and reports any tick longer than a second as a stall.

### Lag alerts

A lag incident starts after 30 seconds below 18 TPS, or at once on a stall of 5 seconds or more. It ends after 45 seconds at 19.5 TPS or better. Each incident captures a snapshot: the main thread's CPU and, on Bedrock, the most crowded area. A *Lag* notification goes out when one starts and, if you subscribe, *Lag over* when it ends (see [Notifications](Notifications.md)).

### Reading the results

| You see | Likely cause | Try |
| --- | --- | --- |
| Main thread near 100%, TPS low | Too much to simulate | Fewer entities, smaller farms, lower `simulation-distance` / `tick-distance` |
| Hundreds of entities near one player | Farm or item pile | Cap the farm; **Clear dropped items** |
| TPS fine, CPU spikes when players join or explore | Terrain generation and sending chunks | Lower `view-distance`; **pre-generate** the world (Java) |
| TPS fine but one player lags | Their device or connection | Check their device on the [Players tab](Players.md#device-info) (Bedrock) |

An AI assistant can do this analysis with the `diagnose_lag` prompt (see [API and MCP](API-and-MCP.md)).

## World tools

At the bottom of the Performance tab (needs *Run console commands*):

- **Clear dropped items:** removes every item lying on the ground in loaded chunks (`kill @e[type=item]`). Items in chests are not touched.
- **Ticking areas (Bedrock):** keep an area loaded with nobody nearby, for farms and redstone. Shows the current list (`tickingarea list all-dimensions`); add a box (corner X/Z to X2/Z2, at most 100 chunks) or a circle (radius 1–4 chunks), optionally preloaded; remove by name. Bedrock allows 10, and each one costs CPU all the time.
- **Pre-generate the world (Java: Paper, Purpur, Fabric, Quilt, Forge, NeoForge):** **Install Chunky** adds the [Chunky](https://modrinth.com/plugin/chunky) plugin or mod (restart once). Then choose dimension, square or circle, centre and radius (16–50,000 blocks; the page estimates the number of chunks) and **Start**. A progress bar shows percent, chunks, speed and time left; **Pause**, **Continue** and **Cancel** at any time. Run it when few players are on: it uses a lot of CPU.

Editing Bedrock world settings and experiments in `level.dat` isn't supported yet.
