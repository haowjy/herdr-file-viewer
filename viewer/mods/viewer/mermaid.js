// Mermaid fences → SVG files under the app home, for image().
// GPUI can't draw <foreignObject>, so labels must be plain SVG text (htmlLabels: false).
// Uses a local mermaid-cli when installed, else mermaid.ink once the person agrees (the
// diagram's source leaves this computer).
import { exec, readTextFile, writeTextFile, appHome, settings, theme, checking } from "herdr";

const DIR = "data/mermaid"; // under the app home but outside mods/, so writes never reload a mod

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
let cli;
async function findCli() {
  if (cli === undefined) {
    const r = await exec("sh", ["-c", 'command -v mmdc || "${SHELL:-/bin/zsh}" -lic "command -v mmdc" 2>/dev/null | tail -n 1']).catch(() => null);
    const path = r?.stdout.trim() ?? "";
    cli = null;
    if (path.startsWith("/")) {
      cli = [path];
      if ((await exec("test", ["-x", CHROME])).code === 0) {
        const cfg = `${appHome()}/${DIR}/puppeteer.json`, text = JSON.stringify({ executablePath: CHROME, headless: true });
        await writeTextFile(cfg, text, await readTextFile(cfg).catch(() => null)).catch(() => {});
        cli.push("-p", cfg);
      }
    }
  }
  return cli;
}

/** { path, zoom, w, h } for image(), relative to the app home (zoom: the 4x copy), or null
 *  when it can't be drawn; "ask" when only mermaid.ink could draw it and `online` isn't true. */
export async function diagram(code, online = false) {
  if (checking()) return null;
  // Edge labels sit on the doc's background, opaque: mermaid's half-opaque default lets the
  // line show through the text, as if struck out.
  const config = { theme: settings().dark ? "dark" : "default", htmlLabels: false, flowchart: { htmlLabels: false }, sequence: { htmlLabels: false },
    themeVariables: { edgeLabelBackground: theme().background }, themeCSS: ".edgeLabel rect, .labelBkg { opacity: 1 !important; }" };
  const id = hash(JSON.stringify([code, config])), rel = `${DIR}/${id}.svg`, abs = `${appHome()}/${rel}`;
  const done = async text => {
    const z = sized(text), zrel = `${DIR}/${id}@4.svg`;
    if (!z) return { path: rel, zoom: rel, w: 800, h: 600 };
    for (const [file, svg] of [[rel, z.one], [zrel, z.big]]) {
      const old = await readTextFile(`${appHome()}/${file}`).catch(() => null);
      if (old !== svg) await writeTextFile(`${appHome()}/${file}`, svg, old).catch(() => {});
    }
    return { path: rel, zoom: zrel, w: z.w, h: z.h };
  };
  const cached = await readTextFile(abs).catch(() => null);
  if (isSvg(cached)) return done(cached);
  await exec("mkdir", ["-p", `${appHome()}/${DIR}`]);
  let svgText = null;
  const cmd = await findCli();
  if (cmd) {
    const src = `${abs}.mmd`, cfg = `${abs}.json`;
    await writeTextFile(src, code, await readTextFile(src).catch(() => null));
    await writeTextFile(cfg, JSON.stringify(config), await readTextFile(cfg).catch(() => null));
    // Its own folder first on PATH: an nvm install runs with that node.
    const r = await exec("sh", ["-c", 'PATH="${1%/*}:$PATH" exec "$@"', "doc", ...cmd, "-i", src, "-o", abs, "-c", cfg, "-b", "transparent"], { timeout: 90000 }).catch(() => null);
    if (r?.code === 0) svgText = await readTextFile(abs).catch(() => null);
  } else if (!online) {
    return "ask";
  } else {
    const res = await fetch(`https://mermaid.ink/svg/${b64url(JSON.stringify({ code, mermaid: config }))}`).catch(() => null);
    svgText = res?.ok ? await res.text() : null;
  }
  if (!isSvg(svgText)) return null;
  await writeTextFile(abs, svgText, await readTextFile(abs).catch(() => null)).catch(() => {});
  return done(svgText);
}
