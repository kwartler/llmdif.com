<!-- AI assisted with Claude -->
# LLM Dif (llmdif.com)

Compare AI models side by side on cost, speed and quality. Send one business task to 2 to 4 large language models, watch the answers stream in, follow up to see context costs grow, score the answers, price the choice at business scale, and download a submission file.

A project by [Ted Kwartler](https://tedkwartler.com/). Built on [SPA-foundation](https://github.com/kwartler/SPA-foundation). Used for the Session 3 homework in CSCI E-96 Data Mining for Business (Spring 2027).

## Files

| File | Purpose |
|------|---------|
| `public/index.html` | Page, SEO metadata, static About and FAQ |
| `public/app.js` | The comparison app |
| `public/app.css` | App styles on top of the shared theme |
| `public/config.js` | Course Worker URL, app id, assignment id |
| `public/dmb-kit.js`, `public/dmb-theme.css` | Copied from SPA-foundation `shared/` (copy again when the kit changes) |
| `wrangler.toml` | Cloudflare static hosting |

## Deploy

1. Set `apiBase` in `public/config.js` to the course Worker URL.
2. In SPA-foundation `worker/wrangler.toml`, make sure `ALLOWED_ORIGINS` includes `https://llmdif.com` and `https://www.llmdif.com`, then redeploy the Worker.
3. From this folder: `npx wrangler deploy`.
4. In Cloudflare: Workers & Pages, `llmdif`, Settings, Domains & Routes, add custom domains `llmdif.com` and `www.llmdif.com`.

Or connect this repo in Cloudflare (Workers & Pages, Create, import from GitHub) so every push deploys automatically.

## What students submit

The JSON download contains the task, every call (prompts, answers, tokens, cost, timing) with the course Worker's signature, the rubric scores, the scale estimate, the recommended model, the recommendation and the reflection. Verify a folder of submissions in R with `courseapps::verifyFolder()`.
