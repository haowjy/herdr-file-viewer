// Mermaid fences → SVG files under the app home, for image().
// GPUI can't draw <foreignObject>, so labels must be plain SVG text (htmlLabels: false).
// Uses a local mermaid-cli when installed, else mermaid.ink once the person agrees (the
// diagram's source leaves this computer).
import { Buffer } from "buffer";
import { createHash, randomUUID } from "crypto";
import { mkdir, readdir, readFile, unlink, writeFile } from "fs/promises";
import { exec, readTextFile, writeTextFile, appHome, settings, theme, checking } from "herdr";
import { sweepCache } from "./image.js";

const DIR = "data/mermaid"; // under the app home but outside mods/, so writes never reload a mod

let dirMade = false;
async function ensureDir() {
  if (dirMade) return;
  await mkdir(`${appHome()}/${DIR}`, { recursive: true });
  dirMade = true;
}

let cachedFiles;
async function knownCached() {
  if (cachedFiles) return cachedFiles;
  const names = await readdir(`${appHome()}/${DIR}`).catch(() => []);
  return cachedFiles = new Set(names);
}

const hash = s => createHash("sha256").update(s).digest("hex").slice(0, 16);
// The runtime's Buffer has no "base64url"; mermaid.ink takes the URL-safe alphabet unpadded.
const b64url = s => Buffer.from(s, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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
// Chrome when that's installed. Only the answer is kept: a lookup another view started dies
// with that view, so nothing may wait on it.
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let cli;
export async function findCli() {
  if (cli !== undefined) return cli;
  // The last line says whether Chrome is there: one process for both questions.
  const r = await exec("sh", ["-c", '{ command -v mmdc || "${SHELL:-/bin/zsh}" -lic "command -v mmdc" 2>/dev/null; } | tail -n 1; if [ -x "$1" ]; then echo chrome; else echo -; fi', "mmdc", CHROME]).catch(() => null);
  const [path = "", chrome] = r?.stdout.trim().split("\n").slice(-2) ?? [];
  let found = null;
  if (path.startsWith("/")) {
    found = [path];
    if (chrome === "chrome") {
      await ensureDir();
      const cfg = `${appHome()}/${DIR}/puppeteer.json`, text = JSON.stringify({ executablePath: CHROME, headless: true });
      await writeTextFile(cfg, text, await readTextFile(cfg).catch(() => null)).catch(() => {});
      found.push("-p", cfg);
    }
  }
  cli = found;
  return cli;
}

async function runMmdc(cmd, src, abs, cfg, signal) {
  if (signal?.aborted) return null;
  const pidFile = `${abs}.${randomUUID()}.pid`;
  let running = true;
  const killRunning = () => {
    if (!running) return;
    void readFile(pidFile, "utf8").then(pid => /^\d+$/.test(pid.trim()) && exec("kill", ["-TERM", pid.trim()])).catch(() => {});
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
  // The sweep can delete names knownCached remembers, such as a zoom SVG never opened: the
  // diagram that started it lists the folder again. One drawn meanwhile that finds its cached
  // SVG gone draws it again.
  const swept = sweepCache(DIR, "puppeteer.json");
  if (swept) { await swept; cachedFiles = null; }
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
