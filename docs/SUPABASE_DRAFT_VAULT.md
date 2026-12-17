# Supabase Draft Vault — isolated rollout

This branch adds a cloud-backed Draft Vault path to the card intake save and inventory restore flows. It is isolated on `supabase-draft-vault` and is **not merged into production `main`**. Cloud photo upload must complete before the card is marked saved; local metadata keeps photo references while the inventory view downloads photos for editing/display.

## Supabase setup (one-time)

1. Create a Supabase project (free tier is sufficient for a small test inventory; check current storage/bandwidth limits before relying on it long-term).
2. In Supabase SQL Editor, run `supabase/draft-vault-schema.sql`. This creates the private `dd-draft-vault` storage bucket and `dd_draft_vault_cards` table. RLS is enabled and no public/anon policies are created.
3. In Netlify Site configuration → Environment variables, add:
   - `SUPABASE_URL` — project URL
   - `SUPABASE_SERVICE_ROLE_KEY` — service-role secret (server only; never add to client JS)
   - `DD_APP_ACCESS_CODE` — existing DoerfDugout workspace access code
4. Deploy the isolated branch as a Netlify Deploy Preview and configure the same environment variables on that preview. Do not merge to `main` until a real Supabase save/restore run has been verified.

## API contract

- `POST /.netlify/functions/draft-vault` with JSON action `prepare` requests short-lived Supabase signed upload URLs for each photo, then action `finalize` upserts card metadata after the browser uploads the binary Blob directly to Supabase Storage. Netlify never receives the photo bytes, avoiding its synchronous function request payload ceiling.
- `GET /.netlify/functions/draft-vault`: list up to 500 saved draft metadata rows.
- Both require `x-dd-access-code`. Supabase service-role credentials remain server-side.
- Photo uploads allow JPEG/PNG/WebP, up to 15 MiB each and 12 photos per card. The browser uploads directly to Supabase Storage using short-lived per-file tokens; Supabase bucket policy limits remain enforced.
- The endpoint uploads photo objects then upserts the card row. If metadata upsert fails, it attempts to remove newly uploaded objects. This is compensating cleanup, not a distributed transaction.

## Integration gate

Before wiring this into the intake UI, run endpoint tests with a Supabase preview project, save a one-card draft and a 10-card batch, verify metadata and each photo object in Supabase, reload/list records, use signed URLs to restore every photo, repeat an update, and test a forced DB failure after photo upload. Only then connect the UI adapter behind a feature flag. Existing local drafts and listing/eBay workflow must remain untouched.
