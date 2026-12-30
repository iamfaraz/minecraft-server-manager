# Installation and configuration

## Requirements

- Docker with Compose, on Linux (recommended), macOS or Windows.
- x86_64 is the tested target (for example an i5 with 16 GB RAM). The image is also built for arm64; Bedrock then runs through box64.

## Install

```bash
git clone https://github.com/iamfaraz/minecraft-server-manager.git && cd minecraft-server-manager
./deploy.sh
```

`deploy.sh` (Linux and macOS):

1. checks Docker,
2. finds a free port for the web app (asks if 8080 is taken),
3. records your `id -u`/`id -g` so `./data` stays owned by you,
4. sizes the memory limit from your RAM,
5. stores your LAN IP for Bedrock NetherNet and offers host networking on Linux,
6. writes `.env` and runs `docker compose up -d --build`.

Re-run it any time to update. `./deploy.sh --no-start` only writes `.env`; `--port 9000` picks the web port without asking.

Open `http://<host>:8080` (or your port), create the **owner** account and click **New server**.

## Settings in `.env`

| Variable | Default | What it does |
| --- | --- | --- |
| `MCSM_WEB_PORT` | `8080` | Port of the web app |
| `MCSM_JAVA_PORTS` | `25565-25574` | Port range for Java servers (TCP) |
| `MCSM_BEDROCK_PORTS` | `19132-19141` | Port range for Bedrock servers and Geyser (UDP, plus TCP for NetherNet signaling) |
| `MCSM_DATA_DIR` | `./data` | Where everything is stored |
| `MCSM_ADVERTISE_IP` | (LAN IP) | Address Bedrock NetherNet advertises in bridge networking; `public` uses your public IP |
| `MCSM_MEMORY_LIMIT` | `12g` | Memory cap for the whole container |
| `MCSM_IMAGE`, `MCSM_IMAGE_TAG` | `imfaraz/minecraft-server-manager:latest` | Which image Compose pulls |
| `TZ` | host zone | Timezone for logs, backups and scheduled tasks |
| `PUID`, `PGID` | `1000` | User and group that own `./data` and run every process |

After changing `.env`, run `docker compose up -d`.

## Ports

Docker can only publish ports when the container starts, so Compose publishes the two ranges above and Blockhost assigns ports from them. Widen them if you need more servers. A Bedrock server, and a Java server's cross-play port, each take two ports in a row.

The **Ports** page shows every port and who has it: *In use*, *Assigned* (held by a stopped server), *Shared* or *Free*.

- **Change** gives a server the next free port or one you choose.
- **Share** lets several servers hold the same port, for servers that take turns so players never change the address.
- **Release** makes a stopped server give up its ports; it gets them back on start if they are still free.
- **Assign** hands a free port to a server.

Starting a server whose port is taken opens a dialog: stop the server in the way, move to the next free port, or enter a port. Servers started automatically report the conflict in their console instead.

A port outside the published ranges only works if you publish it yourself, or with host networking.

## Networking: host or bridge

- **Host networking (Linux, recommended).** `deploy.sh` offers it and writes `COMPOSE_FILE=docker-compose.yml:docker-compose.host.yml`. Ports open directly on the host, Bedrock LAN discovery works and NetherNet needs no address mapping.
- **Bridge networking.** Bedrock NetherNet must advertise a reachable address, so Blockhost writes `server-udp-ports=<MCSM_ADVERTISE_IP>:<port>:<port>`. Override per server under Settings → *Advertised IP for NetherNet*. LAN discovery does not cross the Docker bridge; players use *Add Server* with the host IP.

See the [Bedrock guide](Bedrock.md) for more.

## Running as your own user

The container starts as root only to make `/data` writable, then drops to `PUID:PGID` for the manager and every server, so files under `./data` belong to you.

## Memory

`MCSM_MEMORY_LIMIT` caps the whole container. Each Java server's heap (`-Xmx`) is set in its settings; keep 1–2 GB of headroom per Java server, plus about 1 GB per Bedrock server. The System page shows the total against the limit and warns before the out-of-memory killer would act.

## ARM hosts

Bedrock Dedicated Server is x86_64 only. The arm64 image bundles box64 and runs it automatically; Java runs natively. To run everything as x86_64 under emulation instead, uncomment `platform: linux/amd64` in the Compose file.

## Updating Blockhost

- From the published image: `docker compose pull && docker compose up -d`.
- From source: `git pull && ./deploy.sh` (or `docker compose up -d --build`).

Servers that were running start again after the container restarts. Your data in `./data` is kept.

## Publishing your own image

```bash
./publish.sh            # builds amd64 and arm64 with buildx, pushes :<version> and :latest
./publish.sh 0.2.0      # explicit tag
```

The GitHub Actions workflow *Publish Docker image* does the same on demand. It needs the `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` secrets (and optionally a `DOCKERHUB_IMAGE` variable).
