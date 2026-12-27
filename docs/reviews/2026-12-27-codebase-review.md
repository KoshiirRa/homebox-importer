# HomeBox Importer codebase review · 2026-12-27

## Summary

**Fix write safety and deployment access first.** A failed import can leave an entity behind, an empty approval-file argument can widen a batch to the entire inventory, and a stale box panel can direct a user to the wrong destination. The example deployment also publishes a service that uses one HomeBox identity for every caller. Both dependency audits failed despite all 80 tests passing. The review identified 7 high, 16 medium and 6 low findings.

I reviewed v0.5.0 at `08e3d452e8039f7086a4d3ecbd6ee0f85d61cf58`. At checkout, `git log -1` and the remote main ref agreed with the isolated `agent/codebase-review` branch. Line references below use that revision. Only this report changes the repository.

### Evidence and limits

I traced the Node routes, adapters, browser clients, batch command, tests, documentation and delivery files. I compared the client with the [tagged HomeBox v0.26.2 Swagger document](https://github.com/sysadminsmedia/homebox/blob/v0.26.2/backend/app/api/static/docs/swagger.json), including Bearer auth, the entity list, tree, create and update schemas. I used synthetic responses, local loopback HTTP, in-memory batch doubles and a minimal DOM with deferred fetch and camera promises. I did not contact a live HomeBox instance or metadata provider, access a database, test physical devices or printers, or build, publish or deploy an image. A DOM double verifies state transitions only. Deployment exposure depends on network and proxy configuration.

| Check | Result on Node 22.23.2 and npm 10.9.8 |
| --- | --- |
| `npm ci` | Passed with an engine warning for `@zxing/library@0.23.0`, which declares Node 24 or newer. |
| `npm run build` | Passed. Both ignored browser bundles were generated. |
| `npm test` | Passed with 80 tests, zero failures and zero skips. A second run with `node --test --experimental-test-coverage` also passed. |
| Lint and typecheck | Neither script exists in `package.json:6-11`. Both `npm run … --if-present` checks skipped. Separate `node --check` runs passed for all source, script and test modules. |
| `npm audit` and `npm audit --omit=dev` | Both exited 1 with the same three advisories, one critical, one high and one moderate. No dependency changes were made. |
| `docker compose -f compose.example.yml config --quiet` | Passed with an isolated environment and placeholder key. This checks configuration syntax only. |

## Critical

No application-level critical finding was confirmed. The critical rating for one dependency is the advisory's upstream severity. Its affected trust configuration was absent in the reviewed application. See H4.

## High

### H1. An empty report path removes the batch approval boundary

`scripts/enrich-rpg-books.mjs:7-12,26-28` · `src/rpg-enrichment.js:261-275,331-337` · `README.md:147-159`

The CLI chooses approved mode by path truthiness. With `--write --apply-report=`, an empty shell variable silently selects fresh inventory-wide inference and writes. A space-separated argument is also ignored. With all HomeBox methods replaced by doubles, an empty path caused one full scan and one update outside any approved plan.

**Fix.** Parse options strictly, reject empty, unknown, duplicate or malformed arguments before connecting, and require a distinct explicit option for unrestricted writes. Test that every invalid approval invocation makes zero HomeBox calls.

### H2. An import can report failure after creation and duplicate on retry

`src/homebox.js:196-243` · `src/app.js:53-73` · `src/client.js:111-116,261-270,362-378`

The POST creates the entity before the importer constructs its metadata and sends a PUT. A rejected PUT loses the known ID in a generic 502. Retrying produced **POST, PUT, POST, PUT** in a mock. A double tap also starts separate requests. There is no in-flight guard, operation identity or duplicate check. A lost POST response leaves the result uncertain even if the server completed it.

**Fix.** Validate and prepare metadata before POST, lock the action while pending, and return a distinct partial-success result with the created ID. Offer recovery against that ID after checking current state. For unknown outcomes, reconcile with HomeBox and ask the user to distinguish a retry from another physical copy. Never automatically repeat a create or delete a partial record. Test simultaneous submissions and failure at each step.

### H3. Direct access to the published port can bypass proxy authentication

`src/server.js:3-5` · `src/app.js:93-118,126-170` · `src/homebox.js:28-39` · `compose.example.yml:18-19` · `README.md:62-68` · `SECURITY.md:9-13`

The importer listens on all interfaces. Both Compose examples publish the port on all host interfaces. Anyone who can reach it can list inventory paths, inspect box contents, create entities with the configured HomeBox key and consume provider quota. The security policy advises authenticated proxy access, but the examples leave a second route around that proxy. There is no application-level authentication or rate limit. This does not establish that any particular installation is public.

**Fix.** Default to a private proxy network or a loopback-only binding for a same-host proxy. Require authenticated HTTPS for every route, limit expensive lookups and uploads, and verify direct access is blocked. Give the importer the least HomeBox privilege available. Include a deployment check for unauthenticated reads and writes.

### H4. Both audits flag production dependencies, including the JSON parser

`package-lock.json:580-582,1492-1494,1523-1525` · `src/app.js:93-96` · `Dockerfile:13-16`

`npm ls` confirmed all three packages under Express. The JSON middleware accepts compressed bodies by default, making the parser advisory the most directly relevant. I did not attempt exploitation.

| Locked package | npm severity and advisory | Relevance |
| --- | --- | --- |
| body-parser 2.3.0 | High · [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828) | Compressed-body denial of service. The global JSON parser runs before route validation. |
| proxy-addr 2.0.7 | Critical · [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) | IP trust bypass under affected subnet settings. No custom Express proxy trust or IP authorization was found. |
| qs 6.16.0 | Moderate · [GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw) | The affected comma-format stringify call was absent from application code. |

**Fix.** Review the available non-forced lockfile updates in a separate change. Rebuild both bundles and the production image, run the tests and repeat both audits. Disable request inflation if compressed requests are unnecessary. Keep the full audit because browser libraries also come from development dependencies.

### H5. Batch retries can overwrite edits made after the first read

`src/rpg-enrichment.js:147-175,191-200,230-247,331-340` · `README.md:159`

Both write paths retry the same full PUT after any error, including permanent failures. The payload includes notes, tags, parent, quantities and fields. A mock transient failure yielded one detail read and two identical writes. A concurrent correction or a manual game field entered between attempts can be overwritten. The approved path also accepts a previously reviewed ID after the record has been archived or repurposed.

**Fix.** Retry only transient failures. Re-read, recheck eligibility and recompute the merge before every retry. Skip already-applied changes and flag changed or archived records for review. Use a conditional write if the supported API provides one, otherwise document the remaining read/write race. Test a lost success response and a concurrent manual edit.

### H6. The displayed box and actual import destination can disagree

`src/client.js:131-179,362-377,395-409,445-464`

After opening box A, changing the selector to B leaves A's contents and URL in place. The panel's “Add items to this box” button announces A but only moves focus. The POST reads B. The DOM double reproduced the contradictory selection and announcement. Late contents responses can also replace a newer box, and a successful import leaves the old contents on screen.

**Fix.** Route QR, deep-link, dropdown and panel actions through one selection function. Tie the panel, URL and pending request to that ID, discard late responses, and refresh the selected box after a successful import. Assert the announced destination and POST parent agree.

### H7. Catalog conflicts are erased before the import guard can see them

`src/books.js:68-75,126-130,169-173,197-201,225-232` · `src/app.js:34-42,143-157` · `src/vision.js:102-110` · `README.md:76`

A catalog that explicitly reports a different ISBN is mapped to the same empty string as a catalog with no ISBN. The route adds the scanned identifier, so the conflict check passes and the wrong edition can be saved under the scan. A mock Google Books result demonstrated this. A second fixture showed that a later same-title result without evidence replaces an exact match before ranking. Cover search has the opposite problem, choosing the first valid ISBN even if the scan is also present later in the list.

**Fix.** Preserve reported identifiers and distinguish missing, equivalent and conflicting evidence. Compare equivalent ISBN-10/13 pairs, prefer exact matches across the entire set, and keep distinct editions separate. Block conflicting imports and always offer an editable alternative. Test real adapter output through the import route, including equal titles and mixed identifier lists.

## Medium

### M1. Import validation happens too late and silently changes quantities

`src/app.js:143-170` · `src/homebox.js:167-174,196-214,230-235` · `src/client.js:255-269`

The routes accept unchecked field types, unvalidated identifier strings and arbitrary item extras. A string in `creators` passed validation, caused one mock POST and then failed at `.join()` before PUT. A whitespace-only item name passes. The combined book title can exceed Swagger's 255-character name maximum. Both client and server truncate quantities with `parseInt` or turn invalid values into one. A typed value can therefore differ from stored inventory.

**Fix.** Validate a narrow input schema before any HomeBox call. Check trimmed and composed names, parent IDs, arrays of bounded strings, supported identifiers and finite quantities. Keep the explicit identifier-less path. Generate custom fields server-side and return field-specific 4xx errors. Require valid positive whole counts for grouped items and test that invalid payloads produce zero writes.

### M2. The unified lookup misroutes valid barcodes and strips meaningful characters

`src/app.js:121-130` · `src/media.js:1-11` · `src/books.js:4-21` · `src/client.js:337-355` · `public/index.html:25-28`

The UI's route strips all non-digits, including an ISBN-10 check character X, then recognizes books by prefix and any valid GTIN length. A valid ISBN-10 and a valid 12-digit UPC beginning with 978 both returned 400 in loopback checks. Arbitrary text containing enough digits can turn into a lookup. The ISBN validator accepts any checksum-valid EAN-13 without checking its book prefix. An empty lookup falls through to the HTML shell and fails JSON parsing.

**Fix.** Parse once using explicit separator rules, preserve X, require ISBN length and prefix where applicable and route other valid GTINs to media. Provide an input mode that permits X. Return JSON 4xx for empty or unknown API paths before the SPA fallback at `src/app.js:174-177`. Test formatted, ambiguous and invalid values through the unified route.

### M3. Cover drafts can reintroduce a rejected UPC as a book ISBN

`src/cover-status.js:42-50` · `src/client.js:69-74,194-200,295-324` · `test/cover-status.test.js:49-52`

The initial UPCitemdb rejection correctly clears the cover identifier. Both the Gemini suggestion alongside matches and a no-match draft then use the live barcode input. In the DOM check, the blank ISBN became the rejected 12-digit UPC after `cover_no_match`. The draft sets both ISBN fields to that value, so they agree and pass the server check at `src/app.js:145-157`.

**Fix.** Carry the immutable, validated cover identifier and identifier-less flag through every draft path. Keep a rejected UPC out of ISBN fields. Test the resulting import payload for both outcomes.

### M4. Selecting Book on a manual retail item silently loses user input

`src/client.js:201-205,240-259,362-373` · `src/candidate.js:1-3` · `src/homebox.js:167-184`

The general form offers Book, which switches the endpoint without converting the object. It sends `barcode`, `creators`, `manufacturer` and `quantity` to a book mapper expecting ISBN, authors and publisher, and that mapper omits quantity. A user can enter three copies with a creator and receive one copy without those details. Provider matches also go straight to Add with a fixed quantity of one and no general edit action.

**Fix.** Route by validated record shape. Keep retail books as quantity-aware items with a separate barcode or explicitly convert the fields and preserve counts. Allow users to edit or reject every match, even without configured cover services. Assert the final HomeBox payload for each manual type.

### M5. Slow responses can replace newer scans or destroy a draft

`src/client.js:15-20,295-359,362-389`

Lookups, image preparation and imports use shared mutable state. Completing two deferred requests in reverse order displayed the old match under the new input. Failure paths read the current input, and an older successful import clears the next draft. Previous Add buttons remain usable during a new lookup and after invalid input.

**Fix.** Snapshot the scan, mode and draft at action start. Cancel superseded reads or ignore their results, invalidate previous actions and scope import cleanup to the submitted draft. Test rapid scans, switching to identifier-less entry and starting a second draft during an import.

### M6. Provider failures either block fallback or masquerade as missing metadata

`src/media.js:26-69,88-119` · `src/books.js:37-51,93-95,113-118,219-223` · `src/vision.js:150-175,193-195` · `src/client.js:346-358`

A mocked Discogs 429 stopped all media lookup before MusicBrainz and UPCitemdb. Transport and JSON errors can do the same. The resulting error lacks a manual-entry path. Conversely, a total book outage returned `provider_no_match` because failed Open Library JSON becomes an empty object. An unavailable sole OCR provider produced `cover_no_text`. Users may retake a good photo or assume a catalog was actually searched.

**Fix.** Isolate each provider's HTTP, JSON and mapping errors. Keep separate unavailable, invalid-response and genuine no-match outcomes, with bounded attempt summaries. Continue to the next provider and offer manual entry for valid identifiers even during outages. Test 429, timeout, bad JSON, unexpected shapes, mixed outcomes and total outage.

### M7. Integrations have no application deadline and accept malformed successes

`src/homebox.js:28-49,137-148,218-243` · `src/app.js:98-106` · `src/books.js:60-95` · `src/vision.js:164-175` · `src/client.js:453-467`

There is no explicit request budget or abort signal. Slow sequential catalogs and the slowest member of cover search can hold up fallback. HomeBox success bodies can be arbitrary text. A mock HTML 200 yielded `ok: true` from health, a non-array tree becomes an empty list, and a missing create ID can lead to an update targeting `undefined`. The UI reports a connection even if the returned health flag is false.

**Fix.** Apply per-request and overall deadlines, bound response sizes and validate endpoint-specific results, including entity IDs, before proceeding. Surface unhealthy or invalid responses clearly. Restrict retry with backoff and jitter to transient, safe operations, respecting provider limits. Keep uncertain writes on the H2 recovery path.

### M8. HomeBox errors and client-controlled fields escape the intended redaction boundary

`src/homebox.js:40-48` · `src/app.js:45-70,98-118,149-165,178-185` · `src/rpg-enrichment.js:245-247,284-286,338-340` · `scripts/enrich-rpg-books.mjs:29`

HomeBox error messages embed the complete upstream body. A synthetic marker appeared in a locations HTTP error. Batch paths write these messages to reports and stderr. Normal import failures are wrapped, but provider and provenance values flow from client JSON into logs without type or length restrictions. The batch report itself contains inventory metadata and `reports/` is missing from `.gitignore:1-5`.

**Fix.** Convert integration errors at the client boundary to safe codes, statuses and operation names. Only expose approved public messages and explicit cover-draft fields. Allowlist and bound log fields. Keep inventory reports outside source control and the Docker context. Test that synthetic markers never reach HTTP errors, logs or batch error summaries.

### M9. Enrichment can send ordinary serial numbers to book providers

`src/rpg-enrichment.js:203-207,267-283` · `scripts/enrich-rpg-books.mjs:19-28` · `src/books.js:8-21,54-64`

The batch falls back from ISBN to serial and model numbers. A matching length alone makes the record book-like before classification. A synthetic ordinary item with a checksum-valid retail EAN reached the lookup callback in dry-run mode. Such values can pass the book validator and leave the household, while legitimate ISBN-10s ending in X are excluded. Retrying permanent lookup misses also consumes quota.

**Fix.** Require affirmative book evidence and a validated ISBN before external lookup. Prefer the explicit field and make inference from other fields opt-in for confirmed books. Skip permanent failures and document external queries in dry-run mode. Test that unrelated serial numbers trigger no provider calls.

### M10. Some printable QR labels cannot be used by the importer

`src/homebox.js:132-157` · `src/labels-client.js:63-69,193-197` · `src/client.js:395-407,453-464` · `README.md:92`

Label search includes the full tree. The importer loads only the locations tree and requires a matching option. A non-location label is rejected by the scanner and silently ignored on deep link. The tests explicitly model different trees but never round-trip the generated destination.

**Fix.** Define separate rules for viewing contents and selecting an eligible parent. Resolve a scanned ID on the server and show an explicit view-only or invalid-destination state when necessary. Generate only labels whose advertised action works. Test both QR entry paths against both tree types.

### M11. Box contents and batch enumeration can silently omit records

`src/homebox.js:60-82,106-128` · `src/client.js:145-164` · `test/homebox.test.js:165-203`

Box contents fetch only page one and count archived children before filtering them. The batch stops on a page shorter than the requested size even when the response declares more results. With a simulated server returning one of three records and a smaller effective page size, both methods returned one. No server-side cap is assumed.

**Fix.** Share a paginator that preserves `parentIds` on every page, uses returned pagination metadata, handles empty or repeated pages safely and flags incomplete results. Derive the displayed count from active children. Test more than 500 children, a smaller effective page size, archived-only pages and repeated responses.

### M12. Stop camera can leave a hidden scanner running

`src/client.js:412-449` · `public/index.html:30-36`

Stop hides the controls even if startup is still awaiting camera permission. A deferred reader resolved after Stop with its stream still active and no visible Stop button. An immediate first-frame decode can also precede assignment of the returned controls. Repeated starts share one handle. There is no page-hide cleanup.

**Fix.** Give each session an identity, prevent overlapping starts, stop late controls immediately and use the callback's own controls on decode. Release tracks on page hide and distinguish denial, insecure context and missing devices. Test delayed grants, first-frame success and repeated starts on a secure mobile origin.

### M13. The photo disclosure and browser network boundary are inaccurate

`public/index.html:39-45` · `src/vision.js:150-176` · `src/gemini.js:62-81` · `src/client.js:81-92` · `src/brave.js:54-67` · `src/media.js:100-112` · `AGENTS.md:27-28`

The upload notice names only Vision and promises disposal. Gemini may receive the image alone or alongside Vision, and extracted text can reach catalogs and Brave. Separately, provider-controlled image URLs go directly into browser image requests. These disclose client network information to third parties and violate the same-origin API rule. This is a browser request, with no evidence of server-side image fetching or script execution.

**Fix.** Disclose actual enabled processors and distinguish importer retention from provider policy before upload. Omit remote images or use a tightly restricted same-origin image service with approved HTTPS origins, redirect and address checks, size and type limits. Avoid an arbitrary URL proxy. Enforce a Content Security Policy consistent with the resulting image design.

### M14. The tests miss the browser and can swallow failed assertions

`test/app.test.js:57-114,191-258` · `test/books.test.js:66-73,221-231` · `src/books.js:37-42` · `test/media.test.js:11-48` · `test/rpg-enrichment.test.js:126-144,166-182`

The HTTP workflow test checks HTML text and calls routes directly. Coverage omitted both browser entry points, the CLI and server startup. It also missed the HomeBox non-OK branch, normal batch write block and retry body. Media branch coverage was 36.54%. The Hardcover prefix test asserts inside a fake fetch whose exceptions are caught as provider outages. In a separate mock, a deliberately failed assertion still satisfied the expected no-match rejection. The Vision fallback fixture at `test/vision.test.js:152-167` expects rejection despite returning a matching title and author. At `src/vision.js:178-192`, sorting by descending score and then keeping the last entry per key discards the strongest query. In a mock, a candidate accepted from the title query alone disappeared when the author query returned the same candidate.

**Fix.** Assert captured calls outside adapter catch blocks and verify error codes and attempts. Keep the best score per candidate and test query-order independence. Add a small browser suite with mocked APIs, mocked camera controls and keyboard-only interactions. Exercise actual CLI parsing and the complete route-to-HomeBox boundary under faults. No flakiness surfaced in two runs.

### M15. The release workflow has no pre-merge checks or audit gate

`.github/workflows/container.yml:3-32,54-65` · `Dockerfile:1-16` · `CONTRIBUTING.md:15-23`

The only workflow is triggered by main, release tags or manual dispatch. Tests run on Node 24, and the frontend build runs inside the Node 26 image build. Neither audit runs. This lets the current audit failures pass the release job. The job has package-write permission throughout and never smoke-tests the resulting runtime. The final image omits `scripts/`, so its advertised npm enrichment command cannot run inside the container.

**Fix.** Add a read-only PR job with clean install, explicit build, tests and both audits, then gate publication separately. Test the documented local runtime as well. Smoke-test the runtime with mock configuration and static assets. Either ship the enrichment entry point intentionally or label the command as source-checkout only. Pin third-party Actions and base images to reviewed revisions with automated updates.

### M16. The reset instructions can destroy an existing inventory

`README.md:161-163` · `SECURITY.md:14`

The README tells readers to delete and recreate the HomeBox volume before production. It mentions junk records but provides no boundary for someone attaching this companion to an existing installation. Following that instruction on the system of record would erase more than importer test data.

**Fix.** Remove volume deletion from the normal onboarding path. Scope any reset instructions to a separately identified disposable instance, require a verified backup and restore procedure, and explicitly exclude existing inventories.

## Low

### L1. Installation and offline expectations exceed the PWA implementation

`AGENTS.md:17` · `public/manifest.webmanifest:1-8` · `public/index.html:7,56` · `src/client.js:47-55,453-467` · `scripts/build.mjs:3-8`

The manifest has standalone display settings but no icons. There is no service worker, offline shell or reconnect action. Installation affordances vary by browser. A transient failure of either startup request prevents location rendering until reload. There is no offline write queue, which avoids replaying uncertain writes.

**Fix.** Add suitable icons and verify installation on supported platforms. Document online-only operations, show offline state and allow retry without losing current input. If shell caching is added, version static assets and exclude inventory, photos, credentials and writes.

### L2. Keyboard and screen-reader users lose context during result changes

`src/client.js:81-128,261-274,374-377` · `public/index.html:35-36,53-54` · `public/styles.css:19,33,82`

Every result button has the same accessible name. Removing a focused card after success provides no explicit next focus target. Manual validation focuses the input but does not associate the message with it. Three camera controls share a non-wrapping row, and the busy animation has no reduced-motion alternative.

**Fix.** Include the item title in accessible action names, associate errors with fields, restore focus to the barcode input on success, allow wrapping and respect reduced motion. Verify narrow screens, zoom, keyboard navigation and live announcements.

### L3. Printed labels can differ from the preview

`src/labels-client.js:28-32,87-137,149-151,171-190` · `public/styles.css:81-93`

Changing stock, selection or base URL leaves the previous preview active. The Brother PDF reads current inputs while browser print uses the old DOM. The 4 × 2 preset still uses the default letter page. URL construction discards a configured path prefix, and PDF path cleanup replaces every non-ASCII character with a separator.

**Fix.** Freeze a generation snapshot or invalidate the preview on changes. Validate the destination URL before persisting it, reject embedded credentials and support or explicitly disallow subpaths. Supply matching page rules and Unicode-capable text handling. Test the actual decoded QR target, page dimensions and multilingual labels.

### L4. Runtime, configuration and credential guidance disagree

`CONTRIBUTING.md:5-13` · `AGENTS.md:12-14,41` · `package-lock.json:507-518` · `README.md:28-40,51-52,80` · `.env.example:1-2` · `compose.example.yml:6-7` · `src/books.js:60-64` · `src/vision.js:165-168`

Contributing specifies Node 24 locally, while the baseline specifies 22 and the locked scanner peer requires at least 24. The setup example uses PowerShell. The example environment names the in-process key while Compose requires a differently named host variable. No file-based secret loader is present. The README says keys never enter URLs, but both Google Books paths add the key to server-side query strings, where outbound URL logging could capture it.

**Fix.** Align the runtime guidance and scanner dependency, provide Bash commands, explain host-to-container variable mapping and document how secrets reach the process. Prefer supported header authentication where available and redact query strings from telemetry. Document the actual server-side transport.

### L5. Duplicated identifier and provider logic has diverged

`src/books.js:4-51` · `src/brave.js:4-22,71-90` · `src/vision.js:102-114,164-176` · `src/media.js:22-119` · `src/app.js:190-214` · `scripts/enrich-rpg-books.mjs:19-24`

ISBN validation is duplicated, Google and Open Library mapping varies by entry point, and fetch wrappers disagree about null results, outages and malformed data. Browser and CLI provider configuration are separately assembled. These differences contribute to H7 and M6.

**Fix.** Extract a shared identifier parser, evidence-preserving catalog mappers and a small provider result contract. Keep ranking specific to each workflow. Use shared fixtures for lookup, cover and enrichment before consolidating adapters.

### L6. Container isolation and private-file exclusions could be stronger

`Dockerfile:10-19` · `compose.example.yml:1-24` · `.dockerignore:1-5` · `.gitignore:1-5`

The runtime drops to the Node user and Compose rotates logs. The example still uses a mutable image tag and has no explicit resource ceilings, read-only filesystem or capability restrictions. Only the exact local environment filename is excluded. Variant environment files and inventory reports can enter the build context, although current selective COPY instructions do not put them in the final image.

**Fix.** Pin a reviewed release or digest, test a read-only root filesystem, drop unused capabilities and set no-new-privileges and appropriate resource limits. Exclude private environment variants and reports while retaining the public example.

## What's good

- `src/homebox.js:28-39,60-68,167-208` centralizes HTTP access, attaches Bearer credentials server-side and uses documented parent and native quantity fields. The RPG update mapper at `src/rpg-enrichment.js:147-160` covers the tagged Swagger update properties. I found no database access.
- `src/homebox.js:5-18,199-205,218-224` applies the same Unicode-safe description bound on both writes. `test/app.test.js:191-258` exercises both writes through realistic adapter boundaries.
- `src/client.js:58-66,97-109,143-159` and `src/labels-client.js:104-119` use DOM text properties for untrusted names. The observed HTML assignment is constant. Static serving is rooted in the public directory, IDs are encoded for reads, and upstream hosts come from configuration or fixed provider endpoints. I found no direct DOM XSS, arbitrary server-side URL fetch or filesystem traversal path in the reviewed flows. The local batch report path is a CLI input only.
- `src/gemini.js:15-35,46-53` bounds suggestions and excludes identifier fields. `src/app.js:34-42` protects explicit identifier-less catalog imports. Native labels, live status regions and manual entry provide a useful foundation.
- `Dockerfile:1-19` separates build and runtime dependencies. `.github/workflows/container.yml:35-40,54-65` uses the repository token and produces multi-architecture images with provenance and an SBOM.

## Prioritized fixes

1. **Contain immediate operational risk.** Restrict access, patch and re-audit runtime dependencies, fail closed on batch arguments and remove destructive setup advice (H1, H3, H4, M16).
2. **Protect writes.** Validate before POST, recover partial imports, guard duplicate actions and re-read before retrying updates (H2, H5, M1).
3. **Preserve physical identity.** Synchronize destination state, reject stale responses and preserve identifier evidence and manual fields end to end (H6, H7, M2–M5).
4. **Make incomplete results explicit.** Repair provider fallback, deadlines, error redaction, batch privacy, QR eligibility and pagination (M6–M11).
5. **Add regression gates alongside each repair.** Start with fault-injected API and CLI tests, then browser state and camera tests, PR verification and an image smoke test (M12–M15). Follow with the installation, accessibility, print, documentation and maintenance work (L1–L6).
