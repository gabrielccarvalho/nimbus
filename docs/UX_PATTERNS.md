# UX patterns

The clip editor (`components/projects/clip-editor.tsx`, ADR-0074 to 0076) is the reference page. Every other page uses the same frame and the same small set of parts, so a person who learned one page knows the rest. [Design system](DESIGN_SYSTEM.md) says what things look like; this file says where they go and how they behave. The mock-ups for every page are on the "Nimbus pages redesign" canvas (ADR-0077).

When a page needs something this file doesn't cover, look at how the clip editor solved it first. If it didn't, choose, then add the pattern here in the same commit.

This file is about signed-in pages. The public landing page and the sign-in screens are marketing surfaces: they follow [Design system](DESIGN_SYSTEM.md) and ADR-0083, not the frame below.

## The frame

Every signed-in page is the same four regions. A page may leave out the inspector or the dock; it never adds a fifth region or moves one.

| Region    | Size                          | Holds                                                             |
| --------- | ----------------------------- | ----------------------------------------------------------------- |
| Header    | 60 px, hairline below         | Where you are, what state it is in, the page's one primary action |
| Stage     | Fills the rest                | The thing being worked on: a preview, a grid, a chart, a form     |
| Inspector | 340 px on the right, hairline | Details and settings of what is selected or shown on the stage    |
| Dock      | Bottom, `sheet` background    | Anything laid out along time                                      |

- Under 1180 px the inspector becomes a right-hand sheet opened from a header icon button, as in the editor. Under 760 px regions stack: header, stage, inspector, dock.
- Pages inside a project (overview, transcript, clips, editor) keep the sidebar as the person left it and use the full height with no page scroll; regions scroll on their own. Workspace pages (projects, analytics, channels, settings) scroll as a page.
- Regions are separated by hairlines (`shadow-[inset_…_var(--hair)]`), never by cards inside cards. A card is for a self-contained item in a list or grid, not for a section of a page.

## Header

Left to right, in this order:

1. **Back** (ghost icon button) when the page has a parent.
2. **Context line** (12 px, tertiary) over the **title** (16 px, 600). The context line says where this sits: `Project · Clip 3 of 9 · 12:41.2 → 13:09.8`. Numbers and timestamps in it are mono.
3. **State**, right after the title: save state (see Saving) or one status as dot plus text.
4. **Section tabs** as a `Segmented` pill when the page has siblings (Overview · Transcript · Clips; Overview · Shorts · Insights). Counts are mono 11 px inside the tab.
5. A hairline divider, then secondary actions (glass or ghost), then **the primary action**.

- No page title in the body. The header title is the `h1`.
- Build it from `PageHeader` and its parts (`components/app-shell/page-header.tsx`). It stays at the top while a page scrolls, so anything sticky below it starts 60 px lower.
- A top-level page has no back button; its context line names what the page belongs to (the workspace, the channel). Search is not in the header: it is the Search row in the sidebar and `⌘K`.
- A control that changes what the whole page shows (the analytics period) lives in the header, not in one tab's body, and must not look like the tabs: tabs are a `Segmented`, a filter is a glass button with a caret.

## Actions

- One white `variant="primary"` button per view. It is the next step of the pipeline for that page: Review clips, Render approved, Make a clip, Find patterns, Save. `pnpm check:guidelines` flags a second one in a route file.
- The primary action sits at the right end of the header, not in the body and not at the bottom of a form.
- A headline feature gets a labelled button. The `⋯` menu is for rare and destructive actions only, and a destructive action that matters (delete project) also gets its own ghost icon button.
- A count that the action applies to goes in its label: "Render 8 approved".
- Buttons are verbs. No "OK", no "Submit".

## Decisions

Approve and reject are the product's core gesture, so they look the same everywhere a person decides something (a clip, a suggestion):

- A two-item `Segmented`: Reject on the left (pink when pressed), Approve on the right (mint when pressed). The pressed label changes tense: "Approved", "Rejected". Pressing the pressed item again clears the decision.
- `A` approves and `X` rejects wherever a single item is focused or selected.
- Nothing is rendered, published or added to the playbook without this control or an equally explicit one. See [Business logic › Invariants](BUSINESS_LOGIC.md#invariants).

## Selection and the inspector

- A grid or list that has more to say about an item than fits on its tile selects on click and shows the rest in the inspector. Opening the full editor is a second, explicit step (`Enter`, or the "Open in the editor" button).
- Selected is a 2 px `foreground` inset ring. Approved is a 2 px mint ring. Never both on one element: selection wins and the status moves to the pill.
- The inspector starts with a mono label naming what it shows ("Selected · #3"), then the title, then the decision control, then details.
- More than one group of settings in an inspector: `Tabs` at its top, as the editor's Details · Captions · Layout. Project settings are an inspector tab, not a separate sheet.
- A one-line note that explains the consequence of what is on screen goes in the inspector's footer, above a hairline ("Only approved clips render. About 6 render minutes.").

## Status

- Status is always text plus colour, on the thing it describes. A ring, an opacity or a button label alone is not a status. Every clip tile, project tile and channel row carries a `StatusPill`.
- One vocabulary. The label a filter uses is the label the pill uses ("Done", not "Exported" in one place and "Done" in another). Every status has a filter; nothing is reachable only under "All".
- Tones are the ones in [Design system](DESIGN_SYSTEM.md): amber needs you, lav processing or selected, mint ready or on, sky done, pink failed or destructive. Errors are pink everywhere; amber is never an error.
- A lit `SignalDot` marks the one thing on the page that waits for the person. At most one per view.
- Say a thing once. A step row that shows "Transcribing · 42%" does not sit above a progress bar with the same label and number.

## Saving

- Edits autosave where they can, and the header says so next to the title: "Saving…", "Saved", or the error in pink with the reason in `title`.
- A form that can't autosave (settings) shows "Unsaved changes" with an amber dot in the same place, and its Save is the header's primary button with Discard beside it. One save per page; no per-field Save buttons.
- `⌘Z` and `⇧⌘Z` work wherever edits autosave.

## Time

- Anything placed in time is drawn on a timeline in the dock, with the same anatomy as the editor: a mono label on the left, a legend on the right, mono axis labels below, an amber playhead.
- Every colour or texture on a timeline has a legend entry next to it. Copy that names a colour ("lavender ranges are clips") must match the pixels.
- Timestamps, durations, counts and scores are `font-mono tabular-nums`.

## Preview

- Anything that changes how a clip looks is edited next to the 9:16 output preview with safe zones, the same component the editor uses, in the inspector or beside the form. A setting whose effect can't be seen until render is a bug in the page.
- Panes are named with a mono label: "Source · 16:9", "Output · 9:16".
- A horizontal clip has no source pane: its stage is the one 16:9 output, with no safe zones and no layout controls (webcam modes, gameplay box, the full cam and full game effects), since every shot fills the frame. The dock's first lane is **Shots**: one block per part, showing its file's frame at the part's start and the file's name. Selecting a shot puts a "Shot" section above the inspector's tabs with the file, its in and out points in that file, and its length.
- An AI draft opens in the same editor with "AI video · {topic}" as the context line and back going to its script. Its Shot section shows the pick the part plays instead of the file name (the footage inspector's pick view: thumbnail, tier `StatusPill`, source and author links, licence line), its in and out points, a neutral "Better match on YouTube" pill when the shot is `youtubePending`, then "Alternatives": the shot's other picks in the order `W` cycles through them, each with a ghost "Use this", the first with its `W`. A swap is an edit of the clip: it refits through `swapPart`, autosaves, undoes with `⌘Z`, and says so in a toast when the file can't fill the shot. A Voice lane under Audio and above Music holds one muted block per scene of the narration at its time, "Scene n"; clicking one seeks to it and shows a "Scene" section above the tabs with its time and a "Narration" textarea. Its secondary "Re-voice" is off while the text is unchanged, empty or longer than what's left, with the reason under it, and the characters left sit beside it in mono ("40 of 120 characters left to re-voice"). Pressing anything in the Scene section keeps the scene selected. Under the alternatives the Shot section has a ghost "Search again" for the selected shot, a secondary "Fetch YouTube matches" while any shot is pending and unedited, and the searches left in mono ("27 searches left"); both are off at 0. Pressing anything in the Shot section keeps the shot selected. While a footage or narration update runs, a lav pill sits after the save state ("Updating footage · 40%", "Re-voicing · 60%"), and the editor is read-only (timeline, picks, fields, decision and render) until the job ends; then the clip reloads, and a fetch the browser didn't answer, a search that found nothing new and a failed update each say so in a toast. A ghost "Cancel update" sits after the pill, so a job no worker picks up doesn't keep the editor read-only. A save refused because the clip changed elsewhere toasts the message, makes the editor read-only and reloads the clip.

## AI video

- The sidebar's AI video entry opens the create page, `/ai/new`, and stays current on every `/ai/…` page.
- The create page is a top-level page: no back button, the workspace as the context line, "New AI video" as the title and Research (`⌘↵`) as the primary. The stage is the brief form; the inspector says what research does and what it costs, with the AI videos left this month in its footer.
- Its inspector holds only that note, so under 1180 px it stacks below the form instead of becoming a sheet.
- Anything that stops research (no channel, no Claude, none left this month) is an `Alert` above the form that says where to fix it, and the primary stays disabled. A refused brief shows its reason in pink under the form.
- An AI video's pages (`/ai/{id}/research`, `/ai/{id}/script`) share one header: back to the projects, "AI video · {topic} · {n} min" as context, the name with its status pill, Research | Script as the section tabs (Script disabled until a script exists), then the page's secondary action, delete as a ghost icon button and the page's primary. `/ai/{id}` sends you to the page for the project's step, and an AI project's `/projects/{id}` sends you to `/ai/{id}`.
- The research page's primary is Write the script (`⌘↵`), enabled while an angle waits to be picked; Research again is the secondary, enabled once research has stopped (waiting, failed or cancelled). While research runs, the stage is the step list with the running phase ("Searching YouTube · 2 of 4") and Cancel; a failed step shows its error in pink with Retry beside it, and, when the research has angles, a ghost Back to the angles before Retry (on the script page too).
- The 3 angles are a radio group of cards selected by click or `1`–`3`, with the 2 px foreground selection ring. Once the script is being written, the chosen card carries a mint "Chosen" pill and the group is read-only. Under the cards, the outliers table links each video to YouTube; numbers are mono and a video below the outlier mark says so in its × cell's title.
- The inspector shows the selected angle (hook, structure, why it works, the evidence videos), with what research again costs in its footer. Like the create page's, it is read-only, so under 1180 px it stacks below the stage instead of becoming a sheet.
- The script page's stage is the scenes: a numbered list of rows separated by hairlines, not cards, each with its mono "Scene n" and estimate, then narration, visual, search terms (comma-separated) and on-screen text. Clicking or focusing a row selects it with the 2 px foreground ring. While Claude writes, the stage is the step list instead. Once Go has run, the fields are read-only and the step list sits above them, so a failed voicing shows its error and Retry there.
- Its inspector holds the length ("4:52 of 5:00" in mono with an On target, over or under pill), the scene count and the selected scene's actions (split at the cursor, merge with next, move up, move down, delete), each with its `⌥` key. Split, merge and delete say why under them when they can't run. The footer says what Go costs, or, in pink, why the script can't go yet (an empty narration, a length outside 1 minute to the plan's limit). The actions make it interactive, so under 1180 px it becomes a sheet like the editor's.
- Scene keys use `⌥` and are matched on `event.code`, because Option changes the character on macOS. Split (`⌥S`), merge (`⌥M`) and Go (`⌘↵`) work while typing. Move (`⌥↑` / `⌥↓`), delete (`⌥⌫`) and undo (`⌘Z` / `⇧⌘Z`) also edit text natively, so inside a field they stay the field's, as in the editor; they act on the selected scene from anywhere else. The save state sits next to the title, and Go saves anything pending first. The fields are read-only while Go runs. When the Go you watched ends in a draft, the page replaces itself with the draft in the editor; a Go pressed in another tab counts too, once this page has seen it run. Coming back to the script of a draft keeps you there, with Review the draft (`⌘↵`) as the primary in place of Go. When a save is refused because the script moved on (another tab, Go, Claude), the page stops saving, makes the fields read-only and offers Reload above the scenes. A save that fails for another reason (the network) says so, retries a few times, and Go can still try it.
- The inspector's first section is Voice: the narration voice as a select ("George · Warm British storyteller"), with "Used for every scene. Change it before Go." under it. It is open before Go and after a failed voicing, and locked like the fields while Go runs. A refused change goes back to the previous voice and says why in a toast. When the server can't voice, an `Alert` above the scenes says so and Go stays off; the script still saves.
- Once voicing has run, the page gets a dock under the stage and inspector: Play/Pause with its `Space` key, the time ("0:12 / 1:15") in mono, and a Voice lane whose blocks are the scenes at their real times in the narration, numbered, with the amber playhead and a "Scenes" legend. The dock and the rows share one selection: clicking a block seeks to it and selects its row, the playhead selects each scene it enters, and selecting a row while paused moves the playhead to it. The dock shows only the narration of the script on screen; a newer script (back at the angles) has none until it is voiced.
- Once footage is found, the dock gets a Footage lane above Voice: one numbered block per shot ("Shot n") at its narration time, showing a 16:9 thumbnail of the chosen pick (a frame at the shot's in point for footage, the image for a still), mounted for the 40 shots nearest the view as in the editor's Shots lane. A title card or a designed card is a pink block with no thumbnail, and the legend names the kinds the lane holds ("Title card · Designed card"). Clicking a shot seeks to it and selects its scene.
- The inspector's Footage section, after Voice, shows the selected scene's shots: each one's narration span in mono, then the chosen pick (thumbnail, its tier as a `StatusPill`: Your video mint, Creative Commons lav, Official channel sky, Stock neutral, Image or card amber; the title linked to its source, the author linked to their page, for a Commons image the licence name linked to its deed, and the licence line). Links are https only, open in a new tab with `rel="noreferrer"`, and author and licence names are plain text, never the source's HTML. Where footage came from is never hidden. A title card carries a pink "Title card" pill and, in pink, "No footage matched. Replace it before you approve."; a designed card a pink "Designed card" pill and "Designed by Claude from the script. Replace it with footage if you can.": pink is the review flag, not the card's colour in the render. Under it, "Alternatives" lists the other picks the same way, each with a ghost "Use this". A swap is optimistic and goes back with a toast when it's refused. Use this is on only while the video waits at a failed composing step; otherwise the alternatives say where footage changes: "Change footage in the editor." once there is a draft, "Footage can change in the editor once the draft is ready." before. A shot marked `youtubePending` shows a neutral "YouTube footage pending" pill under its chosen pick, with "YouTube footage for this shot couldn't be fetched while sourcing." under it (true whether the relay wasn't there or a fetch failed); the editor's "Fetch YouTube matches" is its action.

## Keyboard

- Every primary action and every decision has a key, and the key is printed on or beside the control as a `Kbd`, not only in the shortcuts dialog.
- The shortcuts dialog (`?`) lists the keys of the page you are on. A page registers its list with `useSetPageShortcuts` the way the editor registers `editorShortcuts(locale, format)`.
- Single keys never fire inside a text field.
- In the editor `[` and `]` go to the previous and next clip; on a horizontal clip `{` and `}` go to the previous and next shot, and on an AI draft `W` swaps the selected shot to its next pick.
- `Space` plays and pauses wherever there is something to play (the editor, the script page's voiceover dock), except inside a field or on a focused control, where it stays the control's.

## Lists, empty states and feedback

- Filters are a row of pills with mono counts, above the list, on the left; sort is a ghost button with a caret on the right.
- An empty state has an icon, a title and one sentence that says what will appear here and what to do. Never text alone, and it never hides the page's tabs.
- A next step is stated on the item itself ("Next: paste highlights"), not only in a banner.
- Numbers that are compared say against what: "+18% vs previous 28 days". A trend gets a `Sparkline`.
- Charts follow the app palette (`--chart-1` lav, `--chart-2` mint), always have a legend when there are two series, and always have a "Show as table" view.

## Copy

- Plain, short, second person, present tense. Say what it does, how long it takes, what it costs.
- No exclamation marks, no emoji, no hype.
- The product is "nimbus" in the wordmark and "Nimbus" in sentences.
- Don't send people to logs or settings without saying where: "Settings › Connected channels".

## Checklist for a new or changed page

- [ ] Header in the order above, title is the `h1`, one primary button, nothing else white.
- [ ] Details in a 340 px inspector, time in a dock, no cards nested in cards.
- [ ] Every status is text plus tone, with a matching filter.
- [ ] Decisions use the Reject | Approve `Segmented` and the `A` / `X` keys.
- [ ] Save state is next to the title.
- [ ] Every key is printed on its control and listed in the shortcuts dialog.
- [ ] Legends match what is drawn; numbers are mono.
- [ ] Empty, loading and failed states exist and follow this file.
- [ ] `pnpm check:guidelines`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:e2e` pass.
