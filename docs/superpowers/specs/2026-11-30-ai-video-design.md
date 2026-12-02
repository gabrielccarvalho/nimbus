# AI video: design

Status: draft for review · 2026-11-30

## Intent

Nimbus is pivoting to also make long horizontal YouTube videos with almost no work from the user. Today a project starts from a recording. An AI video starts from a topic: Nimbus studies what works on YouTube for that topic, writes a script, voices it, gathers footage, edits it in the same style as the shorts and hands the draft to the clip editor. The user makes two decisions: the script and the final cut. Everything between them runs on its own.

It is for customer workspaces (streamers and clippers today) and is sold per plan.

## Goals

- Topic ("GTA 6") and angle ("Explicando o final de GTA 6") in, a finished 16:9 draft of 5–15 minutes out.
- Research is grounded in data: outlier videos on the topic, meaning views far above their channel's norm, and the angles and hooks that made them work.
- The user picks an angle, edits the script, presses Go, and doesn't have to come back until the draft is ready.
- The draft opens in the clip editor, where every shot, cut, caption, effect, music cue and line of narration can be changed before Approve.
- Footage is gathered from the most legally safe source that matches each shot (see Sources).

## Non-goals (for now)

- Vertical shorts cut from an AI video. It's a natural follow-up, not v1.
- Auto-publishing. Publishing stays the existing, human-approved flow.
- On-camera avatars or lip-synced presenters.
- Generated video.

## Anti-goals

- **Rendering or publishing without a person.** Invariant 1 stands: the draft is a preview, and only Approve renders.
- **Hiding where footage came from.** Every shot shows its source and rights tier in the editor and in the publish dialog.
- **Generated images that pass as real game footage** or depict real people or a game's characters.
- **A run that silently burns quota.** Spend is checked against the plan before each paid step.

## Constraints found in the codebase and the world

- **Clips assume one source recording.** `clips.parts` (ADR-0081) are ranges of the project's single `source` asset, capped at 12 (`CLIP_MAX_PARTS`), and rendering opens that one file once per part.
- **Invariant 10 ("Only videos you have the rights to")** is the stated argument for the extension's Chrome Web Store review (ADR-0096). Sourcing tier 6 changes it, so it needs an ADR and a rewrite of the invariant.
- **YouTube Data API quota is per Google Cloud project, not per user.** It's 10,000 units a day, and `search.list` costs 100, so a few searches per video would cap the whole app at a handful of AI videos a day. Our call: **searches run through yt-dlp (`ytsearch`, with YouTube's own filter parameter for Creative Commons) instead of `search.list`.** On the hosted app they go through the relay. The Data API is used only for `videos.list` and `channels.list` (1 unit each), so a video costs tens of units, not thousands. This also keeps downloading separate from the API project that the B4 audit will review.
- **YouTube's Terms of Service forbid downloading** unless YouTube offers a download option, whatever the video's licence. This already applies to link imports (ADR-0040, ADR-0096). Creative Commons removes the copyright problem, not the Terms one.
- **On the hosted app, YouTube downloads go through the user's browser extension** (ADR-0096). Any shot that comes from YouTube needs the browser open while footage is gathered.
- **Text a person reads** ships in en-US and pt-BR. The script language is chosen per project and defaults to the workspace's language.
- **Long work never runs in a request.** Every step below is a worker job.

## Approaches considered

- **A. Footage as clip parts, generalised to any media file (picked).** A part gains a `assetId`. An AI video is a project of kind `ai` with many media assets and one horizontal clip, and the editor, preview, captions, effects and render keep their code. The cost is multi-source support in the player and the filtergraph, plus a higher part limit for AI clips. This is the evolution ADR-0081 set up.
- **B. Pre-assemble one "source" file and run the existing pipeline on it.** It reuses the most code, but swapping or trimming a shot means re-assembling the file, and the editor can't see shot boundaries. It fails "fully edit the cuts".
- **C. A separate composition entity with its own editor and renderer.** Two editors and two render paths, rejected for the same reasons as in ADR-0081.

## Decisions made with the user

- **Format:** long-form 16:9. The length target is picked at the start (5, 10 or 15 min).
- **Checkpoints:** the user picks one of the suggested angles and edits the script. After Go, everything is automatic up to the draft review. Approve renders.
- **Voice:** ElevenLabs on the server's key. Stock voices for everyone, plus an optional clone of the user's own voice from about a minute of audio. The audio can be taken from a past Nimbus recording.
- **Metering:** a monthly AI-video quota per plan, as a new `aiVideos` field on `PLANS`. Placeholders are Free 1, Creator 4, Studio 15 and Admin unlimited, all in config. These are our calls, all config:
  - **The first research run counts one `claudeRuns`.** Up to 2 re-runs per project are free; after that, each re-run counts again.
  - **Go counts one AI video, and that covers every model call after it:** the script, storyboard vision, voice and image generation. Storyboard vision does not touch `claudeRuns`.
  - **A run that fails before the draft gives the AI video back.** A cancel after Go doesn't.
  - **Re-voicing and "search again" are capped per project:** narration edits up to 50% of the script's characters, and 30 searches. Past the caps the editor says so; nothing is billed.
  - **The final render counts `renderMinutes` like any clip.** Free's single video is capped at 5 minutes so it fits.
- **Sources:** everything that can legally be used, in tier order (below). Arbitrary YouTube footage is opt-in per workspace.
- **No browser, no wait:** when the extension isn't reachable during sourcing, the draft is finished from the non-YouTube tiers, and the YouTube matches can be fetched later from the editor (see Footage).

## Sources

Each shot takes the first tier that yields a good match.

| Tier | Source                                                                                                                                                                                                   | How it's found                                                                                                                                                                                                                                                  | Rights                                                                                                                                                                           |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | The workspace's own media (past recordings, uploads)                                                                                                                                                     | Transcript search over the workspace's projects. Frames are looked at only inside the matched ranges, so there's no indexing of every stream. The chosen seconds are **copied** into the AI project, so deleting the original project breaks nothing (our call) | The user's own                                                                                                                                                                   |
| 2    | Creative Commons YouTube videos                                                                                                                                                                          | `search.list` with `videoLicense=creativeCommon`                                                                                                                                                                                                                | CC BY. Credits go into the description automatically                                                                                                                             |
| 3    | Official publisher and developer channels, plus a workspace allowlist of channels the user has permission from                                                                                           | Search restricted to those channel ids. The official list is a checked-in config file of channel ids that we maintain (seeded with the big publishers). Nothing is detected automatically, so nothing gets mislabelled as official (our call)                   | Press-kit use, or permission the user vouches for                                                                                                                                |
| 4    | Stock video (Pixabay by default, Pexels)                                                                                                                                                                 | Their search APIs, by the shot's visual description                                                                                                                                                                                                             | Free licences. Credit where requested                                                                                                                                            |
| 5    | Open images and designed cards: a stock photo (Ken Burns), then a Wikimedia Commons image under CC BY, CC0 or public domain (CC BY-SA is left out, ADR-0116), then a card Claude designs from the script | Stock and Commons search by the shot's visual description, judged by Claude on a contact sheet; the card from the scene's narration                                                                                                                             | Free licences; Commons authors and licences are recorded for the credits                                                                                                         |
| 6    | Any other YouTube video                                                                                                                                                                                  | Regular search                                                                                                                                                                                                                                                  | **Off by default.** The workspace turns it on in settings and accepts responsibility. Snippets are short and muted. Fair use is a defence, not a guarantee, and the copy says so |

Every sourced asset records `origin`: the tier, the source URL, the channel and the licence. The editor shows it per shot, and the publish dialog lists every source and pre-fills the credits.

## The flow

```
Topic + angle + length
  → research        (YouTube search + stats → outliers → Claude: 3 angles with the hooks behind them)
  → user picks an angle
  → scripting       (Claude: script as scenes, each with narration + a visual description + search terms)
  → user edits the script, presses Go        ← quota check, counts one AI video
  → voicing         (ElevenLabs per scene → voiceover asset + word timings stored as the transcript)
  → sourcing        (per scene, walk the tiers; YouTube tiers match on storyboards, then fetch only the chosen seconds)
  → composing       (parts from shots, auto effects, Ken Burns on stills, music ducked under narration, captions)
  → ready_for_review → editor → Approve → render_clip → done
```

New project statuses go through `assertTransition`: `researching`, `awaiting_angle`, `scripting`, `awaiting_script`, `voicing`, `sourcing` and `composing`. Each running one gets retry and cancel the same way current steps do. `awaiting_*` are waiting states, like `ready_for_review`.

**Voice comes before footage.** Narration timing decides each shot's length, so footage is cut to fit the voice, not the other way round.

### Research

- A few searches per project: the topic, the angle, and 2 or 3 variants Claude proposes. Then `videos.list` for statistics and `channels.list` for subscriber counts and recent view medians.
- **Outlier score:** a video's views divided by its channel's median views over recent uploads, with an age correction. The scoring is a pure, tested function.
- Claude gets the top outliers' titles, descriptions and transcripts, if available through the existing download path. It returns 3 angles, each with a working title, the hook, the structure that worked, and the evidence videos.
- Uses the workspace's connected Google account (`youtube.readonly` is already requested). With no account, the research step asks the user to connect one.

### Script

- Claude writes scenes of roughly 3–8 s of narration. Each scene has `narration`, a `visual` description, `searchTerms` and an optional `onScreenText`.
- It writes to the length target at about 150 words a minute, adjusted to the language, and uses the hook and retention rules already in the Claude prompts (ADR-0080).
- The script page is an editor in its own right: edit, split, merge and reorder scenes, plus a live length estimate. Go is the one primary button.

### Voice

- A `VoiceSynth` port with an ElevenLabs adapter and a fake. Each scene is synthesised on its own, so one edited line can be re-voiced, and the scenes are concatenated with short pauses.
- ElevenLabs' character-level alignment becomes word timings stored as the project's `Transcript`. Captions, ducking and the caption editor then work unchanged.
- Voices are a workspace setting. Cloning lives in Settings → Voice: upload, or pick a range from a past project, plus an explicit consent checkbox.

### Footage

- A `FootageSource` port per tier, each with a fake.
- YouTube tiers build one **candidate pool** per project: a handful of searches over the script's search terms, not one per scene, to protect the API quota. Matching then uses each candidate's **storyboard sprites**, the low-resolution frame grids YouTube serves for scrubbing. Claude vision scores storyboard frames against the scene's visual description and picks a time range. Only those seconds are downloaded (yt-dlp `--download-sections`, through the relay on the hosted app).
- A scene keeps its **top 3 candidates**, so the editor can swap a shot without a new search.
- **Sourcing never waits for the browser.** When the extension relay isn't available, the YouTube tiers are skipped, and every scene is filled from tiers 1, 4 and 5. A scene whose candidate pool had a better YouTube match, or whose YouTube tiers were skipped, is marked `youtubePending`. In the editor these shots get a "Better match on YouTube" badge, and one action, "Fetch YouTube matches", runs a job through the relay while the editor is open. That job swaps in a match only when it scores better and the user hasn't already edited that shot. So the draft is always ready without the browser, and "Go and walk away" holds.
- If nothing matches above a threshold in tiers 1–5, the shot falls through to an AI still. If image generation fails, it becomes a title card with the narration line, flagged in review.
- **Limits:** at most N seconds per shot from one source (default 6) and at most M% of the video from any one source video (default 15%). Both live in config.

### Composition

- Each shot becomes a clip part `{ assetId, startMs, endMs }`. Photos and Commons images arrive as Ken Burns clips made at sourcing; cards stay still.
- The existing effects planner adds zooms and emphasis on narration beats. Music comes from the workspace's tracks, ducked under the narration by `planAudio`. Captions come from the voiceover transcript, with the workspace's caption style.
- Source audio is muted on every part.

## Data model changes

- `projects.kind`: `stream` (today) or `ai`. Add `projects.brief` jsonb holding the topic, angle, length, language and voice.
- New `ai_research` holds the outliers and angles, and `ai_scripts` holds the scenes, versioned. Both are workspace-scoped through the project.
- `assets` gains kinds `footage`, `still` and `voiceover`, plus an `origin` jsonb.
- A clip part becomes `{ assetId?, startMs, endMs }`, where a missing `assetId` means the project's source, so current clips don't change. The part limit is per project kind: 12 for `stream`, about 300 for `ai`.
- `clips.format`: `vertical` (today) or `horizontal`. AI clips are horizontal 1920×1080.
- `PLANS[*].aiVideos` and a monthly counter in `features/accounts/usage.ts`.
- Workspace settings: the voice, a cloned voice id, the `youtubeAnyFootage` opt-in and the channel allowlist.

## Editor

The clip editor stays the reference page. For a horizontal clip:

- The stage is 16:9.
- The dock gets a **shots** lane (thumbnails, one per part) and a **voice** lane above music.
- Selecting a shot shows in the inspector its source, tier and licence, the alternatives (the top 3 plus "search again"), and trim within the source.
- Selecting a scene's narration allows an edit and **re-voice**. That enqueues a job, re-synthesises the scene, and shifts later timings and parts by the difference.

Approve and Reject, `StatusPill` and the shortcuts all stay as they are. There are new keys for next/previous shot and swap shot.

## Invariants touched (ADR each)

- **10 becomes "Footage you have the rights to, or explicitly accepted responsibility for".** Tier 6 is the only path without rights, and it is opt-in with recorded consent and the date.
- **1 is unchanged:** the draft is a browser preview, and only Approve renders.
- **9 ("the preview is the render") now covers multi-source parts and stills.** The player and the filtergraph share the part-to-asset mapping and the Ken Burns maths.

## Build order

Each step is its own plan, shippable on its own:

1. **Multi-source parts and horizontal clips:** schema, player, filtergraph, a horizontal editor stage and the shots lane, tested with fixture assets.
2. **The AI project, research and script:** brief form, outlier research, angles, script page, statuses and quota.
3. **Voice:** ElevenLabs port, stock voices, transcript from alignment, re-voice.
4. **Footage tiers 1–5:** pool, storyboard matching, partial downloads, origin records, swap.
5. **Composition to draft:** effects, music, captions and the end-to-end happy path in e2e with fakes. Built (Phase 60, ADR-0118 to ADR-0123).
6. **Tier 6 opt-in, voice cloning, credits in publish, and quota UI on the plan page.**

## Left to the builder

- The stock API client details.
- Exact outlier formula constants, match thresholds and per-source limits (config, tuned on real runs).
- Scene pause length, the Ken Burns parameters and the shots-lane visuals, within the UX patterns doc.
- How storyboard sprites are fetched: yt-dlp exposes them as `sb*` formats, but this is **not yet verified** through the relay.

## Unverified, to check early

- The cost per video. The estimate is about US$2–6 for 10 minutes (ElevenLabs plus Claude, including vision on storyboards). Measure it on the first real run.
- That `--download-sections` works through the extension relay. If it doesn't, the fallback is downloading the smallest format and cutting on the worker.
- How Content ID treats short, muted, reframed snippets. This is unknown, which is why tier 6 stays opt-in.
