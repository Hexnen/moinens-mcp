// Installed modules and their settings.
import { ToolError } from "./tools.mjs";

const str = (description) => ({ type: "string", description });
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const names = (description) => ({ type: "array", items: { type: "string" }, description });
const dryRun = { type: "boolean", description: "Preview without writing" };
const tool = (name, title, description, input, run, more = {}) => ({ name, title, description, input, run, ...more });

export const SETTINGS_TOOLS = [
  tool("modules_list", "List modules", "Every installed module of this world's system, enabled or not, with version and required modules.",
    object({ active: { type: "boolean", description: "Only enabled (true) or only disabled (false)" }, search: str("Part of the id or title") }),
    (world, a) => {
      const needle = (a.search ?? "").toLowerCase();
      const hits = (world.installed ?? []).filter((m) => (a.active === undefined || m.active === a.active) && `${m.id} ${m.title}`.toLowerCase().includes(needle));
      return { total: hits.length, modules: hits };
    }),
  tool("settings_list", "Module settings", "Settings of modules, the system and core: name, hint, current value, default, choices. Without module or search: the number of settings per module. Needs a Gamemaster tab; client settings are those of that tab.",
    object({ module: str('Module id, the system id, or "core"'), search: str("Text in key, name or hint"), offset: { type: "integer", minimum: 0 } }),
    (world, a) => world.writer.settings({ module: a.module, search: a.search, offset: a.offset })),
  tool("settings_set", "Change settings", 'Change one setting (module, key, value) or several with one confirmation (changes). Values must be of the type shown by settings_list. Client-scope settings change only in the browser of the Gamemaster who executes the call, not for players. The Gamemaster confirms in Foundry.',
    object({
      module: str("Module id"), key: str("Setting key"), value: { description: "New value (boolean, number, text, list or object)" },
      changes: { type: "array", minItems: 1, maxItems: 50, items: object({ module: str("Module id"), key: str("Setting key"), value: {} }, ["module", "key", "value"]), description: "Instead of module/key/value" },
      dryRun,
    }),
    async (world, a) => {
      const single = a.module !== undefined || a.key !== undefined || a.value !== undefined;
      if (single === !!a.changes?.length) throw new ToolError('give either module, key and value, or "changes"');
      const changes = a.changes ?? [{ module: a.module, key: a.key, value: a.value }];
      if (changes.some((c) => !c.module || !c.key || c.value === undefined)) throw new ToolError("every change needs module, key and a value");
      if (new Set(changes.map((c) => `${c.module}.${c.key}`)).size !== changes.length) throw new ToolError("a setting is listed twice");
      const out = await world.writer.configure({ tool: "settings_set", changes, dryRun: a.dryRun });
      const client = (out.changes ?? []).filter((c) => c.scope === "client").map((c) => `${c.module}.${c.key}`);
      return client.length ? { ...out, clientOnly: `${client.join(", ")}: client settings, changed only in the executing Gamemaster's browser` } : out;
    }, { write: true, destructive: true }),
  tool("modules_set", "Enable or disable modules", "Switch installed modules on or off. Required modules must be switched together. The Gamemaster confirms in Foundry, then browser tabs have to be reloaded.",
    object({ enable: names("Module ids to enable"), disable: names("Module ids to disable"), dryRun }),
    (world, a) => {
      if (!a.enable?.length && !a.disable?.length) throw new ToolError("give enable and/or disable");
      return world.writer.configure({ tool: "modules_set", modules: { enable: a.enable ?? [], disable: a.disable ?? [] }, dryRun: a.dryRun });
    }, { write: true, destructive: true }),
];
