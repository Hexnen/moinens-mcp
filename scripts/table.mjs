// Running the table: roll tables, audio, showing journals and images, pause, pings. Core Foundry only.
// Same contract as combat.mjs: reads[kind](data, ctx), writes[kind](data, ctx) -> { result, undo }.
import * as view from "./dialog-view.mjs";
import { assertArea, assertReadArea, readAllowed } from "./admin.mjs";
import { areaOfType } from "./areas.mjs";
import { decoded, fileExists, localPath } from "./files.mjs";
import { matchDocs } from "./match.mjs";
import { heavyFormula } from "./chat.mjs";
import { t, esc, ID } from "./util.mjs";

export const reads = {};
export const writes = {};

const MAX_LISTED = 40;

const row = view.field;
const { warning } = view;
const plain = (html) => String(html ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Ask, then make sure that what was shown is still what would happen. */
async function confirmed(ctx, title, rows, replan, meta) {
  const before = JSON.stringify(replan());
  if (!await ctx.confirm(title, rows, undefined, meta)) throw new Error("not confirmed by the Gamemaster, nothing was done");
  ctx.inTime(); // also refuses when edits or the area were switched off meanwhile
  if (JSON.stringify(replan()) !== before) throw new Error("something changed while the dialog was open, nothing was done");
}

function get(collection, id, what) {
  const doc = collection.get(id);
  if (!doc) throw new Error(`no ${what} "${id}"`);
  return doc;
}

/** Users who are to see something. refs: ids, names, "players", "gm"; default: all players. */
function recipients(refs) {
  const others = [...game.users].filter((u) => u.id !== game.user.id);
  let wanted = others.filter((u) => !u.isGM);
  if (refs !== undefined) {
    if (!Array.isArray(refs) || !refs.length) throw new Error("to: give at least one user, or omit it for all players");
    const found = new Set();
    for (const ref of refs) {
      const key = String(ref).toLowerCase();
      const hits = key === "players" ? wanted
        : key === "gm" || key === "mg" ? others.filter((u) => u.isGM)
          : matchDocs(others, ref);
      if (key !== "players" && key !== "gm" && key !== "mg" && hits.length > 1) throw new Error(`several users match "${ref}": ${hits.map((u) => u.name).join(", ")}`);
      if (!hits.length && key !== "players") throw new Error(`no user "${ref}" (users: ${others.map((u) => u.name).join(", ")})`);
      for (const u of hits) found.add(u);
    }
    wanted = [...found];
  }
  const online = wanted.filter((u) => u.active);
  return { online, offline: wanted.filter((u) => !u.active).map((u) => u.name) };
}

const names = (users) => users.map((u) => u.name).join(", ");

/* ---------- status ---------- */

const percent = (volume) => Math.round(foundry.audio.AudioHelper.volumeToInput(volume ?? 0) * 100);

reads.table_status = () => {
  const active = game.scenes.active;
  return {
    paused: game.paused,
    activeScene: active ? { id: active.id, ...(readAllowed("scenes") ? { name: active.name } : {}), gamemasterViewsIt: canvas?.scene?.id === active.id } : null,
    // playlists are "documents": their names are left out when that area is switched off
    ...(readAllowed("documents")
      ? { playing: [...game.playlists].flatMap((p) => [...p.sounds].filter((s) => s.playing).map((s) => ({ playlist: p.name, sound: s.name, volume: percent(s.volume) }))) }
      : {}),
    users: [...game.users].filter((u) => u.id !== game.user.id).map((u) => ({
      name: u.name, gm: u.isGM, online: u.active, ...(u.active && active ? { onActiveScene: u.viewedScene === active.id } : {}),
    })),
  };
};

/* ---------- roll tables ---------- */

const resultInfo = (r) => ({
  id: r.id, table: r.parent.name, range: r.range, name: r.name || undefined,
  text: cut(plain(r.description), 500) || undefined, document: r.documentUuid || undefined,
});

/** table.roll() follows results into other tables, and writes into any of them that has no formula. */
async function assertRollable(table, seen = new Set()) {
  if (seen.has(table)) return;
  seen.add(table);
  // without a formula Foundry would rewrite the whole table before rolling
  if (!table.formula) throw new Error(`table "${table.name}" has no formula: set one first (doc_update)`);
  // the formula is data of the world: a huge or exploding one would freeze this browser
  if (heavyFormula(table.formula)) throw new Error(`table "${table.name}": its formula "${String(table.formula).slice(0, 100)}" has too many dice (or dice that roll again and again) to be rolled safely from here`);
  for (const r of table.results) {
    if (r.type !== "document" || foundry.utils.parseUuid(r.documentUuid)?.type !== "RollTable") continue;
    const inner = await fromUuid(r.documentUuid);
    if (inner) await assertRollable(inner, seen);
  }
}

/** Documents a chat card names: those the results are, and those linked or embedded in the texts. */
async function linkedDocuments(table, results) {
  const refs = results.flatMap((r) => (r.documentUuid ? [[r.documentUuid, r]] : []));
  for (const source of [table, ...results]) {
    for (const [, kind, ref] of String(source.description ?? "").matchAll(/@(UUID|Embed|Actor|Item|Scene|JournalEntry|Macro|RollTable|Compendium)\[([^\]\s#]+)/g)) {
      refs.push([kind === "UUID" || kind === "Embed" ? ref : `${kind}.${ref}`, source, kind === "Embed"]);
    }
  }
  const found = new Map();
  for (const [uuid, relative, embed] of refs) {
    let doc = null;
    try { doc = await fromUuid(uuid, { relative }); } catch {}
    const key = doc?.uuid ?? uuid;
    found.set(key, { uuid, doc, embedded: embed || !!found.get(key)?.embedded });
  }
  return [...found.values()];
}

writes.table_draw = async (data, ctx) => {
  const table = get(game.tables, data.table, "roll table");
  const chat = data.chat ?? "none";
  if (!["none", "public", "gm"].includes(chat)) throw new Error(`chat is "none", "public" or "gm"`);
  if (chat !== "none" && !data.dryRun) assertArea("chat");
  await assertRollable(table);
  const left = [...table.results].filter((r) => !r.drawn);
  if (!left.length) throw new Error(`every result of "${table.name}" is drawn already (table_reset returns them)`);
  if (data.dryRun) {
    return {
      table: table.name, formula: table.formula, replacement: table.replacement, chat, available: left.length, of: table.results.size,
      results: left.slice(0, MAX_LISTED).map(resultInfo), needsConfirmation: chat === "public",
    };
  }

  // rolled first, so that the Gamemaster agrees to exactly what gets posted; nothing is written by this
  const { roll, results } = await table.roll();
  if (!results.length) throw new Error(`nothing can be drawn from "${table.name}" with ${table.formula}`);
  const state = () => ({
    name: table.name,
    description: table.description,
    top: table.getResultsForRoll(roll.total).map((r) => r.id),
    results: results.map((r) => ({ ...resultInfo(r), drawn: r.drawn })),
  });

  if (chat === "public") {
    const players = [...game.users].filter((u) => !u.isGM);
    const linked = await linkedDocuments(table, results);
    const description = plain(table.description);
    // the card shows the table, the tables the results come from and whatever is linked
    const may = (doc, u) => (doc.documentName && doc.documentName !== "RollTable" ? sees(doc, u) : doc.testUserPermission(u, "OBSERVER"));
    const sources = new Set([table, ...results.map((r) => r.parent)]);
    // an @Embed puts the text itself into the card, not only a link
    const embedded = new Set(linked.flatMap((l) => (l.embedded && l.doc ? [l.doc] : [])));
    const secret = [...new Set([...sources, ...linked.flatMap((l) => l.doc ?? [])])].flatMap((doc) => {
      const without = players.filter((u) => !may(doc, u));
      if (!without.length) return [];
      const also = embedded.has(doc) ? [" and its CONTENTS (embedded in the card)", " i jego TREŚĆ (osadzoną w karcie)"]
        : sources.has(doc) ? [" and the result", " i wynik"] : ["", ""];
      return [warning(t(`These players have no permission to "${doc.name}", they will see its name${also[0]}: ${names(without)}`,
        `Ci gracze nie mają uprawnień do „${doc.name}”, a zobaczą jego nazwę${also[1]}: ${names(without)}`))];
    });
    await confirmed(ctx, t("Claude wants to post a table draw", "Claude chce pokazać losowanie z tabeli"), [
      row(t("Table", "Tabela"), table.name),
      ...(description ? [row(t("Table description", "Opis tabeli"), description)] : []),
      row(t("Roll", "Rzut"), `${table.formula} = ${roll.total}`),
      ...results.map((r) => row(t("Result", "Wynik"), [r.parent === table ? "" : `(${r.parent.name})`, [r.name, plain(r.description)].filter(Boolean).join(": ") || r.documentUuid || r.id].filter(Boolean).join(" "))),
      ...linked.map(({ uuid, doc }) => row(t("Linked document", "Podlinkowany dokument"), doc ? `${doc.name} (${uuid})` : uuid)),
      row(t("Recipients", "Odbiorcy"), t("everyone (public)", "wszyscy (publicznie)")),
      ...secret,
    ], state, { players: true, undo: false });
  }
  ctx.inTime();
  if (chat !== "none") assertArea("chat"); // may have been switched off while the dialog was open

  // what this draw may mark, to put exactly that back
  const candidates = new Set([...left, ...results.filter((r) => !r.drawn)]);
  await table.draw({ roll, results, displayChat: false });
  const marks = {};
  for (const r of candidates) if (r.drawn) (marks[r.parent.id] ??= []).push(r.id);

  let message = null;
  let note;
  if (chat !== "none") {
    try {
      message = await table.toMessage(results, {
        roll,
        // the speaker would otherwise be whatever token the Gamemaster has selected
        messageData: { speaker: { scene: null, actor: null, token: null, alias: "Claude" }, flags: { [ID]: { sent: true } }, ...(chat === "gm" ? { sound: null } : {}) },
        messageOptions: { messageMode: chat },
      });
      if (!message) note = "drawn, but Foundry refused to create the chat message";
    } catch (e) {
      note = `drawn, but the chat message failed: ${e.message}`;
    }
  }
  const undo = Object.keys(marks).length || message ? { kind: "table_undraw", marks, messageId: message?.id ?? null } : null;
  return {
    result: { table: table.name, total: roll.total, results: results.map(resultInfo), chat, ...(message ? { messageId: message.id } : {}), ...(note ? { note } : {}) },
    undo,
  };
};

async function setDrawn(tableId, ids, drawn) {
  const table = game.tables.get(tableId);
  const updates = ids.filter((id) => table?.results.get(id)).map((id) => ({ _id: id, drawn }));
  if (updates.length) await table.updateEmbeddedDocuments("TableResult", updates);
  return updates.length;
}

/** Undo of table_draw. */
writes.table_undraw = async (data, ctx) => {
  if (data.dryRun) return { wouldReturn: data.marks, wouldDelete: data.messageId };
  ctx.inTime();
  if (data.messageId && game.messages.get(data.messageId)) assertArea("chat");
  let returned = 0;
  for (const [id, ids] of Object.entries(data.marks ?? {})) returned += await setDrawn(id, ids, false);
  const message = data.messageId && game.messages.get(data.messageId);
  if (message?.flags?.[ID]?.sent) await message.delete();
  return { result: { returned, ...(message ? { deletedMessage: data.messageId } : {}) }, undo: null };
};

writes.table_reset = async (data, ctx) => {
  const table = get(game.tables, data.table, "roll table");
  const ids = [...table.results].filter((r) => r.drawn).map((r) => r.id);
  if (data.dryRun) return { table: table.name, wouldReturn: ids.length };
  ctx.inTime();
  if (!ids.length) return { result: { table: table.name, note: "nothing was drawn" }, undo: null };
  await table.resetResults();
  return { result: { table: table.name, returned: ids.length }, undo: { kind: "table_mark", table: table.id, ids } };
};

/** Undo of table_reset. */
writes.table_mark = async (data, ctx) => {
  if (data.dryRun) return { wouldMark: data.ids.length };
  ctx.inTime();
  return { result: { marked: await setDrawn(data.table, data.ids, true) }, undo: null };
};

/* ---------- audio ---------- */

const soundState = (s) => ({ playing: !!s.playing, volume: s.volume, pausedTime: s.pausedTime ?? null });
const snapshot = (playlists) => new Map(playlists.map((p) => [p.id, new Map([...p.sounds].map((s) => [s.id, soundState(s)]))]));

/** The sounds that differ between two snapshots, with both states. */
function changedSounds(before, after) {
  const out = [];
  for (const [playlist, sounds] of before) {
    for (const [id, was] of sounds) {
      const now = after.get(playlist)?.get(id);
      if (now && JSON.stringify(was) !== JSON.stringify(now)) out.push({ playlist, id, before: was, after: now });
    }
  }
  return out;
}

const soundRow = (playlist, sound, volume) => row(t("Sound", "Dźwięk"), `${playlist.name} → ${sound.name} (${t("volume", "głośność")} ${percent(volume ?? sound.volume)}%)`);
const stopRow = (playlist, sound) => row(t("Stops", "Zatrzyma się"), `${playlist.name} → ${sound.name}`);
const heardWarning = () => warning(t("Everyone at the table will hear this and see the names of the playing playlist and sounds.",
  "Wszyscy przy stole to usłyszą i zobaczą nazwy grającej playlisty i utworów."));

/** What one request means: the sounds it names, and how to carry it out. */
function audioPlan(data) {
  const { action } = data;
  if (!["play", "stop", "next", "previous", "volume"].includes(action)) throw new Error(`unknown action "${action}"`);
  const playlist = data.playlist ? get(game.playlists, data.playlist, "playlist") : null;
  if (!playlist && action !== "stop") throw new Error(`${action} needs a playlist`);
  if (!playlist) {
    const playing = [...game.playlists].filter((p) => [...p.sounds].some((s) => s.playing));
    return {
      playlists: playing, ask: false, sounds: playing.flatMap((p) => [...p.sounds].filter((s) => s.playing).map((s) => [p, s])),
      run: async () => { for (const p of playing) await p.stopAll(); },
    };
  }
  const sound = data.sound ? get(playlist.sounds, data.sound, "sound") : null;
  const all = [...playlist.sounds];
  const playing = all.filter((s) => s.playing);
  const pairs = (list) => list.map((s) => [playlist, s]);
  const M = CONST.PLAYLIST_MODES;
  const ordered = playlist.mode === M.SEQUENTIAL || playlist.mode === M.SHUFFLE;

  if (action === "volume") {
    if (typeof data.volume !== "number" || !(data.volume >= 0 && data.volume <= 100)) throw new Error("volume is a number from 0 to 100");
    const volume = foundry.audio.AudioHelper.inputToVolume(data.volume / 100);
    const targets = sound ? [sound] : all;
    if (!targets.length) throw new Error(`playlist "${playlist.name}" has no sounds`);
    return {
      playlists: [playlist], sounds: pairs(targets), volume,
      ask: targets.some((s) => s.playing && volume > s.volume),
      run: () => playlist.updateEmbeddedDocuments("PlaylistSound", targets.map((s) => ({ _id: s.id, volume }))),
    };
  }
  if (action === "stop") {
    const targets = sound ? [sound] : playing;
    return { playlists: [playlist], sounds: pairs(targets), ask: false, run: () => (sound ? playlist.stopSound(sound) : playlist.stopAll()) };
  }
  if (action === "play") {
    // a sequential or shuffled playlist plays one track: starting another stops the one that plays
    const stopped = (to) => (ordered ? pairs(playing.filter((s) => to.every((x) => x.id !== s.id))) : []);
    if (sound) return { playlists: [playlist], sounds: pairs([sound]), stops: stopped([sound]), ask: true, run: () => playlist.playSound(sound) };
    if (playlist.mode === M.DISABLED) throw new Error(`"${playlist.name}" is a soundboard: name the sound to play`);
    if (!all.length) throw new Error(`playlist "${playlist.name}" has no sounds`);
    const first = all.find((s) => s.pausedTime) ?? playlist.sounds.get(playlist.playbackOrder[0]);
    const starts = playlist.mode === M.SIMULTANEOUS ? all : [first];
    return { playlists: [playlist], sounds: pairs(starts), stops: stopped(starts), ask: true, run: () => playlist.playAll() };
  }
  if (sound) throw new Error(`${action} takes no sound`);
  if (!ordered) throw new Error(`"${playlist.name}" has no track order (only sequential and shuffled playlists have next/previous)`);
  if (!playing.length) throw new Error(`"${playlist.name}" is not playing`);
  const order = playlist.playbackOrder;
  const step = action === "next" ? 1 : -1;
  const to = playlist.sounds.get(order[(order.indexOf(playing[0].id) + step + order.length) % order.length]);
  return { playlists: [playlist], sounds: pairs([to]), stops: pairs(playing.filter((s) => s.id !== to.id)), ask: true, run: () => playlist.playNext(undefined, { direction: step }) };
}

/** Sounds about to start: one without an audio file plays nothing (refused), one whose local file is gone is only warned about. */
async function audioFiles(plan, action) {
  if (!["play", "next", "previous"].includes(action)) return [];
  const warnings = [];
  for (const [, s] of plan.sounds) {
    if (s.path === null || s.path === "") throw new Error(`sound "${s.name}" has no audio file: nothing would play`);
    const local = typeof s.path === "string" ? localPath(s.path) : null;
    if (local && !await fileExists(local)) warnings.push(`sound "${s.name}": no file "${s.path}" in Foundry's data, it will stay silent`);
  }
  return warnings;
}

writes.table_sound = async (data, ctx) => {
  const plan = audioPlan(data);
  const listed = plan.sounds.map(([p, s]) => ({ playlist: p.name, sound: s.name, volume: percent(plan.volume ?? s.volume) }));
  const warnings = await audioFiles(plan, data.action);
  if (data.dryRun) return { action: data.action, sounds: listed, ...(warnings.length ? { warnings } : {}), needsConfirmation: plan.ask };
  if (data.action === "stop" && !plan.sounds.length) return { result: { note: "nothing was playing" }, undo: null };
  if (plan.ask) {
    const titles = { play: ["play", "włączyć"], next: ["switch to the next track of", "przełączyć na następny utwór"], previous: ["switch back a track of", "cofnąć utwór"], volume: ["turn up", "pogłośnić"] };
    const [en, pl] = titles[data.action];
    await confirmed(ctx, t(`Claude wants to ${en} audio`, `Claude chce ${pl} (dźwięk)`),
      [...plan.sounds.map(([p, s]) => soundRow(p, s, plan.volume)), ...(plan.stops ?? []).map(([p, s]) => stopRow(p, s)), ...warnings.map((w) => warning(w)), heardWarning()],
      () => { const p = audioPlan(data); return [p.sounds.map(([, s]) => [s.id, s.name, s.volume, s.playing]), (p.stops ?? []).map(([, s]) => s.id)]; });
  }
  ctx.inTime();
  const before = snapshot(plan.playlists);
  let error;
  try {
    await plan.run();
  } catch (e) {
    error = e;
  }
  const changed = changedSounds(before, snapshot(plan.playlists));
  if (error && !changed.length) throw error;
  return {
    result: { action: data.action, sounds: listed, ...(warnings.length ? { warnings } : {}), ...(error ? { ok: false, error: error.message, warning: "only part may have been applied" } : {}) },
    undo: changed.length ? { kind: "table_audio", sounds: changed, confirm: true } : null,
  };
};

/** Undo of table_sound: the touched sounds go back to how they were. */
writes.table_audio = async (data, ctx) => {
  const plan = () => data.sounds.flatMap((c) => {
    const playlist = game.playlists.get(c.playlist);
    const sound = playlist?.sounds.get(c.id);
    return sound ? [{ ...c, doc: playlist, sound }] : [];
  });
  const found = plan();
  // a sound already as it was (an earlier attempt that stopped halfway) is not somebody else's change
  const differs = (c, state) => c.sound.playing !== state.playing || c.sound.volume !== state.volume;
  const moved = found.filter((c) => differs(c, c.after) && differs(c, c.before)).map((c) => c.sound.name);
  if (moved.length && !data.force) throw new Error(`not undone, somebody changed it since: ${moved.join(", ")}. Pass force: true to overwrite.`);
  // one track at a time: tracks started since in such a playlist, next to which one would be started again
  const inTheWay = () => {
    const now = plan();
    const M = CONST.PLAYLIST_MODES;
    return [...new Set(now.filter((c) => c.before.playing && !c.sound.playing && [M.SEQUENTIAL, M.SHUFFLE].includes(c.doc.mode)).map((c) => c.doc))]
      .flatMap((doc) => [...doc.sounds].filter((s) => s.playing && !now.some((c) => c.doc === doc && c.id === s.id)).map((sound) => ({ doc, sound })));
  };
  const assertFree = () => {
    const others = data.force ? [] : inTheWay();
    if (others.length) throw new Error(`not undone, another track was started since: ${others.map((o) => o.sound.name).join(", ")}. Pass force: true to replace it.`);
  };
  assertFree();
  if (data.dryRun) return { wouldRestore: found.map((c) => ({ playlist: c.doc.name, sound: c.sound.name, playing: c.before.playing, volume: percent(c.before.volume) })) };
  const louder = found.filter((c) => c.before.playing && (!c.sound.playing || c.before.volume > c.sound.volume));
  if (louder.length) {
    await confirmed(ctx, t("Claude wants to restore audio", "Claude chce przywrócić dźwięk"),
      [
        // everything the restore writes, not only what gets louder
        ...found.filter((c) => differs(c, c.before)).map((c) => (c.before.playing ? soundRow(c.doc, c.sound, c.before.volume)
          : c.sound.playing ? stopRow(c.doc, c.sound)
            : soundRow(c.doc, c.sound, c.before.volume))),
        ...inTheWay().map((o) => stopRow(o.doc, o.sound)),
        heardWarning(),
      ],
      () => [plan().map((c) => [c.id, c.sound.name, c.sound.playing, c.sound.volume]), inTheWay().map((o) => o.sound.id)]);
  }
  ctx.inTime();
  assertFree();
  const replaced = inTheWay();
  for (const playlist of new Set(found.map((c) => c.doc))) {
    const sounds = [...found.filter((c) => c.doc === playlist).map((c) => ({ _id: c.id, ...c.before })),
      ...replaced.filter((o) => o.doc === playlist).map((o) => ({ _id: o.sound.id, playing: false, pausedTime: null }))];
    const changes = new Map(sounds.map((s) => [s._id, s.playing]));
    const playing = [...playlist.sounds].some((s) => changes.get(s.id) ?? s.playing);
    await playlist.update({ playing, sounds });
  }
  return { result: { restored: found.length }, undo: null };
};

/* ---------- showing things ---------- */

writes.table_show_journal = async (data, ctx) => {
  assertReadArea("journals");
  const force = !!data.force;
  const grant = !!data.grant;
  if (grant && data.grant !== "observer") throw new Error('grant is "observer"');
  if (grant && force) throw new Error("give grant or force, not both");
  // a lasting permission is a change of the journal
  if (grant) (data.dryRun ? assertReadArea : assertArea)("journals");
  const plan = () => {
    const journal = get(game.journal, data.journal, "journal");
    const page = data.page ? get(journal.pages, data.page, "page") : null;
    const { online, offline } = recipients(data.to);
    const allowed = (u) => journal.testUserPermission(u, "OBSERVER") && (!page || page.testUserPermission(u, "OBSERVER"));
    const hidden = online.filter((u) => !allowed(u));
    // Foundry itself would open an entry even for somebody without permission: leave them out here
    const shown = force || grant ? online : online.filter(allowed);
    const grants = !grant ? [] : hidden.flatMap((u) => {
      // a page: the page itself, and the journal only as far as needed to open it
      const wanted = page ? [[journal, "LIMITED", 1], [page, "OBSERVER", 2]] : [[journal, "OBSERVER", 2]];
      return wanted.filter(([doc, level]) => !doc.testUserPermission(u, level)).map(([doc, , level]) => ({ doc, user: u, level }));
    });
    // after a grant of the journal, pages without permissions of their own follow it
    const inherits = (p, u) => grant && !page && (p._source?.ownership?.default ?? p.ownership?.default ?? -1) === -1 && (p.ownership?.[u.id] ?? -1) === -1;
    const granted = (p, u) => grant && p === page && hidden.includes(u);
    const pages = [...(page ? [page] : journal.pages)].filter((p) => shown.some((u) => force || p.testUserPermission(u, "OBSERVER") || inherits(p, u) || granted(p, u)));
    return { journal, page, shown, hidden, offline, pages, grants };
  };
  const now = plan();
  const { journal, page, shown, hidden, offline, grants } = now;
  if (!shown.length) {
    throw new Error(hidden.length
      ? `${names(hidden)}: no permission to see this. Pass force: true to show it anyway (only if the user wants that)`
      : `nobody to show it to${offline.length ? ` (offline: ${offline.join(", ")})` : ""}`);
  }
  const needsConfirmation = grants.length > 0 || shown.some((u) => !u.isGM);
  const LEVELS = { 1: "limited", 2: "observer" };
  const granting = grants.map((g) => `${g.user.name}: ${g.doc === journal ? journal.name : g.doc.name} → ${LEVELS[g.level]}`);
  const summary = {
    journal: journal.name, ...(page ? { page: page.name } : {}), to: shown.map((u) => u.name),
    ...(hidden.length && !grant ? { [force ? "shownWithoutPermission" : "leftOutNoPermission"]: hidden.map((u) => u.name) } : {}),
    ...(grants.length ? { granted: granting } : {}),
    ...(offline.length ? { offline } : {}),
  };
  if (data.dryRun) return { ...summary, pages: now.pages.map((p) => p.name), needsConfirmation, gamemasterAsked: needsConfirmation };
  if (needsConfirmation) {
    await confirmed(ctx, t("Claude wants to show a journal to players", "Claude chce pokazać graczom dziennik"), [
      row(t("Journal", "Dziennik"), journal.name),
      row(page ? t("Page", "Strona") : t("Pages", "Strony"), now.pages.map((p) => p.name).join(", ") || "—"),
      row(t("Recipients", "Odbiorcy"), names(shown)),
      ...(grants.length ? [warning(t(`Permission to read is granted and stays: ${granting.join("; ")}`, `Zostaną nadane trwałe uprawnienia: ${granting.join("; ")}`))] : []),
      ...(hidden.length && force ? [warning(t(`HIDDEN from these users by its permissions, they will see it anyway: ${names(hidden)}`,
        `UKRYTE przed nimi przez uprawnienia, a mimo to zobaczą: ${names(hidden)}`))] : []),
      ...(hidden.length && !force && !grant ? [row(t("Left out (no permission)", "Pominięci (brak uprawnień)"), names(hidden))] : []),
    ], () => { const p = plan(); return [p.journal.name, p.page?.name, p.pages.map((x) => [x.id, x.name]), p.shown.map((u) => u.id), p.hidden.map((u) => u.id), p.grants.map((g) => [g.doc.id, g.user.id, g.level])]; }, { players: true, undo: false });
  }
  ctx.inTime();
  // never with an empty list: the server would take it as "everybody"
  const restore = [];
  try {
    for (const doc of new Set(grants.map((g) => g.doc))) {
      const before = foundry.utils.deepClone(doc._source.ownership);
      await doc.update(Object.fromEntries(grants.filter((g) => g.doc === doc).map((g) => [`ownership.${g.user.id}`, g.level])));
      restore.push({ doc, page: doc === journal ? null : doc.id, ownership: before, after: foundry.utils.deepClone(doc._source.ownership) });
    }
    await foundry.documents.collections.Journal.show(page ?? journal, { force, users: shown.map((u) => u.id) });
  } catch (e) {
    // a failed request records no undo: take the permissions back now
    for (const r of restore) await r.doc.update({ ownership: r.ownership }, { recursive: false, diff: false });
    throw e;
  }
  return { result: summary, undo: restore.length ? { kind: "table_revoke_journal", journal: journal.id, restore: restore.map(({ doc, ...r }) => r), confirm: true } : null };
};

/** The undo of a granted permission: the journal's and pages' ownership as it was before. */
writes.table_revoke_journal = async (data, ctx) => {
  (data.dryRun ? assertReadArea : assertArea)("journals");
  const journal = get(game.journal, data.journal, "journal");
  const found = data.restore.map((r) => ({ ...r, doc: r.page ? journal.pages.get(r.page) : journal })).filter((r) => r.doc);
  const same = (a, b) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());
  if (!data.force && found.some((r) => !same(r.doc._source.ownership, r.after))) throw new Error("not undone, the permissions were changed since. Pass force: true to overwrite.");
  if (data.dryRun) return { journal: journal.name, restores: found.map((r) => r.doc.name), gamemasterAsked: true };
  // the permissions are replaced as a whole: say for whom that changes what
  const LEVEL = { [-1]: t("default", "domyślne"), 0: t("none", "brak"), 1: t("limited", "ograniczony"), 2: t("observer", "obserwator"), 3: t("owner", "właściciel") };
  const who = (id) => (id === "default" ? t("all players", "wszyscy gracze") : [...game.users].find((u) => u.id === id)?.name ?? id);
  const differences = (r) => {
    const now = r.doc._source.ownership ?? {};
    return [...new Set([...Object.keys(now), ...Object.keys(r.ownership ?? {})])]
      .filter((id) => now[id] !== r.ownership?.[id])
      .map((id) => `${who(id)}: ${LEVEL[now[id] ?? -1]} → ${LEVEL[r.ownership?.[id] ?? -1]}`).join("; ");
  };
  await confirmed(ctx, t("Claude wants to take a permission back", "Claude chce cofnąć uprawnienia"),
    [row(t("Journal", "Dziennik"), journal.name), ...found.map((r) => row(r.doc.name, differences(r) || t("no change", "bez zmian")))],
    () => found.map((r) => r.doc._source.ownership), { undo: false });
  for (const r of found) await r.doc.update({ ownership: r.ownership }, { recursive: false, diff: false });
  return { result: { journal: journal.name, restored: found.map((r) => r.doc.name) }, undo: null };
};

const extensionOk = (path) => {
  const ext = path.split(".").pop().toLowerCase();
  return Object.hasOwn(CONST.IMAGE_FILE_EXTENSIONS, ext) || Object.hasOwn(CONST.VIDEO_FILE_EXTENSIONS, ext);
};

/** A file of this Foundry (user data or core), never a URL. Returns the path as stored. */
function checkPath(path) {
  if (typeof path !== "string" || !path.trim()) throw new Error("no image path");
  const clean = localPath(path);
  if (!clean) throw new Error(`only files stored in Foundry can be shown, not "${cut(path, 200)}"`);
  if (!extensionOk(clean)) throw new Error(`"${cut(path, 200)}" is not an image or video file`);
  return clean;
}

/** World documents that use this file as their picture. */
function usersOfImage(path) {
  const same = (src) => !!src && decoded(src.replace(/^\//, "")) === decoded(path);
  return [
    ...[...game.actors, ...game.items].filter((d) => same(d.img)),
    ...[...game.journal].flatMap((j) => [...j.pages]).filter((p) => same(p.src)),
  ];
}

const sees = (doc, user) => (doc.documentName === "JournalEntryPage"
  ? doc.parent.testUserPermission(user, "OBSERVER") && doc.testUserPermission(user, "OBSERVER")
  : doc.testUserPermission(user, "LIMITED"));

async function imageSource(data) {
  if (!data.uuid === !data.path) throw new Error("give either path or uuid");
  if (data.path) return { src: checkPath(data.path), docs: null };
  const doc = await fromUuid(data.uuid);
  if (!doc) throw new Error(`no document "${data.uuid}"`);
  assertReadArea(areaOfType(doc.documentName));
  if (doc.pack) assertReadArea("compendiums");
  if (!["Actor", "Item", "JournalEntryPage", "RollTable"].includes(doc.documentName)) {
    throw new Error(`the picture of a ${doc.documentName} cannot be taken from its uuid: give the file path`);
  }
  const src = doc.documentName === "JournalEntryPage" ? (["image", "video"].includes(doc.type) ? doc.src : null) : doc.img;
  if (!src) throw new Error(`"${doc.name}" has no picture`);
  return { src: checkPath(src), docs: [doc] };
}

writes.table_show_image = async (data, ctx) => {
  const { src, docs } = await imageSource(data);
  if (!await fileExists(src)) throw new Error(`no file "${src}" in Foundry's data`);
  const title = String(data.title ?? "").slice(0, 200);
  const caption = String(data.caption ?? "").slice(0, 500);
  const plan = () => {
    const { online, offline } = recipients(data.to);
    // by uuid: that document; by path: hidden only when every document showing this picture is
    const used = docs ?? usersOfImage(src);
    const hidden = used.length ? online.filter((u) => !used.some((d) => sees(d, u))) : [];
    return { online, offline, hidden, of: used[0]?.name ?? null };
  };
  const now = plan();
  if (!now.online.length) throw new Error(`nobody to show it to${now.offline.length ? ` (offline: ${now.offline.join(", ")})` : ""}`);
  const needsConfirmation = now.online.some((u) => !u.isGM);
  const summary = {
    image: src, to: now.online.map((u) => u.name), ...(title ? { title } : {}), ...(caption ? { caption } : {}),
    ...(now.hidden.length ? { noPermission: now.hidden.map((u) => u.name) } : {}),
    ...(now.offline.length ? { offline: now.offline } : {}),
  };
  if (data.dryRun) return { ...summary, needsConfirmation };
  if (needsConfirmation) {
    const video = Object.hasOwn(CONST.VIDEO_FILE_EXTENSIONS, src.split(".").pop().toLowerCase());
    await confirmed(ctx, t("Claude wants to show players a picture", "Claude chce pokazać graczom obraz"), [
      `<li><${video ? "video muted controls" : "img"} class="mm-shown" src="${esc(src)}">${video ? "</video>" : ""}</li>`,
      row(t("File", "Plik"), src),
      ...(title ? [row(t("Title", "Tytuł"), title)] : []),
      ...(caption ? [row(t("Caption", "Podpis"), caption)] : []),
      row(t("Recipients", "Odbiorcy"), names(now.online)),
      ...(now.hidden.length ? [warning(t(`It belongs to "${now.of}", HIDDEN from these users by its permissions: ${names(now.hidden)}`,
        `Należy do „${now.of}”, co uprawnienia UKRYWAJĄ przed: ${names(now.hidden)}`))] : []),
    ], () => { const p = plan(); return [p.online.map((u) => u.id), p.hidden.map((u) => u.id), p.of]; }, { players: true, undo: false });
  }
  ctx.inTime();
  // no uuid: it would give players the document's name. Never an empty user list: that means everybody.
  foundry.documents.collections.Journal.showImage(src, { users: now.online.map((u) => u.id), title, caption, showTitle: !!title });
  return { result: summary, undo: null };
};

/* ---------- pause and ping ---------- */

writes.table_pause = async (data, ctx) => {
  if (typeof data.paused !== "boolean") throw new Error("paused is true or false");
  const was = game.paused;
  if (data.dryRun) return { paused: was, wouldBe: data.paused, needsConfirmation: was && !data.paused };
  if (was === data.paused) return { result: { paused: was, note: "nothing needed to change" }, undo: null };
  // pausing shows nothing secret and only stops movement; letting the game run again is the Gamemaster's call
  if (!data.paused) {
    await confirmed(ctx, t("Claude wants to unpause the game", "Claude chce wznowić grę"),
      [row(t("Effect", "Skutek"), t("Players will be able to move again.", "Gracze znów będą mogli się ruszać."))], () => game.paused, { players: true, undo: true });
  }
  ctx.inTime();
  game.togglePause(data.paused, { broadcast: true });
  return { result: { paused: data.paused }, undo: { kind: "table_pause", paused: was, confirm: true } };
};

writes.table_ping = async (data, ctx) => {
  const pull = !!data.pull;
  const plan = () => {
    const scene = game.scenes.active;
    if (!scene) throw new Error("there is no active scene");
    if (!canvas?.ready || canvas.scene?.id !== scene.id) throw new Error(`the Gamemaster has to be viewing the active scene${readAllowed("scenes") ? ` "${scene.name}"` : ""} to ping on it`);
    let token = null;
    let point = { x: data.x, y: data.y };
    if (data.token !== undefined) {
      const hits = matchDocs([...scene.tokens], data.token);
      if (hits.length !== 1) throw new Error(hits.length ? `${hits.length} tokens match "${data.token}", use an id: ${hits.map((d) => d.id).join(", ")}` : `no token "${data.token}" on the active scene`);
      token = hits[0];
      const { x, y } = token.getCenterPoint();
      point = { x, y };
    }
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("give a token, or x and y");
    if (!canvas.dimensions.rect.contains(point.x, point.y)) throw new Error("that point is outside the scene");
    const viewing = [...game.users].filter((u) => !u.isGM && u.active && u.viewedScene === scene.id);
    return { scene, token, point: { x: Math.round(point.x), y: Math.round(point.y) }, viewing };
  };
  if (data.zoom !== undefined && !(data.zoom > 0.05 && data.zoom <= 3)) throw new Error("zoom is a scale between 0.05 and 3");
  const now = plan();
  const summary = { ...(readAllowed("scenes") ? { scene: now.scene.name } : {}), ...now.point, ...(now.token ? { token: now.token.name } : {}), pull, seenBy: now.viewing.map((u) => u.name) };
  if (data.dryRun) return { ...summary, needsConfirmation: true };
  await confirmed(ctx, pull ? t("Claude wants to move the players' view", "Claude chce przesunąć widok graczy") : t("Claude wants to ping the map", "Claude chce zaznaczyć miejsce na mapie"), [
    row(t("Scene", "Scena"), now.scene.name),
    row(t("Place", "Miejsce"), now.token ? now.token.name : `x ${now.point.x}, y ${now.point.y}`),
    row(t("Viewing the scene now", "Teraz na tej scenie"), names(now.viewing) || "—"),
    ...(pull ? [row(t("Effect", "Skutek"), t("Their view (and yours) jumps to this place.", "Ich widok (i Twój) przeskoczy w to miejsce."))] : []),
    ...(now.token?.hidden ? [warning(t("This token is HIDDEN: the ping tells players where it is.", "Ten żeton jest UKRYTY: znacznik zdradzi graczom, gdzie jest."))] : []),
  ], () => { const p = plan(); return [p.scene.id, p.point, p.token?.name, p.token?.hidden]; });
  ctx.inTime();
  const styles = CONFIG.Canvas.pings.types;
  // the animation is not waited for
  Promise.resolve(canvas.ping(now.point, { pull, style: pull ? styles.PULL : styles.PULSE, ...(data.zoom ? { zoom: data.zoom } : {}) }))
    .catch((e) => console.warn(`${ID} | ping failed`, e));
  return { result: summary, undo: null };
};
