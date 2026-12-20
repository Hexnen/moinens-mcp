/** Deleting a scene also deletes its combats and explored fog, which the documents alone do not show. */
export async function assertSceneDeletable(scene) {
  const combats = Array.from(game.combats.values?.() ?? game.combats);
  if (combats.some((c) => (c.scene?.id ?? c.scene) === scene.id)) throw new Error(`"${scene.name}" has a combat: deleting the scene would delete it for good`);
  const cls = getDocumentClass("FogExploration");
  const fog = await cls.database.get(cls, { query: { scene: scene.id } });
  if (fog.length) throw new Error(`"${scene.name}" has explored fog of war, which deleting would lose for good`);
}
