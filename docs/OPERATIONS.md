# Operations

What was deployed, created or written outside the repository, and how to undo it. Nothing else exists.

## Created or changed outside the repository

| What                                        | Where                                                                              | When       | How to undo                                                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------ |
| GitHub Pages site (build type: workflow)    | `Victor-Wambua/sadaka` settings, serving `https://victor-wambua.github.io/sadaka/` | 2026-11-29 | `gh api -X DELETE repos/Victor-Wambua/sadaka/pages`                                  |
| Repository description, homepage and topics | `Victor-Wambua/sadaka`                                                             | 2026-11-29 | `gh repo edit Victor-Wambua/sadaka --homepage "" --description ""` and remove topics |
| Release `v0.1.0`                            | `Victor-Wambua/sadaka` releases                                                    | 2026-11-29 | `gh release delete v0.1.0 --yes && git push origin :refs/tags/v0.1.0`                |

No Cloudflare resource, database, secret or cloud account was created. No other repository was written to. No
payment was sent to any gateway, mock or real, by the builder.

## Deploying it for real (a church's own server)

Not done, and not claimed. The server code in `server/` runs unchanged on Node or on a Cloudflare Worker with D1;
`server/db/core.ts` is the only storage interface. A real deployment needs:

1. A host that sends the headers in `server/app.ts` (the demo cannot, so it uses a `<meta>` policy).
2. A secret for `phoneHashKey` (any long random string, set from the host's secrets; never committed). Variable name:
   `PHONE_HASH_KEY`.
3. Real accounts and PINs instead of the public demo PIN; an `INSERT` into `users` through `createUser`.
4. The church's own Daraja till or paybill, via the owner's gateway in live mode (Daraja Go Live). Nothing here claims
   production readiness.
5. PIN hashing: 600,000 PBKDF2 iterations took about 55 ms in Node on the build machine. A Cloudflare Worker on the free
   plan allows 10 ms of CPU per request, so either use a paid plan or measure and lower `pbkdf2Iterations` and record
   the number.
6. Per-IP rate limiting at the edge for the public routes; the demo throttles in the database only.
7. Backups of the database, and a retention job for gift records according to the church's own policy.

## Dependabot

Weekly, grouped, at most three open pull requests (`.github/dependabot.yml`). The builder merges or closes the ones it
caused before the final report; if the environment denies the merge, the open pull requests are listed in the report.

## Running the checks

```bash
npm ci
npm run check            # lint, types, tests
npm run test:coverage    # coverage of shared/ and server/
npm run build && npm run preview     # http://localhost:4414
npm run test:e2e         # needs Playwright browsers; set CHROME_PATH if the bundled Chromium is missing
npm run measure          # bundle sizes and throttled timings, writes docs/evidence/performance.json
npm run lighthouse       # writes docs/evidence/lighthouse-mobile.json
```
