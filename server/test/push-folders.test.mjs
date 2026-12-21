import { test } from "node:test";
import assert from "node:assert/strict";
import { hostFoldersToDrop } from "../src/transfer/push.mjs";

// Seen live 2026-12-21: a pushed mythicbastionland world had "Mythic Bastionland - Core" and "- Knight" twice: the
// host made them from the system's packFolders when the new world first started, the push then added the world's own.
const host = [
  { _id: "hostCore00000001", name: "Mythic Bastionland - Core", type: "Compendium" },
  { _id: "hostKnight000001", name: "Mythic Bastionland - Knight", type: "Compendium" },
  { _id: "hostActors000001", name: "Some actors", type: "Actor" },
];
const local = [
  { _id: "worldCore0000001", name: "Mythic Bastionland - Core", type: "Compendium" },
  { _id: "worldKnight00001", name: "Mythic Bastionland - Knight", type: "Compendium" },
];
const placement = (folders) => ({ key: "core.compendiumConfiguration", value: JSON.stringify(Object.fromEntries(folders.map((f, i) => [`sys.pack${i}`, { folder: f }]))) });

test("world_push: the host's own compendium folders go when the pushed world brings its placement", () => {
  const dropped = hostFoldersToDrop(host, local, {
    hostSettings: [placement(["hostCore00000001", "hostKnight000001"])],
    localSettings: [placement(["worldCore0000001", "worldKnight00001"])],
  });
  assert.deepEqual(dropped, ["hostCore00000001", "hostKnight000001"]);
});

test("world_push: host compendium folders still in use stay; other folder types and pushed folders are never dropped", () => {
  // the pushed world has no placement of its own: the host's stays in force, so its folders are used
  assert.deepEqual(hostFoldersToDrop(host, local, { hostSettings: [placement(["hostCore00000001", "hostKnight000001"])], localSettings: [] }), []);
  // one host folder still named by the pushed placement
  assert.deepEqual(hostFoldersToDrop(host, local, { localSettings: [placement(["hostKnight000001"])] }), ["hostCore00000001"]);
  // a folder with the same id as a pushed one is the pushed one
  assert.deepEqual(hostFoldersToDrop([{ _id: "worldCore0000001", type: "Compendium" }], local, {}), []);
  // a broken setting value is read as no placement
  assert.deepEqual(hostFoldersToDrop(host, local, { localSettings: [{ key: "core.compendiumConfiguration", value: "{" }] }), ["hostCore00000001", "hostKnight000001"]);
  // a user-scoped value with the same key is not the world's placement
  assert.deepEqual(hostFoldersToDrop(host, local, { localSettings: [{ ...placement(["hostCore00000001"]), user: "u1" }] }), ["hostCore00000001", "hostKnight000001"]);
});
