/**
 * Product + secrets loading for BAM bot.
 *
 * Product (what to buy):  config/product.json
 * Secrets (guest + card): config/secrets.json  (gitignored)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export type ProductConfig = {
  /** Human label for logs */
  name?: string;
  /**
   * Buyit SKU from the add URL, e.g. F012345678901
   * from https://www.booksamillion.com/cart?action=add&buyit=F012345678901
   */
  buyit?: string;
  /** Full product or buyit URL (overrides buyit if set) */
  url?: string;
  /** Cart quantity target (capped at 2) */
  qty?: number;
};

export type SecretsConfig = {
  email?: string;
  phone?: string;
  first?: string;
  last?: string;
  address1?: string;
  address2?: string;
  city?: string;
  state?: string;
  zip?: string;
  card?: string;
  expMm?: string;
  expYy?: string;
  cvv?: string;
};

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function readJson<T>(file: string): T | null {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (e) {
    console.log(`[config] bad JSON ${file}: ${(e as Error).message}`);
    return null;
  }
}

export function loadProduct(): ProductConfig & { buyitUrl: string; qty: number } {
  const file = path.join(ROOT, "config", "product.json");
  const example = path.join(ROOT, "config", "product.example.json");
  const cfg = readJson<ProductConfig>(file) || readJson<ProductConfig>(example) || {};

  // CLI wins: --buyit F…  or  --url 'https://…buyit=…'  or bare buyit / URL arg
  const cliBuyit = arg("--buyit") || process.env.BAM_BUYIT;
  const cliUrl =
    arg("--url") ||
    process.argv.find((a) => a.startsWith("http") && /booksamillion|buyit=/i.test(a));
  const bare = process.argv.find(
    (a, i) => i > 1 && !a.startsWith("-") && (a.startsWith("F") || a.startsWith("http")),
  );

  let buyit = cliBuyit || cfg.buyit || "";
  let buyitUrl =
    cliUrl ||
    (bare?.startsWith("http") ? bare : undefined) ||
    cfg.url ||
    (buyit ? `https://www.booksamillion.com/cart?action=add&buyit=${buyit}` : "");

  // Extract buyit from URL if present
  const m = buyitUrl.match(/[?&]buyit=([^&]+)/i);
  if (m) buyit = decodeURIComponent(m[1]);
  if (bare && /^F\w+/i.test(bare) && !cliBuyit && !cliUrl) {
    buyit = bare;
    buyitUrl = `https://www.booksamillion.com/cart?action=add&buyit=${buyit}`;
  }

  if (!buyitUrl) {
    throw new Error(
      "No product set. Edit config/product.json (buyit) or pass --buyit / --url. See config/product.example.json",
    );
  }

  const qty = Math.min(
    2,
    Math.max(1, Number(arg("--qty") || process.env.BAM_QTY || cfg.qty || 2) || 2),
  );

  if (!fs.existsSync(file) && fs.existsSync(example)) {
    console.log(`[config] using product.example.json — copy to config/product.json to set your item`);
  }

  return {
    name: cfg.name || buyit,
    buyit,
    url: buyitUrl,
    buyitUrl,
    qty,
  };
}

export function loadSecrets(): SecretsConfig {
  const paths = [
    path.join(ROOT, "config", "secrets.json"),
    path.join(ROOT, "secrets.json"),
    path.join(ROOT, ".bam.local.json"),
  ];
  for (const p of paths) {
    const s = readJson<SecretsConfig>(p);
    if (s) {
      console.log(`[config] secrets from ${path.relative(ROOT, p)}`);
      return {
        email: process.env.BAM_EMAIL || s.email || "",
        phone: process.env.BAM_PHONE || s.phone || "",
        first: process.env.BAM_FIRST || s.first || "",
        last: process.env.BAM_LAST || s.last || "",
        address1: process.env.BAM_ADDRESS1 || s.address1 || "",
        address2: process.env.BAM_ADDRESS2 || s.address2 || "",
        city: process.env.BAM_CITY || s.city || "",
        state: process.env.BAM_STATE || s.state || "",
        zip: process.env.BAM_ZIP || s.zip || "",
        card: process.env.BAM_CARD || s.card || "",
        expMm: process.env.BAM_EXP_MM || s.expMm || "",
        expYy: process.env.BAM_EXP_YY || s.expYy || "",
        cvv: process.env.BAM_CVV || s.cvv || "",
      };
    }
  }
  return {
    email: process.env.BAM_EMAIL || "",
    phone: process.env.BAM_PHONE || "",
    first: process.env.BAM_FIRST || "",
    last: process.env.BAM_LAST || "",
    address1: process.env.BAM_ADDRESS1 || "",
    address2: process.env.BAM_ADDRESS2 || "",
    city: process.env.BAM_CITY || "",
    state: process.env.BAM_STATE || "",
    zip: process.env.BAM_ZIP || "",
    card: process.env.BAM_CARD || "",
    expMm: process.env.BAM_EXP_MM || "",
    expYy: process.env.BAM_EXP_YY || "",
    cvv: process.env.BAM_CVV || "",
  };
}

export function rootDir(): string {
  return ROOT;
}
