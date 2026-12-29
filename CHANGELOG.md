# Changelog

All notable changes to HomeBox Importer are documented here.

## Unreleased

### Changed

- ISBN lookup, cover lookup, Brave Search and RPG enrichment share one set of
  identifier, title-similarity and Google Books/Open Library mapping helpers.
  The browser server and the RPG enrichment CLI read provider settings from one
  shared configuration.
- Outgoing provider requests identify the importer with its current release
  version instead of `0.1`.
- `package.json` declares Node.js 22 or newer, and `npm run lint` checks
  JavaScript syntax, LF line endings, final newlines and trailing whitespace.

### Fixed

- Title matching folds accents, so cover and web results for `Pokémon` match
  `Pokemon`.
- A malformed Google Books or Open Library record is reported as an invalid
  provider response in every workflow, instead of only in cover lookup.

## [0.6.0] - 2026-12-27

### Added

- Provider matches can be corrected before import: item type, title, core
  fields and quantity. This does not require cover scanning to be configured.
- Manual book entries accept a quantity.

### Changed

- **Breaking:** `/api/import/books` and `/api/import/items` return HTTP 400
  and identify the unexpected field. API clients must send only fields
  accepted by the route they call.
- **Breaking:** `enrich-rpg-books.mjs --write` now requires either
  `--apply-report=<file>` or the new `--unreviewed` flag.
- Import requests validate identifiers, destination UUIDs, positive whole-number
  quantities, and HomeBox text limits before creating an item.
- Unknown `/api` paths return a JSON 404.
- RPG enrichment no longer assigns high confidence from a game-line name or
  edition alone; separate tabletop evidence is required, and fiction is never
  written by inference.

### Fixed

- Transient HomeBox update failures are retried against the same created
  entity. If the update ultimately fails, the API returns HTTP 207 with the
  created entity ID. The browser prevents duplicate submissions and shows that
  ID when an import is incomplete.
- The browser keeps the selected destination and box contents in sync, discards
  stale lookup and cover responses, and preserves newer drafts when an older
  import completes.
- Catalog matching preserves conflicting ISBN evidence for import validation,
  recognizes equivalent ISBN-10 and ISBN-13 values, and retains distinct
  editions and the strongest cover matches.
- Barcode lookups accept ISBN-10 check digits ending in `X`, expand UPC-E
  scans, and route 12-digit UPCs beginning with `978` as retail barcodes.
  Validation rejects barcode text with unsupported characters.
- Book, media, and cover lookups continue past provider failures. When every
  provider attempt fails, the app reports the outage and keeps editable
  manual entry available.
- A manual retail-barcode entry typed as `Book` no longer loses its barcode,
  creator, publisher and quantity.
- Product types now come from provider categories and specific platform or
  format terms, so light switches, network switches, video cables and plastic
  film are no longer classified as video games or movies.
- Rejected unknown, repeated, empty and conflicting enrichment arguments before
  any HomeBox request, so a mistyped `--apply-report` cannot start an
  unreviewed write.
- Limited retries to temporary failures. Every write attempt re-reads the
  record and skips archived, renamed or otherwise changed records. Permanent
  book-provider "no match" results are no longer retried.
- Sent only validated ISBNs from book records to external providers, including
  ISBN-10 values ending in `X`.

### Security

- Updated Express transitive dependencies `body-parser` to 2.4.0,
  `proxy-addr` to 2.0.8, and `qs` to 6.17.2 to resolve npm audit advisories.
- Updated the browser-bundled DOMPurify dependency from 3.4.13 to 3.5.1.

### Verification

- The production build and all 153 automated tests pass on Ubuntu with Node.js
  22.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.5.0] - 2026-09-07

### Added

- Added dry-run and explicitly enabled write workflows for independently
  inferring canonical `Game System` and `Game Edition` text fields on tabletop
  RPG books from locations, media type, tags, titles, descriptions, ISBN
  metadata, publishers, and existing custom fields.
- Added separate high, medium, and low confidence classifications. Only
  high-confidence values are written automatically; lower-confidence and
  conflicting matches remain in the review report.
- Added approved-report write mode so a reviewed dry-run snapshot can be
  applied without expanding its scope when external ISBN results later change.

### Changed

- Full HomeBox entities are fetched immediately before update and merged into
  complete v0.26.2 `EntityUpdate` payloads. Existing non-empty game fields,
  tags, locations, relationships, metadata, and `Edition or Printing` values
  remain authoritative and unchanged.
- Updated the transitive `qs` dependency from 6.15.3 to 6.16.0 to resolve the
  current denial-of-service advisories reported by npm audit.

### Verification

- The production build and all 78 automated tests pass on Ubuntu with Node.js
  22.
- Dry-run, exact approved-plan application, and zero-write idempotent reapply
  were verified against HomeBox v0.26.2.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.4.6] - 2026-08-30

### Fixed

- Added the existing `Incorrect match? Scan cover instead` action to
  UPCitemdb results so ambiguous legacy UPC matches can pivot directly to the
  book-cover workflow.
- Prevented the rejected UPC from being treated as a scanned ISBN during the
  cover lookup, allowing a cover-verified catalog ISBN to be imported without
  a false identifier conflict.

### Verification

- The production build and all 65 automated tests pass on Ubuntu with Node.js
  22.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.4.5] - 2026-08-30

### Fixed

- Bounded descriptions sent to HomeBox by UTF-8 byte length rather than
  JavaScript UTF-16 units, preventing multibyte provider text from exceeding
  HomeBox's 1,000-byte entity-description validator.
- Applied the same Unicode-safe bounded description to both entity creation and
  enrichment without splitting surrogate pairs or changing shorter text.

### Verification

- The production build and all 64 automated tests pass on Ubuntu with Node.js
  22.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.4.4] - 2026-08-30

### Fixed

- Preserved validated Gemini cover suggestions as an editable, visibly
  AI-assisted option even when catalog candidates are also returned.
- Rescored catalog candidates against Gemini's title and author metadata and
  rejected candidates that conflict with available author or publisher
  evidence. This prevents unrelated records such as Numenera Character Options
  from displacing Eclipse Phase Second Edition: Character Options.
- Distinguished AI-extracted metadata from catalog-confirmed editions in the
  cover-scan result message while retaining explicit review before import.

### Verification

- The production build and all 62 automated tests pass on Ubuntu with Node.js
  22.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.4.3] - 2026-08-30

### Added

- Added optional, server-side Gemini cover extraction with schema-constrained,
  validated metadata suggestions and a configurable `GEMINI_MODEL` defaulting
  to `gemini-2.5-flash`.
- Added Gemini-only cover scanning plus safe fallback between Gemini, Google
  Cloud Vision OCR, catalog matching, and editable manual entry.

### Security

- The Gemini schema excludes ISBNs, barcodes, catalog numbers, descriptions,
  and synopses. Model output remains an editable suggestion and cannot bypass
  deterministic catalog matching or the user's explicit import action.

### Verification

- The production build and all 60 automated tests pass on Ubuntu with Node.js
  22.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.4.2] - 2026-08-30

### Fixed

- Tightened cover-title matching so long unrelated catalog titles cannot pass
  merely by containing one or two generic OCR words. Single-word cover queries
  now require an exact one-word catalog title, while exact scanned ISBN evidence
  still takes precedence.

### Verification

- The production build and all 53 automated tests pass on Ubuntu with Node.js
  22.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.4.1] - 2026-08-30

### Added

- Added a first-class identifier-less book workflow with optional cover OCR,
  edition/printing, format, and accurately labeled alternate catalog fields.
- Added terminal `import.failed` events with correlation IDs for validation,
  identifier-conflict, and HomeBox write failures.

### Fixed

- Book candidates are now routed by explicit media type instead of the
  presence of provider-reported ISBN metadata. A scanned ISBN remains physical
  item evidence when a provider omits it, while conflicting provider and scan
  identifiers block import for review.
- Identifier-less cover searches keep catalog ISBNs informational and do not
  apply them to a physical copy that has no ISBN.

### Verification

- The production build and all 50 automated tests pass on Ubuntu with Node.js
  22.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.4.0] - 2026-08-29

### Added

- Added coded operational failures, opaque correlation IDs, secret-safe provider-attempt summaries, and exactly one terminal structured event per lookup.
- Added structured Vision OCR line/word extraction, bounded fielded catalog searches, candidate deduplication and scoring, and editable OCR-assisted manual book drafts.
- Added import provenance for provider candidates and the distinct manual-entry paths after no match, rejected candidate, or unsuccessful cover search.

### Changed

- Expected validation and no-match outcomes no longer emit stack traces; unexpected defects retain secret-safe diagnostic stacks.
- Cover candidates with conflicting ISBNs are penalized and never receive the scanned ISBN, while exact-ISBN candidates always outrank OCR-only results.

## [0.3.13] - 2026-08-26

### Added

- Added secret-safe structured JSON success logs for book, media, and cover
  lookups, including the selected provider, result count, and elapsed time.
- Added structured import completion logs with destination, HomeBox entity and
  asset identifiers, quantity, provider, and elapsed time.
- Added bounded Docker `json-file` rotation to the example Compose service.

### Verification

- The production build and all automated tests pass.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.3.12] - 2026-08-26

### Added

- Added an optional server-side Brave Search API fallback for exact ISBN and
  OCR-title searches when catalog providers do not return a trustworthy match.

### Fixed

- Reject loosely related cover-search candidates using distinctive OCR title
  overlap and never attach a scanned ISBN to a result that does not report it.

### Verification

- The production build and all 39 automated tests pass.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.3.11] - 2026-08-25

### Added

- Added optional server-side `GOOGLE_BOOKS_API_KEY` support for both ISBN and
  cover-text Google Books searches so requests use configured project quota
  and reporting without exposing the key to the browser.

### Verification

- The production build and all 32 automated tests pass.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.3.10] - 2026-08-25

### Added

- Displayed the contributing metadata provider on every lookup candidate.
- Added an `Incorrect match? Scan cover instead` action for provider-backed
  book results when cover OCR is configured. The suspect result is set aside,
  manual entry remains available, and the cover workflow is brought into view.

### Verification

- The production build and all 31 automated tests pass.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.3.9] - 2026-08-25

### Added

- Added optional Google Cloud Vision cover OCR after ISBN metadata lookup
  failures. Cover text is searched through Google Books and Open Library, and
  candidates require review before import.

### Fixed

- Isolated book metadata provider transport and response failures so one
  unavailable provider no longer aborts the lookup chain or prevents editable
  manual entry.
- Kept cover OCR progress and results visible inside the mobile cover panel,
  distinguished unreadable photos from catalog misses and request failures,
  and exposed recognized text to assist manual entry.

### Verification

- The production build and all 29 automated tests pass.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.

## [0.3.8] - 2026-08-18

### Changed

- Updated the build and runtime container images from Node.js 24 Alpine to
  Node.js 26 Alpine. Local development and GitHub Actions continue to use
  Node.js 24 LTS.
- Updated `@zxing/browser` from 0.1.5 to 0.2.1, including its compatible
  `@zxing/library` peer dependency, while preserving the existing ISBN,
  UPC/EAN/GTIN, and container-QR scanning workflows.
- Updated esbuild from 0.25.12 to 0.28.2.
- Updated the container publishing workflow to current major versions of
  `actions/checkout`, `actions/setup-node`, `docker/setup-buildx-action`,
  `docker/login-action`, `docker/metadata-action`, and
  `docker/build-push-action`.
- Added grouped weekly Dependabot maintenance for npm, GitHub Actions, and
  Docker dependencies.

### Security

- Updated the bundled DOMPurify dependency from 3.4.12 to 3.4.13, resolving
  the moderate XSS advisory affecting 3.4.12 and earlier.

### Verification

- The production build and all 22 automated tests pass.
- Both the full npm audit and the production-only audit report zero known
  vulnerabilities.
- Post-merge GitHub Actions successfully built and published the multi-platform
  `linux/amd64` and `linux/arm64` container image.

[0.4.6]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.4.6
[0.4.5]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.4.5
[0.4.4]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.4.4
[0.4.3]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.4.3
[0.4.2]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.4.2
[0.4.1]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.4.1
[0.4.0]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.4.0
[0.3.13]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.3.13
[0.3.12]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.3.12
[0.3.11]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.3.11
[0.3.10]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.3.10
[0.3.9]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.3.9
[0.3.8]: https://github.com/KoshiirRa/homebox-importer/releases/tag/v0.3.8
