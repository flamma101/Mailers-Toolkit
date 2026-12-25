# Mailers Toolkit

Mailers Toolkit is a browser-based collection of utilities for email operations, data cleanup, testing, and mailbox setup. Open `index.html` directly or serve the repository with a local static server. Most tools need no account or backend service.

Most tools process data in the browser, so imported and pasted data stays on the local device. The Server Readiness Checker sends submitted IP/domain entries to a hosted Netlify function to run its network checks. The Postmaster Hub may request Gmail Postmaster Tools data with Google OAuth or load configured live/demo snapshot data from Apps Script web apps.

## Included tools

### Generators

- **Bulk Password Generator** creates a configurable number of random passwords with a chosen length and character-set options.
- **Bulk Email Prefix Generator** creates random email prefixes from word combinations and supports duplicate removal and line shuffling.

### Text

- **Remove Duplicate Lines** keeps the first occurrence of every line.
- **Remove Empty Lines** removes blank lines while preserving the remaining order.
- **Shuffle Lines** randomly shuffles each line exactly once.
- **Match & Replace** finds text or regular-expression matches and replaces every occurrence.

### Email and HTML

- **HTML Decoder** decodes Base64 or Quoted-Printable email content into readable HTML.
- **Remove Links from HTML** blanks out every `href` attribute while preserving the surrounding markup.
- **Raw Email Header Personalizer** replaces source-specific Gmail header values with mailer tags, rewrites Message-ID values, and leaves unrelated headers untouched.

### Calculators

- **Sending Speed Calculator** calculates the exact delay between messages needed to spread a send evenly across a selected period.

### Server checks

- **Server Readiness Checker** checks an IP/domain pair for reverse DNS, an SSL certificate, wildcard SPF, and DKIM. Enter one pair per line using `IP/DOMAIN`, `IP,DOMAIN`, `DOMAIN,IP`, or `DOMAIN/IP`. An entry is READY only when all four checks pass. You can recheck failed entries, stop a scan, export results as CSV or TXT, and copy failed entries.

### Mailbox tools

- **Seed CSV Exporter** parses a Google Sheets HTML export, detects current and future sheet layouts, merges RDP cells, prioritizes mailbox values, and exports per-user CSV files or a single ZIP archive. Individual per-user downloads and an export-all option are available.

### Deliverability

- **Postmaster Hub** displays Gmail Postmaster Tools data for all domains across connected accounts in one severity-sorted table. It shows spam-rate averages and latest values, SPF/DKIM/DMARC authentication rates, and available account/domain metadata. Google OAuth sign-in can be configured with a browser Client ID; OAuth tokens stay in memory, while account labels and emails are stored locally in the browser.

## Using the app

1. Open `index.html` in a modern browser, or serve the repository as a static site.
2. Choose a tool from the sidebar.
3. Paste or import text and configure the tool controls.
4. Run the operation, review the output, and copy or export it.

The sidebar supports tool search, and the app includes light and dark themes. The last selected tool and theme preference are stored locally in the browser.

## Project structure

```text
index.html              Application shell, navigation, and tool registration
js/core.js              Shared rendering, routing, theme, copy, and export helpers
js/tools/generators.js  Password and email-prefix generators
js/tools/text.js        Text cleanup and transformation tools
js/tools/html.js        HTML decoding and link removal
js/tools/speed.js       Sending speed calculator
js/tools/headers.js     Raw email header personalizer
js/tools/seedcsv.js     Google Sheets HTML to seed CSV/ZIP exporter
js/tools/readiness.js   Server readiness checker UI
js/tools/postmaster.js  Gmail Postmaster Tools hub
netlify/                Server-side readiness function and checks
ico/                    Favicons and web-app manifest
tests/                  Browser-level and unit test suites
```

## Run locally

Because the app uses browser JavaScript and static assets, a simple local server is optional for basic use but can avoid browser restrictions during development:

```powershell
python -m http.server 8000
```

Then visit `http://localhost:8000/`.

## Tests

The automated suites load the real application files and run against the DOM in jsdom.

Requirements:

- Node.js 18 or newer

Install dependencies and run every suite:

```powershell
cd tests
npm install
npm test
```

The test runner reports each suite and exits with code `0` when every suite passes or `1` otherwise.

### Test suites

| File | Coverage |
|---|---|
| `engine.test.js` | Raw Email Header Personalizer rules, rewriting, separators, fallback segments, custom and disabled rules, persistence, and import validation |
| `gen.test.js` | Bulk password and email-prefix generation |
| `text.test.js` | Duplicate removal, empty-line removal, shuffling, and match-and-replace |
| `html.test.js` | HTML decoding, link removal, and sending-speed calculations |
| `sc.test.js` | Seed CSV parsing, sheet layouts, RDP merging, proxy detection, CSV/ZIP output, invalid input, and full UI behavior |
| `userdl.test.js` | Per-user Seed CSV downloads |
| `readiness.test.js` | Server readiness check logic |
| `readiness-function.test.js` | Readiness function request validation and responses |
| `readiness-ui.test.js` | Readiness checker UI, scanning, rechecks, and exports |

`tests/fixtures/` contains synthetic Google Sheets HTML exports and expected mailbox values. `tests/engine-body.js` contains the header-personalizer checks run by `engine.test.js`. Suite-generated CSV and ZIP files are written to the operating-system temporary directory.

## Notes

- Run the tests after every application change.
- Browser-level suites use jsdom and do not replace final verification in a real browser.
- Keep privacy-sensitive mailbox or email data out of committed fixtures and source files.
