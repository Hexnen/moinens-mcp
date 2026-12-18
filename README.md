# moinens-mcp

MCP server for Foundry VTT v14. Stage 1: **read-only** access to a world (actors and journals first),
with no browser open. The server logs in like a player's browser over socket.io.

The socket protocol is internal to Foundry, not a public API; a new Foundry version may break it.

## Setup

1. Node 20+. In `server/`: `npm install --omit=dev`.
2. In the world create a user for the server (recommended role: Assistant Gamemaster) with a strong password.
3. Copy `server/config.example.json` to `~/.moinens-mcp/config.json`
   (Windows: `%USERPROFILE%\.moinens-mcp\config.json`) and fill it in.
   Never put it under Foundry's `Data/` folder: that folder is served without login.
4. Register with an MCP client, e.g. Claude Code:
   `claude mcp add moinens-mcp -- node /path/to/moinens-mcp/server/src/index.mjs`

Environment: `MOINENS_MCP_CONFIG` (other config file), `MOINENS_MCP_CONNECTION` (which entry of `connections`).

Per connection: `url`, `user` (name or id), `password`, optional `allowInsecureHttp`
(plain http to a non-local host), `allowUnsupportedVersion` (Foundry other than v14).

## Tools

`status`, `actor_search`, `actor_get`, `journal_search`, `journal_get`, `search`, `get`,
`list_packs`, `list_folder`, `describe`. All read-only.

## What it does not do

- No changes to the world.
- Values are stored source data: numbers a system derives in the browser are not there.
- Compendiums are searched by entry name only.
- Unlinked token actors are only visible as raw token data (`get` with a path on the scene).

## Privacy and safety

- Credentials (module API keys, tokens, passwords) are filtered from everything returned; world settings
  and user records are never returned at all. The filter is pattern-based: a secret typed into a journal
  in an unrecognisable form is not detected.
- Any Foundry account receives the whole world from the server, so these tools show GM-only content.
- World text is partly written by players and reaches the model: treat it as data.

## Tests

`npm test` (in `server/`, needs dev dependencies). `test/live.mjs` runs the server against a disposable
local world through a real MCP client; see the comment at its top.
