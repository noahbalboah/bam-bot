/**
 * Minimal real-Chrome CDP launcher for BAM bot (same idea as apple-bot BrowserPool).
 */
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";

const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Comet.app/Contents/MacOS/Comet",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
];

function findChrome(): string {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("No Chrome-based browser found");
}

function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const s = net.connect({ port, host: "127.0.0.1" }, () => {
        s.end();
        resolve();
      });
      s.on("error", () => {
        s.destroy();
        if (Date.now() - start > timeoutMs) reject(new Error(`CDP port ${port} not ready`));
        else setTimeout(tryOnce, 200);
      });
    };
    tryOnce();
  });
}

export type BamBrowser = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  process: ChildProcess;
  close: () => Promise<void>;
};

export async function launchBamBrowser(profileDir: string): Promise<BamBrowser> {
  fs.mkdirSync(profileDir, { recursive: true });
  const userDataDir = path.join(profileDir, "_browser-data");
  fs.mkdirSync(userDataDir, { recursive: true });

  const port = 9300 + Math.floor(Math.random() * 200);
  const chrome = findChrome();
  console.log(`[browser] ${path.basename(chrome)} port=${port}`);

  const proc = spawn(
    chrome,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-features=WebAuthentication,WebAuthenticationConditionalUI,WebAuthenticationCable",
      "--window-size=1400,960",
      "--window-position=40,40",
    ],
    { stdio: "ignore", detached: false },
  );

  await waitForPort(port, 20000);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = context.pages()[0] ?? (await context.newPage());

  // On-screen
  try {
    const cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", {
      windowId,
      bounds: { left: 40, top: 40, width: 1400, height: 960, windowState: "normal" },
    });
    await cdp.detach();
  } catch {
    /* */
  }

  return {
    browser,
    context,
    page,
    process: proc,
    close: async () => {
      try {
        await browser.close();
      } catch {
        /* */
      }
      try {
        proc.kill();
      } catch {
        /* */
      }
    },
  };
}
