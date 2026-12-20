// State of the bridge in the Gamemaster's browser. Read only: no tool changes the bridge's own settings.
export const ADMIN_TOOLS = [
  {
    name: "bridge_status",
    title: "Bridge status",
    description: "What the Gamemaster allows right now: bridge module version, whether changes are allowed at all, and which areas (actors and items, journals, other documents, compendiums, module settings, scenes, chat, combat, module actions, macros - off unless switched on) are switched on. Only the Gamemaster changes these, in Foundry. Needs a Gamemaster tab.",
    input: { type: "object", properties: {}, required: [], additionalProperties: false },
    async run(world) {
      const { version, allowEdits, areas } = await world.writer.ask({ kind: "admin_status" });
      return { bridgeVersion: version, editsAllowed: allowEdits, areas };
    },
  },
];
