// File paths taken from a request. Nothing here fetches a path: an address is refused by its text alone,
// and existence is looked up in the Gamemaster's file browser.

/** Percent escapes decoded run by run, so that one broken escape does not leave the others unread. */
export const decoded = (path) => path.replace(/(%[0-9a-f]{2})+/gi, (run) => {
  try { return decodeURIComponent(run); } catch { return run; }
});

/** The path as stored (no leading slash) when it names a file of this Foundry, otherwise null. */
export function localPath(path) {
  if (typeof path !== "string" || /[\\\u0000-\u001f\u007f]/.test(path)) return null;
  // trimmed again: a browser drops the spaces that "/ //host" would leave in front
  const clean = path.trim().replace(/^\/(?!\/)/, "").trim();
  const real = decoded(clean);
  if (!clean || /^\s*([a-z][a-z0-9+.-]*:|\/)/i.test(real) || /[\\?#\u0000-\u001f\u007f]/.test(real) || real.split("/").includes("..")) return null;
  return clean;
}

/** Whether a path accepted by localPath is in user data or in Foundry's own files. */
export async function fileExists(path) {
  // without the permission every browse fails, which must not read as "there is no such file"
  if (globalThis.game?.user?.hasPermission?.("FILES_BROWSE") === false) {
    throw new Error(`cannot check the file "${path}": the account of the Gamemaster tab lacks the permission to browse files (Configure Permissions, "Use File Browser")`);
  }
  const Picker = foundry.applications.apps.FilePicker.implementation;
  const real = decoded(path);
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  for (const source of ["data", "public"]) {
    try {
      const found = await Picker.browse(source, dir);
      if (found.files?.some((f) => decoded(f) === real)) return true;
    } catch {}
  }
  return false;
}
