# Odyssey of the Dragonlords: Dragon Knight (Foundry VTT v14)

A standalone Foundry VTT **v14** module (`ood-dragon-knight`) adding the **Dragon Knight** Fighter subclass from *Odyssey of the Dragonlords* (5.5e / 2024 ruleset) for the `dnd5e` system (v6.0+), complete with a dynamic **Tamed Steed** linking system, live `@steed.*` roll data, and player-permission-safe feature automations.

## Features

### Compendium Content
- **Dragon Knight** Fighter Subclass (`packs/dragon-knight-items`):
  - Full level 3, 7, 10, 15, and 18 Advancements (`ItemGrant`, `ItemChoice` across all 7 Mounted Techniques, and `Trait` granting Animal Handling proficiency & Expertise).
  - **7 Core Features:** *Mounted Mastery*, *Subdue and Tame* (with full Eligible Mounts table, Subjugation activity, and Restoring Your Tamed Steed + Second Wind recovery), *Mounted Techniques* resource pool, *Bonded Steed*, *Knight's Reprisal*, *Knight of the Saddle*, and *Mastery*.
  - **7 Mounted Techniques:** *Feigned Shot*, *Braced Charge*, *Pivot Shot*, *Trample*, *Sweeping Charge*, *Swaying Seat*, and *Parting Wind*, each wired to consume 1 use from *Mounted Techniques*.
- **Young Zephyr Drake** (`packs/dragon-knight-actors`):
  - Ready-to-import Large Dragon NPC (CR 2) with full 2024 statblock, senses, speeds, *Rend* melee attack, and lore.

### Tamed Steed System & Automations
- **Character Sheet v2 Widget:** Injects a **Tamed Steed** panel into the Features tab for Dragon Knights showing the linked mount's portrait (click to open sheet), HP / Temp HP, STR modifier, live **Trample DC** (`8 + @steed.abilities.str.mod + @prof`), a **Mounted** toggle, a **Technique Mod** selector (`Auto` / `STR` / `DEX`), **Assign/Change** & **Clear** controls, and drag-and-drop NPC assignment.
- **Steed Picker (ApplicationV2):** Filters to `npc` Actors the player has **Owner** permission for (`Beast`, `Monstrosity`, or `Dragon`), with a search bar and a **"Show all owned NPCs"** toggle for GM-approved homebrew mounts. Warns if a steed's prototype token does not have *Link Actor Data* enabled.
- **Dynamic Roll Data (`@steed.*` & `@dragonKnight.*`):** Exposes live linked steed stats (`@steed.abilities.str.mod`, `@steed.attributes`, `@steed.details`, `@steed.prof`) with safe fallback defaults when unassigned, plus `@dragonKnight.techniqueMod` and `@dragonKnight.fighterLevel`.
- **Automated Feature Workflows (Player-Permission Safe):**
  - **Trample Follow-Up:** Appends a **Roll [Steed]'s Melee Attack** button to chat cards (auto-triggers when the steed has 1 melee attack, or opens a quick picker if multiple exist).
  - **Bonded Steed (Level 7+):** Automatically grants the linked steed Temporary HP equal to Fighter level on Long Rest.
  - **Restoring Your Tamed Steed:** Sets the steed to 1 HP + `Unconscious` and provides a **Complete 1-Minute Recovery** chat button that restores `floor(maxHP / 2)` HP and clears `Unconscious`.
  - **Subjugation Helper:** Inspects the targeted token against the Fighter's current Eligible Mounts table row (Size, Type, CR, INT ≤ 5, Fly Speed), computes `DC = 8 + CR`, and offers quick **Roll Animal Handling** and **Assign as Tamed Steed** buttons.
  - **Knight of the Saddle (Level 15+):** Toggling **Mounted** enables a `+ @prof` Initiative Active Effect; rolling Initiative while mounted regains 1 expended Mounted Technique use.
  - **Mastery (Level 18):** Restores all expended Mounted Technique uses on a Short Rest.
  - **Second Wind Recovery:** Atomically expends 1 use of *Second Wind* to restore 1 use of *Mounted Techniques* or *Restoring Your Tamed Steed*.

## Installation

### Requirements
- **Foundry VTT:** v14+
- **Game System:** `dnd5e` v6.0.0+ (verified on v6.1.2)
- *(Optional)* `libWrapper` (supported automatically if installed; falls back cleanly otherwise)

### Manual / Manifest Install
1. Install via Foundry VTT's **Add-on Modules → Install Module** using the manifest URL from `module.json`, or place this repository in `<Foundry Data>/Data/modules/ood-dragon-knight`.
2. Enable **Odyssey of the Dragonlords: Dragon Knight** in your world's **Manage Modules** settings.

## Development

### Setup
```bash
npm install
```

### Building & Unpacking Compendium Packs
Source JSON documents live in `packs/_source/`:
- `packs/_source/subclasses/`
- `packs/_source/features/`
- `packs/_source/techniques/`
- `packs/_source/actors/`

Compile source JSON into Foundry LevelDB packs (`packs/dragon-knight-items/` and `packs/dragon-knight-actors/`):
```bash
npm run build:packs
```

Extract LevelDB packs back into `packs/_source/`:
```bash
npm run unpack:packs
```

### Running Tests
```bash
npm test
```

## Module API

Once initialized, the module exposes helpers on `game.modules.get("ood-dragon-knight").api`, including:
- `isDragonKnight(actor)`, `getFighterLevel(actor)`
- `getLinkedSteed(actor)`, `getLinkedSteedUuid(actor)`, `assignSteed(rider, steed, options)`, `clearSteed(rider)`
- `isMounted(actor)`, `setMounted(actor, mounted)`, `getTechniqueAbilityPreference(actor)`, `setTechniqueAbilityPreference(actor, mode)`
- `computeTrampleDC(rider, steed)`, `getEligibleSteeds(actor, options)`, `getSteedMeleeAttacks(steed)`
- `SteedPickerApp`