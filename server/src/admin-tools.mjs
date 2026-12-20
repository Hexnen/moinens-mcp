// State of the bridge in the Gamemaster's browser. Read only: no tool changes the bridge's own settings.
export const ADMIN_TOOLS = [
  {
    name: "bridge_status",
    title: "Bridge status",
    description: "What the Gamemaster allows right now: bridge module version, whether changes are allowed at all, and per area (actors and items, journals, other documents, compendiums, scenes, chat, combat, table, module actions, module settings, files, macros - editing off unless switched on -, console) what may be edited (areas) and read (reads). Only the Gamemaster changes these, in Foundry. Needs a Gamemaster tab.",
    input: { type: "object", properties: {}, required: [], additionalProperties: false },
    async run(world) {
      const { version, allowEdits, areas, reads, gmAccounts = [] } = await world.writer.ask({ kind: "admin_status" });
      const warnings = gmAccounts.length
        ? [`${gmAccounts.join(", ")} has the Gamemaster role: actions of other modules (plus-ultra, which wait for another Gamemaster) time out with it. Give the MCP account the Assistant GM role.`]
        : [];
      return { bridgeVersion: version, editsAllowed: allowEdits, areas, reads, ...(warnings.length ? { warnings } : {}) };
    },
  },
];
