# DoerfDugout

DoerfDugout is a baseball-card listing workspace for preparing and scheduling eBay listings.

## Listing workflow

1. **Upload a batch:** Add up to 40 front, back, and detail photos.
2. **Process the batch:** One combined AI pass groups photos and identifies cards. Sold-price research runs for cards routed to basic or detailed research; ordinary low-value base cards can skip paid research to protect the API budget.
3. **Review the results:** Cards are separated into **Ready to Post** and **Needs Review**. The app uses a default condition of **Near Mint or Better**; only possible visible defects or other genuine uncertainty should require review.
4. **Post or review:** **Post Ready Listings** creates and verifies unpublished eBay drafts and adds them to the publishing schedule. **Review Next Card** opens the next card that needs a human decision.

The app does not publish cards during batch processing. Scheduled publication is disabled by default. An account-level eBay preflight must pass and automatic publishing must be explicitly enabled before scheduled cards can go live.

## Local development and tests

```bash
npm install
npm test
npm run dev
```

The automated test suite currently covers the shared eBay listing payload, card-condition descriptors, package weights, and auction/fixed-price offer formatting.

## Practice mode

Practice mode is on by default in the browser. It blocks AI, sold-comps, eBay image-upload, and publishing requests so the interface can be explored without spending API credits or changing the eBay account.

Turn Practice mode off only when you are ready to test connected services. A valid workspace access code is required for protected AI, research, and publishing actions.

## Required Netlify environment variables

- `OPENAI_API_KEY` — bulk and single-card AI analysis.
- `DD_APP_ACCESS_CODE` — workspace access code.
- `TRAWL_API_KEY` — 90-day sold-comps research.
- `EBAY_CLIENT_ID` and `EBAY_CLIENT_SECRET` — eBay OAuth/API access.

Optional usage limits:

- `DD_MONTHLY_BULK_PROCESS_LIMIT` — maximum bulk AI runs per month (defaults to 20).
- `DD_MONTHLY_AI_CALL_LIMIT` — maximum single-card AI analyses per month (defaults to 120).

eBay authorization data and usage records are stored in Netlify Blobs. Never commit access codes, API keys, client secrets, access tokens, or refresh tokens.

## Deployment

Netlify publishes the site from the repository's `main` branch. Build and function settings are defined in `netlify.toml`.
