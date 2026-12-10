/**
 * Phase 3 verification tests: Tamed Steed Linking, Picker Ownership & Type Filtering,
 * Live @steed.* & @dragonKnight.* Roll Data, Trample DC Swapping, Self-Reference Guard,
 * Unlinked Token Warning, Drag-and-Drop, Technique Ability Lock, and Sheet Integration.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  createFoundryEnvironment,
  makeDragonKnightActor,
  makeSteedNpc,
  MockElement,
} from "./helpers/foundry-mock.mjs";
import { FLAGS, MODULE_ID } from "../scripts/constants.mjs";
import {
  isDragonKnight,
  getFighterLevel,
  getLinkedSteed,
  getLinkedSteedUuid,
  getEligibleSteeds,
  validateSteedAssignment,
  assignSteed,
  clearSteed,
  computeTrampleDC,
  computeTechniqueMod,
  getTechniqueAbilityPreference,
  setTechniqueAbilityPreference,
  setMounted,
  isMounted,
  findKnightOfTheSaddleEffect,
  getSteedMeleeAttacks,
} from "../scripts/steed-manager.mjs";
import {
  registerRollData,
  buildSteedRollData,
  buildDragonKnightRollData,
} from "../scripts/roll-data.mjs";
import {
  buildSteedPickerContext,
  SteedPickerApp,
} from "../scripts/apps/steed-picker.mjs";
import {
  prepareSteedWidgetContext,
  handleSteedDrop,
  onRenderCharacterActorSheet,
  rerenderLinkedRiders,
  registerSheetIntegration,
} from "../scripts/sheet-integration.mjs";

test("Phase 3: Picker strictly filters to type === 'npc' AND isOwner === true, with Show all owned NPCs toggle", () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor());
    const ownedWarhorse = env.addActor(
      makeSteedNpc({ id: "npcWarhorse00001", name: "Warhorse", creatureType: "beast", isOwner: true })
    );
    const ownedDrake = env.addActor(
      makeSteedNpc({
        id: "npcDrake00000001",
        name: "Young Zephyr Drake",
        creatureType: "dragon",
        str: 16,
        cr: 2,
        hp: 52,
        maxHp: 52,
        isOwner: true,
      })
    );
    const ownedGriffon = env.addActor(
      makeSteedNpc({
        id: "npcGriffon000001",
        name: "Griffon",
        creatureType: "monstrosity",
        str: 18,
        cr: 2,
        isOwner: true,
      })
    );
    const ownedGuard = env.addActor(
      makeSteedNpc({
        id: "npcGuard00000001",
        name: "Town Guard",
        creatureType: "humanoid",
        isOwner: true,
      })
    );
    // Unowned Beast & Dragon must NEVER appear even with includeAllOwned: true
    env.addActor(
      makeSteedNpc({
        id: "npcUnownedBeast1",
        name: "Wild Dire Wolf",
        creatureType: "beast",
        isOwner: false,
      })
    );
    env.addActor(
      makeSteedNpc({
        id: "npcUnownedDrak01",
        name: "Enemy Wyvern",
        creatureType: "dragon",
        isOwner: false,
      })
    );
    // Another owned PC must NEVER appear
    env.addActor({
      _id: "pcAlly0000000001",
      name: "Party Wizard",
      type: "character",
      isOwner: true,
    });

    const defaultSteeds = getEligibleSteeds(rider, { includeAllOwned: false });
    assert.deepEqual(
      defaultSteeds.map((a) => a.id),
      [ownedGriffon.id, ownedWarhorse.id, ownedDrake.id]
    );

    const allOwnedSteeds = getEligibleSteeds(rider, { includeAllOwned: true });
    assert.deepEqual(
      allOwnedSteeds.map((a) => a.id),
      [ownedGriffon.id, ownedGuard.id, ownedWarhorse.id, ownedDrake.id]
    );

    // Picker context respects includeAllOwned and search query
    const defaultCtx = buildSteedPickerContext(rider, { includeAllOwned: false });
    assert.equal(defaultCtx.steeds.length, 3);
    assert.equal(defaultCtx.steeds.some((s) => s.name === "Town Guard"), false);
    assert.equal(defaultCtx.steeds.some((s) => s.name === "Wild Dire Wolf"), false);

    const allCtx = buildSteedPickerContext(rider, { includeAllOwned: true });
    assert.equal(allCtx.steeds.length, 4);
    assert.equal(allCtx.steeds.some((s) => s.name === "Town Guard"), true);
    assert.equal(allCtx.steeds.some((s) => s.name === "Enemy Wyvern"), false);

    const searchCtx = buildSteedPickerContext(rider, {
      includeAllOwned: false,
      searchQuery: "zephyr",
    });
    assert.equal(searchCtx.steeds.length, 1);
    assert.equal(searchCtx.steeds[0].name, "Young Zephyr Drake");
    assert.equal(searchCtx.steeds[0].strLabel, "STR +3");
    assert.equal(searchCtx.steeds[0].crLabel, "CR 2");
    assert.equal(searchCtx.steeds[0].hpLabel, "HP 52/52");
  } finally {
    env.cleanup();
  }
});

test("Phase 3: Swapping Warhorse (STR +4) <-> Young Zephyr Drake (STR +3) immediately updates @steed.abilities.str.mod and Trample DC", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    assert.equal(registerRollData(), true, "registerRollData should wrap prototype once");
    assert.equal(registerRollData(), false, "registerRollData must be idempotent (no double-wrap)");

    const rider = env.addActor(makeDragonKnightActor({ level: 5, prof: 3 }));
    const warhorse = env.addActor(
      makeSteedNpc({ id: "steedWarhorse001", name: "Warhorse", str: 18, hp: 19, maxHp: 19 })
    );
    const drake = env.addActor(
      makeSteedNpc({
        id: "steedZephyrDrk01",
        name: "Young Zephyr Drake",
        creatureType: "dragon",
        str: 16,
        cr: 2,
        hp: 52,
        maxHp: 52,
      })
    );

    // Assign Warhorse (STR +4, Rider PB +3 => Trample DC = 8 + 4 + 3 = 15)
    const r1 = await assignSteed(rider, warhorse);
    assert.equal(r1.ok, true);
    const roll1 = rider.getRollData();
    assert.equal(roll1.steed.name, "Warhorse");
    assert.equal(roll1.steed.abilities.str.mod, 4);
    assert.equal(8 + roll1.steed.abilities.str.mod + roll1.prof, 15);
    assert.equal(computeTrampleDC(rider), 15);
    assert.equal(roll1.dragonKnight.trampleDC, 15);

    // Mutating returned rollData must NOT mutate live steed
    roll1.steed.abilities.str.mod = 99;
    assert.equal(warhorse.system.abilities.str.mod, 4);

    // Swap immediately to Young Zephyr Drake (STR +3, Rider PB +3 => Trample DC = 8 + 3 + 3 = 14)
    const r2 = await assignSteed(rider, drake);
    assert.equal(r2.ok, true);
    const roll2 = rider.getRollData();
    assert.equal(roll2.steed.name, "Young Zephyr Drake");
    assert.equal(roll2.steed.abilities.str.mod, 3);
    assert.equal(8 + roll2.steed.abilities.str.mod + roll2.prof, 14);
    assert.equal(computeTrampleDC(rider), 14);
    assert.equal(roll2.dragonKnight.trampleDC, 14);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: registerRollData integrates cleanly with libWrapper when active", async () => {
  const env = createFoundryEnvironment({ isGM: false, libWrapperActive: true });
  try {
    assert.equal(registerRollData(), true);
    assert.equal(registerRollData(), false, "libWrapper registration must be idempotent");
    assert.equal(env.libWrapperCalls.length, 1);
    assert.equal(env.libWrapperCalls[0].target, "CONFIG.Actor.documentClass.prototype.getRollData");
    assert.equal(env.libWrapperCalls[0].type, "WRAPPER");

    const rider = env.addActor(makeDragonKnightActor({ level: 3, prof: 2 }));
    const warhorse = env.addActor(makeSteedNpc({ str: 18 }));
    await assignSteed(rider, warhorse);

    const data = rider.getRollData();
    assert.equal(data.steed.abilities.str.mod, 4);
    assert.equal(8 + data.steed.abilities.str.mod + data.prof, 14);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: Fallback @steed.* defaults when unassigned or steed deleted never throw", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerRollData();
    const rider = env.addActor(makeDragonKnightActor({ level: 3, prof: 2 }));

    const data = rider.getRollData();
    assert.equal(data.steed.name, "");
    assert.equal(data.steed.abilities.str.mod, 0);
    assert.equal(data.steed.abilities.dex.mod, 0);
    assert.equal(data.steed.prof, 0);
    assert.equal(data.steed.attributes.hp.max, 0);
    assert.equal(data.steed.details.cr, 0);
    assert.equal(data.dragonKnight.hasSteed, false);
    assert.equal(8 + data.steed.abilities.str.mod + data.prof, 10);

    // Simulate deleted steed UUID still stored in flag
    await rider.setFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID, "Actor.deletedSteed0001");
    assert.equal(getLinkedSteed(rider), null);
    const missingCtx = prepareSteedWidgetContext(rider);
    assert.equal(missingCtx.hasSteed, false);
    assert.equal(missingCtx.missingSteed, true);
    assert.equal(missingCtx.canClear, true);
    assert.equal(buildSteedRollData(rider).abilities.str.mod, 0);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: Circular self-reference guard blocks self-assignment and prevents roll-data recursion", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerRollData();
    const rider = env.addActor(makeDragonKnightActor({ id: "selfGuardActor01" }));

    const check = validateSteedAssignment(rider, rider);
    assert.equal(check.valid, false);
    assert.equal(check.reasonKey, "OOD_DK.Notifications.CannotAssignSelf");

    const assignResult = await assignSteed(rider, rider);
    assert.equal(assignResult.ok, false);
    assert.equal(env.notifications.error.length, 1);

    // Even if flag is tampered with directly to self UUID, getLinkedSteed & getRollData guard safely
    await rider.setFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID, rider.uuid);
    assert.equal(getLinkedSteed(rider), null);
    const roll = rider.getRollData();
    assert.equal(roll.steed.abilities.str.mod, 0);
    assert.equal(roll.dragonKnight.hasSteed, false);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: Unlinked token (prototypeToken.actorLink === false) succeeds with non-blocking warning", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor());
    const unlinkedDrake = env.addActor(
      makeSteedNpc({
        id: "steedUnlinked001",
        name: "Young Zephyr Drake",
        creatureType: "dragon",
        actorLink: false,
        isOwner: true,
      })
    );

    const validation = validateSteedAssignment(rider, unlinkedDrake);
    assert.equal(validation.valid, true);
    assert.equal(validation.warnings.length, 1);
    assert.equal(validation.warnings[0].key, "OOD_DK.Notifications.UnlinkedTokenWarning");

    const res = await assignSteed(rider, unlinkedDrake);
    assert.equal(res.ok, true);
    assert.equal(getLinkedSteedUuid(rider), unlinkedDrake.uuid);
    assert.equal(env.notifications.warn.length, 1);
    assert.ok(env.notifications.warn[0].includes("Link Actor Data"));
    assert.equal(env.notifications.error.length, 0);

    const widgetCtx = prepareSteedWidgetContext(rider);
    assert.equal(widgetCtx.steed.unlinkedToken, true);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: Drag-and-drop assigns owned NPC and rejects unowned NPC with error notification", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor());
    const ownedHorse = env.addActor(
      makeSteedNpc({ id: "dropOwnedHorse01", name: "Warhorse", creatureType: "beast", isOwner: true })
    );
    const unownedHorse = env.addActor(
      makeSteedNpc({ id: "dropUnownedHrs01", name: "Enemy Warhorse", creatureType: "beast", isOwner: false })
    );
    const ownedHumanoid = env.addActor(
      makeSteedNpc({ id: "dropOwnedHum0001", name: "Squire", creatureType: "humanoid", isOwner: true })
    );

    const makeDropEvent = (payload) => ({
      dataTransfer: {
        getData: (mime) => (mime === "text/plain" ? JSON.stringify(payload) : ""),
      },
    });

    // 1. Unowned NPC drop -> error notification, NOT assigned
    const resUnowned = await handleSteedDrop(
      rider,
      makeDropEvent({ type: "Actor", uuid: unownedHorse.uuid })
    );
    assert.equal(resUnowned.ok, false);
    assert.equal(resUnowned.reasonKey, "OOD_DK.Notifications.NotOwner");
    assert.equal(getLinkedSteedUuid(rider), null);
    assert.equal(env.notifications.error.length, 1);

    // 2. Owned humanoid drop -> rejected by creature type filter
    const resHumanoid = await handleSteedDrop(
      rider,
      makeDropEvent({ type: "Actor", uuid: ownedHumanoid.uuid })
    );
    assert.equal(resHumanoid.ok, false);
    assert.equal(resHumanoid.reasonKey, "OOD_DK.Notifications.InvalidCreatureType");
    assert.equal(getLinkedSteedUuid(rider), null);

    // 3. Owned valid Beast drop -> succeeds immediately
    const resOwned = await handleSteedDrop(
      rider,
      makeDropEvent({ type: "Actor", uuid: ownedHorse.uuid })
    );
    assert.equal(resOwned.ok, true);
    assert.equal(getLinkedSteedUuid(rider), ownedHorse.uuid);

    // 4. SteedPickerApp selecting owned humanoid with includeAllOwned=true succeeds
    const picker = new SteedPickerApp({ actor: rider, includeAllOwned: true });
    let closed = false;
    picker.close = async () => {
      closed = true;
    };
    await SteedPickerApp._onSelectSteed.call(picker, {}, {
      dataset: { steedUuid: ownedHumanoid.uuid },
    });
    assert.equal(getLinkedSteedUuid(rider), ownedHumanoid.uuid);
    assert.equal(closed, true);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: techniqueAbility lock ('auto' / 'str' / 'dex') updates computeTechniqueMod and roll data", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerRollData();
    const rider = env.addActor(makeDragonKnightActor({ str: 18, dex: 14 })); // STR +4, DEX +2

    assert.equal(getTechniqueAbilityPreference(rider), "auto");
    assert.equal(computeTechniqueMod(rider), 4);
    assert.equal(rider.getRollData().dragonKnight.techniqueMod, 4);

    await setTechniqueAbilityPreference(rider, "dex");
    assert.equal(getTechniqueAbilityPreference(rider), "dex");
    assert.equal(computeTechniqueMod(rider), 2);
    assert.equal(rider.getRollData().dragonKnight.techniqueMod, 2);
    assert.equal(buildDragonKnightRollData(rider).techniqueMod, 2);

    await setTechniqueAbilityPreference(rider, "str");
    assert.equal(getTechniqueAbilityPreference(rider), "str");
    assert.equal(computeTechniqueMod(rider), 4);

    // Swap stats so DEX (+5) > STR (+1)
    rider.system.abilities.str = { value: 12, mod: 1 };
    rider.system.abilities.dex = { value: 20, mod: 5 };
    assert.equal(computeTechniqueMod(rider), 1, "Locked to STR must stay +1 even when DEX is +5");

    await setTechniqueAbilityPreference(rider, "auto");
    assert.equal(computeTechniqueMod(rider), 5, "Auto mode must pick higher modifier (+5)");
  } finally {
    env.cleanup();
  }
});

test("Phase 3: Sheet integration renders only for Dragon Knights, is idempotent, and syncs on steed update", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerSheetIntegration();

    const dkRider = env.addActor(makeDragonKnightActor({ id: "dkSheetRider0001" }));
    dkRider.sheet.rendered = true;
    const steed = env.addActor(makeSteedNpc({ id: "dkSheetSteed0001" }));
    await assignSteed(dkRider, steed, { silent: true });

    // Non-Dragon Knight Fighter
    const champion = env.addActor({
      _id: "championFighter1",
      name: "Champion",
      type: "character",
      isOwner: true,
      items: [
        { _id: "clsFgt0000000002", name: "Fighter", type: "class", system: { identifier: "fighter", levels: 5 } },
        { _id: "subChm0000000001", name: "Champion", type: "subclass", system: { identifier: "champion", classIdentifier: "fighter" } },
      ],
    });
    assert.equal(isDragonKnight(dkRider), true);
    assert.equal(isDragonKnight(champion), false);
    assert.equal(getFighterLevel(dkRider), 3);

    const buildSheetHtml = () => {
      const root = new MockElement("div", { class: "sheet-body" });
      const featuresTab = new MockElement("section", { class: "tab", "data-tab": "features" });
      root.appendChild(featuresTab);
      return { root, featuresTab };
    };

    // Champion gets NO widget
    const champDom = buildSheetHtml();
    await onRenderCharacterActorSheet({ document: champion, isEditable: true }, champDom.root);
    assert.equal(champDom.featuresTab.querySelectorAll("[data-ood-dk-widget]").length, 0);

    // Dragon Knight gets 1 widget, and repeated renders never duplicate it
    const dkDom = buildSheetHtml();
    await onRenderCharacterActorSheet({ document: dkRider, isEditable: true }, dkDom.root);
    await onRenderCharacterActorSheet({ document: dkRider, isEditable: true }, dkDom.root);
    assert.equal(dkDom.featuresTab.querySelectorAll("[data-ood-dk-widget]").length, 1);

    // Updating linked steed re-renders open rider sheet
    const beforeRenders = dkRider.renderCount;
    rerenderLinkedRiders(steed);
    assert.equal(dkRider.renderCount, beforeRenders + 1);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: Mounted toggle manages Knight of the Saddle v14 Active Effect for Lv 15+ as non-GM Player", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const lv14 = env.addActor(makeDragonKnightActor({ id: "riderLv140000001", level: 14 }));
    const lv15 = env.addActor(makeDragonKnightActor({ id: "riderLv150000001", level: 15 }));

    // Below Lv 15: flag toggles, no Initiative Active Effect created
    await setMounted(lv14, true);
    assert.equal(isMounted(lv14), true);
    assert.equal(findKnightOfTheSaddleEffect(lv14), null);

    // Lv 15+: creates v14 ActiveEffect with system.changes (+@prof to system.attributes.init.bonus)
    await setMounted(lv15, true);
    assert.equal(isMounted(lv15), true);
    const eff = findKnightOfTheSaddleEffect(lv15);
    assert.ok(eff, "Lv 15 mounted Dragon Knight must have Knight of the Saddle Active Effect");
    assert.equal(eff.disabled, false);
    assert.deepEqual(eff.system.changes, [
      {
        key: "system.attributes.init.bonus",
        value: "@prof",
        type: "add",
        priority: null,
        phase: "initial",
      },
    ]);

    // Dismounting removes the effect cleanly
    await setMounted(lv15, false);
    assert.equal(isMounted(lv15), false);
    assert.equal(findKnightOfTheSaddleEffect(lv15), null);

    // Clearing steed while mounted also clears mounted flag and effect
    const steed = env.addActor(makeSteedNpc());
    await assignSteed(lv15, steed, { silent: true });
    await setMounted(lv15, true);
    assert.ok(findKnightOfTheSaddleEffect(lv15));
    await clearSteed(lv15, { silent: true });
    assert.equal(isMounted(lv15), false);
    assert.equal(findKnightOfTheSaddleEffect(lv15), null);
  } finally {
    env.cleanup();
  }
});

test("Phase 3: getSteedMeleeAttacks finds melee attacks on weapons/feats and ignores ranged attacks", () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const steed = env.addActor(
      makeSteedNpc({
        meleeAttacks: [
          {
            _id: "wpnRend000000001",
            name: "Rend",
            type: "weapon",
            system: {
              activities: {
                actRend000000001: {
                  _id: "actRend000000001",
                  type: "attack",
                  name: "Rend",
                  attack: { type: { value: "melee", classification: "weapon" } },
                },
              },
            },
          },
          {
            _id: "wpnSpit000000001",
            name: "Wind Spit",
            type: "weapon",
            system: {
              activities: {
                actSpit000000001: {
                  _id: "actSpit000000001",
                  type: "attack",
                  name: "Wind Spit",
                  attack: { type: { value: "ranged", classification: "weapon" } },
                },
              },
            },
          },
          {
            _id: "featTail00000001",
            name: "Tail Lash",
            type: "feat",
            system: {
              activities: {
                actTail000000001: {
                  _id: "actTail000000001",
                  type: "attack",
                  name: "Tail Lash",
                  attack: { type: { value: "melee", classification: "weapon" } },
                },
              },
            },
          },
        ],
      })
    );

    const attacks = getSteedMeleeAttacks(steed);
    assert.deepEqual(
      attacks.map((a) => a.name),
      ["Rend", "Tail Lash"]
    );
  } finally {
    env.cleanup();
  }
});
