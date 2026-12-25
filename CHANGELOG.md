# Changelog

---

## Unreleased

## v2.12.0 — 2026-12-25

### Discord, if you want it

Everything here is optional and off until you set it up. The app works the same without a Discord account.

- **Make a picture of a recipe or a session.** Choose **Share** on a recipe, a logged craft or a finished session and pick what it shows. Location and silver start off. Use **Copy picture** and paste it with Ctrl+V in any Discord channel or direct message, or save it as a PNG. Neither needs a login.
- **Send pictures to your own channel.** Press **Connect with Discord** in Settings, then pick a server and a channel in your browser. Discord lists only servers where you can manage webhooks. Nothing is sent until you review a picture and confirm it.
- **Get alerts on your phone or PC.** Boss warnings, Scratchpad reminders and the end of your Grinding or Hunting timer can go to a private channel. Turn on only the ones you want. The app has to be open.

### New

- **Search the whole app** with `Ctrl+K` or the magnifier in the title bar. It finds recipes, items, fish, grinding and hunting spots, barter islands and your notes.
- **Compare two sessions.** In Dashboard, press **Compare** in **Latest sessions** and pick two Grinding, Hunting or Bartering sessions. See time, silver and every item side by side, in total or per hour.
- **Reminders that repeat** every day or every week. Set it in the note editor, or type `/remind every day at 18:30` or `/remind every thursday at 10:00`. Spanish works too.
- **Fishing and Gathering sessions.** Record your catches or gathered items by hand and look back at them later.
- **See where a fish bites.** A fish's item panel lists its best zones with the chance per cast. Click a zone to open it on the map.

### Improved

- Crafting has a smaller header, so recipes start higher up. The recipe timer is now **Time** on the recipe card.
- The Planner's recipe search works like the ones in Fishing and Routes.

### Fixed

- **Searching for one kind of meat, fish, seafood, flour or dough finds every recipe that accepts it.** Type "beef" and you also get the recipes that take any meat. This works in Crafting and the Planner, and Inventory now suggests these items too.

### Before you go back to an older version

v2.11.1 and older don't know repeating reminders and some of the new session details, and drop them when they save. Keep a backup of your `data/` folder if you want to switch back.

## v2.11.1 — 2026-12-25

### New

- **The app tells you when a new version is out.** A small notice under the title bar links to the release page. Close it with ✕ and it stays hidden until the next version. The app never downloads or installs anything by itself.
- **You decide if it checks.** The app asks GitHub for the latest version when it starts, at most once a day, and sends none of your app data. Turn it off under **Settings → Notifications → Check for updates**, or use **Check now** in **About** whenever you like.

### Fixed

- **Click-through mode uses far less processor time.** Its pulsing border used about 25% of a processor core on a 144 Hz monitor. The border now stays still. The rings on your last visited Bartering island and on a running loot scan are still too.
- **The window opens at the right size on first start.** On a scaled monitor, or on a second monitor beside one, it opened about 20% too small in each direction. It also stays above the taskbar on small screens. If you already use the app, your saved window size stays as it is.
- **Silver per hour leaves out very short sessions.** A session of a few seconds could show thousands of billions per hour. The Dashboard and Bartering Logs now need at least five minutes. A running route shows the figure after one minute. The silver and time of short sessions still count.
- **The map of a saved Bartering route fits the window.** Its right side was cut off at the default size, and whole stops were missing in the narrowest window.

---

## v2.11.0 — 2026-12-24

### Crafting and workshops

- Open a furniture item to see which workshops you own and whether each one meets the level requirement.
- Compare all ratios and recipe counts for a substitute in one row. Item details also show ingredient options and quantities where known.
- Crafting and Planner count complete batches for each ingredient separately. For Beer, 5 Wheat and 5 Barley cover two batches. 2 Wheat and 3 Barley cannot cover one. Planner shows which alternatives it counted. Logging a craft still deducts ingredients as before.
- Six groups without verified quantities appear as suggestions only. They do not affect your shopping list.
- Corrected materials and amounts for 53 furniture recipes. All 772 furniture recipes now have item IDs. Bandless Coral Carpet needs 200 Flax Fabric and 30 Flax Thread.

### Reminders and item information

- Set a Scratchpad reminder in Spanish with `/remind en 20 minutos alimentar al caballo` or `/remind mañana a las 9:00 revisar nodos`.
- Added Spanish text for 464 more items and made missing translations easier to spot. The Crystal Extraction Tool now shows its ingredients in the recipes without repeating them in the Spanish description.
- Updated loot choices for 15 grinding zones, including Condensed Twilight Echo boxes in five Inner Edania zones. Previous drops remain in saved logs.

### Other fixes

- The Medium widget now counts down to MENA Node War at 21:00 local time, Sunday through Friday.
- Settings counts each available favourite recipe once and keeps saved references to retired recipes.
- Fishing identifies [Guild] Afuaru's Damaged Map Piece when only the item ID is available.
- Planner counts stock once across goals. Scratchpad keyboard actions follow the visible search results.

### What's next

This is the last release before I start work on optional Discord integration. I’ll begin with personal notifications and keep the early builds local while I test them. Later, I’d like to add a community bot. I’m also planning session comparisons, recurring reminders and a way to search across the app.

**v2.11.0 has no Discord integration.** You can keep using it without a Discord account. [Tell me which alerts or other features would help you most](https://github.com/kurohige/BdoLifeCompanion-Pub/issues).

---

## v2.10.0 — 2026-12-21

### Maps and Fishing

- Plot a barter run on the 2D or 3D world map. **Plan route** numbers the islands you select for this run. Expand Routes or Fishing in place, or move the map into its own window.
- Search for a fish to highlight its zones, or select a zone to see catches by method. The portable ZIP includes the fishing data.
- Fixed an error when leaving a 2D map during a zoom.

### Regional markets and boss alerts

- SA and MENA prices are available in Crafting, Grinding and Hunting. If the app previously saved NA, select your market once under **Settings → Game → Market Region** and refresh prices.
- Changing markets clears fetched tracker prices. Manual prices, loot counts, elapsed time and completed logs stay intact. Unpriced drops are excluded from totals.
- MENA joins the boss schedules. SA Rawr-Rawr (Laurau) now appears daily at 19:30 São Paulo time (22:30 UTC).

### Crafting and appearance

- The Floor Carpet recipe now lists both possible results.
- Choose Parchment, Dark or Follow Windows. Modern Gold updates the main window, widgets, notes and maps. Grinding and Hunting show elapsed time alongside the countdown.

### Known Issues

- **Fishing:** Some zones have no catch data, and most individual fish rates are player estimates. A missing rate means the odds are unknown.
- **MENA boss alerts:** The schedule currently assumes UTC+3. Alert times may be off until we confirm the offset.
- **Furniture:** Floor Carpet shows two possible results because the available recipe data doesn't identify which one you'll get.

### What's Next

We're exploring these improvements as data and testing allow.

- Expand fishing coverage and add hotspots and bite times where reliable sources are available.
- Check recipe quantities, ingredient substitutions and item descriptions against game data.
- Refine map navigation and test detached maps across monitors with different display scales.
- Verify regional Central Market prices and boss alerts, especially MENA spawn times.
- Improve dark mode contrast and keep compact widgets readable at different interface scales.

Thanks to [FishyStuff](https://fishystuff.fish/) for map tiles, barter locations, fishing zones and catch data, and [BDO Workshop](https://bdoworkshop.com/) for map coverage and Margoria ship positions. See the [full credits](README.md#credits-and-thanks).

---

## v2.9.0 — 2026-12-18

A crafting release. Processing and furniture join the recipe browser, every item has a panel with
the game's own text, recipes show their market profit, and the Planner now goes all the way down to
raw materials. Underneath, a long pass made saving safer: the app tells you when a file cannot be
saved or read, and Clear All Data can make a backup first.

### New Features

- **Processing tab.** A new sub-tab in Crafting, after Furniture, with about 1,200 items you can
  make by Heating, Chopping, Drying, Filtering, Grinding, Shaking, Simple Alchemy or Simple
  Cooking. Filter by Method, sort by Most used or A–Z, and switch on "Show gear melting" to see
  the ways that melt down weapons and armor (off by default). The card shows the ingredients, the
  yield range (such as ×1–4), any byproducts and the other ways to make the item. Logging a craft
  asks for Crafted and Yielded.
- **Furniture tab and My workshops.** Browse every furniture recipe in a picture grid with
  filters for region, workshop type, level and Manor. A recipe says where it is crafted. Under
  **My workshops** you set the level of each of your houses, and the **In my workshops** filter
  then shows only what they can craft; the recipe card says "Yours · level N" or "needs level N".
- **The Planner goes down to raw materials.** Processed materials such as Melted Iron Shard,
  Purified Water, plywood and flour have their own recipe in the tree. An **Include processing**
  switch turns this off if you prefer the old behavior. The Planner never picks a recipe that
  melts gear on its own, and it shows icons for gathering-only materials.
- **Game text for the item panel.** Over 5,000 items now show the game's description, effect,
  how to obtain, type, weight and tradeable flag, in English and Spanish. The panel also lists
  every processing recipe that makes the item, what the item can replace or be replaced by, and
  the members of groups such as Meat, Fish, Seafood and Plants.
- **Ingredient swaps.** 78 more "or" ingredients across cooking and alchemy recipes, with the
  amounts the game lists (Mineral Water ×6 or Purified Water ×3, Deep Frying Oil or Olive Oil,
  and the upgraded dishes). Logging a craft uses the listed ingredient first, then the
  alternatives you hold.
- **Search by alternative ingredients.** Crafting search also finds recipes that accept an
  ingredient as an alternative and says which one. The Planner goal search finds recipes by tag,
  effect, ingredient or alternative, and the Inventory add box suggests alternatives and finished
  products too.
- **Recipe profit.** **Refresh prices** in Crafting fetches the Central Market price of every
  product in the category, per market region, only when you click. Recipe lists show each
  product's profit and can be sorted by it. A logged craft saves its estimated silver, and the
  Dashboard counts it.
- **Undo after logging a craft.** The message after a log has an Undo button for 8 seconds. It
  removes the entry, takes the product back and returns the ingredients, or tells you it cannot
  if the product is already used.
- **Backup before Clear All Data.** Settings > Data offers **Export a backup...** first: it
  copies all your data into a new dated folder inside a folder you pick. Clear stays off until a
  backup exists or you tick "I do not need a backup". The confirmation is now a panel with an
  "Also delete my notes" tick, off by default.
- **Crystals filter.** A "Crystals" pill in Alchemy and Processing, plus the 42 Magic Crystal of
  Infinity recipes.
- **A new Dashboard.** Totals first, then what earns the most, the latest sessions, one silver
  chart and the top items. Bartering now counts like the other activities, days are your local
  days, and Today compares with yesterday up to the same time.
- **Island search and faster barter entry.** Bartering > Routes has a search box above the map:
  type an island and press Enter to center it and open its trade box. Add a trade with the
  keyboard alone (item, Enter, amount, Enter), and the amount starts at the last one you used for
  that tier.
- **Yellow +10 ships.** A "Blue +10" / "Yellow +10" switch in Bartering > Ships changes the totals
  of every Carrack. The table is now called Carrack Comparison.
- **Shortcuts and names.** Rail icons show their name and shortcut when you point at them.
  `Ctrl+1` to `Ctrl+8` open the rail's screens and `/` jumps to the search field. They work only
  while the app has the focus; About lists them all.
- **A "Rare" mark** on rare bosses in the top bar and both widgets.
- **A new hunting monster**, the Sensitive Coral Stoneback Crab, and Rawr-Rawr, the daily world
  boss, in all four regions.

### Scratchpad

- **`Ctrl+Alt+N` brings the scratchpad forward from any program**, the game included, with the
  cursor in the box. It only shows this app's own pad. `Ctrl+N` also works in the mini and medium
  widgets now.
- **Reminders understand a time**: `/remind in 20m feed the horse`, `/remind Guild war at 20:00`,
  `/remind tomorrow 9am daily login`.
- **Notes are grouped** under Pinned, Today and Earlier, the text is larger and easier to read,
  and the box where you type grows with the text.
- **The detached pad sits lightly over the game**: slightly see-through, and it fades when the
  mouse has been away for 8 seconds.
- **It always opens inside the window**, never behind the taskbar or off a screen edge, and text
  you typed but did not enter is kept when you close or dock it.

### Changed

- **Names follow the game.** About 30 items that had two names now use the game's name
  everywhere (Silver Apricot, Lizard Meat, Great Ocean Oil, Coral Sofa and others). Your stock,
  favorites, plans and queue move over on the next start, and searching an old name still finds
  the item.
- **Game patches of September to December** are in: recipes the game removed are gone, Altar of
  Blood has stages 22 to 24, and a few recipe details were updated.
- **Thousands separators in amount boxes** (1,000,000 in English, 1.000.000 in Spanish), and
  typing in an amount box is more forgiving: deleting the 1 of 100 and typing 5 gives 500, and
  2.5 gives 2, not 25.
- **Easier to read.** One type scale for the whole window, darker greys, readable placeholders
  and disabled buttons, larger widget text, and a layout that fits the smallest window at large
  Windows text sizes.
- **Smaller windows.** Every screen works at the minimum size with a large font, the Inventory
  buttons move into a "..." menu (Import (merge), Replace from file), and long names wrap instead
  of being cut.
- **The same controls everywhere.** Filters and time ranges are chips, and the app no longer opens
  Windows pop-ups to confirm: removing one thing asks on its own button, and clearing a whole list
  asks in a panel that says what is lost.
- **Bartering "Inventory" is now "Trade goods"**, and Grinding "OCR" is now "Loot".
- **Daylight saving.** NA and EU boss times follow the clock change instead of staying on summer
  time.

### Fixed

- **Closing the app no longer loses your last change.** The close button, `Alt+F4` and a Windows
  shutdown, restart or sign-out save what was still waiting, including a quantity you were typing.
- **Saves cannot leave a half-written file.** Every save writes a temporary file and swaps it in.
- **The app tells you when a file cannot be saved or read.** A damaged Planner, craft queue,
  Inventory or settings file is set aside and named in a message instead of silently starting
  empty or being overwritten. A disk that does not answer no longer freezes the app, and the
  loading screen says which files it is waiting for.
- **Notes**: changes made in two windows at once are both kept, and quitting with a note that
  cannot be saved warns you once.
- **Clear All Data** now deletes what it can and names what it could not, waits for pending
  saves, and no longer brings deleted data back.
- **The Planner's Have boxes keep the whole number you type**, and a crafted item no longer ends
  up as two Inventory rows that add together on the next start.
- **Stock counts correctly.** Thirteen items whose stock was saved under a name their recipes did
  not read, and loot merged into Inventory, now count in Crafting and the Planner.
- **Inventory shows a picture** for crafted, gathered and dropped items, and about 40 missing
  item icons were added.
- **Item weights** are right again (a Fried Vegetables no longer weighs 25.61 LT).
- **Boss timers.** NA and EU spawns were one hour early in winter; fixed. Turning boss sound on
  during an alert window no longer plays the alert at once.
- **Weekly tasks reset on Sunday 00:00 UTC**, as the countdown says, also while the app is open.
- **Grinding and Hunting**: Stop now ends the run, a fresh app no longer logs a phantom 5-minute
  session, and Log Session records only the time that actually ran.
- **Launching the app twice** brings the running window forward, and a hotkey taken by another
  program no longer stops the app from opening.
- **The main window keeps its size**, also after a trip through mini or medium mode and on a
  second monitor.
- **When a screen fails, the rest of the app keeps working**, with a "Try again" card.

### Removed

- **Black Shadow** from the boss schedules, which no longer list it.
- **Hard-boiled Gargoyle Leg and Stir-fried Gazelle Hind Leg**, two cooking recipes with no game
  entry. Anything of yours that names them is kept.

---

## v2.8.0 — 2026-09-15

The biggest release so far. The whole interface moves to a new light theme, the grinding
tracker can read your loot log for you, and the ship upgrade tracker finally does the
arithmetic instead of leaving it to you.

### New Features

- **Loot OCR Tracker.** A new **OCR** sub-tab under Grinding. You draw a rectangle over your
  own loot log, and the app reads that region a few times a second and tallies drops as they
  scroll past — matching each line against a catalog of around 440 items built from the
  grinding, recipe, hunting, barter and treasure data. Lines it cannot match stay as raw text
  so you can rename them, link them to a catalog item, or delete them. The hard part was not
  reading the text but avoiding double counts: BDO redraws the same loot line as it fades and
  scrolls, so a single misread quantity would otherwise become a permanent error. Each new
  line now waits briefly, collects a reading per sighting, and commits the majority vote.
  Sessions survive a restart (paused), and finishing one snapshots it into a browsable history.
  It is strictly a reader — you start it, you draw the region, and it never sends input to
  the game or touches the game process.
- **Ship material totals and recipes.** Bartering ▸ Ships used to show requirements one stage
  at a time, so the numbers that actually decide whether a grind is worth starting — 500
  Sturdy Coral Support across the four Falasi stages — appeared nowhere. There is now a
  **Total Materials Needed** panel that sums every material across the stages sharing it,
  subtracts what you have entered, and skips stages you have marked done, with a **Full path**
  toggle for planning before you begin. Each craftable material expands into its recipe scaled
  to what is still missing, with the craft count, the Mass Process batch count, and the
  Lyngbakr horn exchange as an alternative. The raw ingredients are trackable too, and a
  **Raw Shopping List** at the bottom flattens every recipe into what you actually gather.
- **A craft queue.** Queue batches with editable quantities and get a per-batch ETA from a
  tunable seconds-per-craft figure, what each batch is short against your inventory, and a
  total finish time.
- **A live crafting session.** Start, pause and stop a session that tracks your crafted count
  and crafts per hour. Logging a craft feeds both the crafting log and the running session.
- **The Scratchpad — notes in their own window.** Notes moved out of a side tab into a
  free-floating pad that opens as its own always-on-top window, draggable by its header and
  remembering where you put it. Closing its window re-docks it into the main window, and
  whichever you chose is remembered. `Ctrl+N` focuses it.
- **A real note editor.** Creating a note opens a second window with a title, a body that
  grows as you type, an optional checklist and an optional reminder time. Saving is automatic.
- **A note can now hold prose, a checklist and a reminder at the same time.** Previously each
  note was exactly one of the three, which meant checkboxes silently did nothing on a text
  note and a reminder added to one never fired. Both now work.
- **Search across your whole note library** with `Ctrl+F` — titles, body text, checklist
  items, tags and category names, with matches highlighted.
- **Layout preferences.** A new Settings ▸ Layout section: put the boss and session strip at
  the top, dock it to the bottom, or hide it; choose whether the crafting screen leads with
  search or with the recipe detail; pick comfortable or compact density; toggle the last-kill
  line and the "Used in" panel; and scale the whole window between 90% and 125%.
- **Silver per hour** on the Grinding and Hunting trackers, projected from your loot value and
  elapsed time, next to Total Silver.
- **Two more server regions.** SEA and SA join NA and EU for boss schedules and war times,
  with a separate **Market Region** setting driving Central Market price lookups.
- **Event bosses expire on their own.** Boss entries can carry a validity date range, so a
  limited-time world boss goes inert when its window closes instead of needing a manual cleanup.

### Changed

- **Parchment — a new light theme, and the only one.** The app leaves Obsidian Dark for a warm
  parchment ground with a single teal accent. This is a full conversion rather than a new
  option: every screen was rebuilt on the new design, the window controls are now one
  consistent set everywhere (minimise, a size chevron that steps between view modes, close),
  the navigation rail is a slim floating card, and the boss strip spans the top of the window.
  The mini and medium widgets were rebuilt too — the mini bar grows a line and turns amber
  then rust as a spawn closes in, and fades when you leave it alone.
- **IBM Plex is now actually included.** The interface had been naming it in its font stack
  without shipping the files, so every install was quietly rendering system fallbacks instead.
- **The crafting screen is built around search.** A search field summons a filtered recipe list
  beneath it with full keyboard navigation; picking a recipe fills a detail card with editable
  held counts, shortage rows against your inventory, and chips showing what else the item is
  used in.
- **Bigger item icons** across crafting, grinding, loot and the ships tab, and a firmer panel
  outline so cards separate from the background.
- **Updated for the Inner Edania patch.** Six new grinding zones with their loot, the Lyngbakr
  Habitat zone, Falasi yellow-gear stages on all four Carrack paths, a new Panokseon —
  Cheongun path, new sailing consumables, combat draught durations moved from 15 to 20 minutes
  across 37 recipes, and 11 alchemy recipes that were simply missing.
- **Spanish keeps pace.** Every new string is translated, and the two catalogues are now kept
  in step by an automated check, so an untranslated label fails the build instead of showing
  up in the Spanish interface.

### Removed

- **Obsidian Dark, the theme colour pickers and the glow intensity slider.** Parchment replaces
  them. Your existing settings file still loads — the options it no longer needs are ignored.
- **The Notes side tab.** Your notes are unchanged and now live in the Scratchpad.
- **The announcement ticker and the in-app update check.** The whole announcements system is
  gone, which also means the app no longer tells you when a new version is out — watch the
  GitHub Releases page instead.
- **The Cooking Rank and Alchemy Rank dropdowns.** They saved a value nothing ever read; the
  mastery figure and progress bar come from the mastery fields directly beneath them and are
  unaffected.

### Fixed

- **The app could launch completely off-screen and look like it had failed to start.**
  Minimising fires the same events the app uses to remember its position, so closing while
  minimised saved the off-screen coordinates Windows reports for a minimised window. Placement
  is no longer recorded while minimised, and on launch a saved position is checked against the
  monitors actually connected — so a stale position from a display you have since unplugged
  falls back to the default instead of hiding the window.
- **The note editor and the detached Scratchpad had the same problem** and now get the same
  guard, keeping the size you had chosen.
- **The font size setting did nothing.** Two parts of the app were both setting the zoom level
  and the UI scale one always landed last, wiping the font size — which also meant any
  settings change reset your zoom. One place now owns it and combines both.
- **Unreadable text on the bartering map and route buttons.** Five places took their text
  colour from a value that was never defined, so they fell back to near-black — fine on the
  old dark theme, unreadable on teal and the darker tier colours.
- **Checkboxes and reminders on notes that were not created as to-dos** now work; see the note
  model change above.
- **The smallest view could not be reached from the main window.** The size chevron stepped
  large to medium and back; it now walks large, small, medium, and reverses on right-click.
- **The Cooking, Alchemy, Draughts and Planner sub-tabs show their icons**, which had been
  supported but never actually passed through.
- **Loot OCR accuracy**, across several passes: a scanner race that could run two readers at
  once, a cold-start gap that let a catastrophic first misread through unchallenged, and
  re-counts when BDO scrolls the log quickly.
- **Diagnostics export is disabled when there is nothing recorded**, instead of looking
  available and then reporting that there was nothing to export.

---

## v2.7.0 — 2026-05-11

### New Features

- **Customize your theme colors.** Settings → Display has a new **Customize Colors** block where you can recolor the **Primary** (buttons, active tabs, CTAs), **Accent** (focus rings, neon highlights), and **Gold Glow** (nav/active-state ring, gold accents) to whatever you like. Each color has a native color picker, six quick preset swatches (purple/cyan/gold/neon-green/orange-red/pink), and a one-click reset (`×`) that only appears when you've changed it. Plus a **Glow Intensity** slider (0–200%) to dim or boost every neon glow at once. Obsidian Dark and Light keep their own independent customizations — switching theme swaps which set you're editing. Click **Reset All** in the section header to wipe everything for the active theme.
- **Play/Stop preview for your boss alert sound.** The **Preview** button in Settings → Bosses → Custom Alert Sound is now a stateful toggle — click ▶ to start playing the sound, click ■ to stop it whenever you want. Especially useful for auditioning long imported clips without waiting for them to finish.
- **Notes side tab — Codex Library.** A new dockable overlay panel for player-managed notes, todos, and reminders, accessible from a new `📝 Note` button at the top-right of the main content area. Color-coded category shelves (Bosses, Bartering, Crafting, Reminders, Dailies, General to start — fully renameable and customizable up to 30 categories), three note types (plain text, multi-item todo, time-based reminder), pin/tag/search support, sections grouped by pinned/today/earlier, and a slash command bar at the bottom (`/todo X`, `/remind X`, `/note X`, plain text → text note, trailing `#tag` captured). Reminders fire as a toast plus your boss alert sound when their time arrives. Press `Ctrl+K` to focus the input from anywhere in the panel; ESC or click outside to close. Dock side (left/right) persists across launches.
- **Custom boss alert sound.** You can now pick your own audio file for the boss spawn alert instead of the built-in beep. Settings → Bosses → Alerts has a new **Custom Alert Sound** section with **Choose file…**, **Preview**, and **Reset** buttons. Supported formats: mp3, wav, ogg, m4a, aac, flac. Files up to 10 MB. The file is copied next to the app's data so the alert keeps working even if you move or delete the original.
- **Spanish UI translation.** The entire app interface can now be displayed in Spanish — every label, button, tab, tooltip, toast, and confirmation prompt. Toggle in **Settings → Display** ("Idioma / Language" — English / Español). On first launch, the app auto-detects your system language and picks the right one; after that it remembers your preference.
- **Live language switching.** Switching between English and Spanish flips the entire interface in place — no reload, no flash. Date and number formatting also follow the chosen language (Spanish uses `.` for thousands and `,` for decimals).
- **Vocabulary kept consistent**: BDO-specific terms like *Parley*, Carrack variants (Advance/Balance/Volante/Valor), Caravel, Galleass, Value Pack, and NPC names stay in English (they're proper nouns in-game). Common UI text uses idiomatic Spanish: Crafteo, Farmeo, Trueque, Maestría, etc.
- **Note**: Recipe names, item names, boss names, and grinding spot names are still in English — those are tied to the underlying game data and translating them would break inventory tracking. UI chrome (everything around the data) is what gets the Spanish treatment.

### Removed

- **Animated hex background in full mode.** The decorative particle animation in the main window has been removed along with its Settings → Display toggle. It was a fun experiment but didn't pull its weight — most users never noticed it, and it used real CPU/battery for what was essentially wallpaper.

### Fixed

- **Notes panel — delete prompt sometimes wiped the note before you could answer.** The native browser confirm dialog wasn't reliably blocking inside the overlay panel, so clicking the `×` on a note or category would occasionally delete it before showing the confirm. Switched to an OS-level dialog that properly waits for your answer.
- **Bartering map and other tab content didn't grow with the window.** When you enlarged the app window, the bartering map stayed at a small fixed height and the recipe ingredients list (and several other lists) stopped scaling. Now every tab fills the available space, and lists like the Crafting ingredients, Inventory items, Grinding/Hunting loot, and Treasure cards grow with the window.
- **Bartering map labels sometimes hid behind nearby dots.** Island name labels are positioned just below the dot, and depending on the order nodes were drawn, neighboring dots could overlap them. The map now layers nodes by importance (open node on top, then last-visited, then visited, then unvisited) and brings any hovered node to the front so its label is always readable.

---

## v2.6.0 — 2026-05-02

### New Features

- **Bartering Routes & Logs.** The flat barter tracker is replaced by two new sub-tabs:
  - **Routes** — a real map of all 90 official barter destinations drawn over the in-game sea map. Pan and zoom freely; click any island to log a trade (autocomplete by item name, tier picker fallback, qty stepper). Trades append to the active route; the parley bar tracks spend with a refill popover; the ledger lists every trade in order. Finishing a route auto-syncs the delivered tier counts into your inventory and saves a route log.
  - **Logs** — full per-route history with date filters (All / Today / Week / Month), an aggregate ribbon at the top, and per-route mini-maps. Click any log to open the full route detail with map + ledger.
  - Existing sub-tabs (Inventory, Ships, Parley, Sailors) are unchanged. Default sub-tab is now Routes. Old tracker state automatically remaps to the new Routes view.
- **Mini Mode dual-clock cluster.** The mini bar now shows local time and BDO server time (UTC) side-by-side with the existing controls. Live-ticking, mounts only when you're in mini mode.
- **Mini Mode Clocks toggle** (Settings → Display) — turn the cluster off if you prefer the original layout.
- **12h / 24h clock format selector** (Settings → Display) — drives both the LOCAL and SVR rows. Hidden when the clock cluster itself is off.

### Fixed

- **Fresh-install settings defaults were inverted.** On a brand-new install (no `settings.json` yet), every default-on toggle (background animation, always-on-top, boss alert sound, timer alert sound, and the new mini clocks + 24h format) was loading as **off** instead of on. The fix routes the no-file and corrupt-file branches through the same code path that respects per-field defaults, so first-run state matches the design intent.
- **Tier picker in the route popover sometimes reverted your choice.** If you opened a node, picked a different tier, then opened the same node again, the picker would snap back to the node's default tier. The seed value is now read once on mount and your override sticks until you close the popover.
- Five small accessibility improvements (label-for-input on Crow Coins, editable name in the sailor list is now a proper button, scoped lint suppressions where the violation is intentional).

### Behind the Scenes

- Repo cleanup reclaimed ~560 MB by removing the legacy WPF version (preserved in git history) and a large set of obsolete docs. No runtime impact — the public release zip is unaffected.

---

## v2.5.3 — 2026-04-24

### Fixed

- **Window position and size now persist reliably.** Previously, moving or resizing the window and then closing it would sometimes lose those changes — the save was scheduled but the app closed before it could write to disk. The app now captures position and size whenever you drag or resize, and forces a save before the window closes.
- **Logs and progress files self-heal from corruption.** If your crafting log, grinding log, hunting log, barter log, ship progress, sailor roster, weekly tasks, treasure progress, barter inventory, or planner file ever becomes corrupted (e.g. a power loss mid-write), the app now renames the bad file and loads defaults instead of refusing to open that feature. Matches how the settings file already recovered.
- **Silent save failures now surface as a toast.** If saving barter inventory, ship progress, or sailor roster fails, you'll now see an error message instead of losing data without warning.
- **Failed data downloads give clearer errors.** Hunting spots, grinding spots, treasures, weekly tasks, and barter items used to fail with an obscure parse error if the file couldn't be loaded. Now the error identifies what failed and why.

### Changed

- Dead code removed behind the scenes (two unused view components + an unused tab wrapper). No visible change — just less to maintain.
- Small internal cleanups: fixed a couple of listeners that weren't being cleaned up properly on window close, and tightened a few type casts.

---

## v2.5.2 — 2026-04-21

### Fixed

- **App no longer gets stuck on "Failed to load data" after close/reopen.** On some multi-monitor and high-DPI setups, the saved window position and size were being written in one coordinate system and read back in another, causing Tauri's window-restore call to fail and abort startup. Window state is now saved and restored in matching units, and any restore failure (e.g. a monitor that was disconnected since last run) just logs a warning and keeps the app booting.
- **Corrupt `settings.json` no longer bricks the app.** If the settings file can't be parsed at startup, the app now renames it to `settings.json.corrupt-<timestamp>` and boots with defaults. Previously users had to delete the file manually.

### Changed

- Simplified the Special Thanks line in the About tab and the README.

---

## v2.5.1 — 2026-04-20

### New Features

- **SEA + SA region support** — the app now works for Southeast Asia and South America players:
  - **Server Region** dropdown extended with SEA and SA options — drives the boss schedule, daily / weekly resets, and node / conquest war times. Schedules added for both regions in UTC with proper timezone offsets (SEA = GMT+8, SA = UTC-3, neither observes DST).
  - **Market Region** became its own independent setting (NA / EU / SEA) so you can play on one server while fetching prices from another. Existing users' market region auto-inherits from their server region on first load. SEA marketplace prices fetched via the Asia Pearl Abyss endpoint.
  - Per-region node / conquest war hours baked in (NA 18:00 / 20:00, EU 20:00 / 20:00, SEA 21:00 / 21:00, SA 21:00 / 21:00 local time).
- **Configurable boss visibility** — new Bosses tab in Settings with per-boss toggle cards (Regular / Rare groupings). Hide the bosses you don't care about and they disappear from the boss bar, mini / medium modes, and the next-spawn alerts. Show all / Hide all shortcuts.
- **Time-since-last-spawn** — boss bar now shows the most recent past spawn ("Xh Ym ago") alongside the next spawn, live-updating every second. Medium mode boss card gets the same line.
- **Recipe autocomplete** — Cooking / Alchemy / Draughts search opens a dropdown of matching recipes (with images + favorite star) as you type two or more characters. Full keyboard navigation: ↓ / ↑ to move, Enter to select, Esc to close, Home / End for endpoints. Same nav added to the Planner goal search.
- **Dismissible announcements** — the top message bar now has an ✕ button to dismiss the current message.
- **Background Animation toggle** — Settings → Display. Turn off the animated hex background for zero canvas overhead on weaker hardware or for battery savings.
- **Per-category recipe memory** — Cooking / Alchemy / Draughts each remember the recipe you had open and your search text. Switching between categories restores the previous state instead of dumping you on a blank page.
- **Per-tab state memory** — Planner expansion + search, Bartering sub-tab, Dashboard / Log sub-tab and filters, Settings tab — every navigational state now survives tab switches within a session.

### Improvements

- **Announcement bar** — the big card on the main view shrunk to a compact scrolling ticker; the inline tickers in Mini and Medium modes were removed entirely.
- **Boss bar** — reordered chronologically (`Previous | Next`) and dropped the cramped "boss after next" cluster. Names no longer overlap.
- **Crafting Planner** — tree, shopping, and steps panels now fill the available window height instead of capping at 340px. Deep recipes no longer force double-scroll.
- **Grinding timer** — Reset now restarts at the configured duration instead of zeroing your preset; preset buttons trimmed to `+15m`, `+30m`, `+1h`.
- **Settings → Display**:
  - "Transparency" renamed to "Opacity" (more accurate — 100% = fully opaque)
  - Font Size active button now has a clear gold fill with black text
  - Bold Text toggle now applies globally to the whole app (not just body text)
- **Hex particle background** — particle count reduced 50 → 30 (~40% fewer shadow-blurred draws per frame). Automatically pauses when the window is minimized. Visual density barely changes; CPU / battery cost drops noticeably.
- **Input hygiene** — spellcheck squiggles and browser saved-value / autofill popups disabled on every input across the app.

### Fixed

- **Always-on-Top toggle, theme choice, and window size/position** now persist across app restarts. The Rust settings struct was silently dropping those fields — settings roundtrip correctly now.
- **Empty-string settings** (server region, font size, font family) from older installs were leaving dropdowns un-selected on load. Values are now auto-normalized to safe defaults at startup.
- **Crafting Planner** no longer loses expanded nodes + recipe search when you switch tabs.
- **Boss Visibility panel** — Show all / Hide all buttons no longer overlap the heading description at narrow widths.

### Technical

- New `ui-state.ts` store module for session-only UI state (sub-tab selections, planner expansion keyed by plan ID, category memory). Not persisted to disk.
- New `BossSettingsPanel.svelte` component + `ToggleSwitch.svelte` shared toggle extracted from duplicate markup.
- Rust `AppSettings` struct filled out — `theme`, `window_state` (new `WindowState` struct), `always_on_top`, `hidden_bosses`, `animations_enabled` all serialize correctly now.
- `initSettings()` normalizes every enum and boolean field on load.
- Stronger types: `Set<BossId>` filtering, `Record<RecipeCategory, T>` memory keys, dropped `any` casts in boss-timer derived stores.
- Shared `getBossNames(spawn, separator)` helper + `formatElapsed()` moved to `utils/format.ts`.
- Dead `BossCountdown.svelte` removed.

---

## v2.5.0 — 2026-04-18

### New Features

- **Bartering System** — Full bartering life skill tracker:
  - T1–T7 barter counter with live activity log and date-grouped session history
  - 123-item inventory with collapsible tiers, crow coin balance, total value
  - Ship crafting progression for all 4 Carrack variants (Advance, Balance, Volante, Valor)
  - Parley calculator with mastery-based cost reduction and 16+ NPC route planner
  - Sailor tracker with speed projections at level 10
  - Draft form persists across tab switches — log sessions whenever you're ready
  - T6/T7 items added for the April 2026 patch (continental port trade routes)
- **Weekly Tasks** — Track weekly reset content with auto-reset:
  - Altar of Blood tracker (21 stages, AP/DP requirements, boss stage highlighting)
  - First-clear reward grid (persists across weekly resets)
  - Auto-resets progress on Sunday 00:00 UTC
- **About Tab** — Dedicated app info page with developer credit, Buy Me a Coffee link, safety statement, and source code links
- **Always on Top Toggle** — New setting to switch between overlay mode and normal window behavior
- **Clear All Data** — Deletes all app data (all logs, inventory, barter data, ships, sailors, treasures, weekly tasks, seeded data). Settings preserved.

### Visual Overhaul

- **Obsidian Dark theme** — Merged and refined from previous themes (sharp corners, Space Grotesk font, uppercase tactical labels, subtle neon glow)
- **Light theme** — Warmer off-white, less bright, better contrast
- **Theme consolidation** — Reduced from 4 themes to 2 well-polished options
- **Hex particle background** — Animated neon hexagon-forming particles behind all content
- **Gold accent system** — `#ffee10` gold glow on all navigation, buttons, and active states
- **Custom navigation icons** — All side nav tabs use custom icons with gold glow hover effect
- **Announcement carousel** — Spinning gradient border, glowing accent bars, staggered content entrance, shimmer sweep
- **Boss bar** — Brighter background, larger boss images with brightness filter
- **TitleBar** — Semi-transparent with version + "by jhidalgo_dev" branding
- **Semi-transparent panels** — Glass panels show hex animation through content areas
- **Mini mode** — Gold accents, semi-transparent bar
- **Medium mode** — Gold card borders/titles, semi-transparent panels

### Improvements

- **Barter sales layout** — CSS grid prevents text wrapping at any window width
- **Settings readability** — Custom gold slider, gold-bordered buttons, larger toggles
- **Empty state icons** — Custom icons replace emojis in all empty views
- **Carousel readability** — Stronger card background, bolder text, larger titles

### Technical

- Centralized `appVersionStore` (single getVersion() call shared across components)
- Single `DEFAULT_SETTINGS` source of truth
- Shared `applyTheme()` utility
- Weekly reset utilities in `utils/reset.ts`
- Debounced weekly tasks save
- Canvas hex background with MutationObserver theme detection and debounced resize
- `--gold-glow` CSS variable for centralized accent color

---

## v2.1.0 — 2026-03-19

### New Features

- **Hunting Tracker** — Session tracker for hunting with mastery, matchlock, and butchering knife fields.
- **Activity Dashboard** — Chart-based analytics across all activities with time and activity filters.
- **Marketplace Price Fetch** — Pull current Central Market prices for grinding loot items.
- **Font Customization** — Change font weight and size in Settings.

### Visual Changes

- **Glassmorphism UI** — Frosted glass effect across all panels and components.
- **Hunting sub-tab** and **Hunting Log** in Dashboard.

---

## v2.0.0 — 2026-02-16

The initial Tauri release — a full rewrite from the original .NET WPF version.

### Core Features

- **Crafting Calculator** — 981 recipes with search, filtering, ingredient navigation, "Used In" cross-references, and alternative ingredient support
- **Crafting Planner** — Dependency tree builder with inventory-aware shopping list
- **Inventory Manager** — Track item quantities with CSV import/export/merge
- **Grinding Tracker** — Session timer with countdown presets, loot tracking, AP/DP logging
- **Treasure Tracker** — Progress tracking for 5 treasure collections
- **Boss Timer** — 14 boss spawn countdowns for EU and NA servers with sound alerts
- **Game Reset Timers** — Daily, weekly, node war, conquest war countdowns (DST-aware)
- **3 View Modes** — Full, Medium, Mini — with always-on-top and transparency
- **Window state persistence** — Remembers size, position, and view mode

### Data

- 981 recipes across 3 catalogs
- 98 grinding spots with 435 loot items
- Portable data storage — everything saves next to the executable

---

## Pre-Release

Originally built as a .NET WPF application. Rewritten in Tauri + Svelte for smaller binary, native performance, and cross-platform groundwork.
