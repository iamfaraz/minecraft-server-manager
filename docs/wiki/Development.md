# Development

## Layout

```
server/    Fastify + TypeScript API, process supervisor, installers, backups, MCP
  src/routes/      HTTP routes          src/servers/   instances, scheduler, perf, templates
  src/mcp/         MCP tools            src/inventory/ inventories and the Bedrock Bridge link
  src/install/     Java/Bedrock/Geyser  src/api/       permissions and tokens
web/       React + Vite + Tailwind web app (src/pages, src/components, src/lib)
addons/    Blockhost Bridge and Armor HUD (Bedrock add-ons)
native/    reuseaddr.c, preloaded into Bedrock
docs/wiki/ this wiki
```

## Running from source

Node 22 or newer.

```bash
# API on http://localhost:8080; data goes to ./data
cd server && npm install && npm run dev

# Web app with hot reload on http://localhost:5173 (proxies /api and /ws)
cd web && npm install && npm run dev
```

Java servers run on your machine in dev mode (your `java` is detected; missing versions download). Bedrock needs Linux, so test it in the container:

```bash
docker compose up --build
```

If your machine has an older Node, run the checks in a container:

```bash
docker run --rm -v "$PWD":/w -w /w/server node:22-bookworm-slim sh -c 'npm ci && npx tsc --noEmit -p . && npm test'
docker run --rm -v "$PWD":/w -w /w/web node:22-bookworm-slim sh -c 'npm ci && npx tsc -b'
```

## Tests

- `cd server && npm test` runs every `*.test.ts` with Node's test runner, against a temporary data folder. Tests build the real Fastify app and use fake server instances, a fake rclone and a fake Bridge (by emitting its log lines).
- `cd web && npx tsc -b` type-checks the web app; `docker build --target web .` builds it.
- `node addons/armor-hud/test.mjs` checks the Armor HUD.

`server/src/api.test.ts` fails if a new route has no permission in `server/src/api/scopes.ts`; add one when you add a route.

## Changing the Blockhost Bridge

Edit `addons/blockhost-bridge/scripts/main.js`, then:

1. raise `header.version` in `manifest.json` (this makes servers show "update available"),
2. raise the `version` in the script's `ready` event if Blockhost needs to know about a new feature, and check it in `server/src/inventory/bedrock.ts`,
3. stay on the `@minecraft/server` version in the manifest unless you need newer APIs; a higher version stops the Bridge loading on older servers.

## Building images

```bash
docker compose up -d --build     # build and run locally
./publish.sh                     # multi-arch build and push
```
