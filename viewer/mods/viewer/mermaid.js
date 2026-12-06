// Mermaid fences → SVG files under the app home, for image().
// GPUI can't draw <foreignObject>, so labels must be plain SVG text (htmlLabels: false).
// Uses a local mermaid-cli when installed, else mermaid.ink once the person agrees (the
// diagram's source leaves this computer).
import { randomUUID } from "crypto";
import { mkdir, readdir, unlink, writeFile } from "fs/promises";
import { exec, readTextFile, writeTextFile, appHome, settings, theme, checking } from "herdr";
import { sweepCache } from "./image.js";

const DIR = "data/mermaid"; // under the app home but outside mods/, so writes never reload a mod

let dirReady;
function ensureDir() {
  return dirReady ??= mkdir(`${appHome()}/${DIR}`, { recursive: true }).catch(e => { dirReady = null; throw e; });
}

let cachedFiles, sweeping;
async function knownCached() {
  if (cachedFiles) return cachedFiles;
  const names = await readdir(`${appHome()}/${DIR}`).catch(() => []);
  return cachedFiles = new Set(names);
}

function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function b64url(s) {
  const bytes = [...unescape(encodeURIComponent(s))].map(c => c.charCodeAt(0)), t = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += t[(n >> 18) & 63] + t[(n >> 12) & 63] + (i + 1 < bytes.length ? t[(n >> 6) & 63] : "") + (i + 2 < bytes.length ? t[n & 63] : "");
  }
  return out;
}
const isSvg = s => typeof s === "string" && s.trimStart().startsWith("<svg") && !s.includes("foreignObject");

// image() rasterises an SVG at the size it declares, and mermaid writes width="100%": give each
// copy its size in pixels (the inline one at 1x, the zoomable window's at 4x).
function sized(svgText) {
  const vb = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svgText);
  if (!vb) return null;
  const w = Number(vb[1]), h = Number(vb[2]);
  const bare = svgText.replace(/<svg([^>]*?)\s(?:width|height|style)="[^"]*"/g, "<svg$1").replace(/<svg([^>]*?)\s(?:width|height|style)="[^"]*"/g, "<svg$1");
  const at = f => bare.replace("<svg", `<svg width="${w * f}" height="${h * f}"`);
  return { w, h, one: at(1), big: at(4) };
}

// mermaid-cli, when installed; diagrams then never leave this computer. An nvm install is only
// on an interactive shell's PATH, not the app's, so a login shell looks too. Looked up once.
// It draws in a headless Chrome; an npm install often skips downloading one, so it uses Google
// Chrome when that's installed.
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let cli, cliLookup;
export function findCli() {
  if (cli !== undefined) return Promise.resolve(cli);
  return cliLookup ??= (async () => {
    const r = await exec("sh", ["-c", 'command -v mmdc || "${SHELL:-/bin/zsh}" -lic "command -v mmdc" 2>/dev/null | tail -n 1']).catch(() => null);
    const path = r?.stdout.trim() ?? "";
    let found = null;
    if (path.startsWith("/")) {
      found = [path];
      if ((await exec("test", ["-x", CHROME]).catch(() => null))?.code === 0) {
        await ensureDir();
        const cfg = `${appHome()}/${DIR}/puppeteer.json`, text = JSON.stringify({ executablePath: CHROME, headless: true });
        await writeTextFile(cfg, text, await readTextFile(cfg).catch(() => null)).catch(() => {});
        found.push("-p", cfg);
      }
    }
    cli = found;
    return cli;
  })();
}

async function runMmdc(cmd, src, abs, cfg, signal) {
  if (signal?.aborted) return null;
  const pidFile = `${abs}.${randomUUID()}.pid`;
  let running = true;
  const killRunning = () => {
    if (!running) return;
    void exec("sh", ["-c", 'pid=$(cat "$1" 2>/dev/null); case $pid in ""|*[!0-9]*) ;; *) kill -TERM "$pid" 2>/dev/null ;; esac', "_", pidFile]).catch(() => {});
  };
  const unregister = signal?.onAbort?.(killRunning);
  try {
    // Write $$ before exec so close/navigation can terminate an in-flight mmdc by exact PID.
    // Its own folder first on PATH: an nvm install runs with that node.
    return await exec("sh", ["-c", 'printf "%s\\n" "$$" > "$1"; shift; PATH="${1%/*}:$PATH" exec "$@"',
      "doc", pidFile, ...cmd, "-i", src, "-o", abs, "-c", cfg, "-b", "transparent"], { timeout: 90000 }).catch(() => null);
  } finally {
    running = false;
    unregister?.();
    await unlink(pidFile).catch(() => {});
  }
}

/** { path, zoom, w, h } for image(), relative to the app home (zoom: the 4x copy), or null
 *  when it can't be drawn; "ask" when only mermaid.ink could draw it and `online` isn't true. */
export async function diagram(code, online = false, { signal } = {}) {
  if (checking() || signal?.aborted) return null;
  // Edge labels sit on the doc's background, opaque: mermaid's half-opaque default lets the
  // line show through the text, as if struck out.
  const config = { theme: settings().dark ? "dark" : "default", htmlLabels: false, flowchart: { htmlLabels: false }, sequence: { htmlLabels: false },
    themeVariables: { edgeLabelBackground: theme().background }, themeCSS: ".edgeLabel rect, .labelBkg { opacity: 1 !important; }" };
  const id = hash(JSON.stringify([code, config])), name = `${id}.svg`, zname = `${id}@4.svg`;
  const rel = `${DIR}/${name}`, abs = `${appHome()}/${rel}`;
  // The sweep can delete names knownCached remembers, such as a zoom SVG never opened: every
  // diagram drawn while it runs lists the folder after it.
  const swept = sweepCache(DIR, "puppeteer.json");
  if (swept) sweeping = swept.then(() => { cachedFiles = null; });
  await sweeping;
  const known = await knownCached();
  const done = async (text, fromCache = false) => {
    const z = sized(text), zrel = `${DIR}/${zname}`;
    if (!z) {
      if (!fromCache) {
        await ensureDir();
        const old = known.has(name) ? await readTextFile(abs).catch(() => null) : null;
        if (old !== text) await writeTextFile(abs, text, old).catch(() => {});
        known.add(name);
      }
      return { path: rel, zoom: rel, w: 800, h: 600 };
    }
    if (fromCache && known.has(zname)) return { path: rel, zoom: zrel, w: z.w, h: z.h };
    await ensureDir();
    for (const [file, fname, svg] of [[rel, name, z.one], [zrel, zname, z.big]]) {
      const old = known.has(fname) ? await readTextFile(`${appHome()}/${file}`).catch(() => null) : null;
      if (old !== svg) await writeTextFile(`${appHome()}/${file}`, svg, old).catch(() => {});
      known.add(fname);
    }
    return { path: rel, zoom: zrel, w: z.w, h: z.h };
  };
  if (known.has(name)) {
    const cached = await readTextFile(abs).catch(() => null);
    if (isSvg(cached)) return done(cached, true);
  }
  const cmd = await findCli();
  if (signal?.aborted) return null;
  if (!cmd && !online) return "ask";
  let svgText = null;
  if (cmd) {
    await ensureDir();
    const src = `${abs}.mmd`, cfg = `${abs}.json`;
    try {
      await writeFile(src, code);
      await writeFile(cfg, JSON.stringify(config));
      const r = await runMmdc(cmd, src, abs, cfg, signal);
      if (signal?.aborted) return null;
      if (r?.code === 0) svgText = await readTextFile(abs).catch(() => null);
    } finally {
      await Promise.all([unlink(src).catch(() => {}), unlink(cfg).catch(() => {})]);
    }
  } else {
    const res = await fetch(`https://mermaid.ink/svg/${b64url(JSON.stringify({ code, mermaid: config }))}`).catch(() => null);
    svgText = res?.ok ? await res.text() : null;
  }
  if (signal?.aborted || !isSvg(svgText)) return null;
  return done(svgText);
}
