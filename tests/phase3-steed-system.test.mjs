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
  MockApplicationV2,
  MockHandlebarsApplicationMixin,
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
  getActorFeatureByIdentifier,
} from "../scripts/steed-manager.mjs";
import {
  registerRollData,
  buildSteedRollData,
  buildDragonKnightRollData,
  applyDragonKnightRollData,
} from "../scripts/roll-data.mjs";
import {
  buildSteedPickerContext,
  createSteedPickerAppClass,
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

    // Lv 15+: creates v14 ActiveEffect with system.changes (+@prof to system.attributes.init.roll.bonus)
    await setMounted(lv15, true);
    assert.equal(isMounted(lv15), true);
    const eff = findKnightOfTheSaddleEffect(lv15);
    assert.ok(eff, "Lv 15 mounted Dragon Knight must have Knight of the Saddle Active Effect");
    assert.equal(eff.disabled, false);
    assert.deepEqual(eff.system.changes, [
      {
        key: "system.attributes.init.roll.bonus",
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

test("Phase 3 regression (RT-3): Rejects Compendium actors & index stubs and unwraps synthetic Token Actors to World Actor", async () => {
  const env = createFoundryEnvironment({ isGM: true });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt3Rider00000001" }));
    const compDrake = env.addCompendiumActor(
      "ood-dragon-knight.dragon-knight-actors",
      makeSteedNpc({
        id: "compDrake0000001",
        name: "Young Zephyr Drake",
        creatureType: "dragon",
        isOwner: true,
      })
    );

    // 1. Dragging a Compendium actor must be rejected with CompendiumActorNotAllowed
    const dropCompendium = await handleSteedDrop(rider, {
      dataTransfer: {
        getData: (mime) =>
          mime === "text/plain"
            ? JSON.stringify({ type: "Actor", uuid: compDrake.uuid })
            : "",
      },
    });
    assert.equal(dropCompendium.ok, false);
    assert.equal(dropCompendium.reasonKey, "OOD_DK.Notifications.CompendiumActorNotAllowed");
    assert.equal(getLinkedSteedUuid(rider), null);

    // 2. Even if a Compendium UUID is written directly to flags, getLinkedSteed rejects the bare index stub
    await rider.setFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID, compDrake.uuid);
    assert.equal(getLinkedSteed(rider), null);

    // 3. Dropping or assigning a synthetic Token Actor unwraps to its World base Actor UUID
    const worldHorse = env.addActor(
      makeSteedNpc({ id: "worldHorse000001", name: "Warhorse", creatureType: "beast", isOwner: true })
    );
    const synthTokenActor = env.addTokenActor(worldHorse, {
      sceneId: "scene00000000001",
      tokenId: "token00000000001",
      isOwner: true,
    });
    assert.ok(synthTokenActor.uuid.startsWith("Scene."));

    const dropSynth = await handleSteedDrop(rider, {
      dataTransfer: {
        getData: (mime) =>
          mime === "text/plain"
            ? JSON.stringify({ type: "Actor", uuid: synthTokenActor.uuid })
            : "",
      },
    });
    assert.equal(dropSynth.ok, true);
    assert.equal(
      getLinkedSteedUuid(rider),
      worldHorse.uuid,
      "Must store persistent World Actor UUID, never scene-bound synthetic Token UUID"
    );
  } finally {
    env.cleanup();
  }
});

test("Phase 3 regression (C4/RT-4): Widget click & change listeners stop propagation so enclosing ActorSheetV2 <form> never intercepts them", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt4Rider00000001" }));
    const steed = env.addActor(makeSteedNpc({ id: "rt4Steed00000001" }));
    await assignSteed(rider, steed, { silent: true });

    // Override template element creation to include real child controls matching steed-widget.hbs
    const origCreateElement = globalThis.document.createElement.bind(globalThis.document);
    globalThis.document.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (String(tag).toLowerCase() === "template") {
        const panel = new MockElement("section", {
          class: "ood-dk-steed-panel",
          "data-ood-dk-widget": "",
        });
        panel.appendChild(new MockElement("input", { "data-ood-dk-mounted": "", checked: false }));
        panel.appendChild(new MockElement("select", { "data-ood-dk-technique-ability": "", value: "dex" }));
        panel.appendChild(new MockElement("button", { "data-ood-dk-action": "open-steed" }));
        panel.appendChild(new MockElement("button", { "data-ood-dk-action": "clear-steed" }));
        Object.defineProperty(el, "innerHTML", { set() {}, get: () => "" });
        el.content = { firstElementChild: panel };
      }
      return el;
    };

    const formRoot = new MockElement("form");
    const featuresTab = new MockElement("section", { class: "tab", "data-tab": "features" });
    formRoot.appendChild(featuresTab);

    let formChanges = 0;
    let formClicks = 0;
    formRoot.addEventListener("change", () => formChanges++);
    formRoot.addEventListener("click", () => formClicks++);

    await onRenderCharacterActorSheet({ document: rider, isEditable: true }, formRoot);

    const mountedInput = featuresTab.querySelector("[data-ood-dk-mounted]");
    mountedInput.checked = true;
    mountedInput.dispatchEvent({ type: "change" });

    const abilitySelect = featuresTab.querySelector("[data-ood-dk-technique-ability]");
    abilitySelect.value = "dex";
    abilitySelect.dispatchEvent({ type: "change" });

    const openBtn = featuresTab.querySelector('[data-ood-dk-action="open-steed"]');
    openBtn.dispatchEvent({ type: "click" });

    assert.equal(formChanges, 0, "change events from widget controls must not bubble to ActorSheetV2 <form>");
    assert.equal(formClicks, 0, "click events from widget buttons must not bubble to ApplicationV2 action handler");
  } finally {
    env.cleanup();
  }
});

test("Phase 3 regression (RT-8): Roll data cloning survives circular dnd5e DataModels/Sets/Proficiency and guards against re-entrancy", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerRollData();
    const rider = env.addActor(makeDragonKnightActor({ id: "rt8Rider00000001", prof: 3 }));
    const steed = env.addActor(makeSteedNpc({ id: "rt8Steed00000001", str: 18 }));

    // Inject circular DataModel .parent references, Sets, and Proficiency-like class objects
    class MockProficiency {
      constructor(flat) {
        this.flat = flat;
        this.parent = steed;
      }
    }
    steed.system.attributes.parent = steed;
    steed.system.attributes.tags = new Set(["mount", "bonded"]);
    steed.system.details.parent = steed;
    steed.system.abilities.str.parent = steed;
    steed.system.abilities.str.prof = new MockProficiency(2);

    await assignSteed(rider, steed, { silent: true });

    const rollData = rider.getRollData();
    assert.equal(rollData.steed.abilities.str.mod, 4);
    assert.equal(rollData.steed.abilities.str.prof, 2);
    assert.equal(rollData.dragonKnight.trampleDC, 15);
    assert.equal(rollData.steed.attributes.parent, undefined, "Circular .parent must be stripped");

    // Verify re-entrancy guard prevents infinite recursion when getRollData invokes applyDragonKnightRollData indirectly
    const fakeRecursiveActor = {
      uuid: "Actor.recursive0000001",
      get flags() {
        return {};
      },
      system: {
        abilities: {
          get str() {
            // Re-enter applyDragonKnightRollData mid-build
            const nested = applyDragonKnightRollData(fakeRecursiveActor, {});
            assert.equal(nested.steed.abilities.str.mod, 0);
            return { value: 16, mod: 3 };
          },
          dex: { value: 10, mod: 0 },
        },
        attributes: { prof: 2 },
      },
    };
    const outer = applyDragonKnightRollData(fakeRecursiveActor, {});
    assert.equal(outer.dragonKnight.techniqueMod, 3);
  } finally {
    env.cleanup();
  }
});

test("Phase 3 regression (RT-9): Overlapping async onRenderCharacterActorSheet calls abort stale renders", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt9Rider00000001" }));
    const root = new MockElement("div", { class: "sheet-body" });
    const featuresTab = new MockElement("section", { class: "tab", "data-tab": "features" });
    root.appendChild(featuresTab);

    // Control template resolution order: render #1 resolves AFTER render #2
    const resolvers = [];
    env.foundry.applications.handlebars.renderTemplate = (_path, _data) =>
      new Promise((resolve) => {
        resolvers.push(resolve);
      });

    const p1 = onRenderCharacterActorSheet({ document: rider, isEditable: true }, root);
    const p2 = onRenderCharacterActorSheet({ document: rider, isEditable: true }, root);

    // Resolve newer render (#2) first, then older render (#1)
    resolvers[1]("<div>NEW_WIDGET</div>");
    await p2;
    assert.equal(featuresTab.querySelectorAll("[data-ood-dk-widget]").length, 1);
    assert.ok(featuresTab.querySelector("[data-ood-dk-widget]").innerHTML.includes("NEW_WIDGET"));

    resolvers[0]("<div>STALE_WIDGET</div>");
    await p1;
    const widgets = featuresTab.querySelectorAll("[data-ood-dk-widget]");
    assert.equal(widgets.length, 1);
    assert.ok(
      widgets[0].innerHTML.includes("NEW_WIDGET"),
      "Stale async render must not overwrite newer widget"
    );
  } finally {
    env.cleanup();
  }
});

test("Phase 3 regression (RT-12/RT-14): SteedPickerApp calls super._onRender, filters in-place on input, and reuses open instances", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt12Rider0000001" }));
    const horse = env.addActor(
      makeSteedNpc({ id: "rt12Horse0000001", name: "Warhorse", creatureType: "beast", isOwner: true })
    );
    const drake = env.addActor(
      makeSteedNpc({ id: "rt12Drake0000001", name: "Young Zephyr Drake", creatureType: "dragon", isOwner: true })
    );

    // Build SteedPickerApp against the live MockApplicationV2 installed by createFoundryEnvironment
    const LiveSteedPickerApp = createSteedPickerAppClass(
      MockHandlebarsApplicationMixin(MockApplicationV2)
    );

    const app1 = LiveSteedPickerApp.open(rider);
    // Wait for initial render() promise tick
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(app1.superOnRenderCalls, 1, "SteedPickerApp._onRender must call super._onRender");
    assert.equal(app1.renderCalls, 1);

    // Calling open() again for the same actor must reuse the open instance (no duplicate window)
    const app2 = LiveSteedPickerApp.open(rider);
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(app2, app1, "SteedPickerApp.open must reuse existing open instance");
    assert.equal(app1.renderCalls, 2);

    // Populate mock DOM with search input + picker list items + footer and re-run _onRender
    const searchInput = new MockElement("input", { "data-picker-search": "" });
    const listEl = new MockElement("div", { class: "ood-dk-picker-list" });
    const horseBtn = new MockElement("button", {
      class: "ood-dk-picker-item",
      "data-steed-uuid": horse.uuid,
      "data-steed-name": horse.name,
    });
    const drakeBtn = new MockElement("button", {
      class: "ood-dk-picker-item",
      "data-steed-uuid": drake.uuid,
      "data-steed-name": drake.name,
    });
    const footerEl = new MockElement("footer", { class: "ood-dk-picker-footer" });
    listEl.appendChild(horseBtn);
    listEl.appendChild(drakeBtn);
    app1.element.appendChild(searchInput);
    app1.element.appendChild(listEl);
    app1.element.appendChild(footerEl);

    await app1._onRender({}, {});
    const rendersBeforeInput = app1.renderCalls;

    // Typing "zephyr" must filter in-place without calling render()
    searchInput.value = "zephyr";
    searchInput.dispatchEvent({ type: "input" });
    assert.equal(app1.renderCalls, rendersBeforeInput, "Typing in search box must NOT trigger full render()");
    assert.equal(horseBtn.hidden, true, "Non-matching steed item must be hidden in-place");
    assert.equal(drakeBtn.hidden, false, "Matching steed item must stay visible");

    // Zero-match query inserts empty message BEFORE footer (never below footer)
    searchInput.value = "zzznomatch";
    searchInput.dispatchEvent({ type: "input" });
    const emptyEl = app1.element.querySelector("[data-picker-filter-empty]");
    assert.ok(emptyEl, "Zero-match search must render empty-state message");
    assert.equal(emptyEl.hidden, false);
    assert.ok(
      app1.element.children.indexOf(emptyEl) < app1.element.children.indexOf(footerEl),
      "Empty filter message must appear before .ood-dk-picker-footer"
    );

    // Clearing search restores both items and hides empty message in-place
    searchInput.value = "";
    searchInput.dispatchEvent({ type: "input" });
    assert.equal(horseBtn.hidden, false);
    assert.equal(drakeBtn.hidden, false);
    assert.equal(emptyEl.hidden, true);

    await app1.close();
    assert.equal(env.appInstances.has(app1.id), false);
  } finally {
    env.cleanup();
  }
});

test("Phase 3 regression (RT-13): getActorFeatureByIdentifier prefers feat:identifier over non-feat items", () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor({
      _id: "rt13Rider0000001",
      name: "Rider",
      type: "character",
      isOwner: true,
      items: [
        {
          _id: "wpnShadow0000001",
          name: "Mounted Techniques Manual",
          type: "weapon",
          system: { identifier: "mounted-techniques" },
        },
        {
          _id: "featRealPool0001",
          name: "Mounted Techniques",
          type: "feat",
          system: { identifier: "mounted-techniques" },
        },
      ],
    });

    const resolved = getActorFeatureByIdentifier(rider, "mounted-techniques");
    assert.ok(resolved);
    assert.equal(resolved.id, "featRealPool0001", "Must resolve feat:mounted-techniques, not shadowing weapon item");
    assert.equal(resolved.type, "feat");
  } finally {
    env.cleanup();
  }
});

test("Phase 3 regression: Steed updates, ActiveEffects, and world ready call rider.reset(), and non-Actor drops bubble past the steed panel", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const {
      onSteedActiveEffectChange,
      refreshAllDragonKnights,
    } = await import("../scripts/sheet-integration.mjs");

    const rider = env.addActor(makeDragonKnightActor({ id: "resetRider000001" }));
    const steed = env.addActor(makeSteedNpc({ id: "resetSteed000001", hp: 20, maxHp: 20 }));
    steed.system.attributes.hp.effectiveMax = 25; // e.g. Aid spell

    let resetCalls = 0;
    rider.reset = () => {
      resetCalls++;
    };

    // 1. assignSteed calls rider.reset()
    await assignSteed(rider, steed, { silent: true });
    assert.equal(resetCalls, 1, "assignSteed must call rider.reset() so Trample save.dc.value recalculates");

    // 2. rerenderLinkedRiders calls rider.reset() even when rider.sheet.rendered is false
    rider.sheet.rendered = false;
    rerenderLinkedRiders(steed);
    assert.equal(resetCalls, 2, "Steed update must call rider.reset() even when rider sheet is closed");

    // 3. Steed ActiveEffect change (direct or transferred via item) triggers rider.reset()
    onSteedActiveEffectChange({ parent: steed });
    assert.equal(resetCalls, 3, "Direct steed ActiveEffect change must reset linked rider");
    onSteedActiveEffectChange({ parent: { documentName: "Item", parent: steed } });
    assert.equal(resetCalls, 4, "Transferred item ActiveEffect on steed must reset linked rider");

    // 4. refreshAllDragonKnights (world ready sync) calls rider.reset()
    refreshAllDragonKnights();
    assert.equal(resetCalls, 5, "refreshAllDragonKnights must reset linked Dragon Knights after world load");

    // 5. effectiveMax is reflected in widget, picker, and roll data
    assert.equal(prepareSteedWidgetContext(rider).steed.hp.max, 25);
    assert.equal(buildSteedPickerContext(rider).steeds[0].hpLabel, "HP 20/25");
    assert.equal(buildSteedRollData(rider).attributes.hp.max, 25);

    // 6. SteedPickerApp strips custom options (actor/includeAllOwned/searchQuery) from super(options)
    //    and sets inline display:none on .ood-dk-picker-list during zero-match search
    const LivePicker = createSteedPickerAppClass(MockHandlebarsApplicationMixin(MockApplicationV2));
    const picker = new LivePicker({ actor: rider, includeAllOwned: true, searchQuery: "zzznomatch" });
    assert.equal("actor" in picker.options, false, "Must not leak Actor5e instance into ApplicationV2 options");
    assert.equal("includeAllOwned" in picker.options, false);
    assert.equal("searchQuery" in picker.options, false);
    await picker.render();
    const listEl = new MockElement("div", { class: "ood-dk-picker-list" });
    listEl.appendChild(
      new MockElement("button", {
        class: "ood-dk-picker-item",
        "data-steed-uuid": steed.uuid,
        "data-steed-name": steed.name,
      })
    );
    picker.element.appendChild(listEl);
    picker._applySearchFilter(picker.element);
    assert.equal(listEl.hidden, true);
    assert.equal(listEl.style.display, "none", "Zero-match search must set display:none on flex picker list");

    // 7. Dropping a non-Actor/non-Token (e.g. an Item) onto the widget panel MUST bubble to CharacterActorSheet
    const origCreateElement = globalThis.document.createElement.bind(globalThis.document);
    globalThis.document.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (String(tag).toLowerCase() === "template") {
        const panel = new MockElement("section", {
          class: "ood-dk-steed-panel is-drag-over",
          "data-ood-dk-widget": "",
        });
        Object.defineProperty(el, "innerHTML", { set() {}, get: () => "" });
        el.content = { firstElementChild: panel };
      }
      return el;
    };

    const sheetRoot = new MockElement("form");
    const featuresTab = new MockElement("section", { class: "tab", "data-tab": "features" });
    sheetRoot.appendChild(featuresTab);

    let bubbledDrops = 0;
    sheetRoot.addEventListener("drop", () => {
      bubbledDrops++;
    });

    await onRenderCharacterActorSheet({ document: rider, isEditable: true }, sheetRoot);
    const panel = featuresTab.querySelector("[data-ood-dk-widget]");

    // Item drop bubbles to sheetRoot
    panel.dispatchEvent({
      type: "drop",
      dataTransfer: {
        getData: (mime) =>
          mime === "text/plain" ? JSON.stringify({ type: "Item", uuid: "Item.feat0001" }) : "",
      },
    });
    assert.equal(bubbledDrops, 1, "Item drops over the steed panel must bubble to CharacterActorSheet");
    assert.equal(panel.classList.contains("is-drag-over"), false);

    // Actor drop is intercepted by the steed panel and does NOT bubble to Polymorph/_onDropActor
    panel.dispatchEvent({
      type: "drop",
      dataTransfer: {
        getData: (mime) =>
          mime === "text/plain" ? JSON.stringify({ type: "Actor", uuid: steed.uuid }) : "",
      },
    });
    assert.equal(bubbledDrops, 1, "Actor drops on the steed panel must not bubble to _onDropActor");
  } finally {
    env.cleanup();
  }
});

