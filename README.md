# Customer 360 MCP Server

Generated with the stable MCP TypeScript SDK 2.4.0 for protocol 2026-07-28.

Run `npm install && npm run build && npm start`. Diagnostics use stderr for stdio safety.

## Testing

Run `npm test` for the generated Vitest suite. For CI reports, run `npm test -- --reporter=junit --outputFile.junit=test-results.xml --coverage --coverage.reporter=lcov --coverage.reporter=text-summary`. The HTTP protocol tests exercise a spawned server process; V8 coverage measures modules imported in the Vitest worker, including the catalog and server modules exercised by unit tests, but does not include the spawned HTTP process.

## Environment variables

Set these before starting the server (see `.env.example` for the blank list).

| Variable | Required for | Where it comes from |
| --- | --- | --- |
| `UPSTREAM_BASE_URL` | Every HTTP-bound tool | The target API's base URL (https://dummyjson.com). |
| `UPSTREAM_TIMEOUT_MS` | Optional: every call to the target API and its token endpoint | How long one call may take, in milliseconds (default 10000); a call that takes longer fails instead of waiting. |

## Calls only through MCP Access

The MCP endpoint (`/mcp`) takes a call only when it came through ForgeSphere MCP Access, which checks grants,
limits and approvals and writes the audit record. MCP Access sends `X-MCP-Access-Token`: a Google ID token
minted with its own workload identity for this server's origin. The server checks that Google signed it, that it
has not expired, that its audience is this server's own origin and that it was issued to one of
`MCP_ACCESS_SERVICE_ACCOUNTS`. Its own credential is still checked after that. The address itself, the MCP
Reference page, `/_inspector/manifest.json` and `/health` stay public.

| Variable | Meaning |
|----------|---------|
| `MCP_ACCESS_SERVICE_ACCOUNTS` | The service accounts MCP Access runs as, comma separated (`none` by default). Until one is set the check is not enforced: the server takes direct calls as before, says so when it starts, and its manifest says `mcpAccess.proof: not configured`. |
| `MCP_DIRECT_ACCESS` | `true` turns the check off, so clients may call this server directly; only its own credential applies (`false` by default). |
| `MCP_ACCESS_AUDIENCES` | Other origins MCP Access may call this server at, comma separated, such as a gateway in front of it. |
| `MCP_ACCESS_CERTS_URL` | Where Google's signing keys are read (`https://www.googleapis.com/oauth2/v3/certs`); changed only for tests. |
| `MCP_ACCESS_ADDRESS` | This server's address in MCP Access (`https://...`, shown in ForgeSphere under MCP Access). When the MCP Reference page is refused because its call did not come through MCP Access, the page shows this address and a connect config to copy. Unset, or not an https address, the page says where to find it. |

## Inspector page (MCP Reference)

Open the server's address in a browser (`/`, or `/mcp` from a browser) to get its MCP Reference, in the
look of the ForgeCatalog API Reference of a deployed microservice: an overview of the server (endpoint,
transport, protocol version, sign-in, health, counts), every tool with its input parameters, output
schema, behaviour hints and a sample `tools/call` request, the resources and prompts, and the lines to
add this server to Claude Code, Codex, Cursor or VS Code. Press **Connect & test** to connect from the
page; each tool then gets a form built from its input schema, and the result (or the raw JSON-RPC)
shows next to it. The page also checks the live lists against the reference. This server has no authentication, so the page connects without a key.

The reference before anyone connects comes from `/_inspector/manifest.json`, written when this server
was generated (the **Open JSON** button shows it), the way a microservice publishes its OpenAPI
description. It holds what an agent sees in `tools/list`, `resources/list` and `prompts/list`, and the
endpoint's path, transport and sign-in kind; never the upstream API, a credential or an environment
value. Set `INSPECTOR_MANIFEST_ENABLED=false` to keep it private: the page then lists only what a
connected user sees.

Agents are not affected: a POST to `/mcp`, a GET that asks for `text/event-stream`, and the health and
metrics paths answer as before. The page's files are part of this project, it makes no request to
any other site, and it is sent with a strict Content-Security-Policy. It calls the endpoint from the
server's own address, which is accepted as an origin besides `MCP_ALLOWED_ORIGINS`.

Set `INSPECTOR_PAGE_ENABLED=false` to turn the page off.
