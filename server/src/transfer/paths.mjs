// Which paths the transfer tools may touch. Pure, apart from realpath on the local sandbox.
import { existsSync, realpathSync } from "node:fs";
import { dirname, relative, resolve, sep, isAbsolute, join } from "node:path";
import { ToolError } from "../tools.mjs";

/** The moinens-ai-gen key store: never listed, copied or uploaded. */
const PRIVATE = /^moinens-ai-gen-keys-/i;
export const isPrivate = (path) => path.split("/").some((p) => PRIVATE.test(p));

/** Names Windows would read as something else (8.3 short names, trailing dot or space) or that
 *  Foundry's static server does not show (dot files, so "is it there?" would answer wrongly). */
// a short name is at most eight characters (up to six, "~", a number) and an extension of at most three: "photo~1.png" is a plain name
const BAD_SEGMENT = /[:*?"<>|\0]|^(?=[^.]{3,8}(?:\.|$))[^~]{1,6}~\d+(?:\.[^.]{0,3})?$|[. ]$|^\./;

/** Segments of a Data path without "." and empty ones; null when any of them is not acceptable. */
function segments(input) {
  const parts = String(input ?? "").replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
  return parts.some((p) => BAD_SEGMENT.test(p)) ? null : parts;
}

/** A path inside Foundry's Data folder, normalised; refuses anything that climbs out. */
export function remotePath(input, { empty = false } = {}) {
  const parts = segments(input);
  if (!parts) throw new ToolError(`not a Data path: "${input}" (no "..", short names like NAME~1, leading or trailing dots)`);
  if (!parts.length && !empty) throw new ToolError("give a path inside Data");
  const path = parts.join("/");
  if (isPrivate(path)) throw new ToolError("that folder holds API keys and is not transferred");
  return path;
}

/** Packages hold code that runs in every browser: never written by these tools. */
export function assertWritable(path) {
  if (/^(modules|systems)(\/|$)/i.test(path)) throw new ToolError("modules/ and systems/ are never written by this server");
  if (/^worlds\/[^/]+\/(data|packs)(\/|$)|^worlds\/[^/]+\/world\.json$/i.test(path)) throw new ToolError("world databases are not written as files");
}

const inside = (root, target) => {
  const rel = relative(root, target);
  return !rel || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
/** A relative name that Windows would not read as something else: no streams ("a.txt:x"), device names, trailing dots or spaces. */
export function checkLocalName(input) {
  const parts = String(input ?? "").split(/[\\/]/).filter(Boolean);
  const bad = parts.find((p) => /[:*?"<>|\u0000-\u001f]/.test(p) || /[. ]$/.test(p) && p !== ".." && p !== "." || DEVICE.test(p));
  if (bad) throw new ToolError(`"${String(input).slice(0, 100)}": the name "${bad.slice(0, 60)}" is not a plain file name (no ":" streams, device names, trailing dots or spaces)`);
  return input;
}

/** Resolve a name inside a local folder. Links that lead out of it are refused. */
export function localPath(root, input = "") {
  const base = resolve(root);
  const target = resolve(base, String(input));
  if (!inside(base, target)) throw new ToolError(`"${input}" is outside the files folder ${base}`);
  let probe = target;
  while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
  if (existsSync(base) && !inside(realpathSync(base), realpathSync(probe))) {
    throw new ToolError(`"${input}" leads outside the files folder through a link`);
  }
  return target;
}

/** Is this Data path inside the folder? Windows does not care about letter case. */
export const under = (path, folder) => path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);

/** False when a local file is really the key store reached under another name (link, short name). */
export function reallyPublic(file) {
  try { return !isPrivate(realpathSync.native(file).replace(/\\/g, "/")); } catch { return false; }
}

export const dataUrl = (base, path) => `${base}/${path.split("/").map(encodeURIComponent).join("/")}`;
export const joinData = (dataDir, path) => join(dataDir, ...path.split("/"));

const ASSET = /\.(webp|png|jpe?g|gif|svg|avif|bmp|tiff?|webm|mp4|m4v|mp3|ogg|oga|wav|flac|m4a|opus|aac|pdf|glb|woff2?|ttf|otf)$/i;
/** Served from the Foundry application or from packages, not from the user's Data. */
const NOT_DATA = /^(modules|systems|icons|ui|cards|sounds|fonts)\//i;

/** Data paths that documents point at (fields, and src/href inside HTML). */
export function referencedAssets(value, out = new Set()) {
  if (typeof value === "string") {
    const candidates = value.includes("<") ? [...value.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map((m) => m[1]) : [value];
    for (const raw of candidates) {
      if (raw.length > 400 || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue;
      let decoded = raw.split(/[?#]/)[0];
      try { decoded = decodeURIComponent(decoded); } catch { /* a literal % in a file name */ }
      const path = decoded.includes("\\") ? undefined : segments(decoded)?.join("/");
      if (!path?.includes("/") || !ASSET.test(path) || NOT_DATA.test(path) || isPrivate(path)) continue;
      out.add(path);
    }
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) referencedAssets(v, out);
  }
  return out;
}
