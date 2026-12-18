<p align="center">
  <img src="ui/assets/app.png" width="72" alt="">
</p>
<h1 align="center">Draft Desk</h1>
<p align="center">
  <strong>Which of your Dota 2 heroes fits this draft?</strong><br>
  Windows x64 · On-device recognition · Optional ChatGPT advice
</p>
<p align="center">
  <a href="README.md">Русский</a> · <a href="#start">Quick start</a> · <a href="#keys">Shortcuts</a> · <a href="docs/guide.md">Full guide</a>
</p>

You're playing offlane. The enemy team has **Phantom Lancer** and **Lion**. Your teammates have picked **Puck** and **Crystal Maiden**. Who from your pool can hold the lane and start a fight?

**Draft Desk** reads the visible picks in your Dota 2 window and shows three candidates from your pool in a small always-on-top window. The list updates as heroes lock in. Click a name in the mini window to copy it for Dota search. You make the pick.

| First · local ranking | Second opinion · ChatGPT | After you pick · lane plan |
| :---: | :---: | :---: |
| ![Dragon Knight leads the local ranking](docs/images/en-local.png) | ![Example reply with Tidehunter, Underlord and Mars](docs/images/en-pick.png) | ![Tidehunter and Rubick lane plan](docs/images/en-plan.png) |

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

1. **Check your pool.** Draft Desk looks for your saved Dota 2 hero grid on first launch. If it can't find the grid, add heroes in **Hero pool** or use **Connections → Steam & hero layouts → Choose a file** to import `hero_grid_config.json`.
2. **Set up an example.** Assign Sand King, Tidehunter and Mars to position **3**. In **Draft board** choose **3 · Offlane** and **Radiant**. Turn off **Auto ask** before entering picks if you want to skip ChatGPT requests.
3. **Add picks with +.** Put Puck on your team and Phantom Lancer and Lion on the other side. Expand a candidate under Your shortlist below the main card, check the numbers, then add another enemy. The order depends on your pool and available data.
4. **Open the mini window** with `Ctrl + Shift + F8`. To see your lane, add your hero to your team and click **Me?** on the portrait. Use **Reset picks** to clear the practice draft.

> [!TIP]
> For live drafts, choose your side and enable **Screen recognition**. Use **Borderless Window** in Dota to keep the mini window visible. Correct a missed slot manually. For repeat misses, try **Calibrate**.

## Timings during play

Open **Timings**, choose a hero and position, then click a minute or item to explore last hits, gold per minute and XP per minute. The graph shows the median and the middle 50% of results from parsed OpenDota league games on this patch. Each checkpoint needs at least eight games.

Enable **Timings → In-game overlay**, choose a screen edge and [set up GSI](docs/guide.md#optional-dota-game-state-feed). Use **Borderless Window**. The panel follows your own hero and draft position, passes clicks to Dota and compares your current numbers to the next five-minute checkpoint. Press **Ctrl + Shift + F9** to hide or restore it during a match. [How timings work](docs/guide.md#in-game-timings)

### Purchase plan

In **Timings**, choose a hero, role and minute, add the items you own and mark equipment you saw on enemies. **Mark complete** replaces the required components with the finished item. During play, GSI supplies your inventory, backpack, stash and gold. If the page offers **Enable inventory in GSI**, click it and restart Dota.

The plan shows up to three purchases, the next component and how much gold you still need. The fraction counts how often the item was the next eligible purchase in similar games. A time appears when at least eight games support that step.

Press **Ctrl + Shift + F10** to manually mark any of 15 enemy items. Click again to unmark. The picker closes with the same shortcut, its close button or after 12 seconds of inactivity. Marks clear at match end. **Counter** identifies a situational rule using your role and equipment. [How the plan works](docs/guide.md#purchase-plan)

## Tracking bans

Enable **Screen recognition** before hero selection. Draft Desk reads bans from GSI when available. It also checks the visible chat area using local Windows OCR. English and Russian system announcements need two matching frames. Ban suggestions and counts of random bans are ignored.

Check **Banned** on the draft board. Use **From chat** to paste missed lines and review the names before importing. You can add heroes individually or remove mistakes with the × button. The BANS group from your personal grid remains a wish list.

Confirmed bans are excluded from available picks and included in the next ChatGPT request and Advice history. Chat recognition requires the appropriate Windows OCR languages. To disable it, go to **Connections → Dota & capture → Read ban announcements**.

## Why this hero?

![Draft board showing the pick timer, the ChatGPT pick, local leader and alternatives](docs/images/en-advice.png)

The strip above each confirmed portrait uses the Dota player colour when the slot is known. Grey means the slot is unknown. The clock between the teams shows the latest time read from the screen. Dashes indicate that no recent reading is available.

In this sample Tidehunter won **51.4% of 817 games** against Phantom Lancer. The **+1.7** beside that matchup is the difference from the expected result in percentage points, adjusted for sample size. It measures whole-match results. It can't tell you who wins the lane.

| Stage | What Draft Desk helps you do |
| --- | --- |
| **Before picks** | Import your position groups, find ban targets and spot heroes you play often but left out of your pool. |
| **During the draft** | Weigh patch strength, role, familiarity, synergies and matchups. See teammate hovers separately from confirmed picks. |
| **With available profiles** | See frequent picks in the last **20 and 50** public ranked games. Possible picks influence open slots. Ordinary matchmaking often hides profiles until selection ends. |
| **After you pick** | Check your likely lane partner and opponents. Ask ChatGPT about items, threats and timings. |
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
| Ask ChatGPT when signed in | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd> |

Hero search accepts abbreviations such as `DK` and `PL` even with a Russian keyboard layout. Press <kbd>Enter</kbd> to confirm a single match.

## Connect ChatGPT

Local suggestions work without signing in. For a second opinion, install the Codex CLI or a Codex desktop app that includes the CLI. Open **Connections → ChatGPT account → Sign in with ChatGPT**. Requests count toward your plan's Codex usage. **Ask on every pick** is on by default after sign-in.

- **Auto ask** updates advice as the draft changes. You can use the local list while you wait or when time runs short.
- **Preview prompt → Copy** lets you inspect the brief and paste it into a chat yourself.
- **Medium** is the default reasoning effort for picks and game plans. Completed reviews use **High**. Change the model and effort in **Connections**.

<details>
<summary><strong>Where do the numbers come from? Why does it say All ranks?</strong></summary>

On startup and every three hours the app refreshes a sample of OpenDota public ranked All Pick games on the current patch. When your rank is known and your medal plus adjacent medals have 15,000 games, the app uses that band. Otherwise it shows **All ranks**.

Position data from STRATZ and DotaTrack supplements the baseline when available. Those sources have their own brackets and time windows. Check the patch, sample size and freshness in **Connections**. [How the data is combined](docs/guide.md#patch-statistics-and-your-games)

</details>

<details>
<summary><strong>What stays on my PC? What goes online?</strong></summary>

- Portrait matching runs on your PC. Draft Desk doesn't read game memory, reveal hidden picks or control the match.
- OpenDota receives account IDs to retrieve public statistics. Turn off automatic opponent collection in **Connections → Collect public opponent profiles**.
- When asked, ChatGPT receives the draft brief and statistics. Player names and IDs from profiles are omitted. Check any notes you write. **Include a Dota screenshot** starts off. Screenshots can show names and chat.
- `%APPDATA%\Draft Desk` contains preferences, caches, saved rosters and up to 100 recent requests and replies. It also contains Codex sign-in data. Keep this folder private.

</details>

[Recognition and calibration](docs/guide.md#automatic-draft-recognition) · [Dota GSI](docs/guide.md#optional-dota-game-state-feed) · [Opponent profiles](docs/guide.md#opponent-history-and-counter-picks) · [Review in Codex](docs/guide.md#review-in-codex)
