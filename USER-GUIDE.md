# User Guide

---

## Installation

1. **Download** the latest portable release from [GitHub Releases](https://github.com/kurohige/BdoLifeCompanion-Pub/releases)
2. **Extract** the `.zip` to wherever you want (Desktop, a Games folder, wherever)
3. **Run** `lifeskill-companion-by-jhidal.exe`

That's it. No installer, no admin rights, no registry changes.

The Windows build is unsigned. Download it from the project's release page and check the archive against the published checksum when available.

**Upgrading?** Back up your existing `data/` folder and close the app. Extract the new ZIP to a fresh folder. Replace the sample `data/` folder with your saved copy and keep the new `map/` folder.

---

## Your Data Folder

All your data is saved in a `data/` folder right next to the executable:

```
BDO Life Companion/
├── lifeskill-companion-by-jhidal.exe
├── map/                         — World map and fishing zones supplied with the release
└── data/
    ├── settings.json             — Your preferences (mastery, region, layout, etc.)
    ├── inventory.csv             — Your item quantities
    ├── crafting_log.json         — Crafting session history
    ├── grinding_log.json         — Grinding session history
    ├── hunting_log.json          — Hunting session history
    ├── fishing_sessions.json     — Fishing sessions you recorded
    ├── gathering_sessions.json   — Gathering sessions you recorded
    ├── planner.json              — Your crafting plans
    ├── market_prices.json        — Central Market prices from "Refresh prices"
    ├── treasure_progress.json    — Treasure collection progress
    ├── barter_inventory.json     — Barter item quantities and crow coins
    ├── barter_log.json           — Barter session history
    ├── barter_route_current.json — The barter route in progress
    ├── barter_route_log.json     — Saved barter routes
    ├── barter_map_layout.json    — Island positions you moved on the barter map
    ├── ship_progress.json        — Carrack upgrade material tracking
    ├── sailor_roster.json        — Your sailors
    ├── weekly_tasks.json         — Weekly task progress (Altar of Blood, etc.)
    ├── notes.json                — Scratchpad notes, checklists and reminders
    ├── craft_queue.json          — Your queued crafting batches
    ├── loot_settings.json        — OCR loot tracker settings and saved region
    ├── loot_current.json         — The loot capture session in progress
    └── loot_log.json             — Saved loot capture history
```

### Good to know

- **Files are created as you use features.** If you've never bartered, there won't be a `barter_log.json` yet.
- **Backup** — Settings > Data > **Export a backup...** copies all your data into a new dated folder (`BDO-Companion-backup-<date>-<time>`) inside a folder you pick, and tells you where it went. You can also just copy the `data/` folder yourself. To restore, paste it back.
- **Fresh start** — Use Settings > Data > "Clear All Data". It asks you to make a backup first (or tick "I do not need a backup"), lists what it deletes, and has an "Also delete my notes (including the Scratchpad)" tick, off by default. Settings and your loot logs are kept. You can also delete the `data/` folder manually.
- **A damaged file** — If a file cannot be read, the app keeps it aside as `<name>.corrupt-<time>` in the `data/` folder, starts that part empty and shows a message naming the file. If a file cannot be saved, a message says so and the app tries again at your next change, when you quit and when you make a backup.
- **Moving the app** — Move the entire folder (exe, map and data) together. Your data travels with it.
- **Discord is the one exception.** If you connect it, Windows Credential Manager keeps the connection for your Windows account and this folder, outside `data/`. Disconnect in Settings before you move or delete the folder, then connect again in the new place.

---

## First Launch

When you open the app for the first time:

1. You'll see the **Full mode** with icon-based side navigation
2. **Parchment** is the default. Choose **Dark** or **Follow Windows** under **Settings → General → Display**.
3. Sample dashboard data is included so the charts aren't empty on day one
4. The app starts **always on top** — you can toggle this off in Settings > Display

### Setting Up

Head to **Settings** (gear icon in the side nav) and configure:

- **Server Region** — Choose NA, EU, SEA, SA or MENA for boss alerts. The MENA schedule uses UTC+3.
- **Market Region** — Choose NA, EU, SEA, SA or MENA independently for Central Market prices. If an earlier version saved NA, select your region again and refresh prices. Switching markets keeps manual prices and clears fetched tracker prices.
- **Mastery** — Your cooking and alchemy mastery values (0–3000)
- **Barter Level** — Your bartering rank
- **Value Pack** — Toggle if you have an active Value Pack
- **Transparency** — How see-through the overlay is (useful when gaming)
- **Always on Top** — Toggle whether the window stays above other windows

---

## Navigation

The side navigation has 9 icon buttons, ordered by activity:

<!-- screenshot: side-navigation.png -->

| Icon | Tab | What It Does |
|------|-----|-------------|
| 1 | **Crafting** | Recipe browser (Cooking, Alchemy, Draughts, Furniture, Processing), planner, craft queue, craft log |
| 2 | **Grinding** | Session tracker, treasure tracker, hunting, loot reader |
| 3 | **Bartering** | Routes, logs, trade goods, ships, parley, sailors |
| 4 | **Fishing** | Fishing zone map, catch rates and your fishing sessions |
| 5 | **Inventory** | Item quantity tracking with CSV import/export |
| 6 | **Weekly** | Weekly task tracking (Altar of Blood) |
| 7 | **Dashboard** | Totals, charts, session comparison and top items across all activities |
| 8 | **Settings** | Display, notifications, game settings, data management |
| 9 | **About** | App info, developer credit, support links |

---

Hover over a rail icon to see its name and shortcut. `Ctrl+1` to `Ctrl+9` open the tabs in this order, and `/` jumps to the search field on screens that have one (they work only while the app has the focus). The About tab lists every shortcut.

### Search the whole app

Press `Ctrl+K` or the magnifier in the title bar and type at least two letters. It finds recipes, items, fish, grinding and hunting spots, barter islands and your notes. Pick a result with the arrow keys and Enter, and the app opens it.

---

## Features

### Crafting Tab

The crafting tab has icon sub-tabs: Cooking, Alchemy, Draughts, Furniture, Processing and Planner (Furniture and Processing appear when their recipe data is present).

**Cooking / Alchemy / Draughts** — Browse and search recipes. Click a recipe to see:
- Full ingredient list with images and quantities
- "Used In" section showing every recipe that uses this item
- Ingredients marked with `[alt]` have alternative substitutes (hover to see them). Searching an ingredient also finds recipes that accept it as an alternative, and the recipe says which one ("uses Deer Blood"). Searching for one kind of meat, fish, seafood, flour or dough also finds the recipes that accept any of them
- Double-click any ingredient to jump to its recipe
- **Refresh prices** fetches the Central Market price of every product in the category, for your Market Region. It runs only when you click and shows "Prices from <time>". Lists then show each product's **Profit** (its market price) and can be sorted by it; items with no price show "—".
- Alchemy and Processing have a **Crystals** pill that keeps only crystal items.
- **Craft log (n)** under the screen title opens your logged crafts, with totals, a recipe search and a category filter.

**Log a craft** — Press **Log a craft** on a recipe, enter Crafted and Yielded and press **Log & consume**. The log takes the ingredients from your Inventory (the listed one first, then the alternatives you hold) and adds the product. If you hold less than needed, a note says so first and nothing goes below zero. The message that follows has an **Undo** button for 8 seconds: it removes the log entry, takes the product back and returns the ingredients (it changes nothing if the product is already used).

**Item panel** — Click an item's name or picture to open its panel: the game's description and effect, how to obtain it (including every way to process it), its type, weight (LT) and whether it is tradeable, the recipes it is used in, and what it can be replaced by. The text follows your language, and an item with text in only one language leaves the other empty.

**Furniture** — A picture grid of every furniture recipe, with filters for region, Workshop type, "up to level" and Manor only. A recipe says where it is crafted.
- **My workshops** opens a list of every workshop house by region. Pick the level of each house you have set up; each pick saves at once.
- The **In my workshops** filter then shows only what your houses can craft, and the recipe card shows "Yours · level N" or "needs level N".

Open a furniture item’s details to check the **Yours** label and required level for each workshop. For recipes with interchangeable ingredients, the item panel lists options and known amounts. Each substitute appears once with its ratios and the number of recipes that use each ratio.

**Processing** — One row per item you can make by Heating, Chopping, Drying, Filtering, Grinding, Shaking, Simple Alchemy or Simple Cooking.
- Filter by **Method**, sort by **Most used** or **A–Z**, and turn on **Show gear melting** to include the ways that melt down weapons and armor (off by default).
- The card shows the ingredients, the **Result** with its yield range (×1–4), byproducts (shown, never counted) and **Other ways** to make the item. Picking another way shows it in the card; plans still use the default one.
- Logging a craft asks for **Crafted** and **Yielded**.

**Planner** — Build a crafting plan:
1. Search for a recipe and add it to your plan
2. The planner builds a dependency tree, checking your inventory
3. Switch between **Tree View** (visual breakdown), **Shopping List** (what to buy), and **Steps** (crafting order)
4. **Include processing** (on by default) breaks processed materials such as Melted Iron Shard or Purified Water down into their own raw materials. Turn it off to list them as plain materials. The Planner never picks a recipe that melts gear.
5. Enter the amount you hold of the named item in **Have**. Planner saves that amount in Inventory. Leave substitutes out of this box. Planner shows them separately.

**Example — Beer.** Each batch needs 5 Starch. If you have 5 Wheat and 5 Barley, Planner counts two batches. If you have 2 Wheat and 3 Barley, neither stack covers a batch. Crafting uses the same rule. Options without a verified recipe amount are suggestions only. Logging a craft still deducts ingredients as before.

<!-- screenshot: crafting-planner.png -->

#### Craft queue

The Crafting screen has a **Queued** card for lining up batches before you craft. It is hidden on the Furniture and Processing sub-tabs.

1. Select a recipe and press **+ Add**. It is queued as a batch of 100; adding the same recipe again grows its batch.
2. Each batch row has an editable quantity. Setting it to 0 removes the batch, and **✕** (Remove batch) removes it too.
3. A batch shows **Short N** when your inventory cannot cover it. Otherwise it shows its duration.
4. **s / craft** sets the seconds per craft (default 10, between 1 and 600). The card shows the number of batches and crafts, the total time, and the time the queue will finish.
5. **Run queue** starts a crafting session for the first batch's category, if no session is already running.

The queue and the seconds-per-craft value are saved in `craft_queue.json`.

### Inventory Tab

Track how many of each item you have. Search for items by name, click a row to edit its quantity.

- **+ Add** adds to the stock you hold (the item's own row sets an exact amount). The box suggests ingredients first, then items recipes only accept as an alternative, then finished products.
- **Export** saves your inventory as CSV. The **...** menu has **Import (merge)** (adds to existing quantities), **Replace from file...** and **Clear**.
- Crafted, gathered and dropped items show their picture.

### Grinding Tab

Four sub-tabs:

**Tracker** — Pick a grinding spot, set a countdown timer, and log loot:
- Search spots by name from more than 100 zones
- Set timer presets (1m, 3m, 5m, 10m, 15m, 30m)
- Track individual loot items with quantities
- **Prices** button fetches current Central Market values
- Hit **Log Session** when done to save everything

**Treasures** — Track your progress across 4 treasure collections (29 pieces) with checkboxes and hours spent.

**Hunting** — Same as the grinding tracker, but with fields for hunting mastery, matchlock, and butchering knife.

**Loot** — An optional loot reader. Draw a rectangle over your own loot log and the app reads that region a few times a second, tallying drops as they scroll past and matching them against its item catalog. Lines it cannot match stay as raw text you can rename, link or delete. You start and stop it yourself, `Ctrl+Shift+End` is a global panic stop, and it never sends input to the game. A first-run notice explains the bounds before scanning can begin.

<!-- screenshot: grinding-tracker.png -->

### Bartering Tab

Six sub-tabs:

**Routes** — Plan and run a barter route on the island map:
- Switch between **2D** and **3D**. Expand the map or open it in a separate window.
- Turn on **Plan route** and select islands in order to number the stops for this run. Leave planning mode to enter trades.
- Type an island in the search box above the map and press Enter to center it and open its trade box (the empty box lists the regions). Clicking an island works too
- Add a trade with the keyboard alone: item, Enter, amount, Enter. The amount starts at the last one you used for that tier. The trade ledger lists every stop and its − and + change an amount
- A route timer with pause and reset, and a Parley counter with a **+ Refill** button
- **Log route** saves the run when you are done

**Logs** — Your saved routes, filtered by All, Today, Week or Month, with earned silver, duration and silver per hour. Routes under five minutes leave out silver per hour. Open a log to see its stops.

**Inventory** — View and edit quantities for all 123 barter items across 7 tiers, with crow coin balance and total value. The tab is labelled "Trade goods" in the app.

**Ships** — Track material progress toward all 4 Carrack variants with per-stage completion. **Total Materials Needed** adds up what is still missing, with a recipe for each craftable material and a raw shopping list. The **Blue +10 / Yellow +10** switch above the **Carrack Comparison** changes the totals of every Carrack.

**Parley** — Calculate parley costs based on mastery and Value Pack, with a route planner for 17 NPC routes.

**Sailors** — Manage your ship's crew with speed projections at level 10.

<!-- screenshot: barter-tracker.png -->

### Fishing Tab

1. Extract the entire portable ZIP. Keep the `map/` folder beside the executable, including its `fishing/` subfolder.
2. Search for a fish to highlight its zones in 2D or 3D. You can also select a zone directly to see what lives there.
3. Check the fishing method before comparing rates. A share within a rod catch group covers only that group. A harpoon share covers only harpoon catches.

FishyStuff's data is incomplete. A sighting without a rate means someone recorded the fish there but the odds are unknown.

**Find a fish from its item panel.** Under **Fished at**, a fish lists its best zones with the chance per cast. Click a zone to open it on the map, or show them all.

**Record a session.** Open **Session**, start fishing and add your catches as you go. Choose **Stop and review**, then **Save session**. **History** keeps the saved ones.

### Weekly Tasks Tab

Track weekly reset content:

**Altar of Blood** — 24-stage progress tracker:
- Stage progress bar with boss stage highlighting (stages 3/6/9/12/15/18/21/24)
- AP/DP requirements table for each stage
- First-clear reward checkboxes (persist across weeks)
- Weekly progress auto-resets on Sunday 00:00 UTC

<!-- screenshot: weekly-tasks.png -->

### Dashboard Tab

Your activity analytics with time and activity filters:

- **Summary** — Sessions, time spent and silver earned, then what earns the most (a table by spot, recipe or barter tier), your latest sessions, one silver chart and your top items. Today is compared with yesterday up to the same time, and days are your local days.
- **Time filters** — Today, 7 days, 30 days, All time
- **Activity filters** — All activities, Grinding, Hunting, Crafting, Bartering. Click an activity to see its spots, recipes or barter tiers.
- **Compare** — In **Latest sessions**, press **Compare** and pick two Grinding, Hunting or Bartering sessions. The older one is on the left, so a plus means you did better. **Per hour** evens out sessions of different length and needs at least five minutes in both.
- **Gathering sessions** — Start the timer or enter an untimed result, add what you gathered, then review and save.
- **Crafting silver** — A logged craft saves the market price shown on its card times the amount made (ingredient costs are not taken off). A recipe with no price counts no silver, and the Dashboard says how many crafts have none.
- **Export** — Download your logs as CSV or JSON

<!-- screenshot: dashboard.png -->

### Settings Tab

- **Display** — Language, transparency slider, font size, bold text, always-on-top toggle
- **Layout** — Boss strip position, crafting layout and density, UI scale (90–125%)
- **Notes** — Manage Scratchpad note categories
- **Notifications** — Sound alerts for boss spawns and timer completion, optional Discord alerts and picture channels, and the check for new versions
- **Game** — Server and market region, cooking/alchemy mastery, barter level, Value Pack
- **Data** — Storage location, statistics, **Export a backup...** and the Clear All Data button

### About Tab

- App version and developer credit
- **Buy Me a Coffee** support link
- Source code and bug report links
- Safety statement

---

## Discord (optional)

The app works the same without Discord. Nothing is connected or sent until you do it.

### Share a picture

1. Choose **Share** on a recipe, or on a saved craft or session. Grinding, Hunting and Bartering sessions have it in the Dashboard under **Latest sessions** or in **Bartering → Logs**. Fishing and Gathering have it in their **History**.
2. Check the picture. You can choose which items it shows. Location and silver start off.
3. Press **Copy picture** and paste it with `Ctrl+V` in any Discord channel or direct message. Or use **Save PNG…**. Neither needs a login.

### Send pictures to your own channel

1. Open **Settings → General → Notifications → Picture sharing → Manage channels** and press **Add channel**.
2. Type a name for it and press **Connect with Discord**. Your browser opens Discord. Pick a server and a channel, then authorize.
3. In a picture, press **Choose Discord channel…**, pick the channel and confirm.

Discord lists only servers where you can manage webhooks. If you already have a webhook, use **Paste a link instead**, and treat that link like a password.

### Personal alerts

1. Pick a channel only you can read. Everyone who can read the channel sees your alerts.
2. Open **Settings → General → Notifications → Discord** and press **Connect with Discord**.
3. Press **Send test** if you want to check the channel first. It shows the message before sending it.
4. Turn on the alerts you want: boss warnings, Scratchpad reminders, or the end of a Grinding or Hunting timer.

Keep the app open and online. It can be minimized. Reminder titles are left out unless you allow them. **Clear All Data** keeps your Discord connections.

### Remove the connection

Disconnect alerts and remove picture channels in Settings. Discord keeps the webhook and everything already posted, so delete the webhook in Discord too if you want it gone.

---

## View Modes

### Full Mode (560 x 680)
The main interface with all tabs and features. The window is resizable, down to 480 x 500. The chevron in the title bar steps Full, Mini, Medium; long-press or right-click steps back.

### Medium Mode (460 x 150)
A compact dashboard strip showing:
- Active timer countdown with SVG ring
- Next boss spawn with image and countdown
- Game reset timers (daily, weekly, node war)

### Mini Mode (400 x 56)
A thin floating bar showing:
- Next boss spawn with image and countdown
- Active grinding session (if running)
- A "Rare" mark when the next boss is rare

All modes support always-on-top (toggleable in Settings) and transparency adjustment.

<!-- screenshot: view-modes.png -->

---

## Tips

- **Boss alerts** play a sound when a boss is about to spawn — toggle in Settings > Notifications
- Your **window position and size** are saved automatically
- Your **sub-tab and filter choices** are remembered when you switch tabs and come back
- Use **Clear All Data** in Settings to remove sample data and start fresh with your own
- The **About tab** has the support links, the source-code link, and the safety statement
- Press `Ctrl+N` for the **Scratchpad** — notes, checklists and reminders over any screen. `Ctrl+Alt+N` brings it forward from any program, the game included, and works even while you are playing. Try `/remind in 20m feed the horse` or `/remind tomorrow 9am daily login`. In Spanish, try `/remind en 20 minutos alimentar al caballo` or `/remind mañana a las 9:00 revisar nodos`.
- **Repeat a reminder** every day or every week in the note editor, or with `/remind every day at 18:30` and `/remind every thursday at 10:00`
- Amount boxes show thousands separators (1,000,000 in English, 1.000.000 in Spanish) and plain digits while you type. A decimal part is cut off, not rounded: 2.5 becomes 2
- If a hotkey is taken by another program, the app opens anyway and tells you which one is unavailable
- When a **new version** is out, a notice appears under the title bar. **See what's new** opens its release page, where you download it yourself, and ✕ hides the notice until the next version. The app asks GitHub when it starts, at most once a day. Turn this off under Settings > Notifications > **Check for updates**, or press **Check now** in the About tab at any time

---

## Troubleshooting

**App won't start**
- Make sure you extracted the full zip (don't run it from inside the archive)
- Try running as administrator once

**Boss times seem wrong**
- Check **Settings → Game → Server Region**. Market Region only affects prices.
- Boss schedules account for DST automatically

**Data seems lost**
- Check that the `data/` folder is next to the `.exe`
- Look for a `.corrupt-` copy of the file in `data/`: the app keeps a damaged file aside rather than deleting it
- If you moved just the exe without the data folder, it'll start fresh

**Market prices won't load**
- The app connects to the BDO Central Market API — make sure you have internet
- If the API is down, try again later

**Discord won't connect**
- Pick a server where you may manage webhooks. Others are not listed
- Close other copies of the app, since only one can connect at a time
- Or create a webhook in Discord and use **Paste a link instead**

**Window won't go behind other apps**
- Toggle off "Always on Top" in Settings > Display

---

## Links

- [Readme](README.md) — Project overview
- [Changelog](CHANGELOG.md) — Version history and patch notes
- [GitHub Issues](https://github.com/kurohige/BdoLifeCompanion-Pub/issues) — Bug reports and feature requests
- [Buy Me a Coffee](https://buymeacoffee.com/jhidalgo_dev) — Support development
