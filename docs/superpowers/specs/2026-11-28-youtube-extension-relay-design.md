# YouTube imports through a browser extension

## Why

Pasting a YouTube link is the headline import path (ADR-0087). Hosted on Vercel, every YouTube import fails: YouTube answers requests from datacenter addresses with "Sign in to confirm you're not a bot". This was reproduced on 2026-11-28 from a Vercel Sandbox in iad1: blocked from the AWS address and through Cloudflare WARP, across five yt-dlp player clients. Cookies don't fix it at scale (a site can't read youtube.com cookies, and a user's Google session used from a datacenter gets logged out or flagged). Residential proxies work but cost money per GB.

The owner chose a free path that keeps "paste a link": a browser extension makes YouTube's requests from the user's own connection, where YouTube already trusts them. After a one-time install the user notices nothing.

## Goals

- A YouTube link pasted on the hosted app imports with no step beyond installing the extension once.
- No per-import cost to Nimbus: video bytes go from YouTube to the user's browser to R2, never through our functions or worker.
- When YouTube changes, the fix is a worker deploy (a new yt-dlp), not an extension release.
- Local and self-hosted instances keep working exactly as today. The extension serves the hosted app only (heycamps.dev, plus localhost for development); self-hosted instances download directly, usually from a home connection that YouTube accepts. Relay needs `STORAGE_BACKEND=s3` (local storage has no multipart uploads). _(Builder's-check call.)_
- Idle costs stay near zero: the extension talks to Nimbus only while one of its user's YouTube imports is waiting or running, so Neon can sleep and no function sits in a long-poll all day. _(Builder's-check call.)_

## Non-goals

- Twitch and other sites: they keep downloading on the worker.
- Safari and mobile browsers. Their users upload the file.
- Getting past YouTube's checks from our servers (proxies, cookie pools, WARP).
- Live capture of streams.

## Anti-goals

- The extension must not become a general proxy our server can point anywhere. It fetches only YouTube hosts.
- It must not send or read the user's YouTube or Google cookies.
- An import must not silently hang. If no extension is reachable, the user is told what to do.

## Constraints

- YouTube ties each media URL to the address that requested the page data (`ip=` in the URL), so the same browser that fetches the page data must download the media.
- Vercel Daemons take no inbound connections, so the worker can't be reached by the extension directly. Worker and extension talk through the web app and the database.
- Chrome Web Store policy forbids extensions that "facilitate the unauthorized download of copyrighted content", and a March 2026 rejection cited YouTube. Firefox's store currently lists YouTube downloaders. Nimbus's "only videos you have the rights to" rule (invariant 10) is the argument for review, not a guarantee.
- The whole repo rules apply: `features/*` doesn't import UI; server modules start with `server-only`; long work runs in the worker; every string a person reads is in en-US and pt-BR; `pnpm check:guidelines`, lint, typecheck and tests pass.

## Approaches

1. **Relay (chosen).** yt-dlp keeps running on the worker. Its HTTP requests are handed to the extension, which performs them from the user's browser and returns the responses. yt-dlp resolves the format URLs; the extension then downloads the media and uploads it to R2 through presigned multipart parts. The extension is small and rarely changes; yt-dlp keeps doing the extraction and is updated with a deploy.
2. **Self-contained extension.** The extension extracts and downloads on its own with a JavaScript library (YouTube.js). Simpler wiring, but every YouTube change needs an extension release through store review, so imports break for days at a time.
3. **Hybrid:** the extension extracts with a library and the worker only receives files. Same release-cadence problem as 2.

The owner picked the extension route; the relay was the recommended build and the owner handed over the how.

## Design

### Flow

```
1. User pastes a YouTube link        → project + download job, as today
2. Worker runs yt-dlp (info/resolve) → direct attempt first
3. Bot check (or YOUTUBE_VIA_EXTENSION=always)
                                     → job switches to relay mode
4. yt-dlp's requests                 → relay tasks in Postgres
5. Extension (user's browser)        → picks up tasks via the web app, fetches, posts responses
6. yt-dlp resolves format URLs       → worker creates multipart uploads in R2
7. Extension                         → downloads video and audio streams in ranges, PUTs parts to R2
8. Worker                            → completes uploads, merges with ffmpeg, continues the pipeline
```

### Worker side

- **Relay proxy.** A local HTTP proxy inside the worker process that yt-dlp uses via `--proxy`. For HTTPS it terminates the CONNECT tunnel with a certificate it generates (yt-dlp runs with `--no-check-certificates` in relay mode only), reads the plain request, writes a relay task, waits for the response and writes it back. This works with the standalone yt-dlp binary and needs no yt-dlp plugin.
- **Two phases.** Phase 1 runs yt-dlp through the proxy to get info and the chosen format URLs (`--print` of the selected formats' URLs and sizes, same format rules as today's `download`). Phase 2 doesn't use yt-dlp: the worker opens one multipart upload per stream and hands the extension the media URLs and the presigned part URLs. When both streams are in R2, the worker fetches them through the existing storage cache and merges them with ffmpeg into the project's source, as yt-dlp's merge did before.
- **Whose browser.** Only the person who pasted the link (owner's decision). Projects belong to a workspace and have no creator today, so the importer's user id is recorded when the link is imported (a column on the project, with a migration; the builder picks project vs job) and relay tasks route to that user only. Nobody else's connection is ever used for someone's import, including other members of the same workspace.
- **Downloader interface.** Relay mode lives behind the existing `Downloader` interface, so the pipeline step doesn't change shape. `info()` and `download()` take an optional relay context: the importer's user id.
- **When to relay.** Direct first; on the bot-check error, relay. `YOUTUBE_VIA_EXTENSION=never|fallback|always` (default `fallback`) lets hosted instances skip the doomed direct attempt (`always`) and local runs keep today's behaviour (`never`).
- **Waiting.** The worker on Hobby is started by hand (and later on demand), so the import may sit queued before relay starts. Once relay starts, the step waits up to 10 minutes for the user's extension to pick up the first task, showing "Waiting for your browser" on the overview. Past that it fails with a new error ("Open Nimbus in a browser with the extension installed, then retry") and a reason the UI can show. A task in flight holds the job lease through the usual heartbeat. _(Builder's-check call: 30 s was too short for a worker that starts later than the page.)_ See "Changed during the build" for the final timeouts.

### Relay storage

- `relay_tasks`: id, job id, user id, kind (`fetch` | `transfer`), request (method, URL, headers, base64 body), status, response (status, headers, base64 body, or error), created/claimed/finished times. Small responses only for `fetch`; `transfer` tasks carry stream URLs, byte ranges and presigned part URLs, and report part ETags.
- Rows are deleted when the job settles; the sweep removes leftovers older than a day.

### Web app

- `GET /api/extension/tasks` (long-poll, up to 25 s) returns the next tasks for the caller. `POST /api/extension/tasks/[id]` posts a result. Both are authenticated with a short-lived extension token, not cookies.
- **Pairing.** When a signed-in page loads, it asks the extension (via `externally_connectable` messaging, origin `https://heycamps.dev` and localhost) whether it's installed and hands it a token tied to that user, valid for 12 h and refreshed on each page load. Tokens are signed with `NIMBUS_SECRET_KEY` like upload tokens. See "Changed during the build": pairing became a content script.
- **Import UI.** The link import card shows whether the extension is connected. On a hosted instance without it, a YouTube link shows "Install the Nimbus extension to import from YouTube" with store links per browser. The project overview shows the download step waiting for the browser, then progress from transferred bytes.
- Every string in en-US and pt-BR. The patterns follow `docs/UX_PATTERNS.md` (StatusPill for states).

### Extension

- Manifest V3, one codebase for Chrome and Firefox, in `extension/` in this repo.
- Permissions: host permissions for `*.youtube.com`, `*.googlevideo.com`, `*.ytimg.com`, `youtubei.googleapis.com`, the Nimbus origin(s) and the R2 endpoint. Nothing else.
- Loop: it polls only while it knows of pending work. A Nimbus page tells it when its user has a YouTube import queued or running (the page already knows from the project list and events); the extension then long-polls until the web app answers that nothing is pending, and goes quiet again. No polling while idle, so Neon can sleep. `fetch` tasks: check the URL's host against the allowlist, fetch with `credentials: "omit"`, post the response back. `transfer` tasks: download the stream in ranges (sized to the part size, at least 5 MiB), PUT each range to its presigned part URL, report ETags, retry a part three times.
- It runs only while the browser is open; it doesn't need a Nimbus tab beyond the one that paired it. How it stays alive under MV3 (service worker vs offscreen document) is the builder's call.
- No analytics, no remote code. A privacy policy for both stores saying it only fetches YouTube on the user's request and uploads to Nimbus.

### Distribution

- Submit to the Chrome Web Store and Firefox Add-ons with a listing that states it imports videos the user has the rights to into Nimbus. If Chrome rejects it, Firefox (and Edge, if its store accepts it) ships, and Chrome users upload files. The owner accepts that risk.

## Left to the builder

- The MITM proxy implementation in Node (library or hand-rolled), and certificate generation per host.
- MV3 keep-alive strategy and the long-poll vs WebSocket choice for the extension's channel (Vercel Functions support WebSockets; long-poll is the default because it matches the rest of the app).
- The extension's build tooling and how its tests run (unit tests for the allowlist, task loop and part upload; an integration test with a fake extension client driving relay tasks against the real routes).
- Exact copy, within the UX patterns.
- An ADR for the relay and one for the new env setting; DEPLOY.md and PIPELINE.md updates.

## Open risks

- YouTube can bind media URLs or require tokens in ways the browser fetch doesn't satisfy (for example SABR-only formats or a media PO token). yt-dlp's client choice usually avoids those; if it stops, the extension would need the media token too.
- Chrome store rejection (see Distribution).
- Long transfers depend on the browser staying open; closing it fails the step, and a retry resumes from the parts already uploaded only if the builder keeps the multipart upload open across retries.

## Changed during the build

- **Pairing** is a content script on `https://heycamps.dev` and `http://localhost:3000` plus `window.postMessage`, not `externally_connectable`, which Firefox lacks. The content script checks `event.source` and the origin and relays to the background script. There are no extension ids to configure; the store links come from `NEXT_PUBLIC_NIMBUS_EXTENSION_CHROME_URL` and `_FIREFOX_URL`.
- **Token**: the HMAC is domain-separated from upload tokens, though it uses the same `NIMBUS_SECRET_KEY`. A 401 from the task routes makes the extension drop the token and stop polling until the page pairs it again.
- **Keep-alive**: the page asks the server every 60 seconds, through a server action, whether an import is queued or running, and tells the extension. The extension keeps polling while it heard "pending" in the last 2 minutes or the server's last answer said so, so a worker started after the page still finds it awake.
- **Waiting**: first pickup 10 minutes. After the first claim, a task pending for 2 minutes with nothing moving, or claimed and not finished (fetch 60 s; transfer `max(5 min, part size / 256 KiB/s)`), fails the step with the install-the-extension error.
- **Transfers**: one `transfer` task per multipart part, for per-part progress and timeouts.
- **Permissions**: no cookies permission; host permissions are the YouTube hosts, the two Nimbus origins and `https://*.r2.cloudflarestorage.com/*`.
- **Hosted bot-check copy** tells people to install the extension instead of editing `.env.local`.
