# Scheduled tasks and stop when empty

Each server has a **Schedule** tab (needs *Change settings*).

## Tasks

A task runs at a time of day, optionally only on some weekdays, or repeats every N minutes or hours.

| Task | What it does | Options |
| --- | --- | --- |
| Restart | Stops and starts the server | Warn players first; only when nobody is online |
| Stop | Stops the server | Warn players first; only when nobody is online |
| Start | Starts a stopped server | |
| Backup | Takes a backup | World or full |
| Command | Runs console commands | One per line |
| Announce | Sends a chat message | |

**Warnings** count down in chat: at the start, then 10, 5 and 1 minute and 10 seconds before.

Each run is written to the console and the audit log, and sends a *Task ran* or *Task failed* notification. **Run now** tries a task immediately. Making a task needs the permission for what it does (a Command task needs *Run console commands*, for example).

Times use the container's timezone (`TZ`).

## Stop when empty

Stops the server after nobody has been online for the number of minutes you choose.

On **Java**, turn on **Start again when someone joins**. While the server is stopped, Blockhost answers on its port: the multiplayer list shows it as sleeping, and trying to join starts it. The player sees a message and can rejoin about a minute later. Dashboard and server pages show a *sleeping* chip meanwhile.

**Bedrock** servers can't be woken this way. Use a Start task or the web app.
