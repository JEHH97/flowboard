#!/usr/bin/env node
// Regenerates the ten documentation SVGs in ../assets/ from the Archify
// JSON sources beside this file.
//
// Archify (https://github.com/tt-a1i/archify, Apache-2.0) renders the
// editorial preset; this script then adapts the export to Flowboard:
//   1. Colours are remapped to the design tokens in
//      apps/web/src/app/styles.css (deep green / mint, light and dark).
//      Archify has no colour configuration, so the mapping is explicit
//      for its semantic palette and hue-based for the derived tints.
//   2. Embedded font subsets are trimmed to JetBrains Mono latin and
//      latin-ext (the editorial preset never uses Excalifont), and CSS
//      for other presets, viewer interactivity and animation is pruned,
//      which keeps each SVG near 150 KB instead of 210 KB.
//
// Usage:
//   git clone https://github.com/tt-a1i/archify /tmp/archify
//   git -C /tmp/archify checkout 4e9bcf344738873b4ae4601aee8be5a47262ddfa
//   ARCHIFY_DIR=/tmp/archify/archify node docs/diagrams/generate.mjs
//
// ARCHIFY_DIR must contain bin/archify.mjs and bin/export-svg.mjs (in the
// Archify repository that is the archify/ subdirectory). Chrome or
// Chromium must be installed for the SVG export step.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const assetsDir = path.join(here, "..", "assets");
const archifyDir =
  process.env.ARCHIFY_DIR ??
  path.join(os.homedir(), ".agents", "skills", "archify");

for (const bin of ["bin/archify.mjs", "bin/export-svg.mjs"]) {
  if (!fs.existsSync(path.join(archifyDir, bin))) {
    console.error(
      `Archify not found at ${archifyDir} (missing ${bin}).\n` +
        "Clone tt-a1i/archify at the pinned commit and set ARCHIFY_DIR; " +
        "see docs/diagrams/README.md.",
    );
    process.exit(1);
  }
}

const diagrams = [
  ["system-architecture", "architecture"],
  ["realtime-flow", "architecture"],
  ["demo-sandbox", "lifecycle"],
  ["deployment", "architecture"],
  ["auth-email-flow", "architecture"],
];

// --- Colour adaptation ---------------------------------------------------
// Explicit semantic mapping onto Flowboard tokens; everything else
// (derived tints and shades) goes through the hue remap below.

const explicit = {
  light: {
    "#f2eee5": "#f4f7f3", // --bg
    "#fbf8f1": "#ffffff", // --surface
    "#fffdf8": "#ffffff",
    "#242018": "#17231f", // --ink
    "#585145": "#3e4c45", // --ink-soft
    "#40392f": "#3e4c45",
    "#6f6658": "#52645a", // muted, darkened for AA on tinted cards
    "#796f60": "#5f6f66", // --muted
    "#a09788": "#71847a",
    "#8a806f": "#66796d", // arrows
    "#746b5e": "#5f6f66", // external
    "#287e84": "#176c52", // frontend -> --accent
    "#267a80": "#176c52",
    "#397b53": "#12573f", // backend -> --accent-strong
    "#765d86": "#49685a", // database -> slate green
    "#9a671f": "#8a5a00", // cloud -> --warning
    "#ad4b25": "#8a5a00", // messagebus -> warning family
    "#bb4c23": "#12573f", // emphasis -> --accent-strong
    "#9e463f": "#b3261e", // security -> --danger
    "#eef1ea": "#e2f0e7", // frontend card -> --accent-soft
    "#eff0e8": "#e7f2ea", // backend card
    "#f4f0ec": "#edf2ec", // database card -> --surface-muted
    "#f6f1e7": "#f6efdd", // cloud card
    "#f6eee5": "#f7ecd9", // messagebus card
    "#f3f0e8": "#edf2ec", // external card
    "#f6efe8": "#fbeae8", // security card -> --danger-soft
    "#d8d0c2": "#dde6dd", // grid -> --line
    "#c4b9a6": "#c3d2c5", // panel border -> --line-strong
    "#b8aa94": "#b9cabd", // lane stroke
  },
  dark: {
    "#181611": "#101613", // --bg
    "#231f18": "#171e1a", // --surface
    "#302a20": "#1d2620", // --surface-raised
    "#f4eddf": "#e8efe9", // --ink
    "#eee5d5": "#e8efe9",
    "#cbc1af": "#c4d2c7", // --ink-soft
    "#b9ae9b": "#aebfb2", // muted, lightened for AA
    "#b8ad99": "#9db0a2", // external -> --muted
    "#9d917e": "#9db0a2",
    "#776e60": "#71847a",
    "#948978": "#8fa398", // arrows / edge labels
    "#726957": "#5d7264", // lane stroke
    "#625a4a": "#3a4a3e", // panel border -> --line-strong
    "#39342a": "#28332b", // grid -> --line
    "#7fc6c7": "#4cc38a", // frontend -> --accent
    "#8fc29e": "#6fd3a3", // backend -> --accent-strong
    "#c0a4d0": "#a8c3ae", // database -> pale slate green
    "#d8ad68": "#d9b45c", // cloud -> --warning family
    "#df946f": "#e0a458", // messagebus -> warning family
    "#dd6b3d": "#6fd3a3", // emphasis -> --accent-strong
    "#df9085": "#f2b8b5", // security -> --danger
  },
};

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return [r, g, b].map((v) => Math.round((v + m) * 255));
}

// Move every remaining colour into Flowboard's green family (or the
// warning/danger families for warm semantics), preserving lightness so
// tints, shades and contrast relationships survive.
function remapRgb(r, g, b) {
  const [h, s, l] = rgbToHsl(r, g, b);
  if (l > 0.985 || l < 0.015) return [r, g, b];
  let nh, ns;
  if (s < 0.09) {
    nh = 145;
    ns = Math.min(s + 0.03, 0.12);
  } else if (h >= 170 && h < 215) {
    nh = 158;
    ns = s * 0.72;
  } else if (h >= 110 && h < 170) {
    nh = 152;
    ns = s * 0.85;
  } else if (h >= 215 && h < 330) {
    nh = 150;
    ns = Math.min(s * 0.42, 0.2);
  } else if (h >= 18 && h < 60) {
    nh = 38;
    ns = s * 0.78;
  } else if (h < 18 || h >= 330) {
    nh = 6;
    ns = s * 0.72;
  } else {
    nh = 145;
    ns = s * 0.7;
  }
  return hslToRgb(nh, ns, l);
}

const hex = (n) => n.toString(16).padStart(2, "0");

function adaptColours(svg, theme) {
  const map = explicit[theme];
  svg = svg.replace(/#[0-9a-fA-F]{6}\b/g, (m) => {
    const hit = map[m.toLowerCase()];
    if (hit) return hit;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(m.slice(i, i + 2), 16));
    const [nr, ng, nb] = remapRgb(r, g, b);
    return `#${hex(nr)}${hex(ng)}${hex(nb)}`;
  });
  const fills =
    theme === "light"
      ? {
          frontend: "23,108,82",
          backend: "18,87,63",
          database: "73,104,90",
          cloud: "138,90,0",
          security: "179,38,30",
          messagebus: "138,90,0",
          external: "95,111,102",
        }
      : {
          frontend: "76,195,138",
          backend: "111,211,163",
          database: "168,195,174",
          cloud: "217,180,92",
          security: "242,184,181",
          messagebus: "224,164,88",
          external: "157,176,162",
        };
  for (const [kind, rgb] of Object.entries(fills)) {
    svg = svg.replace(
      new RegExp(`--${kind}-fill:\\s*rgba\\([^)]+\\)`, "g"),
      `--${kind}-fill: rgba(${rgb},${theme === "light" ? "0.1" : "0.16"})`,
    );
  }
  svg = svg.replace(
    /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)/g,
    (m, r, g, b, a) => {
      const [nr, ng, nb] = remapRgb(+r, +g, +b);
      return `rgba(${nr},${ng},${nb},${a})`;
    },
  );
  return svg;
}

// --- Font subset trimming ------------------------------------------------

function trimFonts(svg) {
  // Drop viewer/third-party comments; keep the JetBrains Mono OFL text
  // (minus the subset hash list, which the trimming below invalidates).
  svg = svg.replace(
    /<metadata id="archify-software-notices">[\s\S]*?<\/metadata>/,
    "<metadata>Generated with Archify (Apache-2.0), " +
      "https://github.com/tt-a1i/archify; JetBrains Mono under the " +
      "SIL Open Font License 1.1 (full text in the style comment).</metadata>",
  );
  svg = svg.replace(/\/\*[\s\S]*?\*\//g, (block) =>
    block.includes("SIL OPEN FONT LICENSE")
      ? block.replace(/^.*sha256.*$/gm, "")
      : "",
  );
  return svg.replace(/@font-face\s*\{[^}]*\}/g, (block) => {
    if (block.includes("Excalifont")) return "";
    const range = block.match(/unicode-range:\s*([^;]+);/)?.[1] ?? "";
    const keep =
      range.startsWith("U+0000-00FF") || range.startsWith("U+0100-02BA");
    return keep ? block : "";
  });
}

// --- CSS pruning ---------------------------------------------------------
// The export carries the whole viewer's stylesheet: every preset,
// focus/trace interactivity, toolbar and trace animation. GitHub renders
// a static image, so rules that cannot match this editorial diagram are
// dropped. Geometry, text and the editorial rules are untouched.

function pruneCss(svg) {
  const body = svg.replace(/<style>[\s\S]*?<\/style>/g, "");
  const usedClasses = new Set();
  for (const m of body.matchAll(/class="([^"]+)"/g)) {
    for (const c of m[1].split(/\s+/)) usedClasses.add(c);
  }
  const interactive =
    /intent-trace|data-focus|data-reach|relationship-preview|toolbar|reader-|:hover|cursor:/;
  return svg.replace(/<style>([\s\S]*?)<\/style>/g, (_, css) => {
    const kept = [];
    let keyframeDepth = 0;
    for (const line of css.split("\n")) {
      if (keyframeDepth > 0) {
        keyframeDepth += (line.match(/\{/g) ?? []).length;
        keyframeDepth -= (line.match(/\}/g) ?? []).length;
        continue;
      }
      if (line.includes("@keyframes")) {
        keyframeDepth =
          (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
        continue;
      }
      if (
        /data-preset="(?!editorial")/.test(line) &&
        !line.includes('data-preset="editorial"')
      ) {
        continue;
      }
      const selector = line.split("{")[0];
      if (interactive.test(selector)) continue;
      const classes = [...selector.matchAll(/\.([A-Za-z][\w-]*)/g)].map(
        (m) => m[1],
      );
      if (classes.length && !classes.some((c) => usedClasses.has(c))) {
        continue;
      }
      kept.push(
        line.replace(/animation:[^;}]+;?/g, "").replace(/cursor:[^;}]+;?/g, ""),
      );
    }
    return `<style>${kept.join("\n")}</style>`;
  });
}

// --- Render --------------------------------------------------------------

function run(args, label) {
  const res = spawnSync("node", args, {
    encoding: "utf8",
    env: { ...process.env, ARCHIFY_UPDATE_CHECK_DISABLED: "1" },
  });
  if (res.status !== 0) {
    console.error(`${label} failed:\n${res.stdout}\n${res.stderr}`);
    process.exit(1);
  }
  return res.stdout;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flowboard-diagrams-"));
try {
  for (const [name, type] of diagrams) {
    const source = path.join(here, `${name}.json`);
    const html = path.join(tmp, `${name}.html`);
    run(
      [
        path.join(archifyDir, "bin/archify.mjs"),
        "finalize",
        type,
        source,
        html,
        "--quality",
        "showcase",
        "--json",
      ],
      `finalize ${name}`,
    );
    for (const theme of ["light", "dark"]) {
      const raw = path.join(tmp, `${name}-${theme}.svg`);
      run(
        [path.join(archifyDir, "bin/export-svg.mjs"), html, raw, theme],
        `export ${name} ${theme}`,
      );
      const svg = pruneCss(
        trimFonts(adaptColours(fs.readFileSync(raw, "utf8"), theme)),
      );
      const out = path.join(assetsDir, `${name}-${theme}.svg`);
      fs.writeFileSync(out, svg);
      console.log(`${name}-${theme}.svg  ${(svg.length / 1024).toFixed(0)} KB`);
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
