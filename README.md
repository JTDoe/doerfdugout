# DoerfDugout

DoerfDugout is a baseball-card listing workspace for preparing eBay drafts.

## Rebuilt app test

The rebuilt interface is available at **`/test`**. The existing homepage remains unchanged while the new workflow is tested.

Test the rebuilt app in this order:

1. Open `/test` and enter the workspace access code.
2. Add front and back photos for one card first. You can add more cards after the first pass.
3. Choose **Identify my cards** and wait for the photo grouping and card details.
4. Check the player, year, set, card number, team, parallel, title, description, and photo assignments.
5. Choose **Save my cards**. The cards and photos are stored in this browser on this device.
6. Use **Research sold prices** when needed. It searches the last 90 days, separates exact matches from related results, and saves the research with the card to avoid an automatic repeat lookup.
7. When the details and two photo sides are correct, save an eBay draft. The app uploads the photos and verifies the offer is **UNPUBLISHED**.

**Important:** the eBay integration uses the production eBay API to create real, unpublished drafts in the connected account. It does not publish them. Review the draft in eBay before publishing it yourself. AI identification and sold-price research use connected services and may consume API credits.

The rebuilt test workspace has its own browser database. Its first clean-slate pass clears the prior DoerfDugout draft store on that browser, consistent with the rebuild request. It does not clear your eBay account.

## Current scope of the rebuilt test

- Upload and process up to 40 card photos per batch.
- AI photo grouping and conservative card identification.
- Local card/photo saving and editable card details.
- Review confirmation before sending uncertain or manually edited cards to eBay.
- 90-day sold-comps research with exact-match filtering and local caching.
- eBay photo upload and creation/verification of unpublished drafts.

The rebuilt test is not yet the replacement for the existing homepage. Scheduling, inventory/sales management, and the complete batch-publishing workflow still need to be integrated and tested before switching the main entry point.

## Local development and tests

```bash
npm install
npm test
npm run dev
```

The existing automated test suite covers the shared eBay listing payload, card-condition descriptors, package weights, and auction/fixed-price offer formatting.

## Required Netlify environment variables

- `OPENAI_API_KEY` — bulk and single-card AI analysis.
- `DD_APP_ACCESS_CODE` — workspace access code.\n- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` — required only for the isolated Draft Vault preview; service-role key stays server-side.
- `TRAWL_API_KEY` — 90-day sold-comps research.
- `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` — eBay OAuth/API access.

eBay authorization data and usage records are stored in Netlify Blobs. Never commit access codes, API keys, client secrets, access tokens, or refresh tokens.

## Deployment

Netlify publishes the site from the repository's `main` branch. Build and function settings are defined in `netlify.toml`.
