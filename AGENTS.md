# Repository Guidelines

Project: **Odyssey of the Dragonlords: Subclasses** (`ood-dragon-knight`) — Foundry VTT **v14** module for **`dnd5e` v6.x** (2024 / 5.5e rules).

## Core Design Principle: Match Native Foundry `dnd5e`

All subclass features, effects, and chat workflows should behave like official native `dnd5e` content in Foundry VTT:

- **Reusable chat Apply buttons:** Applying Active Effects, Temporary HP, Healing, or status changes should use chat card Apply buttons (like `dnd5e`'s `<effect-application>` and `<damage-application>` trays) that act on the clicking user's selected or targeted owned tokens (or any token for the GM).
- **Never permanently disable chat buttons:** Do not write `used: true` or completion lock flags to `ChatMessage` documents and do not permanently disable buttons after one click. Only disable a button briefly while an async click is in flight, and always re-enable it in `finally`.
- **Trust players and GMs:** Avoid enforced automation, hard pre-use blocks (e.g., strict target count, range, or cooldown lockouts), and forced modal popups when a chat button or gentle warning works instead. Players/GMs should be able to recover easily from misclicks or override edge cases.
- **Keep rest automation light:** Standard rest-triggered recovery (such as Bonded Steed's Long Rest Temp HP on the linked steed, Mastery Short Rest recovery, and Poetic End Long Rest cooldown decrement) may remain automatic on `dnd5e.restCompleted`.
- **Prefer native `dnd5e` activities & sheets:** Use standard `dnd5e` Activities (`utility`, `heal`, `save`, `attack`) and non-transfer Active Effects where possible instead of bespoke scripts.

## Foundry v14 & `dnd5e` v6.x Technical Rules

- **Active Effects:** Use Foundry v14 `system.changes` with string `type` (`"add"`, `"override"`, `"upgrade"`, `"downgrade"`), `priority: null`, and `phase: "initial"`. Do not use legacy `changes` / numeric `mode`.
- **UI & Sheets:** Use `ApplicationV2` and `DialogV2`. Keep injected character-sheet widgets isolated from `ActorSheetV2` form submission (no `name=` or conflicting `data-action=` attributes).
- **Permissions:** Never mutate an unowned Actor, Item, or ChatMessage from a non-GM client without a permission check (`isOwner` or `game.user.isGM`).
- **Localization:** Every user-facing string must live in `lang/en.json` under `OOD_DK.*`, `OOD_EP.*`, or `OOD_PR.*`.

## Verification

- Run `npm test` after any code or localization change and ensure all tests pass.
- If compendium source JSON files under `packs/_source/` are edited, run `npm run build:packs` and verify pack round-trip tests pass.
