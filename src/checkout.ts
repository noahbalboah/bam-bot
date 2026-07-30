/**
 * Books-A-Million guest checkout bot.
 *
 * Product → config/product.json   (buyit / url / qty)
 * Card    → config/secrets.json   (gitignored)
 *
 *   cd bam-bot && npm start
 *   npm start -- --buyit YOUR_BUYIT_CODE
 *   npm start -- --real
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { launchBamBrowser } from "./browser.js";
import { loadProduct, loadSecrets, rootDir, type SecretsConfig } from "./config.js";

const REAL = process.argv.includes("--real");
const product = loadProduct();
const GUEST: SecretsConfig = loadSecrets();
const BUYIT_URL = product.buyitUrl;
const QTY = product.qty;
const CART_URL = "https://www.booksamillion.com/cart";
const PROFILE = process.env.BAM_PROFILE || path.join(rootDir(), ".profile");
const OUT = path.join(rootDir(), "recordings", `bam-checkout-${Date.now()}.json`);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Step = { t: string; step: string; detail?: string };
type Net = {
  t: string;
  type: "request" | "response";
  method?: string;
  url: string;
  status?: number;
  postData?: string;
  bodySnippet?: string;
};

const steps: Step[] = [];
const network: Net[] = [];

function log(step: string, detail = "") {
  const row = { t: new Date().toISOString(), step, detail };
  steps.push(row);
  console.log(`[${step}] ${detail}`.trim());
}

async function onScreen(page: Page) {
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", {
      windowId,
      bounds: { left: 40, top: 40, width: 1400, height: 960, windowState: "normal" },
    });
    await cdp.detach();
  } catch {
    /* */
  }
}

async function dismissNoise(page: Page) {
  for (const re of [/accept/i, /got it/i, /close/i, /no thanks/i, /not now/i, /agree/i]) {
    const b = page.getByRole("button", { name: re }).first();
    if (await b.isVisible({ timeout: 400 }).catch(() => false)) {
      await b.click().catch(() => {});
      await sleep(300);
    }
  }
  // cookie banners
  const cookie = page.locator("#onetrust-accept-btn-handler, button:has-text('Accept All')").first();
  if (await cookie.isVisible({ timeout: 500 }).catch(() => false)) {
    await cookie.click().catch(() => {});
  }
}

/**
 * Set cart line qty to target (default 2 — BAM often maxes at 2).
 * Tries select/input steppers, then re-hits buyit if still under target.
 */
async function setCartQuantity(page: Page, target: number): Promise<number> {
  const want = Math.min(2, Math.max(1, target));

  const readQty = async () =>
    page.evaluate(() => {
      const sels = [...document.querySelectorAll("select")].filter((s) => {
        const n = `${s.name} ${s.id} ${s.getAttribute("aria-label") || ""} ${s.className}`.toLowerCase();
        return /qty|quantity|quan/i.test(n) || /qty|quantity/i.test(s.closest("tr,li,div")?.textContent || "");
      });
      if (sels[0]) return Number((sels[0] as HTMLSelectElement).value) || 1;
      const inputs = [...document.querySelectorAll('input[type="number"], input[name*="qty" i], input[id*="qty" i], input[name*="quantity" i]')];
      if (inputs[0]) return Number((inputs[0] as HTMLInputElement).value) || 1;
      const m = (document.body?.innerText || "").match(/qty[:\s]*(\d+)|quantity[:\s]*(\d+)/i);
      return Number(m?.[1] || m?.[2] || 1) || 1;
    });

  let qty = await readQty();
  if (qty >= want) {
    log("qty", `already ${qty} (target ${want})`);
    return qty;
  }

  // 1) <select> quantity
  const select = page.locator(
    'select[name*="qty" i], select[id*="qty" i], select[name*="quantity" i], select[aria-label*="qty" i], select[aria-label*="quantity" i]',
  ).first();
  if (await select.isVisible({ timeout: 1500 }).catch(() => false)) {
    // Prefer exact value; fall back to highest available option ≤ want
    const options = await select.locator("option").evaluateAll((opts) =>
      opts.map((o) => ({ value: (o as HTMLOptionElement).value, text: (o.textContent || "").trim() })),
    );
    const numeric = options
      .map((o) => ({ ...o, n: Number(o.value) || Number(o.text) || 0 }))
      .filter((o) => o.n > 0);
    const pick = numeric.find((o) => o.n === want) || [...numeric].reverse().find((o) => o.n <= want);
    if (pick) {
      await select.selectOption(pick.value).catch(() => select.selectOption({ label: String(pick.n) }).catch(() => {}));
      log("qty", `select → ${pick.n}`);
      await sleep(2000);
      // some carts need Update
      const upd = page.getByRole("button", { name: /^update$/i }).first()
        .or(page.locator('input[type="submit"][value*="Update" i]').first());
      if (await upd.isVisible({ timeout: 600 }).catch(() => false)) {
        await upd.click().catch(() => {});
        await sleep(2000);
      }
    }
  }

  qty = await readQty();
  if (qty >= want) return qty;

  // 2) number input
  const input = page.locator(
    'input[type="number"][name*="qty" i], input[type="number"][name*="quantity" i], input[name*="qty" i], input[id*="quantity" i]',
  ).first();
  if (await input.isVisible({ timeout: 800 }).catch(() => false)) {
    const maxAttr = await input.getAttribute("max");
    const maxN = maxAttr ? Number(maxAttr) : want;
    const setTo = Math.min(want, maxN || want);
    await input.fill(String(setTo));
    log("qty", `input → ${setTo}`);
    await input.press("Enter").catch(() => {});
    await sleep(1500);
    const upd = page.getByRole("button", { name: /update/i }).first();
    if (await upd.isVisible({ timeout: 500 }).catch(() => false)) {
      await upd.click().catch(() => {});
      await sleep(2000);
    }
  }

  qty = await readQty();
  if (qty >= want) return qty;

  // 3) + stepper clicks
  const plus = page.getByRole("button", { name: /^\+|increase|more/i }).first()
    .or(page.locator('button[aria-label*="increase" i], button[class*="qty-plus" i], a.qty-plus').first());
  for (let i = qty; i < want; i++) {
    if (!(await plus.isVisible({ timeout: 400 }).catch(() => false))) break;
    await plus.click().catch(() => {});
    log("qty", `stepper + (${i + 1})`);
    await sleep(800);
  }

  qty = await readQty();
  if (qty >= want) return qty;

  // 4) Re-hit buyit once more to bump quantity (some stores stack adds)
  log("qty", `still ${qty} — second buyit to stack`);
  await page.goto(BUYIT_URL, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
  await sleep(2500);
  await page.goto(CART_URL, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
  await sleep(2000);
  qty = await readQty();
  log("qty", `final ${qty} (target ${want}, site max often 2)`);
  return qty;
}

async function siteHealth(page: Page): Promise<"ok" | "challenge" | "origin_down" | "unknown"> {
  const title = await page.title().catch(() => "");
  const body = await page.evaluate(() => (document.body?.innerText || "").slice(0, 400)).catch(() => "");
  const t = `${title} ${body}`;
  if (/error code 522|connection timed out|origin is unreachable|error code 52[0-9]/i.test(t)) return "origin_down";
  if (/just a moment|checking your browser|attention required|cf-browser-verification/i.test(t)) return "challenge";
  if (/booksamillion|shopping cart|checkout|add to cart|buy it/i.test(t)) return "ok";
  return "unknown";
}

async function waitCloudflare(page: Page, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const h = await siteHealth(page);
    if (h === "ok" || h === "unknown") return h;
    if (h === "origin_down") {
      log("origin_down", "Books-A-Million host timed out (Cloudflare 5xx) — will retry");
      return h;
    }
    log("cloudflare", "waiting…");
    await sleep(1500);
  }
  log("cloudflare", "still challenged — complete in browser if needed");
  return siteHealth(page);
}

async function pageSnap(page: Page) {
  return page.evaluate(() => {
    const t = (document.body?.innerText || "").replace(/\s+/g, " ");
    const buttons = [...document.querySelectorAll("button,a,[role=button],input[type=submit]")]
      .map((el) => {
        const e = el as HTMLElement;
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return null;
        const text = (e.textContent || (e as HTMLInputElement).value || "").replace(/\s+/g, " ").trim().slice(0, 60);
        if (!text) return null;
        return {
          text,
          tag: e.tagName,
          test: e.getAttribute("data-test") || e.getAttribute("data-testid") || e.id || e.getAttribute("name") || "",
          href: (e as HTMLAnchorElement).href?.slice(0, 120) || "",
          disabled: (e as HTMLButtonElement).disabled === true,
        };
      })
      .filter(Boolean)
      .slice(0, 40);
    const inputs = [...document.querySelectorAll("input,select,textarea")]
      .slice(0, 50)
      .map((el) => {
        const i = el as HTMLInputElement;
        return {
          tag: el.tagName,
          type: i.type || "",
          name: i.name || "",
          id: (el.id || "").slice(0, 60),
          placeholder: (i.placeholder || "").slice(0, 40),
          autocomplete: i.autocomplete || "",
        };
      })
      .filter((i) => i.name || i.id || i.placeholder);
    return {
      url: location.href,
      title: document.title,
      snippet: t.slice(0, 700),
      emptyCart: /cart is empty|your shopping cart is empty|0 items/i.test(t),
      hasCheckout: /checkout|proceed to checkout|secure checkout/i.test(t),
      placeOrder: /place order|place your order|submit order|complete order|pay now/i.test(t),
      signIn: /sign in|log in/i.test(t) && /password/i.test(t),
      buttons,
      inputs,
    };
  });
}

async function clickFirst(page: Page, names: RegExp[], label: string): Promise<boolean> {
  for (const re of names) {
    const b = page.getByRole("button", { name: re }).first()
      .or(page.getByRole("link", { name: re }).first())
      .or(page.locator(`input[type="submit"][value]`).filter({ hasText: re }).first());
    if (await b.isVisible({ timeout: 1200 }).catch(() => false)) {
      const text = ((await b.textContent().catch(() => "")) || "").trim().slice(0, 50);
      // skip destructive / wrong CTAs
      if (/remove|delete|save for later|continue shopping|create account/i.test(text)) continue;
      await b.scrollIntoViewIfNeeded().catch(() => {});
      await b.click().catch(() => b.click({ force: true }).catch(() => {}));
      log("click", `${label}: ${text || re.toString()}`);
      await sleep(2500);
      return true;
    }
  }
  // data-testid / common BAM patterns
  const alt = page.locator(
    'a[href*="checkout"], button[id*="checkout" i], button[class*="checkout" i], input[value*="Checkout" i], a.checkout, .checkout-button',
  ).first();
  if (await alt.isVisible({ timeout: 800 }).catch(() => false)) {
    await alt.click().catch(() => {});
    log("click", `${label}: alt checkout selector`);
    await sleep(2500);
    return true;
  }
  return false;
}

async function fillIf(page: Page, selectors: string[], value: string, field: string) {
  if (!value) return false;
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    if (await loc.isVisible({ timeout: 600 }).catch(() => false)) {
      await loc.fill("").catch(() => {});
      await loc.fill(value).catch(async () => {
        await loc.click({ clickCount: 3 }).catch(() => {});
        await page.keyboard.type(value, { delay: 20 });
      });
      log("fill", field);
      return true;
    }
  }
  // role / label fallback
  const byLabel = page.getByLabel(new RegExp(field, "i")).first();
  if (await byLabel.isVisible({ timeout: 400 }).catch(() => false)) {
    await byLabel.fill(value).catch(() => {});
    log("fill", `${field} (label)`);
    return true;
  }
  return false;
}

/** Prefer guest checkout over account sign-in when both are offered. */
async function preferGuestCheckout(page: Page) {
  const guest = page.getByRole("button", { name: /guest|continue as guest|checkout as guest|guest checkout/i }).first()
    .or(page.getByRole("link", { name: /guest|continue as guest|checkout as guest/i }).first());
  if (await guest.isVisible({ timeout: 1500 }).catch(() => false)) {
    await guest.click().catch(() => {});
    log("guest", "chose guest checkout");
    await sleep(2000);
    return true;
  }
  // radio / checkbox
  const radio = page.locator('input[type="radio"][value*="guest" i], label:has-text("Guest")').first();
  if (await radio.isVisible({ timeout: 600 }).catch(() => false)) {
    await radio.click().catch(() => {});
    log("guest", "selected guest option");
    await sleep(1000);
    return true;
  }
  return false;
}

async function fillCheckoutForms(page: Page) {
  const email = GUEST.email || "";
  const phone = GUEST.phone || "";
  const first = GUEST.first || "";
  const last = GUEST.last || "";
  const address1 = GUEST.address1 || "";
  const address2 = GUEST.address2 || "";
  const city = GUEST.city || "";
  const state = GUEST.state || "";
  const zip = GUEST.zip || "";
  const card = GUEST.card || "";
  const mm = GUEST.expMm || "";
  const yy = GUEST.expYy || "";
  const cvv = GUEST.cvv || "";

  await preferGuestCheckout(page);

  if (!email && !first && !card) {
    log("fill", "no guest/card config — set .bam.local.json or BAM_* env");
    return;
  }

  log("fill", `guest email=${email || "(none)"} card=${card ? `****${card.slice(-4)}` : "(not set)"}`);

  await fillIf(page, [
    'input[type="email"]',
    'input[name*="email" i]',
    'input[id*="email" i]',
    'input[autocomplete="email"]',
  ], email || "", "email");

  await fillIf(page, [
    'input[name*="phone" i]',
    'input[id*="phone" i]',
    'input[type="tel"]',
    'input[autocomplete="tel"]',
  ], phone || "", "phone");

  await fillIf(page, [
    'input[name*="first" i]',
    'input[id*="first" i]',
    'input[autocomplete="given-name"]',
  ], first || "", "firstName");

  await fillIf(page, [
    'input[name*="last" i]',
    'input[id*="last" i]',
    'input[autocomplete="family-name"]',
  ], last || "", "lastName");

  await fillIf(page, [
    'input[name*="address1" i]',
    'input[name*="address_1" i]',
    'input[name*="street" i]',
    'input[id*="address1" i]',
    'input[autocomplete="address-line1"]',
  ], address1 || "", "address1");

  await fillIf(page, [
    'input[name*="address2" i]',
    'input[name*="address_2" i]',
    'input[autocomplete="address-line2"]',
  ], address2 || "", "address2");

  await fillIf(page, [
    'input[name*="city" i]',
    'input[id*="city" i]',
    'input[autocomplete="address-level2"]',
  ], city || "", "city");

  const stateSel = page.locator('select[name*="state" i], select[id*="state" i], select[autocomplete="address-level1"]').first();
  if (state && await stateSel.isVisible({ timeout: 500 }).catch(() => false)) {
    await stateSel.selectOption({ label: state }).catch(() =>
      stateSel.selectOption({ value: state }).catch(() =>
        stateSel.selectOption({ value: state.toUpperCase() }).catch(() => {}),
      ),
    );
    log("fill", "state");
  } else {
    await fillIf(page, [
      'input[name*="state" i]',
      'input[id*="state" i]',
      'input[autocomplete="address-level1"]',
    ], state || "", "state");
  }

  await fillIf(page, [
    'input[name*="zip" i]',
    'input[name*="postal" i]',
    'input[id*="zip" i]',
    'input[autocomplete="postal-code"]',
  ], zip || "", "zip");

  // Card number (top-level or common iframes)
  const cardFilled = await fillIf(page, [
    'input[name*="card" i]',
    'input[id*="card" i]',
    'input[autocomplete="cc-number"]',
    'input[name*="ccnumber" i]',
    'input[name*="accountNumber" i]',
  ], card || "", "card");

  if (!cardFilled && card) {
    // Payment fields often live in Stripe/Braintree iframes
    for (const frame of page.frames()) {
      const u = frame.url();
      if (!/stripe|braintree|paypal|cardinal|payment|spreedly|checkout/i.test(u) && frame !== page.mainFrame()) {
        continue;
      }
      try {
        const num = frame.locator(
          'input[name*="card" i], input[autocomplete="cc-number"], input[name="number"], input#Field-numberInput',
        ).first();
        if (await num.isVisible({ timeout: 500 }).catch(() => false)) {
          await num.fill(card);
          log("fill", "card (iframe)");
          const exp = frame.locator('input[autocomplete="cc-exp"], input[name*="exp" i], input#Field-expiryInput').first();
          if (mm && yy && await exp.isVisible({ timeout: 400 }).catch(() => false)) {
            await exp.fill(`${mm}${yy.length === 2 ? yy : yy.slice(-2)}`).catch(() =>
              exp.fill(`${mm}/${yy}`).catch(() => {}),
            );
            log("fill", "exp (iframe)");
          }
          const c = frame.locator('input[autocomplete="cc-csc"], input[name*="cvc" i], input[name*="cvv" i], input#Field-cvcInput').first();
          if (cvv && await c.isVisible({ timeout: 400 }).catch(() => false)) {
            await c.fill(cvv);
            log("fill", "cvv (iframe)");
          }
          break;
        }
      } catch {
        /* cross-origin */
      }
    }
  }

  await fillIf(page, [
    'input[name*="exp" i][name*="month" i]',
    'input[autocomplete="cc-exp-month"]',
    'input[name*="month" i]',
  ], mm || "", "expMonth");

  await fillIf(page, [
    'input[name*="exp" i][name*="year" i]',
    'input[autocomplete="cc-exp-year"]',
    'input[name*="year" i]',
  ], yy || "", "expYear");

  // Combined expiry MM/YY
  if (mm && yy) {
    await fillIf(page, [
      'input[autocomplete="cc-exp"]',
      'input[name*="expiration" i]',
      'input[placeholder*="MM" i]',
    ], `${mm}/${yy.length === 2 ? yy : yy.slice(-2)}`, "expCombined");
  }

  await fillIf(page, [
    'input[name*="cvv" i]',
    'input[name*="cvc" i]',
    'input[name*="cid" i]',
    'input[autocomplete="cc-csc"]',
  ], cvv || "", "cvv");
}

async function dump(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

async function hang() {
  process.on("SIGINT", () => process.exit(0));
  await new Promise(() => {});
}

async function main() {
  console.log(`[bam] product=${product.name}`);
  console.log(`[bam] buyit=${product.buyit} → ${BUYIT_URL}`);
  console.log(`[bam] qty_target=${QTY} (capped at 2)`);
  console.log(`[bam] real=${REAL} profile=${PROFILE}`);
  console.log(`[bam] guest=${GUEST.email} card=${GUEST.card ? "****" + GUEST.card.slice(-4) : "(set config/secrets.json)"}`);
  console.log(`[bam] out=${OUT}`);

  const { page } = await launchBamBrowser(PROFILE);
  await onScreen(page);

  page.on("request", (req) => {
    const u = req.url();
    if (!/booksamillion|bam\.|checkout|cart|order|payment|paypal|stripe|braintree/i.test(u)) return;
    if (/\.(png|jpg|css|woff2?|svg|ico)(\?|$)/i.test(u)) return;
    network.push({
      t: new Date().toISOString(),
      type: "request",
      method: req.method(),
      url: u,
      postData: req.postData()?.slice(0, 3000),
    });
  });
  page.on("response", async (res) => {
    const u = res.url();
    if (!/booksamillion|checkout|cart|order|payment|paypal|stripe|braintree/i.test(u)) return;
    if (/\.(js|css|png|jpg|woff2?)(\?|$)/i.test(u)) return;
    let bodySnippet = "";
    try {
      if (res.status() < 500) bodySnippet = (await res.text()).slice(0, 2000);
    } catch {
      /* */
    }
    network.push({
      t: new Date().toISOString(),
      type: "response",
      method: res.request().method(),
      url: u,
      status: res.status(),
      bodySnippet,
    });
    if (/cart|checkout|order|payment/i.test(u) && res.request().method() !== "GET") {
      console.log(`[net] ${res.status()} ${res.request().method()} ${u.split("?")[0].slice(-80)}`);
    }
  });

  // ── 1) Buyit ATC (retry on origin 522) ─────────────────────────────────
  let snap: Awaited<ReturnType<typeof pageSnap>> | null = null;
  let healthy = false;
  for (let attempt = 1; attempt <= 6 && !healthy; attempt++) {
    log("buyit", `attempt ${attempt} ${BUYIT_URL}`);
    await page.goto(BUYIT_URL, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
    const h = await waitCloudflare(page, attempt === 1 ? 30000 : 20000);
    if (h === "origin_down") {
      log("buyit_backoff", `origin down — wait ${attempt * 8}s`);
      await sleep(attempt * 8000);
      continue;
    }
    await sleep(2500);
    await dismissNoise(page);
    snap = await pageSnap(page);
    log("after_buyit", JSON.stringify({
      url: snap.url,
      title: snap.title,
      emptyCart: snap.emptyCart,
      hasCheckout: snap.hasCheckout,
      snippet: snap.snippet.slice(0, 280),
      buttons: snap.buttons?.slice(0, 12),
    }));
    // Origin error pages are not a cart
    if (/522|timed out|error code 52/i.test(snap.title + snap.snippet)) {
      log("buyit_backoff", "error page — retry");
      await sleep(attempt * 8000);
      continue;
    }
    healthy = true;
  }

  if (!snap || !healthy) {
    log("FAIL", "Books-A-Million origin unreachable (Cloudflare 522). Site is down — try again later.");
    await dump(OUT, { buyit: BUYIT_URL, real: REAL, steps, network, finalUrl: page.url(), snap });
    console.log(`[bam] saved ${OUT}`);
    console.log("[bam] browser left open");
    await hang();
    return;
  }

  // If buyit landed elsewhere, force cart
  if (!/cart|checkout/i.test(snap.url) || snap.emptyCart) {
    log("cart", "goto cart page");
    await page.goto(CART_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    const h = await waitCloudflare(page);
    if (h === "origin_down") {
      log("FAIL", "cart page origin down");
      await dump(OUT, { buyit: BUYIT_URL, real: REAL, steps, network, finalUrl: page.url() });
      await hang();
      return;
    }
    await sleep(2500);
    await dismissNoise(page);
    snap = await pageSnap(page);
    log("cart", JSON.stringify({
      url: snap.url,
      emptyCart: snap.emptyCart,
      hasCheckout: snap.hasCheckout,
      snippet: snap.snippet.slice(0, 300),
      buttons: snap.buttons?.slice(0, 15),
    }));
  }

  if (snap.emptyCart) {
    log("buyit_retry", BUYIT_URL);
    await page.goto(BUYIT_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
    await waitCloudflare(page);
    await sleep(3000);
    await page.goto(CART_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
    await sleep(2500);
    snap = await pageSnap(page);
    log("cart_retry", JSON.stringify({
      emptyCart: snap.emptyCart,
      snippet: snap.snippet.slice(0, 300),
      buttons: snap.buttons?.slice(0, 12),
    }));
  }

  if (snap.emptyCart || /522|timed out|error code 52/i.test(snap.title + snap.snippet)) {
    log("FAIL", "cart empty or site error after buyit");
    await dump(OUT, { buyit: BUYIT_URL, real: REAL, steps, network, finalUrl: page.url(), snap });
    console.log(`[bam] saved ${OUT}`);
    console.log("[bam] browser left open");
    await hang();
    return;
  }

  // ── 1b) Quantity → max 2 ───────────────────────────────────────────────
  if (!/cart/i.test(page.url())) {
    await page.goto(CART_URL, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
    await sleep(2000);
  }
  const gotQty = await setCartQuantity(page, QTY);
  log("qty_result", `cart qty=${gotQty} (wanted ${QTY})`);

  // ── 2) Proceed to checkout ─────────────────────────────────────────────
  const advanced = await clickFirst(page, [
    /^checkout$/i,
    /secure checkout/i,
    /proceed to checkout/i,
    /continue to checkout/i,
    /check out/i,
    /begin checkout/i,
  ], "checkout");

  if (!advanced) {
    // try common paths
    for (const pathTry of [
      "https://www.booksamillion.com/checkout",
      "https://www.booksamillion.com/cart/checkout",
      "https://www.booksamillion.com/checkout/shipping",
    ]) {
      log("checkout_nav", pathTry);
      await page.goto(pathTry, { waitUntil: "domcontentloaded", timeout: 45000 }).catch(() => {});
      await sleep(2000);
      snap = await pageSnap(page);
      if (snap.hasCheckout || snap.placeOrder || /checkout/i.test(snap.url)) break;
    }
  }

  await waitCloudflare(page);
  await sleep(2000);
  await dismissNoise(page);

  // ── 3) Walk checkout steps ─────────────────────────────────────────────
  for (let step = 0; step < 14; step++) {
    snap = await pageSnap(page);
    log(`checkout_step_${step}`, JSON.stringify({
      url: snap.url,
      placeOrder: snap.placeOrder,
      signIn: snap.signIn,
      buttons: snap.buttons,
      inputs: snap.inputs,
      snippet: snap.snippet.slice(0, 400),
    }));

    if (snap.signIn) {
      log("NEED_SIGNIN", "optional — guest checkout may work; waiting 45s if you want to log in");
      await sleep(45000);
      continue;
    }

    // Fill any visible address/payment fields from env
    await fillCheckoutForms(page);

    if (snap.placeOrder) {
      const place = page.getByRole("button", { name: /place (your )?order|submit order|complete order|pay now|confirm order/i }).first()
        .or(page.locator('input[type="submit"][value*="Place" i], input[type="submit"][value*="Order" i]').first());
      const en = await place.isEnabled().catch(() => false);
      const vis = await place.isVisible().catch(() => false);
      log("place_order_ready", `visible=${vis} enabled=${en}`);
      if (REAL && vis && en) {
        log("place_order_click", "REAL");
        await place.click().catch(() => {});
        await sleep(8000);
        const conf = await pageSnap(page);
        log("confirmation", JSON.stringify({
          url: conf.url,
          snippet: conf.snippet.slice(0, 500),
        }));
      } else {
        log("dry_run_stop", "Place order ready — not clicking (pass --real to submit)");
      }
      break;
    }

    // Advance CTAs (shipping / payment / review)
    const moved = await clickFirst(page, [
      /continue to (shipping|payment|review|billing)/i,
      /save (and|&) continue/i,
      /save & continue/i,
      /continue$/i,
      /^next$/i,
      /use this address/i,
      /ship to this address/i,
      /deliver to this address/i,
      /continue to payment/i,
      /review order/i,
      /apply/i, // promo sometimes required path — skip if too broad
    ], "advance");

    if (!moved) {
      // avoid clicking Place order here
      const cont = page.locator(
        'button[type="submit"]:not([value*="Place" i]), button[class*="continue" i], a[class*="continue" i]',
      ).first();
      if (await cont.isVisible({ timeout: 800 }).catch(() => false)) {
        const t = ((await cont.textContent()) || "").trim();
        if (!/place order|submit order|pay now/i.test(t)) {
          log("advance_dom", t || "submit");
          await cont.click().catch(() => {});
          await sleep(2500);
          continue;
        }
      }
      log("stuck", "no advance CTA — wait 4s");
      await sleep(4000);
    }
  }

  const finalSnap = await pageSnap(page);
  await dump(OUT, {
    buyit: BUYIT_URL,
    real: REAL,
    steps,
    network,
    finalUrl: page.url(),
    finalSnap,
  });
  log("saved", OUT);
  console.log("\n[bam] DONE — browser left open. Ctrl+C to exit.\n");
  await hang();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
