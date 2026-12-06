# DoerfDugout Listing Assistant

A private seller workflow for preparing baseball-card listings for eBay.

## Current status

Initial scaffold only. eBay OAuth and listing creation are not yet wired up.

## Planned workflow

1. Upload front/back photos for a batch of cards.
2. Review card identification; uncertain details must be flagged, never guessed.
3. Research exact sold comparables separately from active asking prices.
4. Prepare eBay titles (80-character maximum), descriptions, item specifics, pricing and shipping suggestions.
5. Export a CSV compatible with the selected eBay upload workflow.

## Security

- Never commit eBay client secrets, access tokens, refresh tokens, or private keys.
- Store credentials as Netlify environment variables.
- Use OAuth authorization-code flow for seller-specific access.
- Request only the eBay scopes required by the features being used.
- Do not expose tokens to browser JavaScript.

## Local development

```bash
npm install
npm run dev
```

## Netlify environment variables (to be configured)

- `EBAY_CLIENT_ID`
- `EBAY_CLIENT_SECRET`
- `EBAY_RUNAME` (eBay redirect URL name)
- `EBAY_SCOPES`

Do not add real secret values to this repository.

## Deployment

Connect this repository to Netlify. The Netlify build command and publish directory are defined in `netlify.toml`.
