# DoerfDugout Intake Rebuild — Technical Spec

Status: specification only; no production intake changes.
Branch: intake-rebuild-spec
Baseline: main at f61890ebc709c0204e4e47e6dcca4029b32aa7bd
Goal: replace fragile intake/save pipeline without touching existing listing, AI, eBay, or saved inventory workflows until tests pass.

## Product flow
1. Upload front, back, and optional detail photos.
2. Create local draft immediately with stable UUID, timestamps, state, and photo references.
3. Persist photo Blobs separately from metadata; never Base64 in card records.
4. Confirm persistence with transaction completion and read-back verification.
5. Run AI identification only after local draft/photo save; AI failure leaves draft intact and retryable.
6. Review/edit identity and listing fields; edits update metadata only.
7. Mark ready-to-list only after required fields/photos validate.
8. Connect ready drafts to existing listing/eBay pipeline through an adapter; don't rewrite that pipeline.

## Architecture
- Pin Dexie 4 and bundle locally (no CDN runtime dependency).
- Storage module owns schema, migrations, CRUD, photo operations, verification, diagnostics.
- Tables: cards (metadata/status/identity/listing fields only); photos (photo UUID, cardId, side, order, Blob, MIME, byte size, dimensions, timestamp); intakeJobs (optional resumable stage/attempt/error state).
- Stable UUIDs; indexes on cardId/status; unique photo IDs.
- Prepare, resize, convert images BEFORE opening a transaction. Never await fetch, FileReader, compression, AI, or unrelated work inside a transaction.
- Use short transactions; await transaction completion, not just request success.
- No separate DB per save, schema-version churn, or timeout-as-success.
- Save photos and metadata together atomically when possible. If staged, use draft state and explicit recovery/cleanup.
- UI stages: Preparing photos → Saving draft → Verifying → Saved → Identifying (optional) → Review → Ready.
- Persistence failure retains page data and offers retry/export; never clears intake.
- Diagnostics record stage, error name/message, transaction result, photo count/bytes, browser/version, quota estimate when available.

## Data protection and migration
- Do not modify, upgrade, delete, or migrate current production DB during initial build.
- New module uses isolated versioned namespace dd_intake_v2.
- Existing inventory stays readable through current code and a read-only compatibility adapter.
- Export/import backup includes metadata and photo Blobs, manifest, size checks, and restore preview.
- Migration is separate, opt-in, backup-first, and only after acceptance tests/user approval.

## Acceptance tests (required before production integration)
1. Single front/back save, transaction completion, read-back Blob size/type/content, reload persistence.
2. 10 cards / 40+ photos; responsive UI and correct progress; all references intact.
3. Repeat save/update idempotent; no duplicates.
4. AI rejection, timeout, malformed response: saved draft/photos remain recoverable and retryable.
5. Reload/close between stages: recovery discovers incomplete drafts and resumes safely.
6. Quota/transaction error: accurate stage-specific message, no false Saved state, no loss of in-memory intake.
7. Existing 56-card inventory remains readable and untouched; compare counts and data hashes where possible.
8. Playwright Chromium + WebKit tests; final manual Safari test because Playwright WebKit is not identical to Apple Safari.
9. No secrets in client bundle and no eBay publishing during intake tests.
10. Existing AI review, comps, scheduling, eBay draft/publish remain unchanged after integration.

## Build sequence
A. Add spec on isolated branch.
B. Implement storage module + fake IndexedDB and real browser tests.
C. Build isolated intake UI with test-only save/restore/diagnostics.
D. Test Chromium, WebKit, and a copy of the current Safari backup.
E. Add compatibility adapter; full workflow without publishing to eBay.
F. Review diff and acceptance checklist; only then propose production integration.
G. Preserve rollback commit and recovery export. Each test records browser, build SHA, stage, result, evidence; don't repeat identical user tests without a changed build or diagnosis.

## Non-goals
- No full app rewrite, new AI provider, eBay rewrite, clearing browser storage, or asking user to re-upload inventory.
- No production deployment before acceptance criteria pass.
