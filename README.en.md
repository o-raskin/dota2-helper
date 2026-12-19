<p align="center">
  <img src="ui/assets/app.png" width="72" alt="">
</p>
<h1 align="center">Draft Desk</h1>
<p align="center">
  <strong>Which of your Dota 2 heroes fits this draft?</strong><br>
  Windows x64 · On-device recognition · Optional ChatGPT or Claude advice
</p>
<p align="center">
  <a href="README.md">Русский</a> · <a href="#start">Quick start</a> · <a href="#keys">Shortcuts</a> · <a href="docs/guide.md">Full guide</a>
</p>

You're playing offlane. The enemy team has **Phantom Lancer** and **Lion**. Your teammates have picked **Puck** and **Crystal Maiden**. Who from your pool can hold the lane and start a fight?

**Draft Desk** reads the visible picks in your Dota 2 window and shows three candidates from your pool in a small always-on-top window. The list updates as heroes lock in. Click a name in the mini window to copy it for Dota search. You make the pick.

| First · local ranking | Second opinion · ChatGPT or Claude | After you pick · lane plan |
| :---: | :---: | :---: |
| ![Sand King leads the local ranking](docs/images/en-local.png) | ![Example reply with Tidehunter, Underlord and Mars](docs/images/en-pick.png) | ![Tidehunter and Rubick lane plan](docs/images/en-plan.png) |

*One demo draft in the actual mini window. The picks, player slots, clock and ChatGPT replies are simulated for this example.*

### Making a pick

- **Pick** pins that hero in both windows and copies the English name to your clipboard. Paste it into Dota search and confirm the selection in Dota. Draft Desk never clicks in the game.
- **Unpin** returns to the current suggestion. A pick or ban automatically releases an unavailable hero.
- **Why?** in the mini window shows extra evidence when available. Click a backup on the board to compare it. Click a copy icon or a name in the mini window to copy just the name.
- **EN / RU** switches both windows and the language of future pick and plan requests. Draft Desk loads Reaver and Radiance from your Dota installation and falls back to system fonts.

<a id="start"></a>
## Try it without starting a match

Sign in to GitHub, open the latest successful [Windows build](https://github.com/o-raskin/dota2-helper/actions/workflows/windows.yml) and download **Draft-Desk-win32-x64** under **Artifacts**. Extract the entire ZIP and open `Draft Desk.exe`.

<details>
<summary><strong>Run from source or build a portable copy</strong></summary>

Use Windows x64, Node.js 24 and pnpm 11. In PowerShell, run these commands from the project root.

```powershell
pnpm install --frozen-lockfile
pnpm start
```

Close the app before testing and packaging.

```powershell
pnpm test
pnpm test:vision-ui
pnpm package
pnpm verify:package
```

The output goes to `release\Draft Desk-win32-x64\`. Once built, you can also launch it with [Start Draft Desk.cmd](Start%20Draft%20Desk.cmd).

</details>

Use the gear to the left of the phoenix to open Settings. The monitor icon on the right shows or hides the mini window.

1. **Check your pool.** Draft Desk looks for your saved Dota 2 hero grid on first launch. If it can't find the grid, add heroes in **Hero pool** or use **Settings → Steam & hero layouts → Choose a file** to import `hero_grid_config.json`.
2. **Set up an example.** Assign Sand King, Tidehunter and Mars to position **3**. In **Draft board** choose **3 · Offlane** and **Radiant**. Turn off **Auto ask** before entering picks if you want to skip AI requests.
3. **Add picks with +.** Put Puck on your team and Phantom Lancer and Lion on the other side. Expand a candidate under Your shortlist below the main card, check the numbers, then add another enemy. The order depends on your pool and available data.
4. **Open the mini window** with `Ctrl + Shift + F8`. To see your lane, add your hero to your team, hover over the portrait and click **Me?**. Use **Reset picks**, the circular arrow in the bans row, to clear the practice draft.

> [!TIP]
> For live drafts, choose your side and enable **Screen recognition**. Use **Borderless Window** in Dota to keep the mini window visible. Correct a missed slot manually. For repeat misses, try **Calibrate**.

## Timings during play

Open **Timings**, choose a hero and position, then click a minute or item to explore last hits, gold per minute and XP per minute. The graph shows the median and the middle 50% of results from parsed OpenDota league games on this patch. The graph has a point for every minute and a label every five. Each minute needs at least eight games. With [STRATZ connected](#stratz), an **At your rank** table shows the usual purchases in games of your rank bracket.

Enable **Timings → In-game overlay**, choose a screen edge and [set up GSI](docs/guide.md#optional-dota-game-state-feed). Use **Borderless Window**. The panel follows your own hero and draft position, passes clicks to Dota and appears as soon as your hero is on the map. Before the horn it lists the starting items: for your rank bracket and position with STRATZ connected, from league games otherwise, with bought items ticked. From the horn it compares your current numbers to the next whole minute: **By 1:00** from 0:00 to 0:59, **By 2:00** from 1:00, and so on while the sample has games that long. Press **Ctrl + Shift + F9** to hide or restore the panel during a match. League samples and STRATZ answers are saved on disk for up to a week, less early in a patch, so a restart does not ask again. When a service does not answer, the saved copy stays on screen with its date. [How timings work](docs/guide.md#in-game-timings)

### Purchase plan

In **Timings**, choose a hero, role and minute, add the items you own and mark equipment you saw on enemies. **Mark complete** replaces the required components with the finished item. During play, GSI supplies your inventory, backpack, stash and gold. If the page offers **Enable inventory in GSI**, click it and restart Dota.

The plan shows up to three purchases, the next component and how much gold you still need. The fraction counts how often the item was the next eligible purchase in similar games. A time appears when at least eight games support that step.

Press **Ctrl + Shift + F10** to manually mark any of 15 enemy items. Click again to unmark. The picker closes with the same shortcut, its close button or after 12 seconds of inactivity. Marks clear at match end. **Counter** identifies a situational rule using your role and equipment. [How the plan works](docs/guide.md#purchase-plan)

## Tracking bans

Enable **Screen recognition** before hero selection. Draft Desk reads bans from GSI when available. It also finds chat on either side of Friends and Foes and watches for changes in the background without moving the mouse, switching focus or using the clipboard.

Local Windows OCR checks visible English and Russian system announcements. Two matching frames confirm each ban. Confirmed bans stay on the board after messages scroll away. Ban suggestions and counts of random bans are ignored.

Check **Banned** on the draft board. Use the **From chat** document icon to paste missed lines and review the names before importing. You can add heroes individually or remove mistakes with the × button. The BANS group from your personal grid remains a wish list.

Confirmed bans are excluded from available picks and included in the next AI request and Advice history. Chat recognition requires the appropriate Windows OCR languages. To disable it, go to **Settings → Dota & capture → Read ban announcements**.

## Why this hero?

![Draft board showing the pick timer, the ChatGPT pick, local leader and alternatives](docs/images/en-advice.png)

The strip above each confirmed portrait uses the Dota player colour when the slot is known. Grey means the slot is unknown. The clock between the teams shows the latest time read from the screen. Dashes indicate that no recent reading is available.

Choose your position at the top left of the board and your mode and side at the top right. The pick appears in the centre. Click a portrait under **Alternatives** on the right to compare that hero with the leader.

Open Tidehunter under **Your shortlist** to see the numbers. In this sample Tidehunter and Rubick won **50.2% of 1,493 games** together. The **+1.5 pp with Rubick** label shows how far the pair exceeded their expected win rate in percentage points, adjusted for sample size. It measures whole-match results. It can't tell you who wins the lane.

| Stage | What Draft Desk helps you do |
| --- | --- |
| **Before picks** | Import your position groups, find ban targets and spot heroes you play often but left out of your pool. |
| **During the draft** | Weigh patch strength, role, familiarity, synergies and matchups. See teammate hovers separately from confirmed picks. |
| **With available profiles** | See frequent picks in the last **20 and 50** public ranked games. Possible picks influence open slots. Ordinary matchmaking often hides profiles until selection ends. |
| **After you pick** | Check your likely lane partner and opponents. Ask the AI assistant about items, threats and timings. |
| **In the match** | Before the horn, see the starting items for your hero and position, and for your rank with STRATZ. Then compare last hits, GPM and XPM with the benchmark every minute and see the next purchase. |
| **After the game** | Revisit the exact lineup, advice and response time in **Advice history**. Open **View opponents** or request a separate review with **Analyze match** for a completed ranked game. |

Play **Ranked**, **Unranked**, **Turbo** or **Vs bots**. Bot advice considers open roles and how recently you played your heroes. It skips opponent profiles.

<a id="keys"></a>
## Shortcuts for draft time

| Action | Keys |
| --- | --- |
| Show or hide the mini window | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F8</kbd> |
| Hide or restore the enabled timing overlay during play | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F9</kbd> |
| Mark enemy items or close the picker | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F10</kbd> |
| Change position while it's visible | <kbd>Alt</kbd> + <kbd>1</kbd> … <kbd>5</kbd> or <kbd>Alt</kbd> + <kbd>0</kbd> for any |
| Ask AI when signed in | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd> |

Hero search accepts abbreviations such as `DK` and `PL` even with a Russian keyboard layout. Press <kbd>Enter</kbd> to confirm a single match.

## Connect ChatGPT or Claude

Local suggestions work without signing in. For a second opinion, choose an AI assistant: open **Settings → AI** and pick **ChatGPT** or **Claude** under **Deep analysis with**. Hero picks, game plans and match reviews go to that assistant through its official command-line tool and your own account. No window opens: the answer appears on the draft board and in the mini window. The board button is **Ask AI**.

| | ChatGPT | Claude |
| --- | --- | --- |
| **You need** | The Codex CLI or a Codex desktop app that includes it | Claude Code. The copy kept by the Claude desktop app for Windows works too |
| **Sign in** | **ChatGPT account → Sign in with ChatGPT** | **Claude account → Sign in with Claude** for a Pro or Max plan, or **Anthropic Console account** for a Console account |
| **Usage** | Your ChatGPT plan's Codex usage | Your Claude plan's Claude Code usage limits. A Console account is billed per request |
| **Models** | The Codex list for your account | The models Claude Code offers your account, with the reasoning levels each supports, from **Low** to **Max** |

- The sign-in page opens in your browser and Draft Desk picks up the sign-in by itself. If the Claude page shows a code instead, paste it into **Code from the sign-in page** and click **Submit code**.
- Each assistant has its own Draft Desk sign-in, separate from the Codex and Claude apps and from Claude Code. **Sign out** ends the session in Draft Desk only. **Switch account** signs out and starts a new sign-in so you can choose another account.
- Switching assistants stops a running request. With **Ask on every pick** on, the current draft goes to the new assistant right away. Each assistant keeps its own model and reasoning settings.
- **Auto ask** updates advice as the draft changes and is on by default after sign-in. You can use the local list while you wait or when time runs short.
- Click the eye icon to **Preview prompt**. Use **Copy** to paste the brief into your own chat.
- **Medium** is the default reasoning effort for picks and game plans. Completed reviews use **High**. Choosing another model resets the levels it doesn't support to its default. A level the Claude model doesn't support is left out of the ask.
- When an assistant reaches its usage limit, Auto ask waits for the reset. Draft Desk reads the reset time from the reply, or pauses for 30 minutes when there is none. The local list keeps working, and you can switch to the other assistant meanwhile.

<a id="stratz"></a>
## Meta for your rank from STRATZ

Without any connection, hero win rates by position cover all ranks at once. With a free STRATZ token, the draft board, AI asks and Timings use the numbers of your own rank bracket.

1. Sign in with Steam at [stratz.com/api](https://stratz.com/api) and copy your API token. The **Get a free token** button on the STRATZ card opens the same page.
2. Open **Settings → Patch & profile**, paste the token into the **STRATZ · meta for your rank** card and click **Connect**. Draft Desk first tries the token with one request to STRATZ and saves it only if STRATZ accepts it.
3. **My rank** is selected by default: the bracket of the medal on your public OpenDota profile. If your profile shows no medal, or you want to look at another level, choose a bracket yourself.

| STRATZ bracket | Medals |
| --- | --- |
| Herald–Guardian | Herald, Guardian |
| Crusader–Archon | Crusader, Archon |
| Legend–Ancient | Legend, Ancient |
| Divine–Immortal | Divine, Immortal |

- **Board and AI.** A hero's win rate on your position comes from the chosen bracket, and its tag reads **Pos 3 · STRATZ, Legend–Ancient**. AI asks name the same source.
- **Timings.** An **At your rank** table appears below the frequent purchases: the first purchase of each item from the same list, in your bracket's games on the chosen position, with its median minute, the middle half of purchases, games and win rate. The win rate counts games that bought the item, so late items look stronger. Above it are the starting items of your bracket on that position; the overlay shows the same list before the horn.
- STRATZ counts positions over recent matches, about the last week, so right after a patch they still include games from the previous one. Draft Desk asks for them when you connect, when your bracket changes and every few hours. Purchases and starting items arrive in one request when you open a hero in **Timings** or spawn in a match. The answer is saved on disk for up to a week, so viewing the hero again or restarting the app does not ask again.
- If STRATZ reports that the request limit is reached and no saved table exists, try again in a minute. A saved table stays on screen with a note. If the token stops working, click **Disconnect** and connect a new one.
- **Disconnect** deletes the token, the bracket numbers and the saved STRATZ answers. The board goes back to all ranks.

<details>
<summary><strong>Where do the numbers come from? Why does it say All ranks?</strong></summary>

On startup and every three hours the app refreshes a sample of OpenDota public ranked All Pick games on the current patch. When your rank is known and your medal plus adjacent medals have 15,000 games, the app uses that band. Otherwise it shows **All ranks**.

Position data from STRATZ and DotaTrack supplements the baseline when available. Those sources have their own brackets and time windows. Without a STRATZ token, positions cover all ranks; with one, your own bracket ([how to connect](#stratz)). Check the patch, sample size and freshness in **Settings**. [How the data is combined](docs/guide.md#patch-statistics-and-your-games)

</details>

<details>
<summary><strong>What stays on my PC? What goes online?</strong></summary>

- Portrait matching runs on your PC. Draft Desk doesn't read game memory, reveal hidden picks or control the match.
- OpenDota receives account IDs to retrieve public statistics. Turn off automatic opponent collection in **Settings → Collect public opponent profiles**.
- When asked, the assistant you chose (ChatGPT or Claude) receives the draft brief and statistics. Player names and IDs from profiles are omitted. Check any notes you write. **Include a Dota screenshot** starts off. Screenshots can show names and chat.
- When connected, STRATZ receives your token (STRATZ links it to your Steam account) and the request: rank bracket, hero and position. Drafts and notes never go there. The token is stored in `settings.json`, encrypted for your Windows account, and the app window never receives it. On another PC or Windows account, paste the token again.
- `%APPDATA%\Draft Desk` contains preferences, caches, saved league timings and STRATZ answers (the `data-cache` folder), saved rosters and up to 100 recent requests and replies. It also contains Draft Desk's Codex and Claude Code sign-ins. Keep this folder private.
- The Codex CLI runs in a read-only sandbox, and Claude Code runs with no tools, MCP servers or settings files. The assistant only answers and changes nothing on your PC. Draft Desk removes Anthropic API keys and Claude Code provider settings from the environment of these runs, so only the Draft Desk sign-in is used.

</details>

[Recognition and calibration](docs/guide.md#automatic-draft-recognition) · [Dota GSI](docs/guide.md#optional-dota-game-state-feed) · [Opponent profiles](docs/guide.md#opponent-history-and-counter-picks) · [ChatGPT and Claude](docs/guide.md#chatgpt-or-claude-without-an-api-key) · [Rank meta from STRATZ](docs/guide.md#rank-meta-from-stratz) · [Review in Codex](docs/guide.md#review-in-codex)
