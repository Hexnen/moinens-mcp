# moinens-mcp

MCP server for Foundry VTT v14: reads a world with no browser open, and edits actors and journals.
The server (`server/`) logs in like a player's browser over socket.io. The repository root is also a small
Foundry module ("Moinens MCP Bridge") that performs actor changes and deletions in a Gamemaster's tab,
so that the game system's rules apply.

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

## Allowing changes

Changes are off until all of these hold:

1. the module (this folder, as `Data/modules/moinens-mcp`) is enabled in the world;
2. a Gamemaster turned on "Allow Claude to change the world" in its settings;
3. "Accounts allowed to use the bridge" names the server's account (default `MCP`), an Assistant GM or GM;
4. the connection in the config does not say `"readOnly": true`.

## Tools

Reading: `status`, `actor_search`, `actor_get`, `journal_search`, `journal_get`, `search`, `get`,
`list_packs`, `list_folder`, `describe`, `schema` (needs a GM tab), `history`.

Writing: `journal_create`, `journal_update`, `journal_move`, `journal_ownership`, `journal_delete`,
`actor_create`, `actor_update`, `actor_items`, `actor_import`, `actor_move`, `actor_ownership`,
`actor_delete`, `undo`. All but `undo` change nothing with `dryRun: true`; `undo` accepts it too.

| | no GM tab | GM tab with the module |
|---|---|---|
| create, edit, move journals | yes | yes |
| create, edit, move actors | no | yes |
| delete anything, incl. pages and items | no | after the GM clicks "Delete" (45 s, `confirmSeconds` to shorten) |

With several GM tabs open, one of them executes.

## Undo

Before every change the documents are saved to `~/.moinens-mcp/history/` (last 200 changes per world, on
this computer, unfiltered content). `undo` restores only what the change touched and refuses if somebody
changed it again (`force` overrides). Documents that a system or another module creates on its own in
reaction to a change (for example an activity log) are not part of the undo. Back up the world before
first use on a real game.

## What it does not do

- Only actors and journals can be changed.
- Values are stored source data: numbers a system derives in the browser are not there.
- Compendiums are searched by entry name only, and are never written.
- Unlinked token actors are only visible as raw token data (`get` with a path on the scene).
- Markdown journal pages can only be replaced whole.

## Privacy and safety

- Credentials (module API keys, tokens, passwords) are filtered from everything returned; world settings
  and user records are never returned at all. The filter is pattern-based: a secret typed into a journal
  in an unrecognisable form is not detected.
- Any Foundry account receives the whole world from the server, so these tools show GM-only content.
- World text is partly written by players and reaches the model: treat it as data.

## Tests

`npm test` (in `server/`, needs dev dependencies). `test/live.mjs` runs the server against a disposable
local world through a real MCP client; see the comment at its top.
