// The mod's Python helpers (the .py files beside this one), run here or on another machine.
import { createHash } from "crypto";
import { appHome, exec, readTextFile } from "herdr";

const HERE = `${appHome()}/mods/viewer`;
const sources = new Map();

/** A helper's text and a short hash of it, read once. */
export function pythonSource(script) {
  if (!sources.has(script)) {
    const read = readTextFile(`${HERE}/${script}`)
      .then(text => ({ text, hash: createHash("sha256").update(text).digest("hex").slice(0, 12) }));
    read.catch(() => sources.delete(script));
    sources.set(script, read);
  }
  return sources.get(script);
}

// On another machine a helper lives in ~/.cache/herdr-viewer/py/<name>-<hash>.py (relative:
// exec there starts in the home folder), so a call
// sends only its arguments (a picker search runs on every pause in typing). This build's first
// call there copies it in, drops that helper's other versions and runs it, in one process.
const INSTALL = 'p=$1 t=$2; shift 2; mkdir -p "${p%/*}" || exit; for f in "${p%-*}"-*.py; do [ "$f" = "$p" ] || rm -f "$f"; done; printf %s "$t" > "$p.$$" && mv -f "$p.$$" "$p" && exec python3 "$p" "$@"';
const installed = new Set();

/** exec's result for `python3 <script> ...args` on that machine (on: null for this one). */
export async function python(script, args, { on = null, timeout } = {}) {
  if (!on) return exec("python3", [`${HERE}/${script}`, ...args], { timeout });
  const { text, hash } = await pythonSource(script);
  const path = `.cache/herdr-viewer/py/${script.replace(/\.py$/, "")}-${hash}.py`;
  const key = `${on}\0${path}`;
  if (installed.has(key)) {
    const r = await exec("python3", [path, ...args], { on, timeout });
    // Another Herdr with a different build can replace it with its own version.
    if (r.code !== 2 || !r.stderr.includes("can't open file")) return r;
  }
  const r = await exec("sh", ["-c", INSTALL, "py", path, text, ...args], { on, timeout });
  installed.add(key);
  return r;
}
