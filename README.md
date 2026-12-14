# Odyssey of the Dragonlords: Subclasses (Foundry VTT v14)

A standalone Foundry VTT **v14** module (`ood-dragon-knight`) adding the **Dragon Knight** (Fighter) and **College of Epic Poetry** (Bard) subclasses from *Odyssey of the Dragonlords* (5.5e / 2024 ruleset) for the `dnd5e` system (v6.0+).

## Features

### Compendium Content
- **Dragon Knight (Fighter)** (`packs/dragon-knight-items` & `packs/dragon-knight-actors`):
  - Full level 3, 7, 10, 15, and 18 Advancements (`ItemGrant`, `ItemChoice` across all 7 Mounted Techniques, and `Trait` granting Animal Handling proficiency & Expertise).
  - **7 Core Features:** *Mounted Mastery*, *Subdue and Tame*, *Mounted Techniques* resource pool, *Bonded Steed*, *Knight's Reprisal*, *Knight of the Saddle*, and *Mastery*.
  - **7 Mounted Techniques:** *Feigned Shot*, *Braced Charge*, *Pivot Shot*, *Trample*, *Sweeping Charge*, *Swaying Seat*, and *Parting Wind*.
  - **Young Zephyr Drake** (`packs/dragon-knight-actors`): Ready-to-import Large Dragon NPC (CR 2).
- **College of Epic Poetry (Bard)** (`packs/epic-poetry-items` & `packs/epic-poetry-journals`):
  - Full level 3, 6, and 14 Advancements (`Trait` granting Medium Armor training + `ItemGrant` features).
  - **4 Subclass Features:** *Epic Verses* (Lv 3; Comedy, Excellence, Irony, Tragedy activities), *Armored Poet* (Lv 3), *Inspirational Verses* (Lv 6), and *Poetic End* (Lv 14).
  - **Recording Your Poetry** (`packs/epic-poetry-journals`): Reference guide and sample epithets / verse log template.

### Dragon Knight: Tamed Steed System & Automations
- **Character Sheet v2 Widget:** Injects a **Tamed Steed** panel into the Features tab showing the linked mount's portrait, HP / Temp HP, STR modifier, live **Trample DC** (`8 + @steed.abilities.str.mod + @prof`), **Mounted** toggle, **Technique Mod** selector (`Auto` / `STR` / `DEX`), **Assign/Change** & **Clear** controls, and drag-and-drop NPC assignment.
- **Steed Picker (ApplicationV2):** Filters owned `npc` Actors (`Beast`, `Monstrosity`, or `Dragon`), with search and a **"Show all owned NPCs"** toggle.
- **Dynamic Roll Data (`@steed.*` & `@dragonKnight.*`):** Exposes live linked steed stats and Fighter/technique modifiers.
- **Feature Workflows:** *Trample* follow-up attack button, *Bonded Steed* (Lv 7+) Long Rest Temp HP, *Restoring Your Tamed Steed* + 1-minute recovery, *Subjugation* target validation (`DC = 8 + CR`), *Knight of the Saddle* (Lv 15+) Initiative bonus & recovery, *Mastery* (Lv 18) Short Rest recharge, and *Second Wind* restoration.

### College of Epic Poetry: Verses Tracker, Chronicle & Automations
- **Features-Tab Epic Verses Tracker:** Injects an ActorSheetV2-safe **Epic Verses** panel for Epic Poetry Bards showing cumulative Verse count, progress toward the next unlock tier (`0+`, `15`, `30`, `60`, `90`, `120`), active Inspired Allies count, Poetic End cooldown badge, and automated + optional manual (`-1` / `+1` / `Set`) controls.
- **Epic Chronicle Journal:** One-click creation/opening of an Actor-owned 2-page *Poetry Chronicle* (*Heroic Epithets* & *The Epic Poem*), with optional post-verse prompts that append formatted verse entries.
- **Lv 3 — Epic Verses & Armored Poet:** Watches D20 rolls for natural 1 (*Comedy*) and natural 20 (*Excellence*), Bardic Inspiration misses (*Irony*), and 0-HP allies (*Tragedy*). Automatically checks *Armored Poet* 5 ft. token proximity to waive Bardic Inspiration expenditure (even at 0 uses), applies/expires one-shot Active Effects via GM-relayed socket calls, and increments Verse count.
- **Lv 6 — Inspirational Verses:** Disambiguates *Inspire* from Lv 18 *Regain Inspiration* and opens a verse picker gated by Verse thresholds: *Agility* (`0+`), *Vigor* (`0+`), *Foresight* (`15`), *Ingenuity* (`30`), *Power* (`60`), *Protection* (`90`), and *Spellheart* (`120`).
- **Lv 14 — Poetic End:** Ends all `N` active Bardic Inspirations from the Bard, rolls `1d4+1` per creature to restore eligible Long Rest / dawn `recoverAll` uses (excluding *Spellcasting*, *Mystic Arcanum*, *Poetic End*, spell slots, and multi-rest features), and tracks an `N + 1` Long Rest cooldown.

### Module Settings
- `allowManualVerseAdjustment` *(World, default `true`)*: Allow owning players to manually adjust their Epic Verse count on the sheet.
- `enableReactionPrompts` *(World, default `true`)*: Post whispered reaction prompts when Comedy, Excellence, Irony, or Tragedy triggers occur.
- `enforceVerseThresholds` *(World, default `true`)*: Lock Inspirational Verses until the required Verse count is reached.
- `autoArmoredPoetRangeCheck` *(World, default `true`)*: Automatically check 5 ft. token distance for the Armored Poet BI waiver.
- `promptPoetryChronicle` *(Client, default `true`)*: Prompt the player to record a note in their Poetry Chronicle after composing an Epic Verse.

## Installation

### Requirements
- **Foundry VTT:** v14+
- **Game System:** `dnd5e` v6.0.0+ (verified on v6.1.2)
- *(Optional)* `libWrapper`, `socketlib` (supported automatically if installed; falls back cleanly to native Foundry APIs)

### Manual / Manifest Install
1. Install via Foundry VTT's **Add-on Modules → Install Module** using the manifest URL from `module.json`, or place this repository in `<Foundry Data>/Data/modules/ood-dragon-knight`.
2. Enable **Odyssey of the Dragonlords: Subclasses** in your world's **Manage Modules** settings.

## Development

### Setup & Pack Compilation
```bash
npm install
npm run build:packs   # Compile packs/_source JSON into LevelDB packs
npm run unpack:packs  # Extract LevelDB packs back into packs/_source
npm test              # Run full node:test suite
```

## Module API

Once initialized, `game.modules.get("ood-dragon-knight").api` exposes:
- **Dragon Knight:** `isDragonKnight`, `getFighterLevel`, `getLinkedSteed`, `getLinkedSteedUuid`, `assignSteed`, `clearSteed`, `isMounted`, `setMounted`, `getTechniqueAbilityPreference`, `setTechniqueAbilityPreference`, `computeTrampleDC`, `getEligibleSteeds`, `getSteedMeleeAttacks`, `SteedPickerApp`
- **College of Epic Poetry (`api.epicPoetry`):** `isEpicPoetryBard`, `getBardLevel`, `getBardInspirationDie`, `getVerseCount`, `setVerseCount`, `incrementVerseCount`, `prepareEpicVersesWidgetContext`, `openOrCreateEpicChronicle`, `appendChronicleVerseEntry`, `composeEpicVerse`, `registerBiRollOutcome`, `getAvailableInspirationalVerses`, `applyInspirationalVerse`, `rollAndExpendBardicInspiration`, `executePoeticEnd`, `getEligiblePoeticEndItems`