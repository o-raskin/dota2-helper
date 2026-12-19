# Draft Desk · User and developer guide

[Русский](../README.md) · [English](../README.en.md)

[First draft](#choose-a-hero) · [Ranking](#how-picks-are-ranked) · [Patch data](#patch-statistics-and-your-games) · [History](#draft-log) · [Opponents](#opponent-history-and-counter-picks) · [Recognition](#automatic-draft-recognition) · [ChatGPT and Claude](#chatgpt-or-claude-without-an-api-key) · [Game feed](#optional-dota-game-state-feed) · [Privacy](#data-settings-and-privacy)

A Windows Electron companion for choosing Dota 2 heroes from your saved hero selection. Draft Desk recognizes visible picks locally and ranks available heroes using patch statistics. Advice from ChatGPT (through the Codex CLI) or Claude (through Claude Code) is optional.

## Start

With a portable build, open **Draft Desk.exe** in the **Draft Desk-win32-x64** folder. The [Windows launcher](../Start%20Draft%20Desk.cmd) works after packaging the project locally.

For development, use Node.js 24 and pnpm 11.

```powershell
pnpm install --frozen-lockfile
pnpm start
```

Close Draft Desk before creating and testing the portable Windows x64 app.

```powershell
pnpm test
pnpm test:vision-ui
pnpm package
pnpm verify:package
```

Open `release\Draft Desk-win32-x64\Draft Desk.exe`. Keep the files in that folder together; the executable needs its bundled Electron runtime.

`pnpm test:desktop` checks the Electron UI, account controls, recommendations, and automatic requests using a temporary profile, a synthetic Steam grid and local stand-ins for the Codex CLI and Claude Code. The mini window briefly appears on screen. `pnpm test:vision-ui` checks calibration and recognition controls against a fixture in headless Chrome or Edge. Set `DRAFTDESK_BROWSER` to another Chromium executable if needed. First-time dependency/Electron downloads need an internet connection.

GitHub Actions tests pushes to main, version tags, pull requests and manual runs on Windows. After `pnpm package`, `pnpm verify:package` checks the runtime manifest and packaged files, then launches the built executable with a temporary profile and game capture disabled. Successful runs upload a portable Windows x64 ZIP for 14 days. No Steam installation or AI sign-in is required for this check.

### Compare models on the pick timer

`node scripts/benchmark-draft.cjs` builds six offline draft scenarios from public OpenDota match records on the locally cached patch. It uses your saved hero pool and rank band. It gives the models one set of older patch matches as evidence and ranks their picks against a separate set. The reference measures how well a pick agrees with these statistics and does not estimate the outcome of an unplayed draft.

Add `--run` to ask each model about each case through Draft Desk's signed-in Codex CLI, at Low reasoning: 18 requests. Saved cases are reused and answered combinations are skipped, so a run stopped by a usage limit continues where it stopped. The run stops at the first usage-limit answer. `--fresh` builds new cases. The summary table also scores Draft Desk's own first suggestion with no model. Results go to `artifacts/draft-benchmark/results.json`. The benchmark includes 350 ms for combining changes, 2 seconds to click and an estimated second for recognition. Set `--recognition-ms=750` to test other capture delays. Reused results are rescored with the current timing assumptions. It can compare other remaining times from the same measured latencies. It doesn't start Dota or change Draft Desk preferences.

## Choose a hero

1. On first launch, Draft Desk scans local Steam libraries and imports the selected saved Dota hero grid when it can identify it. Use the layout selector or import `hero_grid_config.json` manually if needed.
2. The import dialog asks what each category of the layout means: a position (1–5), **Pool, no position**, **Ban list**, or **Ignore**. Categories named after a position or lane (`SAFE LINE`, `MID LINE`, `HARD LINE`, `OFFLANE`, `SUPPORT`, `HARD SUPPORT`, `Carry`, `Pos 1`…) start on that position, `BANS` starts as your ban list, and any other category (for example `ARCANA` or `Persona`) starts as Pool, no position. A ban list feeds the ban helper; it never joins your pool and is never treated as a current-match ban.
3. In **Hero pool**, the 1–5 buttons on each hero set the positions you play it in; these choices survive a re-import. Comfort starts from your ranked games on the hero over the last year (25 or more: Signature, 8 or more: Comfortable, otherwise Learning). Choose a level to override it.
4. **From your ranked games** suggests heroes you play often that are missing from your pool, or that sit in no position group (position picks skip those). Add one to a position with a click, or dismiss the suggestion.
5. Choose your position, match type and **Your side** (Radiant or Dire). Enable **Screen recognition** to read visible confirmed picks, or enter picks and actual bans manually. The Dota game feed can set your side when available. If a personal group exists for your position, suggestions stay inside that group and your active pool. **Any position** uses the full pool. **Bots** prioritizes current-patch meta within that pool.
6. Choose ChatGPT or Claude under **Settings → AI**, sign in on its account card, then use **Ask AI** or **Ctrl+Shift+D**. With **Auto ask** enabled, new confirmed picks also trigger advice. The board and mini window show the same live shortlist. Open a backup on the main board to compare it. Expand the rows below the main card to check the sample and the local ranking. Use a copy icon or click a name in the mini window to copy it for Dota search. Manual hero search accepts names and shortcuts such as DK and PL, including when typed with the Russian keyboard layout. Press Enter to confirm a single result.
7. Once you have picked, the shortlist becomes **Your pick**: your hero's numbers against each enemy, your likely lane opponents and lane partner, and **Ask for a game plan**. The game feed reports your hero automatically; otherwise select **Me?** on your portrait. When your team has five heroes and none is marked, the app asks which one is yours.

### Making a pick in Draft Desk

The green **Pick** button pins the displayed hero in both windows and copies the English name. Paste it into Dota search and confirm your selection in the game. Pinning does not add a pick, start a plan or submit a request. You can unpin if you change your mind. The pin is cleared when a hero becomes unavailable, your role or mode changes, or the draft ends. The mini window’s **Why?** button expands the reason, matchup sample, risk and local leader when available.

Use **EN / RU** in the header to change both windows. The preference is saved. The next pick or plan request asks for an answer in the selected language. Existing answers and history keep their original text. Post-match reviews use Russian. Reaver and Radiance load from Dota’s local fonts directory when available. The app falls back to system fonts.

### The mini window

Use **Mini window** or **Ctrl+Shift+F8** to show or hide recommendations without taking keyboard focus from the game. The window displays your position, side, pick clock when available, top three heroes and request status. After your pick, it shows your lane and the assistant’s short plan. Drag the title bar to reposition the window. Use borderless or windowed Dota for reliable visibility. Exclusive fullscreen can cover desktop windows.

**Connections → Automatic draft recognition → Show mini window during drafts** defaults to on. The game feed opens the window for hero selection and strategy time. With screen recognition alone, it opens after repeated draft readings and hides after ten seconds without draft evidence. Closing it with × dismisses it until the next detected draft. While it is visible, **Alt+1…Alt+5** set your position and **Alt+0** selects any position. Hiding it releases those shortcuts.

### Before picks: the ban helper

With an empty draft, the **Ban helper** shows your ban list plus three other threats. It combines patch strength and matchup disadvantage with pick frequency. When there are at least 500 sampled games in each three-day window it blends patch frequency with recent popularity and its change. The displayed pick rate remains the measured patch rate. Pool heroes are excluded unless listed for bans.

### Confirmed bans

GSI can provide hero IDs or internal hero names. Some games send an empty draft section. With screen recognition on, Draft Desk looks for the chat on either side of Friends and Foes. The reader works in the background without switching windows, moving the pointer, sending keys or using the clipboard.

During an active draft, the app checks for changes in the visible messages on each available portrait scan (roughly every 210 ms). New lines trigger two local Windows OCR passes on separate frames. The reader also checks a stationary chat about every three seconds. A hero must appear in two consecutive reads less than five seconds apart. A confirmed ban stays on the board after the message scrolls away. Hidden or faded lines can still be missed.

Use **From chat** to paste English or Russian announcements, one per line, and review the matched names before adding them. The OCR crop and pasted messages are excluded from saved advice and text prompts. A separately enabled screenshot attachment can still contain visible chat. The **Banned** list survives new picks and resets with the draft.

### Your teammates' hovers

With screen recognition on, a grey hover portrait that stays stable in a teammate's slot is listed under your team as **Teammates hovering**. It is not a pick: candidates get its measured synergy at half weight, and a candidate a teammate is hovering is flagged. Your own hover shows in your slot too; select **That's me** on it (or let the game feed report your slot) so it is not counted as a teammate's.

Hero portraits are bundled locally. Heroes released after this build are added on startup (see **Data, settings, and privacy**).

## How picks are ranked

Draft Desk immediately ranks eligible heroes on your PC. A valid reply from the AI assistant for this draft can move its pick and backups to the top. Their local scores stay visible. These factors contribute to the local order.

- **Hero rate:** the hero's patch win rate in your rank band when available, otherwise across all ranks. Position and recent form adjust this baseline as described [below](#patch-statistics-and-your-games).
- **Against and with:** for each confirmed enemy and ally, the pair's win rate and games next to what the two heroes' own rates predict (combined in log-odds). The difference, in percentage points, is pulled toward zero for small samples (400 games of pull). Pairs with fewer than 20 games count as no data.
- **You:** your record on the hero over the last year compared with what the hero's rate and your overall level predict (100 games of pull).
- **Comfort:** a heuristic adjustment of up to one point for familiarity.
- **Available opponent histories** affect open slots through [weighted matchup estimates](#opponent-history-and-counter-picks).
- **Teammates' hovers:** synergy with a hovered hero counts at half weight, an assumption: a hover is not a lock.

Shown but not added to the total:

- **Open counters:** while enemy slots are open, each card lists up to three heroes the enemy can still pick that beat the candidate by at least one point, the most picked first. The brief tells the assistant how many enemy slots are open: early in the draft a hero with few strong counters is safer; late in the draft direct matchups matter most.
- **Your record against each enemy:** your ranked games on the candidate against each confirmed enemy over the last year (for example `vs Phantom Lancer 4–1`), and your overall record against that enemy on any hero, shown on the enemy's portrait. The samples are small, so they inform the assistant and you without moving the order.

The local score combines the adjusted hero rate above 50% with the differences above. Heroes outside your position go last. This score orders candidates. It cannot predict your chance of winning. Consider lanes, timings, items and kit interactions separately. Kit notes, such as enemy invisibility, are shown as notes and never change the order.

## Patch statistics and your games

- On startup, Draft Desk checks [Valve’s patch feed](https://www.dota2.com/datafeed/patchnoteslist?language=english) and Steam’s release announcement for the current patch, then samples [OpenDota’s public ranked All Pick matches](https://docs.opendota.com/#tag/public-matches) of 10 minutes or longer evenly across the whole patch. Matches are kept between launches, without duplicates, and topped up on each launch and every three hours while the app is open, up to 200,000 per patch. A new patch starts a new collection.
- At capacity the sample keeps rotating. Each refresh includes a recent cursor and prioritizes underrepresented three-hour intervals. The busiest intervals lose their oldest records first. Connections shows the newest sampled match and counts over 3 and 7 days, bounded by the patch start.
- Your OpenDota medal and the medals on either side form the rank sample once it has 15,000 games. Until then the baseline covers all ranks. Rank and matchup figures cover all positions.
- For a selected position, the app reads role counts and win rates across ranked brackets from the [public STRATZ snapshot](https://github.com/brizzinck/skalse-dota2-picker/blob/main/scripts/stratz.mjs) and a separate [DotaTrack Immortal sample](https://dotatrack.com/heroes) with its own time window. This second window may span patches. Only numeric records are read. Data older than 48 hours, mismatched STRATZ patch labels, and role samples below 300 games are excluded. The base rank ranking works without these sources. With your own STRATZ token, your rank bracket replaces the all-ranks snapshot; see [Rank meta from STRATZ](#rank-meta-from-stratz).
- The local ranking adjusts the rank baseline by the selected position’s difference from the hero’s weighted STRATZ average, shrunk toward zero for small samples. Immortal performance adds at most 0.35 points and 3-day form at most 1 point. The 7-day rate provides context. Popularity changes compare the last three days to the preceding three. All weights are heuristics. Expand a hero for rates, sample sizes and popularity.
- Draft Desk uses the Steam account tied to your imported hero layout to load your per-hero ranked totals for the last year and up to 100 recent public ranked All Pick matches from [OpenDota](https://docs.opendota.com/#tag/players). **Connections → Open Dotabuff** opens your match history in your browser.
- **Strongest this patch in your pool** ranks up to five available heroes by a conservative lower bound on their rank win rate plus the role and trend adjustments above. Each hero needs at least 20 games. The list respects your position group and current picks and bans.
- Connections shows the patch and its start date, the number of stored patch matches, your rank and your game count. You can refresh there. A new patch or an explicit override hides statistics from other patches. Normal draft recommendations work without the network.

## Rank meta from STRATZ

STRATZ is optional and needs a free personal API token. Sign in with Steam at [stratz.com/api](https://stratz.com/api), copy the token, paste it under **Settings → Patch & profile → STRATZ · meta for your rank** and click **Connect**. A leading `Bearer` and surrounding spaces are removed. Draft Desk first requests the item list from the [STRATZ GraphQL API](https://api.stratz.com/graphql) and saves the token only after STRATZ accepts it. A refused token stays in the field for correction and is not saved.

- **Brackets.** STRATZ groups medals in pairs: Herald–Guardian, Crusader–Archon, Legend–Ancient and Divine–Immortal. **My rank** uses the bracket of the medal on your public OpenDota profile, the same rank the draft sample uses. If the profile shows no medal, choose a bracket in the card. A chosen bracket overrides the profile.
- **Positions.** Draft Desk reads `heroStats.stats` grouped by position for the bracket: games and wins of every hero on positions 1 to 5 over STRATZ's recent window, about the last week. These numbers replace the all-ranks snapshot in the local ranking, on the draft board and in both prompt styles, under the same rules: matching patch, at most 48 hours old, at least 300 games per role. An answer with fewer than 90 heroes is rejected. Right after a patch, that week can still include games from the previous patch. Draft Desk asks again when you connect, when the bracket changes, and during the regular refresh once the numbers are 2.5 hours old. After a failed request the last answer stays in use while it is valid for the current bracket; otherwise the board falls back to all ranks.
- **Purchases.** Opening a hero in **Timings**, or spawning in a match with the overlay on, requests `heroStats.itemFullPurchase` and `heroStats.itemStartingPurchase` in one query for that hero, the bracket and the selected position, or all positions. STRATZ logs every purchase, components and consumables included. The **At your rank** table keeps the first purchase of each item on the Frequent purchases list (`data/timing-items.json`), up to minute 150, adds up games and wins per item and shows the median and 25th to 75th percentile minute. Items under 30 games or under 8% of the most common item's games are left out. At most 18 rows appear, ordered by median time. The win rate counts games that bought the item, so items that only long or winning games reach look stronger.
- **Starting items.** `itemStartingPurchase` counts the games that bought each copy of an item before the horn. STRATZ gives no total, so the most common first copy stands in for it: every copy bought at least half as often makes the list, at most eight items, most common first. **Timings** shows the list above **At your rank**, and the overlay shows it before the horn.
- **Saved answers.** With the patch known, each answer is saved under `%APPDATA%\Draft Desk\data-cache\stratz` for half the patch's age, from 6 hours to 7 days, and read again after a restart. A failed request shows the saved answer for the same patch with a note and asks again after 10 minutes; a refused token is reported instead.
- **Errors.** A refused token (HTTP 401 or 403), a reached request limit (HTTP 429), a timeout or an unreadable answer is reported on the card or in **Timings**. Draft Desk does not repeat a failed request right away: the regular refresh asks again later, or use **Refresh** on the card or **Retry** in **Timings**.
- **Privacy.** Requests carry only the bracket, hero ID and position, with your token and the `STRATZ_API` user agent that STRATZ requires. STRATZ links the token to your Steam account. `settings.json` keeps the token encrypted with Electron `safeStorage` for your Windows account, and the app window never receives it. A copied `settings.json` cannot decrypt it on another PC or Windows account, so paste the token again there. **Disconnect** deletes the token, the bracket numbers and the saved STRATZ answers.

## Draft log

In ranked matches, once your hero is known (game feed, screen recognition with your slot, or **Me?**), Draft Desk logs the hero, its place in the shortlist, the top five suggestions, the assistant's pick and backups if you asked, and the lineups. After the game, results come from your recent ranked All Pick history on OpenDota: by the game feed's match ID when available, otherwise by your hero and the start time. The draft log under the shortlist then shows your record when you took the #1 suggestion, another top-five hero, or something else. Drafts that never appear in your public history stop waiting after three days. Unmarking your hero removes that draft's entry. When you asked the assistant, the log also shows your record when you took its pick and when you took another hero.

**Advice history** on the draft board saves the last 100 AI requests for hero picks, game plans and completed match reviews across Ranked, Unranked, Turbo, and Vs bots. Open an entry for the assistant, model and reasoning level, the lineups and bans as they stood at the time, position, patch and rank scope, exact brief, recorded answer, elapsed time or failure reason, and seconds on the draft clock at request time when available. Automatic requests show time before sending and total time to the first structured answer. The starting point is the first matching locked portrait in the confirmation sequence or the latest change received by the app. This history is stored locally in `%APPDATA%\Draft Desk\advice-log.json`. The log records screenshot attachment status. Screenshot pixels and login credentials are excluded.

### Completed matches

In **Advice history**, choose a completed ranked match and click **Analyze match**. Recent games are available even if the draft was never logged. This manual request goes to the assistant chosen in **Settings → AI** and defaults to **High**. A review that is running when you switch assistants finishes with the one that started it. A live draft request takes priority and cancels an ongoing review.

The app requests the selected match from OpenDota. It sends hero names, result, available performance statistics, purchase times, gold and last-hit checkpoints and relevant saved draft advice. The review excludes raw chat, player profiles, match IDs and screenshots. Missing match data limits the review to saved information. The detailed answer is requested in Russian and saved in Advice history. A replay is not required.

### Review in Codex

**Review in Codex** (under **Your pick**, and on each of the recent drafts in the log) saves the draft as a JSON file in `Documents\Draft Desk\reviews`. The file holds the lineups and result, Draft Desk's shortlist when you picked, the AI assistant's pick (and its answer, for the current draft), the measured evidence before and after your pick, and, for the current draft, what screen recognition saw in each slot. The evidence is recomputed when you export, from the patch sample Draft Desk has then. Draft Desk then opens a new chat in the Codex desktop app, in that folder, with a short review question typed in; nothing is sent until you press Send in Codex. Without Codex, the file is shown in its folder and the question is copied.

## Opponent history and counter-picks

- In a custom draft with known opponents, select **Add profiles** below the enemy picks. Paste up to five public Dota account IDs or numeric Dotabuff, OpenDota or Steam profile links into the first slot, one per line in enemy slot order. You can also fill individual slots. Check the order and choose **Load histories**. Draft Desk fetches each account's recent public ranked All Pick games with OpenDota and shows its most-played heroes over the last 20 and 50, with pick and win counts. Results show the actual number of public games returned.
- Where profiles are available, the shortlist also adds each hero's measured difference against likely picks for open slots, weighted by how likely each pick is and emphasizing the last 20 games. Matchup samples compare heroes on opposing teams in ranked matches and need at least 20 shared games. Confirmed picks and bans take precedence, and a profile stops contributing possible picks once its slot is filled.
- **Connections → Collect public opponent profiles** is enabled by default. During selection the app reads only available opponent IDs from the game feed. Ordinary matchmaking usually hides them. From Strategy Time the app also checks OpenDota’s limited public live list and requires an exact match, side, own account, own hero and a known enemy pick. There is no player-name matching. Manual profiles take priority. Bot drafts skip opponent data.
- **Advice history → View opponents** opens the selected completed ranked game's roster and links to OpenDota and Dotabuff, without asking the AI assistant. The two newest games sync automatically, plus newly completed games in the latest five. Other games load on demand. The archive in `%APPDATA%\Draft Desk\opponent-history.json` holds up to 30 rosters with numeric account IDs and hero counts. OpenDota receives the IDs to look up profiles. **Reset picks** clears live profiles. Closing Draft Desk and deleting this archive removes saved rosters.
- Recent heroes, games, wins, estimated role and experience on confirmed picks enter the short and full briefs without player names or account IDs. Estimates are based on the hero pool. Missing history is unknown. Completed match reviews use only games that finished before the reviewed game started, from up to 300 public ranked games checked per opponent. These retrospective windows are kept separate from the live draft and are also available in saved Codex review exports. Optional screenshots can contain visible names.

## Automatic draft recognition

Enable **Screen recognition** on the draft board or in Connections, select **Your side**, and keep Dota's picking screen visible. The app uses a continuous, video-only native stream of the Dota 2 window through Electron; it does not capture audio or the whole desktop. Each recognition read waits for a fresh decoded video frame, rather than repeatedly counting a cached thumbnail. Portrait matching runs locally against bundled hero images, with no AI model downloads or cloud vision service.

During a draft, portrait recognition reads the top 15% of each new frame, aiming for one scan every 210 ms. It compares changed portraits immediately and periodically rechecks the others. Ban recognition uses a separate crop of the pregame chat. Full-window PNG encoding is reserved for explicit screenshot and calibration features. The board count combines game feed, manual and screen picks. The screen count covers confirmed portraits alone. Connections shows scan times and the reason for each slot's status on hover.

**Ranked roles and clock.** Two consistent readings of at least four distinct English position labels on the same team identify Ranked. Draft Desk keeps checking for the missing label. Your own position requires your slot from the game feed or a slot you mark. The mini window shows the current mode and positions. Select a mode or position to override recognition for this draft. Unreadable labels leave your saved settings in effect. Other languages, UI scales and modes can require manual selection.

The standard top draft strip is located automatically by its complete, ordered set of ten player-colour bars. A hero enters the draft only after a clear portrait match remains stable across **three frames** and the same slot has a visible locked-pick cue. A stable hover on your team appears separately. Empty, ambiguous, or low-confidence slots remain unknown or candidates in Connections. The recognition strip reports how many slots it read and asks for your side before mapping picks when the feed has no team information. Once mapped, a new pick can trigger **Ask on every pick**.

**Arcana, persona and other styles.** An equipped arcana, persona or event style can replace a hero's portrait in the strip, and some arcanas have several styles with their own portraits. Draft Desk reads all of these from your own Dota installation (`game\dota\pak01_dir.vpk`, read-only; nothing is downloaded) and keeps each one as another template of its hero, so a slot scores as that hero's best-matching portrait. A slot normally needs a similarity of at least 0.90 and a lead over the next hero; a slot that leads every other hero by 0.25 or more counts from 0.75. Either way, a pick still needs the locked-pick cue and three stable frames. The player's hero-level badge on the right of a card is left out of the comparison, and when a badge hides part of a colour bar, the strip geometry found earlier in the same draft is kept.

If all ten expected player-colour bars are clearly visible but their spacing defeats automatic geometry, choose **Calibrate**. Review the suggested boxes, or drag around the first and last portrait artwork of each team; the app interpolates the other six. Exclude names and the narrow colour bar immediately above the artwork—the lock detector checks that adjacent bar separately. Confirm the marked area and save. The fallback still verifies the expected colour bar beside every calibrated slot; calibration cannot reveal hidden or obscured picks.

Calibration stores normalized coordinates for that window aspect ratio. Up to eight aspect profiles are retained. A changed aspect ratio, HUD layout, crop, or window mode may require recalibration. Automatic geometry is checked on each scan.

Use **Settings → Video → Display Mode → Borderless Window** for Dota capture. Exclusive fullscreen can feed an old frame to Windows capture. Restore Dota if the window is minimized.

**Windows HDR.** With HDR on, the captured Dota picture comes with clipped, shifted colours, and how far they move depends on the HDR setup. Draft Desk tells such a capture by its player-colour bars, telling apart by position the first two Radiant colours, which HDR can turn into almost the same cyan, and then compares portraits brightened to match. HDR portraits score lower (about 0.80–0.94, against 0.92–0.99 without HDR), so more of them count through the 0.25 lead. HDR can stay on. The fallback strip detector also checks the HDR palette. If a locked portrait falls short, the matcher can downweight the lower area covered by the rank ribbon. It still requires the same leading hero in both views and the usual score and stability checks. A shifted slot restarts its own confirmation. An obscured strip during a live draft retains confirmed picks.

Manual corrections have priority. The game feed and screen keep independent observations. A partial feed update preserves the other known slots. Disabling recognition clears screen-derived entries while preserving manual entries and the separate game feed. Standalone manual boards survive a restart. Once a live draft is detected, corrections, bans and your chosen hero stay with that match and are excluded from saved preferences. With the game feed, the locked lineup stays on the board during play. Automatic requests stop and the mini window hides. The board clears at game end or when a new match begins. Without the feed, Draft Desk looks for two empty, complete strips or a different confirmed lineup after a gap. Use **Reset picks** if a screen-only transition is ambiguous.

Recognition uses frames in memory and saves calibration coordinates. With **Include a Dota screenshot** enabled, Draft Desk writes a temporary copy of the Dota window for the CLI to attach, then removes it when the request finishes.

**Finding out why a pick was missed.** Start Draft Desk with `DRAFTDESK_TRACE=1` (in PowerShell: `$env:DRAFTDESK_TRACE = '1'; & ".\release\Draft Desk-win32-x64\Draft Desk.exe"`). During hero selection and strategy time it records what the game feed sent, what recognition read in each slot and what the board showed, plus scan timings, reset reasons and occasional images restricted to automatically located portrait areas, in `%APPDATA%\Draft Desk\draft-trace\` (the newest five runs). The new images omit the name line and chat. Existing traces from older builds can still contain full frames. Traces are local and omit the feed's player name, account and Steam IDs and token.

## ChatGPT or Claude without an API key

**Settings → AI → Deep analysis with** chooses who answers hero picks, game plans and completed match reviews: ChatGPT through the Codex CLI or Claude through Claude Code. Both run in the background with your own account and open no window. Each assistant keeps its own sign-in, model, reasoning levels, usage-limit pause and answer times for the pick deadline. Switching stops a running ask, and with **Ask on every pick** on, the current draft goes to the new assistant. The board, the mini window and Advice history name the assistant behind each answer.

### ChatGPT through the Codex CLI

Draft Desk finds the Codex CLI on your PATH or in the installed Codex desktop package. In **Settings → ChatGPT account**, choose **Sign in with ChatGPT** and finish sign-in in your browser. **Switch account** and **Sign out** manage the session saved separately under `%APPDATA%\Draft Desk\codex`. Each request uses a fresh background Codex run and counts toward your ChatGPT plan's Codex usage. Model and reasoning effort are optional settings.

Codex is a coding agent, so by default every request would carry its workspace prompt and agent tools, about 15,000 input tokens before the brief. Draft Desk replaces that prompt with a two-line one and turns the tools off: code mode, shell, sub-agents, apps, plugins, skills, browser and image tools. For this it sets `model_instructions_file` and `model_catalog_json`, the account's own Codex model list without the agent-tool fields, plus `-c` options for features and instructions. A request is then the short prompt plus the brief, about 2,000 tokens. That uses far less of the plan and gets a faster first answer. If a Codex version refuses these settings before sending anything, Draft Desk asks again without them and skips them until it restarts. [Codex authentication](https://learn.chatgpt.com/docs/auth?surface=cli)

In **Settings → ChatGPT account → Model**, search or scroll through the models Codex lists for the signed-in account. Keep **Codex default** to follow the current CLI default, or enter a custom model ID. Separate reasoning controls default to **Medium** for hero picks, **Medium** for game plans and **High** for completed match reviews. Existing pick preferences are retained. [Model selection](https://developers.openai.com/api/docs/guides/model-selection)

### Claude through Claude Code

Draft Desk looks for Claude Code in `DRAFTDESK_CLAUDE`, on your PATH, in `%USERPROFILE%\.local\bin` (the native installer), in a global npm install, and in the copy the Claude desktop app keeps under `%LOCALAPPDATA%\Claude-Data\…\claude-code\<version>`, newest version first. That folder changes with app updates, so Draft Desk looks again when the saved path disappears.

In **Settings → Claude account**, choose **Sign in with Claude** for a Claude Pro or Max plan, or **Anthropic Console account** for a Console account billed per request. Claude Code opens the sign-in page in your browser and Draft Desk picks up the result. If the page shows a code instead, paste it under **Code from the sign-in page** and click **Submit code**. The session is saved separately in `%APPDATA%\Draft Desk\claude`, Draft Desk's own `CLAUDE_CONFIG_DIR`, so signing in or out here never changes the sign-in of Claude Code or the Claude app. **Switch account** signs out and starts a new sign-in of the same kind. With a plan, each ask counts toward its Claude Code usage limits.

Claude Code is a coding agent too, so each ask leaves out what a coding session needs. Draft Desk runs `claude -p` with stream-json input and output, no tools (`--tools ""`), no settings files, MCP servers or slash commands, and no saved session. The same short Draft Desk instructions replace the Claude Code system prompt. The session gets a fixed name, because an unnamed one spends two more model requests naming itself. The brief and the optional screenshot, a JPEG at most 1568 pixels on the long side, go in as one message. The answer streams back, so the board updates as soon as a valid `PICK` line arrives. Environment variables that could change the account, endpoint or provider, such as `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` or `CLAUDE_CODE_USE_BEDROCK`, are removed for these runs. Only the Draft Desk sign-in is used.

In **Settings → Claude account → Model**, the list comes from Claude Code itself: the models it offers the signed-in account, each with its description and the reasoning levels it supports (Low, Medium, High, Extra high, Max). Keep **Claude Code default** to follow Claude Code's choice for your plan, or enter a model name or alias such as `opus` or `sonnet[1m]`. Reasoning defaults to **Medium** for hero picks and game plans and **High** for completed match reviews. A level the chosen model doesn't support is not sent, and choosing a model resets unsupported levels to its default.

A refused or expired sign-in stops the ask at once instead of waiting through Claude Code's retries. Draft Desk then checks the account again and asks you to sign in again in **Settings**.

### Briefs, automatic asks and limits

By default the assistant gets a **short brief** with the draft, match type, your position and side, every eligible hero, evidence for the strongest eight, open enemy slots, patch, rank, and your notes. **Preview prompt** switches to **Full evidence** with measured numbers for every allowed hero. The selected mode applies when asking or copying. After you pick, the brief asks for a game plan covering lane, items, threats and timings. Draft Desk reads the structured `PICK` or `PLAN` line and checks proposed heroes against the eligible pool and the draft.

In **Vs bots**, the pick brief prioritizes the patch meta and uses your latest known ranked game date to weigh familiarity. It shows which likely open positions each candidate fits and flags a possible conflict with the position you selected. It asks for advice based on the confirmed draft and the positions your team still needs.

**Ask on every pick** is enabled by default after sign-in. Changes within 350 ms share one request. During an answer, only the latest lineup waits. Changing your pool, hero, role or match type can replace an active request. Updated opponent history, rank and patch data trigger a refresh when they change the brief. A hover alone never triggers an ask. **Stop** suppresses background updates until the lineup changes or you ask manually.

The game feed or two consistent screen readings provide a time budget. Draft Desk reserves two seconds to click and estimates the answer time from recent completed picks with the same assistant, model and effort. When the timer disappears the last confirmed deadline still applies. With little time left the queued pick request waits for a fresh timer. Manual asks remain available. **Include a Dota screenshot** applies to manual and automatic live draft requests and starts off.

Each draft change immediately shows the local ranking. A current answer from the assistant promotes its eligible pick and up to two available backups. Other heroes keep their local order. Scores, prompt order and the original local rank saved in the draft log stay independent. Previous answers remain available under **Show previous answer**. If there is no ranking evidence, the board labels the list as available heroes.

If the chosen assistant's CLI is unavailable or its account reaches a usage limit, the local shortlist stays usable. At a usage limit, Draft Desk reads the reset time from the message, for example "try again at 7:01 PM" from Codex or "resets 7pm" from Claude Code. It pauses **Ask on every pick** for that assistant until then, or for 30 minutes if no time is given, and shows the reset time on the draft board and in the mini window. The other assistant is not affected, so you can switch to it meanwhile. **Ask again** still sends a manual request. Use **Preview prompt → Copy** to send the draft manually in a ChatGPT or Claude chat. **Test capture → Copy image** copies a separate screenshot.

## Optional Dota game-state feed

Connections can create this app's config at:

```text
<Dota install>\game\dota\cfg\gamestate_integration\gamestate_integration_draftdesk.cfg
```

It sends authenticated local updates to `http://127.0.0.1:49732/gsi`. Add **`-gamestateintegration`** yourself under Steam → Dota 2 → Properties → General → Launch Options, then restart Dota. Without it, Dota sends nothing, even with the config installed: no side, game phase or picks. Draft Desk reads Steam's saved launch options in `userdata\<account>\config\localconfig.vdf` and warns on the game feed card and the recognition strip when the option is missing. Steam saves that file itself, sometimes only when it exits. Draft Desk does not change Steam launch options or overwrite an existing conflicting config.

**Normal All Pick is not guaranteed to expose the complete ten-player draft through GSI.** GSI import only happens when a usable draft payload and your team are provided by Dota. A connected feed is not proof that all picks or bans are available. Local screen recognition works separately from GSI; manual picks and the optional screenshot for the AI assistant remain available. The app cannot reveal hidden picks.

If port 49732 is already used by another instance or tool, close the conflict and restart Draft Desk. To disable the integration, close Draft Desk and remove only `gamestate_integration_draftdesk.cfg` from the path above; remove the launch option too if no other tools need it.

## In-game timings

**Timings** works before a match without a Steam profile, screen capture or an AI assistant. Pick a hero, choose a position, then select a metric and a minute. The chart has a point for every minute and labels every fifth, or every tenth when the sample runs past 60 minutes. It shows the median and the 25th to 75th percentiles. Selecting a purchase moves to the first whole minute after its median. Several different builds can appear together.

**In-game overlay** is off by default. Enable it, choose the left or right edge and configure [GSI](#optional-dota-game-state-feed). Use Borderless Window. The panel appears on the display containing your pointer when data arrives, from the pre-game on: as soon as the feed reports your hero while the clock counts down to the horn. Clicks pass through to Dota except while the enemy item picker is open. Use **Ctrl + Shift + F9** during play to hide or restore it for that match. Select **Turbo** on the draft board for Turbo games to suppress standard timings.

The live panel uses the hero, game clock, last hits, GPM and XPM from your local player feed and the position from the draft. The hero and role selectors on the Timings page only change the preview. The game clock controls advancement, including pauses. The target is the next whole minute: **By 1:00** from the pre-game to 0:59, **By 2:00** from 1:00. Before the horn the panel shows the starting items instead of the purchase plan: your STRATZ bracket and draft position when connected, otherwise the league sample for that position or **All roles**. An item already in the inventory is ticked; for consumables that stack (Tango, Healing Salve, Clarity, Enchanted Mango, wards, Smoke of Deceit, Dust, Town Portal Scroll) one slot counts for every copy. With inventory enabled the purchase plan can continue after the last supported checkpoint. The panel closes at match end or after 22 seconds without a valid update.

The timing request sends a hero ID and patch start to [OpenDota Explorer](https://www.opendota.com/explorer). It uses up to 300 recent parsed league games in Captains Mode or All Pick lasting at least 15 minutes. The sample is separate from the ranked draft statistics. Reports are saved under `%APPDATA%\Draft Desk\data-cache\timings` for half the patch's age, from 6 hours to 7 days, because the 300-game sample grows quickly early in a patch. When OpenDota fails, the saved report for the same patch is shown with a note and requested again after 10 minutes. Saved answers older than four weeks are deleted at start-up. The app reads available item icons from your local Dota installation.

Solo mid is estimated as position 2. On a two-player side lane, the higher last-hit count at 10:00 identifies the presumed core. Ties and uncertain lanes count only toward **All roles**. When the draft position has no usable sample, the overlay labels the broader hero sample **All roles**. Each minute from 1 to 120 needs at least eight games that reached it with data. GPM and XPM use cumulative gold and XP divided by elapsed minutes.

In **Frequent purchases**, item times are medians among first-time buyers after the horn. The percentage uses games with purchase logs as its denominator. The list covers selected equipment bought in at least eight games and 20% of those logs. The **Start** line above it lists items bought before the horn in at least half of the games with purchase logs, counting each copy separately. If inventory is unavailable, a nearby common purchase may appear as **Stats**. With STRATZ connected, **At your rank** below lists the usual purchases in your rank bracket; see [Rank meta from STRATZ](#rank-meta-from-stratz).

### Purchase plan

Before a match, select the hero, role and minute in **Timings**. Add items or components under **Owned** and click one to remove it. **Mark complete** replaces the parts used by the first suggestion with the finished item. **Reset preview** also clears the simulated enemy marks.

During play the app reads the local player's inventory, backpack, stash and available gold from GSI. A missing inventory feed leaves the manual example separate from play. For an older configuration, use **Enable inventory in GSI** and restart Dota. This adds the `items` section only to an unchanged Draft Desk template with matching port and token. A custom configuration stays untouched.

Each game votes once for the next eligible item after the latest matching purchase. The planner prefers games with more matching equipment when at least eight are available. It skips owned items, conflicting boots and outdated purchases, then gives weight to components already owned. The winning branch supplies the games for the next step, up to three purchases. At least three votes in a set of eight or more games are required. The fraction is the number of votes out of the games considered. The time is the median of that step's votes when at least eight support it and the estimate keeps the sequence in order. These are buying patterns. The app does not estimate how much an item would improve your win rate.

**Ctrl + Shift + F10** opens the enemy item picker in the overlay. Select what you saw, then close the picker with the shortcut or ×. It also closes after 12 seconds without a selection. The same marks are available in **Timings** for your current hero. Enemy equipment is entered manually and cleared between matches. Repeating a selection removes it. For example, marking Glimmer Cape can put Dust first. Once you have Dust or a Gem, the planner checks the remaining threats and the usual build. A **Counter** is a rule based on your hero, position and current items. Only one uncovered threat takes priority at a time.

The purchase calculation runs locally. The planner keeps current inventories and enemy marks in memory. Its public data requests contain no live purchases or marked threats. For the bundled patch, `data/shop.json` supplies item costs and recipes. On another patch the app requests [OpenDota item data](https://api.opendota.com/api/constants/items) and [Valve recipes](https://www.dota2.com/datafeed/itemlist?language=english). It checks part costs including paid recipes and accounts for alternate combinations such as Power Treads.

## Data, settings, and privacy

- **Hero metadata:** 128 heroes bundled from [OpenDota dotaconstants](https://github.com/odota/dotaconstants). See `data/sources.json` for retrieval time and content hash, and `data/OPENDOTA-LICENSE.txt` for its MIT license. On startup the app checks OpenDota for new heroes and caches the list and any missing portraits, so a newly released hero appears without an app update. `pnpm refresh:heroes` refreshes the bundled catalogue. A retrieval date does not establish the current game patch.
- **Public statistics:** Draft Desk sends the detected account ID to OpenDota to fetch its rank, per-hero ranked totals for the last year, your per-hero record against each confirmed enemy hero, and recent public ranked history, and stores per-hero counts and refresh times locally. Patch statistics come from anonymous public match records (match ID, start time, average rank, the ten heroes and the result). The live AI brief includes aggregate counts for the heroes involved. Profile names and account IDs are omitted. See [opponent data](#opponent-history-and-counter-picks) and [completed reviews](#completed-matches) for their separate scopes.
- **Local data:** `%APPDATA%\Draft Desk\settings.json` stores your pool, ban list, manual draft, preferences, public-stat cache, recognition calibration coordinates, and a local GSI token. `match-store.bin` holds patch matches, `draft-log.json` holds up to 500 drafts and their results, `advice-log.json` stores up to 100 requests and replies, `opponent-history.json` stores up to 30 rosters and `hero-cache\` holds the refreshed hero list and portraits, and `data-cache\` keeps saved OpenDota league timings and STRATZ answers for up to a week. The `codex` and `claude` folders contain Draft Desk's ChatGPT and Claude sign-ins. A connected STRATZ token is kept in `settings.json`, encrypted for your Windows account, with the last answer for your bracket. Close the app before backing up or resetting its data.
- **Network use:** the assistant you chose receives the draft prompt and, if enabled, the Dota screenshot: ChatGPT through the Codex CLI or Claude through Claude Code. **Review in Codex** saves a separate review file locally and opens a draft chat in the desktop app for you to send. OpenDota supplies public match statistics. Valve and Steam provide patch information and missing portraits. The separate position feeds are described under [patch statistics](#patch-statistics-and-your-games). With your token, STRATZ receives position and purchase requests for your rank bracket; see [Rank meta from STRATZ](#rank-meta-from-stratz).

Draft Desk reads saved hero-grid/config files, accepts local GSI updates, and optionally captures the Dota window. It does not start matches, pick heroes for you, access game process memory, inject code into Dota, or alter Steam credentials. The GSI config above is the only game-file change offered by the app.

## Project layout

`electron/` contains the app shell, capture/recognition controller and worker, local integration, persistence, the hero catalogue refresh (`hero-catalog.cjs`), the patch match store (`match-store.cjs`, `draft-stats.cjs`), the draft log (`draft-log.cjs`), background Codex and Claude Code requests and account management (`codex-cli.cjs`, `claude-cli.cjs`), the optional STRATZ client (`stratz.cjs`), saved answers (`disk-cache.cjs`), the mini window, and the Codex review export (`review-export.cjs`). `core/engine.cjs` contains the evidence, ordering, ban helper, lane plan, brief and prompt logic; `core/reply.cjs` reads the assistant's PICK and PLAN lines; `core/match-table.cjs` counts heroes, matchups and synergy; `core/positions.cjs` and `core/insights.cjs` hold position fit, likely lineups and pool suggestions. `core/vision.cjs` and `core/draft-layout.cjs` contain portrait matching, temporal tracking, and draft-strip detection. `ui/` contains the interface. `data/` contains the offline catalogue and its provenance. `tests/` covers these contracts, draft recognition, layout parsing, Steam discovery, and GSI setup.

## References

[OpenDota API documentation](https://docs.opendota.com/), [OpenDota constants](https://github.com/odota/dotaconstants), [Electron app development](https://www.electronjs.org/docs/latest/tutorial/tutorial-first-app), and [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security).
