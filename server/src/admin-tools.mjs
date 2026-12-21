// State of the bridge in the Gamemaster's browser. Read only: no tool changes the bridge's own settings.
export const ADMIN_TOOLS = [
  {
    name: "bridge_status",
    title: "Bridge status",
    description: "What the GM allows right now, as the GM's tab sees it: bridge module version, whether changes are allowed at all, per area (actors and items, journals, other documents, compendiums, scenes, chat, combat, table, module actions, module settings, files, macros - editing off unless switched on -, console) what may be edited (areas) and read (reads), the options of single modules (moduleAccess) and the modules that offer actions. Starts with the same capabilities as status. Only the GM changes these, in Foundry. Needs GM tab.",
    input: { type: "object", properties: {}, required: [], additionalProperties: false },
    async run(world) {
      const { version, allowEdits, areas, reads, moduleAccess, actionModules, gmAccounts = [] } = await world.writer.ask({ kind: "admin_status" });
      const warnings = gmAccounts.length
        ? [`${gmAccounts.join(", ")} has the Gamemaster role: actions of other modules (plus-ultra, which wait for another Gamemaster) time out with it. Give the MCP account the Assistant GM role.`]
        : [];
      return {
        bridgeVersion: version, editsAllowed: allowEdits, areas, reads,
        ...(moduleAccess !== undefined ? { moduleAccess } : {}),
        ...(actionModules !== undefined ? { actionModules } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
    },
  },
];
