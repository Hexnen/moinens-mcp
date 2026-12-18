// What the MCP account may see of the chat; used by chat_read and by the generic read tools.
const ASSISTANT = 3;

/** The same rules Foundry applies in the chat log, for the MCP account:
 *  "full" = may read it, "roll" = only that somebody rolled, null = does not exist for us. */
export function visibility(world, message) {
  const me = world.info.userId;
  const whisper = message.whisper ?? [];
  if (message.author === me) return message.blind && !(world.users.get(me)?.role >= ASSISTANT) ? "roll" : "full";
  if (!whisper.length || whisper.includes(me)) return "full";
  return message.rolls?.length ? "roll" : null;
}

/** Secret sections inside a card are for Gamemasters. */
export function stripSecrets(world, html) {
  const content = String(html ?? "");
  if (world.users.get(world.info.userId)?.role >= ASSISTANT) return content;
  return content.replace(/<section\b(?=[^>]*\bsecret\b)(?![^>]*\brevealed\b)[^>]*>[\s\S]*?<\/section>/gi, "");
}

/** A chat message as the generic read tools may show it, or null. */
export function visibleMessage(world, m) {
  const level = visibility(world, m);
  if (!level) return null;
  if (level === "roll") return { _id: m._id, timestamp: m.timestamp, author: m.author, content: "rolled privately, result not visible to this account" };
  return { ...m, content: stripSecrets(world, m.content) };
}
