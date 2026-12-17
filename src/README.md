# DoerfDugout Intake V2 — Isolated Storage Module

This module is intentionally not wired into the live app. It uses a separate database name so the current inventory and app storage are untouched.

## Install and test
`npm install`
`npm test`
`npm run test:browser`

The browser test opens a disposable local page and exercises IndexedDB in Chromium and WebKit. Manual Safari acceptance is still required before production integration.

## API
- `openIntakeDB()`
- `saveDraft(card, photos)` — atomic card + photo save, then read-back verify
- `getDraft(id)`, `listDrafts()`, `getPhotos(cardId)`
- `updateDraft(id, patch)`
- `deleteDraft(id)`
- `exportBackup()`, `restoreBackup(backup)`
- `diagnostics()`

Photos must be Blob/File objects. Image preparation/resizing happens before calling saveDraft. No AI, network calls, FileReader, or compression inside IndexedDB transactions.
