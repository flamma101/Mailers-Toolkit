# Tests

Automated checks for the Mailers Toolkit. They load the real app files from the repo, so run them after every change.

## Run

Requires Node.js 18 or newer.

    cd tests
    npm install
    npm test

Exit code is 0 when every check passes and 1 otherwise.

## Suites

| File | What it covers |
|---|---|
| `engine.test.js` | Raw Email Header Personalizer rules: Message-ID rewriting, separators (. - _), numeric and fallback segments, custom and disabled rules, persistence, import validation |
| `gen.test.js` | Bulk Password Generator and Bulk Email Prefix Generator |
| `text.test.js` | Remove Duplicates, Remove Empty Lines, Shuffle, Match & Replace |
| `html.test.js` | HTML Decoder (Base64, Quoted-Printable), Remove Links, Sending Speed Calculator |
| `sc.test.js` | Seed CSV Exporter: Google Sheets parsing, merged RDP cells, value priority, Proxy detection, CSV and ZIP output, invalid input, UI flow, and a check that existing tools still work |
| `userdl.test.js` | Seed CSV Exporter per-user downloads, checked against the ZIP contents |

`fixtures/` holds synthetic Google-Sheets-style exports with 96 mailboxes across three users, plus the expected values.
`engine-body.js` holds the checks that `engine.test.js` runs against `js/tools/headers.js`.

## Notes

- Suites marked as browser-level run the full `index.html` in a DOM environment (jsdom). They do not replace testing in a real browser.
- Temporary files (ZIP and CSV output from the suites) are written to the OS temp folder.
