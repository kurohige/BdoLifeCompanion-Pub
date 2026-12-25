<h1 align="center">BDO Life Companion</h1>

<p align="center">
  <strong>Plan your next voyage, find a fishing spot and see what your workshops can make.</strong><br>
  A portable desktop companion for Black Desert Online · Windows x64 · English &amp; Español
</p>

<p align="center">
  <a href="https://github.com/kurohige/BdoLifeCompanion-Pub/releases/latest"><strong>Download for Windows</strong></a> &nbsp; ◆ &nbsp;
  <a href="USER-GUIDE.md">User guide</a> &nbsp; ◆ &nbsp;
  <a href="CHANGELOG.md">Release notes</a> &nbsp; ◆ &nbsp;
  <a href="https://github.com/kurohige/BdoLifeCompanion-Pub/issues">Report an issue</a>
</p>

![Expanded 3D world map showing four planned barter stops and island markers along the coast](Screenshots/v2.10.0/sailing.png)

<p align="center"><em>Routes in 3D · Select islands in sailing order and keep the map open on a second monitor.</em></p>

## Get started

1. Download the [portable ZIP](https://github.com/kurohige/BdoLifeCompanion-Pub/releases/latest) and extract the whole folder. Keep `map/` beside the executable.
2. Run `lifeskill-companion-by-jhidal.exe`. The app is unsigned, so Windows may display a SmartScreen warning.
3. In **Settings → Game**, choose **Server Region** for boss alerts and **Market Region** for prices. Both support NA, EU, SEA, SA and MENA. The MENA boss schedule uses UTC+3.

**Upgrading?** Close the app and back up your old `data/` folder. Extract the new release separately, replace its sample `data/` with your backup and keep the new `map/`.

**You control the game.** The companion sends no inputs to BDO. You enter your own data or start the [optional loot reader](#is-this-safe) for a screen area you select.

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## What's new in v2.12.0

- **Search the whole app** with `Ctrl+K`: recipes, items, fish, spots, islands and your notes.
- **Compare two sessions** side by side in the Dashboard.
- **Repeat a reminder** every day or every week.
- **Record Fishing and Gathering sessions**, and see a fish's best zones in its item panel.
- **Share with Discord, if you want to.** Copy a picture of a recipe or session, send it to your own channel, or get boss and timer alerts there.

Searching for one meat, fish or flour now also finds the recipes that accept any of them. [Read the full changelog](CHANGELOG.md#v2120--2026-12-25).

**Discord is optional and off by default.** You can keep using the app without a Discord account. The [user guide](USER-GUIDE.md#discord-optional) explains what is sent and when.

## What's next

I'd like to add a community bot for Discord later. [Tell me which features would help you most](https://github.com/kurohige/BdoLifeCompanion-Pub/issues).

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## Screenshots

These v2.10.0 previews use sample data. Select any screenshot to view it at full size.

### Fishing and sailing

Search for a fish to highlight its waters, or select a zone to compare catches. Some sightings have no known rate, and most individual fish rates are player estimates. For your next ship upgrade, compare Carrack paths and check the materials you still need.

| Find Surfperch by zone | Plan a Carrack upgrade |
|:---:|:---:|
| ![Surfperch search with the selected zone and its catch breakdown](Screenshots/v2.10.0/surfperch.png) | ![Carrack Advance upgrade materials with owned and required quantities](Screenshots/v2.10.0/carrack.png) |

### From recipe to workshop

Search by ingredient, check substitutes and expand a plan down to raw materials. For furniture, set your workshop levels and filter recipes to the houses you own.

| Balenos Meal ingredients | Where to craft an Alchemist's Lamp |
|:---:|:---:|
| ![Balenos Meal recipe showing five ingredients and stock counts](Screenshots/v2.10.0/balenos-meal.png) | ![Alchemist's Lamp recipe with materials and eligible workshops](Screenshots/v2.10.0/furniture.png) |

### Workshops and earnings

Set each house's workshop level once. After a session, compare earnings from Bartering, Grinding, Hunting and Crafting over the same period.

| My workshops | Earnings by activity |
|:---:|:---:|
| ![Workshop levels grouped by region and house](Screenshots/v2.10.0/workshops.png) | ![Dashboard with silver earned by activity and recent sessions](Screenshots/v2.10.0/earnings.png) |

### One layout, two themes

Under **Settings → General → Display**, choose **Parchment**, **Dark** or **Follow Windows**. Detached maps and notes follow the same setting.

| Parchment | Dark |
|:---:|:---:|
| ![Display controls in the light Parchment theme](Screenshots/v2.10.0/parchment.png) | ![The same display controls in the Dark theme](Screenshots/v2.10.0/dark.png) |

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## Feature reference

<details>
<summary><strong>Crafting, inventory and Central Market</strong></summary>

### Crafting

- **Recipe Browser** — About 500 recipes across Cooking, Alchemy, and Draughts, plus about 770 Furniture recipes and about 1,200 Processing items (Heating, Chopping, Drying and the other methods). Search, filter, and see ingredient breakdowns with item images.
- **Item Panel** — Click an item to see the game's description, effect, how to obtain it, its type and weight, every recipe that makes it or uses it, and what can replace it. Over 5,000 items have game text, in English and Spanish.
- **Ingredient Navigation** — Click any ingredient to jump to its recipe. See a "Used In" section showing every recipe that uses the current item.
- **Alternative Ingredients** — Recipes with "or" ingredients are marked so you know your options, and search also finds a recipe through its alternatives. Logging a craft uses your alternatives when the listed ingredient runs out.
- **My Workshops** — Set the level of each of your workshop houses, and the Furniture tab can show only what they can craft.
- **Market Profit** — "Refresh prices" fetches Central Market prices (only when you click), shows each recipe's profit and sorts by it.
- **Crafting Planner** — Build a dependency tree for what you want to craft, down to raw materials if you like (the "Include processing" switch). It counts complete batches from each ingredient separately, calculates what you still need, and gives you a shopping list and step-by-step crafting order.
- **Craft Queue** — Line up batches with a time estimate and see what each one is short of.
- **Inventory Tracker** — Keep track of how many of each item you have. Supports CSV import/export for backup or spreadsheet use.
- **Crafting Log** — Log your crafts with crafted count, yield and estimated silver, and undo a log for a few seconds if you made a mistake. A live session tracker shows crafts per hour while you work.

### Central Market

Select **Settings → Game → Market Region**, then click **Refresh prices**. If your previous selection fell back to NA, choose your region again. Switching markets clears fetched prices in Grinding and Hunting while keeping manual prices, loot counts and elapsed time. Only priced items count toward totals. Saved sessions keep their original values.

</details>

<details>
<summary><strong>Fishing, grinding, bartering and hunting</strong></summary>

### Fishing

Search by fish or select a zone on the map. A fish's share within a catch group differs from its chance per cast. For example, a fish that makes up 10% of a group you catch on 20% of casts has a 2% chance per cast. A missing rate means the chance is unknown. Record your own catches under **Session**.

### Grinding

- **Grinding Tracker** — Pick one of more than 100 spots, start a countdown timer, and log loot as you go. Supports AP/DP tracking per session.
- **Loot Reader** — An optional reader for your own loot log that tallies drops for you (see [Is This Safe?](#is-this-safe)).
- **Market Prices** — Fetch current Central Market prices for loot items to estimate silver/hour.
- **Treasure Tracker** — Track progress across 4 treasure collections and their 29 pieces.

### Bartering

- **Barter Routes** — Search or click an island on the map, add a trade with the keyboard alone, and log the route when you are done.
- **Barter Inventory** — Track 123 barter items across 7 tiers with collapsible tier sections, crow coin balance, and total value calculations.
- **Ship Crafting** — Track progress toward all 4 Carrack variants (Advance, Balance, Volante, Valor) with per-material tracking, material totals and recipes, and a Blue +10 / Yellow +10 switch.
- **Parley Calculator** — Calculate barter costs based on mastery level and Value Pack, with a route planner for 17 NPC routes.
- **Sailor Tracker** — Manage your ship's crew with speed projections at level 10.

### Hunting

- **Hunting Tracker** — Session tracking with mastery, matchlock, and butchering knife fields, for 5 hunting spots.

</details>

<details>
<summary><strong>Weekly tasks, dashboard, timers and notes</strong></summary>

### Weekly Tasks

- **Altar of Blood** — Track your weekly progress across 24 stages with AP/DP requirements, boss stage highlighting, and first-clear reward tracking. Resets on Sunday 00:00 UTC.

### Dashboard

- **Activity Dashboard** — Totals first, then what earns the most, your latest sessions, a silver chart and your top items. Covers Grinding, Hunting, Crafting and Bartering; filter by activity and by Today, 7 days, 30 days or All time.
- **Compare** — Put two Grinding, Hunting or Bartering sessions side by side, in total or per hour.
- **Gathering sessions** — Record what you gathered, with or without the timer.

### Timers & Alerts

- **Boss Timer** — Get countdowns and sound alerts for NA, EU, SEA, SA and MENA. Set **Server Region** independently of **Market Region**.
- **Game Reset Timers** — Daily reset, weekly reset, node war, and conquest war countdowns (DST-aware).

### Scratchpad

- **Notes, checklists and reminders** in their own always-on-top window. `Ctrl+N` opens it inside the app and `Ctrl+Alt+N` brings it forward from any program. Try `/remind in 20m feed the horse` or `/remind mañana a las 9:00 revisar nodos`. A reminder can repeat every day or every week.

### Discord (optional)

- **Pictures** — Copy or save a picture of a recipe or session, or send it to a channel you connected.
- **Personal alerts** — Boss warnings, reminders and timer ends in a private channel. All off until you turn them on.

</details>

<details>
<summary><strong>Saving, overlay modes, themes and languages</strong></summary>

### Safe Saving

- Saves are written so a crash cannot leave a half-written file, the app tells you when a file cannot be saved or read, and Settings > Data can copy all your data into a dated backup folder before you clear anything.

### Overlay Modes

The app has 3 view modes:

| Mode | Size | What You See |
|------|------|-------------|
| **Full** | 560 x 680 | All tabs, full feature navigation, resizable window (smallest 480 x 500) |
| **Medium** | 460 x 150 | Compact dashboard with timer, boss countdown, reset timers |
| **Mini** | 400 x 56 | Thin floating bar with boss countdown and live session (grows a line when a spawn is close) |

All modes support always-on-top (toggleable) and adjustable transparency. The window remembers its position and size between launches.

### Theme

**Parchment** is the default. **Dark** and **Follow Windows** apply to the main window, compact widgets, detached notes and maps. You can switch themes without losing your draft or map position.

### Languages

The UI is available in **English** and **Spanish** (Settings → Display → "Idioma / Language"). On first launch the app picks one based on your system locale; after that it remembers your choice. Switching is instant — no reload, no flash. Date and number formatting also follow the chosen language.

> The item panel's game text follows the language too; an item with text in only one language leaves the other empty.

> Recipe names, item names, boss names, and grinding spot names remain in English (they're tied to the underlying game data). UI chrome — every label, button, tab, tooltip, toast, confirmation — is what gets translated.

</details>

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## Is This Safe?

BDO Life Companion runs in its own window. It works within these limits.

- Does **not** read the game's memory, attach to its process, or inspect its network traffic
- Does **not** inject DLLs or modify game files
- Does **not** send keystrokes, mouse clicks, or macros
- Does **not** connect to your game account
- Does **not** collect any personal data

**Optional loot reader** If you choose to use it, it reads a part of your screen, within these limits:

- **You draw the area.** You outline your own loot log with a rectangle; the app never looks for game elements by itself.
- **You start and stop it.** It reads only while you have it running, and `Ctrl+Shift+End` stops it at once from anywhere.
- **It reads text only.** It uses Windows' built-in screenshot and text recognition to count the drops you could read yourself. Nothing is sent to the game, and nothing beyond the loot text is worked out from the screen.
- **It never touches the game's process.** To skip reading while another app is in front, it checks only the title of the window in front.
- **It explains itself first.** A notice explains these limits the first time, and you must accept it before the reader can start.

Your logs, notes and settings are stored locally. **Refresh prices** requests item prices from the Central Market for your selected region. When the app starts, at most once a day, it asks GitHub for the latest version number. That request contains none of your app data, and you can turn it off under **Settings → Notifications → Check for updates**.

If you connect Discord, the app sends only the pictures you confirm and the alerts you turned on, straight to the channel you picked. It never sees your Discord password and can't read your messages. Anyone who can read that channel can see what is posted there.

---

<details>
<summary><strong>For developers · Tech stack and build instructions</strong></summary>

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Desktop Framework | [Tauri 2.0](https://tauri.app/) (Rust) |
| Frontend | [Svelte 5](https://svelte.dev/) with runes |
| Styling | [TailwindCSS](https://tailwindcss.com/) |
| Charts | [Chart.js 4](https://www.chartjs.org/) |
| Language | TypeScript (strict) |
| Persistence | Local JSON/CSV files via Rust |

The portable app runs locally. Routes and Fishing read the map files bundled in the ZIP.

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## Building from Source

If you want to build it yourself instead of using the portable release:

### Prerequisites

- [Node.js](https://nodejs.org/) 20+
- [Rust](https://rustup.rs/) 1.70+
- Visual Studio Build Tools (Windows, for C++ compilation)

### Steps

```bash
npm install
npm run tauri dev     # Development with hot reload
npm run tauri build   # Production build
```

> **Note**: The public repo contains source code only. Game data assets (recipe databases, item images, spot icons) are not included due to their origin from game resources. The portable release includes everything you need.

</details>

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## Links

- [Changelog](CHANGELOG.md) — Version history and patch notes
- [User Guide](USER-GUIDE.md) — Installation, first launch, and feature walkthrough
- [GitHub Issues](https://github.com/kurohige/BdoLifeCompanion-Pub/issues) — Bug reports and feature requests

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## Credits and thanks

Special thanks to the people who collected, checked and shared the data behind these tools.

- The [FishyStuff](https://fishystuff.fish/) team for the world map, barter NPC locations, fishing zones and catch data, and the anglers who contributed estimates.
- The [BDO Workshop](https://bdoworkshop.com/) team for map coverage and the positions of the 12 Margoria ships.
- **Rilma [NA]** for *Craftable Furniture of Black Desert*, the source for furniture recipes and workshop locations.
- **BDO Codex** for item descriptions, recipe details and icons, **Incendar** for material icons, and the **Lifeskill Chat Discord** community for sharing their knowledge.

Black Desert Online and its game assets belong to Pearl Abyss. The public source tree excludes the game assets and map datasets.

<p align="center"><img src="Screenshots/v2.10.0/compass.svg" alt="" width="100%"></p>

## License

MIT
