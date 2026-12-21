# BDO Life Companion

Plan a barter run, find fishing spots, check recipes against your inventory and track your earnings in a desktop overlay for **Black Desert Online**.

> **This is a companion tool, not a cheat.** You enter almost everything yourself. No automation, no memory reading, no injection, no input sent to the game. The one exception is an optional loot reader that reads a part of your screen you outline yourself (see [Is This Safe?](#is-this-safe)). Just a window sitting next to your game.

---

## Download

- [GitHub Releases](https://github.com/kurohige/BdoLifeCompanion-Pub/releases) — Portable `.zip`, no installer needed

Extract the whole ZIP and run the `.exe`. Keep the `map/` folder beside it for Routes and Fishing.

The Windows build is unsigned and may trigger a SmartScreen warning. Use the official release link above. The source repository excludes game assets and map data.

For a walkthrough of first launch and features, check the [User Guide](USER-GUIDE.md).

---

## What's new in v2.10.0

- **Plan a sailing route.** Switch between 2D and 3D, select **Plan route** and click islands in sailing order. Expand the map or move it to a second monitor while you record trades.
- **Find a fishing spot.** Search for a fish to highlight its zones, or pick a spot to compare rod and harpoon catches. Some sightings have no known rate, and most individual fish rates are player estimates.
- **Use your regional marketplace.** SA and MENA join NA, EU and SEA for Central Market prices in Crafting, Grinding and Hunting. Choose your market separately from your boss schedule. MENA boss times currently assume UTC+3.
- **Choose a theme.** Modern Gold brings a new look to the dashboard, inventory and widgets. Pick Parchment, Dark or Follow Windows in **Settings → General → Display**.

**Also new since v2.8** — [v2.9.0](CHANGELOG.md#v290--2026-12-18) added Furniture and Processing. Set your workshop levels to see what you can make, search recipes by substitute ingredients and expand a plan down to raw materials. In v2.10.0, Floor Carpet shows both possible results because the source doesn't identify which one you'll get.

## Screenshots

### Bartering Routes (v2.6.0)

A spatial map of all 90 official barter destinations rendered over the in-game sea map. Click any island to log a trade; the parley bar tracks spend; finishing a route auto-syncs the delivered tier counts into your inventory.

![Bartering Routes](Screenshots/Barteringroute.png)

### Crafting & Planner

| Recipe browser | Crafting planner |
|---|---|
| ![Recipe browser](Screenshots/recipe.png) | ![Crafting planner](Screenshots/CraftingPlanner.png) |

### Bartering Inventory & Grinding Tracker

| Barter inventory | Grinding tracker |
|---|---|
| ![Barter inventory](Screenshots/BarteringInventory.png) | ![Grinding tracker](Screenshots/tracker-grinding.png) |

### Dashboard & Settings

| Profit dashboard | Settings |
|---|---|
| ![Profit dashboard](Screenshots/ProfitDashboard.png) | ![Settings](Screenshots/Settings.png) |

---

## What It Does

### Crafting

- **Recipe Browser** — About 500 recipes across Cooking, Alchemy, and Draughts, plus about 770 Furniture recipes and about 1,200 Processing items (Heating, Chopping, Drying and the other methods). Search, filter, and see ingredient breakdowns with item images.
- **Item Panel** — Click an item to see the game's description, effect, how to obtain it, its type and weight, every recipe that makes it or uses it, and what can replace it. Over 5,000 items have game text, in English and Spanish.
- **Ingredient Navigation** — Click any ingredient to jump to its recipe. See a "Used In" section showing every recipe that uses the current item.
- **Alternative Ingredients** — Recipes with "or" ingredients are marked so you know your options, and search also finds a recipe through its alternatives. Logging a craft uses your alternatives when the listed ingredient runs out.
- **My Workshops** — Set the level of each of your workshop houses, and the Furniture tab can show only what they can craft.
- **Market Profit** — "Refresh prices" fetches Central Market prices (only when you click), shows each recipe's profit and sorts by it.
- **Crafting Planner** — Build a dependency tree for what you want to craft, down to raw materials if you like (the "Include processing" switch). It checks your inventory, calculates what you still need, and gives you a shopping list and step-by-step crafting order.
- **Craft Queue** — Line up batches with a time estimate and see what each one is short of.
- **Inventory Tracker** — Keep track of how many of each item you have. Supports CSV import/export for backup or spreadsheet use.
- **Crafting Log** — Log your crafts with crafted count, yield and estimated silver, and undo a log for a few seconds if you made a mistake. A live session tracker shows crafts per hour while you work.

### Central Market

Select **Settings → Game → Market Region**, then click **Refresh prices**. If your previous selection fell back to NA, choose your region again. Switching markets clears fetched prices in Grinding and Hunting while keeping manual prices, loot counts and elapsed time. Only priced items count toward totals. Saved sessions keep their original values.

### Fishing

Search by fish or select a zone on the map. A fish's share within a catch group differs from its chance per cast. For example, a fish that makes up 10% of a group you catch on 20% of casts has a 2% chance per cast. A missing rate means the chance is unknown.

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

### Weekly Tasks

- **Altar of Blood** — Track your weekly progress across 24 stages with AP/DP requirements, boss stage highlighting, and first-clear reward tracking. Resets on Sunday 00:00 UTC.

### Dashboard

- **Activity Dashboard** — Totals first, then what earns the most, your latest sessions, a silver chart and your top items. Covers Grinding, Hunting, Crafting and Bartering; filter by activity and by Today, 7 days, 30 days or All time.

### Timers & Alerts

- **Boss Timer** — Get countdowns and sound alerts for NA, EU, SEA, SA and MENA. Set **Server Region** independently of **Market Region**.
- **Game Reset Timers** — Daily reset, weekly reset, node war, and conquest war countdowns (DST-aware).

### Scratchpad

- **Notes, checklists and reminders** in their own always-on-top window. `Ctrl+N` opens it inside the app and `Ctrl+Alt+N` brings it forward from any program. Reminders understand a time, such as `/remind in 20m feed the horse`.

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

---

## Is This Safe?

**Yes.** This app:

- Does **not** read the game's memory, attach to its process, or inspect its network traffic
- Does **not** inject DLLs or modify game files
- Does **not** send keystrokes, mouse clicks, or macros
- Does **not** connect to your game account
- Does **not** collect any personal data

It's a standalone window that sits next to your game. You type in your own numbers.

**The one exception: the optional loot reader.** If you choose to use it, it reads a part of your screen, within these limits:

- **You draw the area.** You outline your own loot log with a rectangle; the app never looks for game elements by itself.
- **You start and stop it.** It reads only while you have it running, and `Ctrl+Shift+End` stops it at once from anywhere.
- **It reads text only.** It uses Windows' built-in screenshot and text recognition to count the drops you could read yourself. Nothing is sent to the game, and nothing beyond the loot text is worked out from the screen.
- **It never touches the game's process.** To skip reading while another app is in front, it checks only the title of the window in front.
- **It explains itself first.** A notice explains these limits the first time, and you must accept it before the reader can start.

The source code is public so you can verify this yourself. The Rust backend handles file I/O for saving your data locally — nothing leaves your machine except optional market price lookups to the BDO Central Market API (the same public API the game's marketplace uses).

---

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

---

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

---

## Links

- [Changelog](CHANGELOG.md) — Version history and patch notes
- [User Guide](USER-GUIDE.md) — Installation, first launch, and feature walkthrough
- [GitHub Issues](https://github.com/kurohige/BdoLifeCompanion-Pub/issues) — Bug reports and feature requests

---

## Credits and thanks

Special thanks to the people who collected, checked and shared the data behind these tools.

- The [FishyStuff](https://fishystuff.fish/) team for the world map, barter NPC locations, fishing zones and catch data, and the anglers who contributed estimates.
- The [BDO Workshop](https://bdoworkshop.com/) team for map coverage and the positions of the 12 Margoria ships.
- **Rilma [NA]** for *Craftable Furniture of Black Desert*, the source for furniture recipes and workshop locations.
- **BDO Codex** for item descriptions, recipe details and icons, **Incendar** for material icons, and the **Lifeskill Chat Discord** community for sharing their knowledge.

Black Desert Online and its game assets belong to Pearl Abyss. The public source tree excludes the game assets and map datasets.

---

## License

MIT
