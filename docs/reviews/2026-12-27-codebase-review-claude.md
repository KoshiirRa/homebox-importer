# HomeBox Importer codebase review (Claude)

- **Date:** 2026-12-27
- **Commit reviewed:** `08e3d45` (`main`, v0.5.0 plus PRs #17 and #18)
- **Scope:** all of `src/`, `scripts/`, `public/`, `test/`, the Docker, Compose and CI files, and the docs. Read-only: no application code was changed.

## Summary

The codebase is small and readable, and its core security basics are sound: keys stay on the server, no SSRF route was found, and provider text is rendered safely. The weak spots are the failure paths around writing to HomeBox and the browser's state handling.

There are no critical findings. There are 6 High, 20 Medium and 14 Low. The four themes that matter most:

1. **Imports are not safe to retry.** Creating an item takes two HomeBox calls. If the second fails, the item exists but the user is told it does not, and retrying makes a duplicate.
2. **Some imports silently store the wrong thing.** Choosing "Book" for a UPC item discards the barcode, creator, publisher and quantity. Another path saves a UPC as an ISBN.
3. **A provider outage or rate limit blocks inventory entry** for every non-book barcode. ISBN-10 numbers cannot be looked up from the UI at all.
4. **The tests do not cover the browser code**, and several HomeBox mocks return data the real v0.26.2 API does not.

### Verification results

Run with Node.js 22.23.2, as `AGENTS.md` specifies.

| Command | Result |
| --- | --- |
| `npm ci` | Pass, with an `EBADENGINE` warning: `@zxing/library` 0.23.0 wants Node 24 or later |
| `npm run build` | Pass |
| `npm test` | Pass, 80 of 80 |
| `npm audit` | **Fail**: 3 advisories (1 critical, 1 high, 1 moderate) |
| `npm audit --omit=dev` | **Fail**: the same 3 advisories |
| Lint, typecheck | None configured |
| Container build | Not run: this account has no access to the Docker socket |

### How findings were checked

- **Reproduced:** seen by running the code against mocked HomeBox and provider responses. UI findings ran the real built `public/app.js` in jsdom.
- **HomeBox source:** checked against the public HomeBox `v0.26.2` source code.
- **Read:** established by reading this repository only.

No live HomeBox instance or metadata provider was contacted.

---

## Critical

None found.

## High

### H1. A failed second write leaves a partial item, and retrying duplicates it

- **Where:** `src/homebox.js:196-244`, `src/app.js:53-74`
- **Evidence:** reproduced; HomeBox source
- **Problem:** `createInventoryItem` sends a `POST` to create the item, then a `PUT` to add the barcode, fields and notes. If the `PUT` fails, the item remains in HomeBox without its details, and the user sees "HomeBox could not create the book". A failed import followed by one retry left two records. The created ID is neither returned nor logged, so the leftovers are hard to find.
- **Why it is likely:** ordinary data can trigger it.
  - HomeBox limits custom field text to 500 bytes, notes to 1000, and manufacturer, model and serial number to 255. Only `description` is bounded here. A book with 40 contributors failed this way.
  - A non-array `creators` value passes validation, then throws at `src/homebox.js:212`, after the item was created.
  - A dropped connection after either write has the same effect.
- **Fix:**
  - Validate and bound every field before the `POST`.
  - If the `PUT` fails, retry it against the same ID. If it still fails, return a distinct "created but incomplete" result with the entity ID, and log that ID.
  - Never repeat the `POST` automatically.

### H2. One provider failure blocks non-book imports

- **Where:** `src/media.js:31-60`, `66-68`, `97-117`; `src/client.js:346-359`
- **Evidence:** reproduced
- **Problem:** `lookupMedia` does not catch provider errors the way `lookupBook` does.
  - A Discogs error stops the lookup before MusicBrainz or UPCitemdb is tried.
  - A MusicBrainz network error stops it before UPCitemdb.
  - A UPCitemdb 429 returns a 502. The README notes that the default trial allows only 100 requests a day, so this will happen in a long packing session.
  - The browser opens the manual form only for `provider_no_match`, so after any of these the user cannot enter the item.
- **Why it matters:** `AGENTS.md` requires failures to degrade to another provider and says coverage gaps must not block entry.
- **Fix:** isolate each provider, record its outcome in `attempts`, and continue. In the browser, offer the manual form for `provider_unavailable` as well.

### H3. Choosing "Book" on a manual barcode item discards most of its data

- **Where:** `src/client.js:243-259`, `src/candidate.js:1-3`, `src/client.js:362-373`, `src/homebox.js:167`
- **Evidence:** reproduced
- **Problem:** the manual form for an unknown UPC offers "Book" as a type. Choosing it sends the item to `/api/import/books`, which reads `isbn`, `authors` and `publisher`. The form filled in `barcode`, `creators`, `manufacturer` and `quantity`, so all four are dropped. The UI still reports success, and a quantity of 3 is saved as 1.
- **Why it matters:** this is silent data loss, and older paperbacks that carry only a UPC are the natural case for it.
- **Fix:** map the fields when the type is "Book", or route by which form was used instead of `mediaType`. Reject payloads with unrecognised fields on the server.

### H4. ISBN-10 lookups do not work from the UI

- **Where:** `src/app.js:126-131`, `src/media.js:1-7`, `public/index.html:27`
- **Evidence:** reproduced
- **Problem:** the UI always calls `/api/lookup/:barcode`, which recognises only 13-digit numbers starting with 978 or 979. A valid ISBN-10 returns "Enter a valid UPC, EAN, or GTIN barcode". Any `X` check digit is stripped first, and the numeric keypad makes `X` hard to type. The manual form does not open either.
- **Why it matters:** books printed before 2007 often show only an ISBN-10. `lookupBook` already supports them through `/api/books/:isbn`, which the UI never calls.
- **Fix:** test for a valid ISBN before treating the input as a GTIN. Convert ISBN-10 to ISBN-13 internally, and use a text keypad.

### H5. Anyone who can reach the port can read and add to the inventory

- **Where:** `src/app.js:93-172`, `compose.example.yml:18-19`, `README.md:44-66`
- **Evidence:** read
- **Problem:** the importer has no authentication of its own and uses the server's HomeBox key for every request. The example Compose file publishes port 3101 on all interfaces. Any device on the network can list locations, items and box contents, create records, and use up paid Vision, Gemini or Brave quota. That bypasses HomeBox's login. There is also no `Host` check against DNS rebinding.
- **Why it matters:** `SECURITY.md` mentions reverse-proxy controls, but the README install steps do not, so the default deployment is open.
- **Fix:** bind the example to `127.0.0.1:3101:8080`, and put a clear warning in the README install section. Consider an optional shared secret or trusted-proxy header, an allowed-hosts setting, and rate limits on the cover route.

### H6. A small typo turns an approved write into an unreviewed bulk write

- **Where:** `scripts/enrich-rpg-books.mjs:7-12`, `26-28`
- **Evidence:** reproduced against a mock server
- **Problem:** `--apply-report` is recognised only with an equals sign. Running `--write --apply-report approved.json` with a space ignores the report and runs a full write. With an empty approved report, the script still updated a record. `--apply-report=` with no value should do the same, since an empty path is treated as absent. Unknown flags are ignored.
- **Why it matters:** the README offers the report as the safeguard for approval-sensitive runs.
- **Fix:** parse with `node:util` `parseArgs` in strict mode and reject unknown or empty options. Consider requiring an explicit `--unreviewed` flag for a write with no report.

---

## Medium

### Data correctness

**M1. A UPC can be saved as an ISBN.** `src/client.js:324`, `src/client.js:316`, `src/app.js:143-157`. *Reproduced.* After "Incorrect match? Scan cover instead" on a UPCitemdb result, a cover with no catalog match rebuilds the form from the barcode field instead of `coverLookupIdentifier`. The UPC is stored as ISBN, model and serial number. The v0.4.6 fix covered only the lookup request. The server also accepts any string as an ISBN.
*Fix:* use `coverLookupIdentifier` in both calls, and validate ISBNs and GTINs on the import routes.

**M2. The next book can inherit the previous book's ISBN.** `src/client.js:374-377`. *Reproduced.* After a successful import, the cover panel stays open and `coverLookupIdentifier` keeps the old value. The next cover photo is sent with the first book's ISBN. A match with no ISBN of its own is then stored under the wrong one.
*Fix:* reset all workflow state in one function after each import.

**M3. Old results stay on screen after a new lookup fails.** `src/client.js:337-360`. *Reproduced.* If the second lookup errors, the first item's card stays, with a working "Add" button under the new barcode. A slow first lookup can also overwrite a faster second one.
*Fix:* clear results when a lookup starts, and ignore or abort superseded responses.

**M4. A double tap imports twice.** `src/client.js:115`, `264-270`, `362-379`. *Reproduced: two requests.* Buttons stay enabled during the request, and there is no duplicate warning when an identifier already exists in HomeBox. Duplicate detection is on the roadmap, but the double tap should not wait for it.
*Fix:* disable the button while importing.

**M5. The box panel can name the wrong destination.** `src/client.js:166-172`. *Reproduced.* Open box A from its label, change the dropdown to B, then press "Add items to this box" in A's panel. The message says A is selected, but items go to B.
*Fix:* set the dropdown when the button is pressed, and refresh or hide the panel when the dropdown changes. Refresh the contents after an import too.

**M6. Valid cover matches are rejected as ISBN conflicts.** `src/vision.js:102-111`, `src/app.js:154-156`. *Reproduced.* An Open Library work lists the ISBNs of many editions. The code keeps the first valid one, even when the scanned ISBN is also in the list. The import then fails with 409. The ISBN-10 and ISBN-13 of the same book also count as a conflict.
*Fix:* prefer the scanned ISBN when the candidate lists it, and compare in ISBN-13 form.

**M7. Merging duplicate titles keeps the poorer record.** `src/books.js:225-228`. *Reproduced.* When providers return the same title, the last one wins. A Google Books match with authors, publisher and description was replaced by an Open Library match with none. This is likely to be common, because the Open Library mapping always sets an empty description. `src/vision.js:182` uses the same pattern on a list sorted best first, so it keeps the lowest-scoring duplicate.
*Fix:* keep the highest-ranked entry, or merge the missing fields.

**M8. UPC-E barcodes are rejected.** `src/media.js:5-12`. *Reproduced.* The scanner returns UPC-E codes as 8 digits, which are then checked with the EAN-8 formula. A valid UPC-E code (`04252614`) fails, and no manual form opens.
*Fix:* expand UPC-E to UPC-A before validating, using the scanner's reported format.

**M9. RPG enrichment marks fiction as games with high confidence.** `src/rpg-enrichment.js:12-25`, `103`, `137-143`. *Reproduced.* "The Call of Cthulhu and Other Weird Stories" and "Pathfinder: A Novel" are both classed as tabletop RPGs with high confidence, which makes them eligible for automatic writes. A title match alone counts as proof.
*Fix:* require separate tabletop evidence before giving high confidence to names that are also ordinary titles.

### HomeBox API contract

**M10. Labels for non-location containers do not work when scanned.** `src/homebox.js:132-135`, `151-158`; `src/client.js:395-401`, `458-463`. *Reproduced; HomeBox source.* The label page offers every item as a destination, but the importer's dropdown contains only locations. Opening such a label does nothing and shows no message. Scanning it in the app says it is not an available container.
*Fix:* load the scanned entity by ID and add it to the dropdown, or limit labels to locations.

**M11. Labels never show the asset ID.** `src/homebox.js:142`, `src/labels-client.js:115`, `155`. *HomeBox source.* The v0.26.2 tree endpoint returns only `id`, `name`, `type` and `children`, so every label falls back to `ID xxxxxxxx`. The mock in `test/homebox.test.js:134` includes an `assetId` the API does not send.
*Fix:* get asset IDs from the entity endpoints and correct the mock.

**M12. A box containing other boxes is shown as empty.** `src/homebox.js:106-130`, `src/client.js:161-164`. *HomeBox source.* The entity list returns only non-location items unless `isLocation=true` is sent. Nested boxes are therefore missing, and the UI says "This box is currently empty". Only the first 500 items are loaded, with no notice.
*Fix:* also request `isLocation=true`, page through the results, and use the returned `total`.

### Reliability and operations

**M13. No outgoing request has a timeout.** `src/homebox.js:36`, `src/books.js:37-43`, `src/media.js`, `src/brave.js:78`, `src/gemini.js:68`, `src/vision.js:114`. *Read.* Book providers run one after another, so a single stalled provider holds up the whole lookup and the browser has no cancel button. Later providers, including quota-limited ISBNdb, are called even after an exact match.
*Fix:* use `AbortSignal.timeout()` (about 5–8 seconds for catalogs, longer for Gemini) and stop after a good exact match. A timed-out HomeBox `POST` has an unknown outcome and must not be retried blindly.

**M14. Outages are reported as "no match".** `src/books.js:95`, `167`, `215`, `220`. *Reproduced.* Open Library is recorded as `no_match` even when it is unreachable, so `provider_unavailable` can never be returned for books. Hardcover errors and Brave failures are also logged as `no_match`. The test at `test/books.test.js` ("returns the manual-entry condition when every provider cannot be reached") locks this in.
*Fix:* record real outcomes. Do this together with H2, because the manual form currently depends on the wrong code.

**M15. HomeBox errors are hidden in the logs but sent to the browser.** `src/homebox.js:45-48`, `src/app.js:66-72`, `98-119`, `178-186`. *Reproduced.* A failed import logs only `homebox_failure`, with no status or cause, so a bad key, a missing parent and a validation error look the same. Meanwhile, the health, locations, labels and box routes return HomeBox's full error body to the browser and log nothing.
*Fix:* add a typed HomeBox error carrying the status. Log a safe summary and send the browser a short, specific message.

**M16. The camera can stay on after "Stop".** `src/client.js:412-443`. *Reproduced.* Pressing Stop while the permission prompt is open does nothing. When permission is granted, the camera starts with the preview and Stop button hidden, and it may still scan something. A successful read on the very first frame hits a similar gap.
*Fix:* tag each scan session, and stop the controls straight away if the session has been cancelled. Use the `controls` argument passed to the callback. Stop the camera when the page is hidden.

### Security and privacy

**M17. Known vulnerable dependencies.** `package-lock.json`. *`npm audit`.*
- `body-parser` 2.3.0 (high, denial of service) is the one that matters. JSON parsing runs on every request without authentication (`src/app.js:96`).
- `proxy-addr` 2.0.7 (critical) looks unreachable, because `trust proxy` is never enabled.
- `qs` 6.16.0 (moderate) affects `qs.stringify`, which this code does not call.

*Fix:* run `npm audit fix`. In a scratch copy it cleared all three without changing `package.json` ranges, and all 80 tests passed.

**M18. Missing browser protections, and images load from third parties.** `src/app.js:93-96`, `src/client.js:89-92`. *Reproduced (headers); read (images).* There is no Content-Security-Policy, frame protection, `nosniff` or referrer policy. Cover images load straight from provider URLs, and Brave and UPCitemdb can return any host. Those hosts see the user's IP address and, by default, the importer's hostname. This also breaks the `AGENTS.md` rule that the browser talks only to `/api/*`.
*Fix:* add the headers and set `referrerPolicy="no-referrer"` now. Either proxy images through a strict host allowlist, with size, type and private-address checks, or relax the rule in the docs.

**M19. The cover privacy notice is wrong when Gemini is enabled.** `public/index.html:42`. *Read.* It says photos go to Google Cloud Vision. With `GEMINI_API_KEY` set, they also go, or only go, to Gemini, whose data-use terms may differ.
*Fix:* return the active services from `/api/health` and name them.

### Tests and CI

**M20. Pull requests are not tested, and the browser code has no tests.** `.github/workflows/container.yml:3-7`, `test/`. *Checked in GitHub: PR #17 ran only CodeQL.*
- CI tests run only after a merge to `main`, in the same job that publishes `latest`. Dependabot PRs are merged untested. `npm audit` is never run in CI.
- `src/client.js` and `src/labels-client.js` (665 lines) have no tests. M1–M5 and M16 are all there.
- No test covers a failed `PUT`, a Discogs or UPCitemdb error, or the enrichment script's arguments. Branch coverage of `media.js` is 37%.
- Some HomeBox mocks differ from the real API (M11). The box-contents mock returns archived items, which v0.26.2 leaves out by default.

*Fix:* add a pull request workflow running install, build, test and audit. Move UI state logic into testable functions with jsdom tests. Build mocks from the v0.26.2 API schema.

---

## Low

- **L1. Not reliably installable, and no offline support.** `public/manifest.webmanifest`. There are no icons or service worker, and `labels.html` does not link the manifest, although `AGENTS.md` calls it an installable PWA. An offline draft queue would help in a storage unit, but it needs H1 fixed first. *Fix:* add icons, or drop the claim.
- **L2. Docs are out of date or disagree.**
  - `CONTRIBUTING.md` says Node 24 for local work; the README and `AGENTS.md` say 22.
  - The README uses PowerShell despite the Linux-only rule, and shows 0.4.6 as the current version.
  - It says provider keys are never in request URLs, but the Google Books key is (`src/books.js:63`, `src/vision.js:168`).
  - It suggests Docker secrets, but `*_FILE` variables are not supported.
- **L3. The enrichment command is missing from the container.** `Dockerfile:12-16` does not copy `scripts/`, but the README says the importer includes it.
- **L4. Enrichment reports could be committed.** The README suggests saving to `reports/`, which is not in `.gitignore`. Reports contain item names and IDs.
- **L5. Container hardening.** `Dockerfile`, `compose.example.yml`, `src/server.js`. There is no health check, `init`, read-only filesystem, dropped capabilities or `no-new-privileges`. Base images and Actions are not pinned by digest. There is no `SIGTERM` handler, so as PID 1 Node will probably wait for Docker's kill timeout; this was not tested.
- **L6. Product types are often misjudged.** `src/media.js:14-20`. "Light Switch" and "Network Switch" become Video Game; "Video Cable" and "Plastic Wrap Film" become Movie. The user cannot correct the type or quantity on a provider match. *Fix:* rely on category, tighten the patterns, and make both editable.
- **L7. Unknown API paths return the home page.** `src/app.js:175-177`. `GET /api/unknown` returns HTML with status 200. The same route returns 404 if the app is installed under a folder starting with a dot. *Fix:* add an `/api` 404 handler, and pass `root` to `sendFile`.
- **L8. Entity IDs are not checked.** `src/homebox.js:67`. An ID of `..` changes the HomeBox path to `/api/v1/`. The host is fixed and only `GET` is affected, so the impact is small. *Fix:* require a UUID.
- **L9. Client-supplied log fields are unbounded.** `src/app.js:148-150`, `164-165`. `provider` and `provenance` are logged as sent, up to the 6 MB body limit. Import and cover events also log identifiers without validating them, contrary to the README. *Fix:* allow known values only.
- **L10. "No match" results are retried.** `src/rpg-enrichment.js:275`. Each unmatched ISBN queries every provider three times, using up quota. *Fix:* retry only temporary failures.
- **L11. Label printing.**
  - `src/labels-client.js:149` turns accented letters into `>`: "Café" prints as "Caf >".
  - `public/styles.css:84` applies letter-size pages to the 4 × 2 inch thermal preset.
  - The Avery column spacing at `styles.css:69` and `77` looks about 1/16 to 3/32 inch off. Check it on real stock.
  - Changing the preset after generating labels leaves the preview and print button out of step.
- **L12. Accessibility.** Every match has the same "Add to selected box" label, focus is lost after an import, and `#box-view` announces its whole contents. Location options are sorted by name but shown by path, so the order looks random. *Fix:* name the item in each button and move focus to the barcode field.
- **L13. Google cover searches are loosely quoted.** `src/vision.js:166`. `intitle:` is followed by an unquoted title, so it probably applies only to the first word. Not tested against the live API.
- **L14. Maintainability.**
  - ISBN helpers are duplicated in `src/brave.js:4-22`, and there are two different `titleSimilarity` functions.
  - `User-Agent` strings say 0.1.
  - Failures are logged through `emitSuccess`.
  - The import in `src/media.js:121` sits at the bottom of the file.
  - `vision.js` has very long lines, browser and server code share one folder, and there is no linter or `engines` field.

---

## What's good

- **Credentials are handled well.** Keys stay on the server, HomeBox uses bearer auth, and the logs avoid keys, photos and OCR text.
- **No script injection or SSRF route was found.** Provider text is written with `textContent`, the one `innerHTML` use is a fixed string, and the server never fetches a URL supplied by the user.
- **Evidence rules are careful.** A scanned ISBN is never stamped onto a result that reports a different one. Gemini output is bounded, checked, and never used as an identifier.
- **The user confirms every import.** Model output is never written directly.
- **Enrichment is conservative by design.** It defaults to a dry run, re-reads each record before writing, and never overwrites existing game values. The update payload matches the v0.26.2 schema.
- **Description limits are correct.** They count UTF-8 bytes, as HomeBox does, and are tested end to end.
- **The structure is easy to test.** `createApp` and the providers accept injected dependencies.
- **Runtime basics are solid.** The container runs as a non-root user from a multi-stage build with only two runtime dependencies. Releases include provenance and an SBOM, and Dependabot and CodeQL are active.

## Prioritized fix list

| Order | Work | Findings |
| --- | --- | --- |
| 1 | Update dependencies so the required audit passes; add a pull request CI workflow | M17, M20 |
| 2 | Make imports safe: validate and bound first, recover from a failed `PUT`, disable the button | H1, M4 |
| 3 | Stop wrong or lost data: "Book" type, UPC as ISBN, stale state | H3, M1, M2, M3, M5 |
| 4 | Keep imports possible during outages; add timeouts and accurate error codes | H2, M13, M14, M15 |
| 5 | Make the enrichment script's arguments strict; tighten its matching | H6, M9 |
| 6 | Bind the example to localhost, document the access risk, add headers, fix the privacy notice | H5, M18, M19 |
| 7 | Accept ISBN-10 and UPC-E; fix false conflicts and duplicate merging | H4, M6, M7, M8 |
| 8 | Fix label targets, asset IDs and nested boxes; correct the mocks | M10, M11, M12 |
| 9 | Fix the camera stop race, with UI tests | M16, M20 |
| 10 | Docs, container hardening and cleanup | L1–L14 |

## Decisions for the owner

- **H5:** is a reverse proxy with authentication assumed in every deployment, or should the importer have its own access control?
- **M10:** should ordinary items be valid destinations, or should labels be limited to locations?
- **M18:** should cover images be proxied, or is loading them from third parties acceptable?
