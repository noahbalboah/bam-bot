# bam-bot

CLI guest-checkout helper for [Books-A-Million](https://www.booksamillion.com).

Uses a real Chrome window over CDP (not headless) so Cloudflare / bot checks behave like a normal browser. **No app UI** — config files + terminal only.

> Personal automation. You are responsible for site terms of service, payment outcomes, and keeping secrets off git. Dry-run is the default; real orders require an explicit flag.

## Features

- Add via **buyit** URL (`?action=add&buyit=…`)
- Cart quantity (capped at **2**)
- Guest checkout path
- Optional ship + card fill from local secrets
- Stops before **Place order** unless `--real`
- Retries when BAM origin is down (Cloudflare 5xx)

## Setup

```bash
git clone https://github.com/noahbalboah/bam-bot.git
cd bam-bot
npm install

cp config/product.example.json config/product.json
cp config/secrets.example.json config/secrets.json
# edit both files
```

macOS with Google Chrome (or Brave / Edge / Comet) installed.

## Product (what to buy)

Edit **`config/product.json`**:

```json
{
  "name": "Example product",
  "buyit": "YOUR_BUYIT_CODE",
  "qty": 2
}
```

The `buyit` value is the code from:

```text
https://www.booksamillion.com/cart?action=add&buyit=YOUR_BUYIT_CODE
```

| Field | Meaning |
|--------|---------|
| `buyit` | SKU code from the buyit link |
| `url` | Optional full buyit URL (overrides `buyit`) |
| `qty` | Quantity (max **2**) |
| `name` | Label for logs |

### CLI overrides

```bash
npm start -- --buyit YOUR_BUYIT_CODE
npm start -- --url 'https://www.booksamillion.com/cart?action=add&buyit=YOUR_BUYIT_CODE'
npm start -- --qty 2
```

## Card / guest (secrets)

**Never commit real card data.**

Edit **`config/secrets.json`** (gitignored):

```json
{
  "email": "you@example.com",
  "phone": "5551234567",
  "first": "Jane",
  "last": "Doe",
  "address1": "123 Main St",
  "city": "Anytown",
  "state": "CA",
  "zip": "90210",
  "card": "4111111111111111",
  "expMm": "12",
  "expYy": "30",
  "cvv": "123"
}
```

Or set `BAM_EMAIL`, `BAM_CARD`, `BAM_EXP_MM`, `BAM_EXP_YY`, `BAM_CVV`, etc.

## Run

```bash
npm start        # dry-run — does not place order
npm run real     # places the order
```

- Recordings: `recordings/`
- Chrome profile: `.profile/`

## Layout

```text
bam-bot/
├── config/
│   ├── product.example.json   # copy → product.json
│   └── secrets.example.json   # copy → secrets.json (private)
├── src/
│   ├── browser.ts             # real Chrome via CDP
│   ├── config.ts              # product + secrets load
│   └── checkout.ts            # main flow
├── package.json
└── README.md
```

## Notes

- BAM is often behind Cloudflare; the bot waits on challenges and backs off on origin 522s.
- Payment fields may live in iframes; fill is best-effort. Dry-run first and finish in the open browser if needed.
- Qty is hard-capped at 2 to match common BAM cart limits.

## License

MIT
