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
  tool("settings_set", "Change a setting", 'Change one setting. The value must be of the type shown by settings_list. The Gamemaster confirms in Foundry.',
    object({ module: str("Module id"), key: str("Setting key"), value: { description: "New value (boolean, number, text, list or object)" }, dryRun }, ["module", "key", "value"]),
    (world, a) => {
      if (a.value === undefined) throw new ToolError("give a value");
      return world.writer.configure({ tool: "settings_set", changes: [{ module: a.module, key: a.key, value: a.value }], dryRun: a.dryRun });
    }, { write: true, destructive: true }),
  tool("modules_set", "Enable or disable modules", "Switch installed modules on or off. Required modules must be switched together. The Gamemaster confirms in Foundry, then browser tabs have to be reloaded.",
    object({ enable: names("Module ids to enable"), disable: names("Module ids to disable"), dryRun }),
    (world, a) => {
      if (!a.enable?.length && !a.disable?.length) throw new ToolError("give enable and/or disable");
      return world.writer.configure({ tool: "modules_set", modules: { enable: a.enable ?? [], disable: a.disable ?? [] }, dryRun: a.dryRun });
    }, { write: true, destructive: true }),
];
