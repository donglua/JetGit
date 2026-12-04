/**
 * Captures README screenshots by driving the real frontend in Chrome.
 *
 *   node demo/capture.mjs [--url http://localhost:1420] [--out docs/screenshots]
 *
 * The page runs against `demo/mock/tauri.ts` instead of a Rust backend, so the
 * images can be regenerated without a Tauri build.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
/**
 * `puppeteer-core` is intentionally not a project dependency; it is only needed
 * to regenerate these images. Resolve it from the local install if present,
 * otherwise fall back to `PUPPETEER_CORE` or a global install.
 */
async function loadPuppeteer() {
  const candidates = [
    process.env.PUPPETEER_CORE,
    "puppeteer-core",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const module = await import(candidate);
      return module.default ?? module;
    } catch { /* try the next candidate */ }
  }
  throw new Error(
    "puppeteer-core is required to capture screenshots.\n" +
    "Install it with `pnpm add -D puppeteer-core` (or `npm i -D puppeteer-core`), " +
    "or point PUPPETEER_CORE at its entry file.",
  );
}

const puppeteer = await loadPuppeteer();

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
/** Chrome's binary; override with `CHROME_PATH` when it lives elsewhere. */
const CHROME = process.env.CHROME_PATH
  ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const baseUrl = arg("url", "http://localhost:1420");
const outDir = path.resolve(root, arg("out", "docs/screenshots"));

/** Viewport size of the app itself; window padding and chrome are added around it. */
const SCENES = [
  {
    name: "workbench.png",
    scene: "hero",
    width: 1512,
    height: 900,
    after: async (page) => page.evaluate(() => document.fonts.ready),
  },
  {
    name: "blame.png",
    scene: "blame",
    width: 1512,
    height: 900,
    after: async (page) => {
      // The button lives in the editor toolbar and enables the CodeMirror gutter.
      await page.waitForSelector('[aria-label="Annotate (Blame)"]:not([disabled])', { timeout: 20_000 });
      await page.click('[aria-label="Annotate (Blame)"]');
      await page.waitForFunction(() => document.querySelector(".cm-blameGutter") !== null, { timeout: 20_000 });
      await page.evaluate(() => document.fonts.ready);
      await new Promise((resolve) => setTimeout(resolve, 700));
    },
  },
];

/**
 * Wraps the app in a macOS window: rounded corners, drop shadow, and traffic
 * lights centered in the 44px title bar that the app already reserves for them
 * (`titleBarStyle: "Overlay"` + `pl-20` on the toolbar).
 *
 * The app is laid out at exactly `width` x `height`; `PAD` of background frames
 * it on every side.
 */
const PAD = 34;
const BACKDROP = `radial-gradient(1100px 560px at 14% -8%, #2a3442 0%, transparent 62%),
      radial-gradient(880px 480px at 102% 108%, #332e28 0%, transparent 58%), #121418`;
const TITLEBAR_HEIGHT = 44;
const FRAME_CSS = `
  html {
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    background: transparent !important;
  }
  body {
    display: block !important;
    height: auto !important;
    margin: 0 !important;
    padding: ${PAD}px !important;
    background: BACKGROUND;
  }
  #root {
    display: block !important;
    width: ${"$WIDTH"}px !important;
    height: ${"$HEIGHT"}px !important;
    border-radius: 12px;
    overflow: hidden;
    box-shadow:
      0 0 0 1px rgba(255, 255, 255, 0.075),
      0 0 0 2px rgba(0, 0, 0, 0.45),
      0 30px 70px -14px rgba(0, 0, 0, 0.66),
      0 14px 28px -10px rgba(0, 0, 0, 0.5);
  }
  #demo-traffic-lights {
    position: fixed;
    left: ${PAD + 20}px;
    top: ${PAD + TITLEBAR_HEIGHT / 2 - 6}px;
    display: flex;
    gap: 8px;
    z-index: 9999;
  }
  #demo-traffic-lights span {
    display: block;
    width: 12px;
    height: 12px;
    border-radius: 999px;
    box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.28);
  }
  #demo-traffic-lights .close { background: #ff5f57; }
  #demo-traffic-lights .min   { background: #febc2e; }
  #demo-traffic-lights .zoom  { background: #28c840; }
`;

async function frameWindow(page, { width, height }) {
  await page.evaluate(
    ({ css }) => {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
      const lights = document.createElement("div");
      lights.id = "demo-traffic-lights";
      lights.innerHTML = '<span class="close"></span><span class="min"></span><span class="zoom"></span>';
      document.body.appendChild(lights);
    },
    {
      css: FRAME_CSS
        .replaceAll("$WIDTH", String(width))
        .replaceAll("$HEIGHT", String(height))
        .replace("BACKGROUND", BACKDROP),
    },
  );
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--hide-scrollbars", "--force-color-profile=srgb", "--font-render-hinting=none"],
  });

  for (const spec of SCENES) {
    const page = await browser.newPage();
    await page.setViewport({ width: spec.width + 68, height: spec.height + 68, deviceScaleFactor: 2 });
    page.on("pageerror", (error) => console.error(`[${spec.name}] pageerror: ${error.message}`));
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "error" && !text.includes("404")) console.error(`[${spec.name}] ${text}`);
    });

    const url = `${baseUrl}/demo/index.html?scene=${spec.scene}`;
    await page.goto(url, { waitUntil: "networkidle0", timeout: 90_000 });
    await page.waitForFunction('document.body.dataset.demoReady === "true"', { timeout: 90_000 });
    if (spec.after) await spec.after(page);

    await frameWindow(page, spec);
    await new Promise((resolve) => setTimeout(resolve, 350));

    const shot = path.join(outDir, spec.name);
    await page.screenshot({ path: shot });
    console.log(`captured ${path.relative(root, shot)}`);
    await page.close();
  }

  await browser.close();
}

await main();
