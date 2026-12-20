import "./console.mjs"; // first: the console is captured from here on
import { sync } from "./shared/sync/index.mjs";
import { createBridge, QUERY } from "./bridge.mjs";
import { guardCalls, refresh, registerAdmin } from "./admin.mjs";
import { installRollButtons } from "./roll-request.mjs";
import { registerTargetsQuery } from "./play.mjs";
import { ID } from "./util.mjs";


Hooks.once("init", () => {
  const { BooleanField, StringField } = foundry.data.fields;
  game.settings.register(ID, "allowEdits", {
    name: "MOINENSMCP.AllowEdits.Name", hint: "MOINENSMCP.AllowEdits.Hint",
    scope: "world", config: true, type: new BooleanField({ initial: false }), onChange: refresh,
  });
  game.settings.register(ID, "allowedAccounts", {
    name: "MOINENSMCP.Accounts.Name", hint: "MOINENSMCP.Accounts.Hint",
    scope: "world", config: true, type: new StringField({ initial: "MCP", blank: true }),
  });
  // one executor per user: every tab of the queried user gets the query, only the acting one answers
  const { page } = sync(ID);
  registerAdmin();
  installRollButtons();
  registerTargetsQuery();
  CONFIG.queries[QUERY] = guardCalls(createBridge(page), page);
});
