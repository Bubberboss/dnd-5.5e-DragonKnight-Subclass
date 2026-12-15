/**
 * Phase 4 verification tests: All Feature Automations, End-to-End main.mjs Lifecycle,
 * and strict Non-GM Player Permission Tests (`game.user.isGM = false`).
 *
 * The mock environment throws a PermissionError on any mutation of an unowned
 * Actor, Item, or ChatMessage when `game.user.isGM === false`.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  createFoundryEnvironment,
  makeDragonKnightActor,
  makeSteedNpc,
  MockElement,
} from "./helpers/foundry-mock.mjs";
import {
  ACTIVITY_ROLES,
  CHAT_ACTIONS,
  FLAGS,
  MODULE_ID,
} from "../scripts/constants.mjs";
import {
  assignSteed,
  findKnightOfTheSaddleEffect,
  getLinkedSteedUuid,
  setMounted,
  syncKnightOfTheSaddleEffect,
} from "../scripts/steed-manager.mjs";
import {
  registerAutomations,
  onPreUseActivity,
  onPostUseActivity,
  onRestCompleted,
  onRollInitiative,
  onCombatRecovery,
  onClassOrSubclassItemChange,
  onRenderChatMessageHTML,
  handleTrampleAttackAction,
  handleRestoreSteedPostUse,
  handleApplyRestoreInitialAction,
  handleCompleteRecoveryAction,
  handleSubjugationPostUse,
  handleSubjugationRollAction,
  handleSubjugationAssignAction,
  handleSecondWindRestoration,
  evaluateSubjugationTarget,
  getEligibleMountsLimits,
  getItemUsesInfo,
  hasNativeItemUsesConsumption,
  isResourceConsumptionEnabled,
} from "../scripts/automations.mjs";
import { initializeModule, onReady, createModuleApi } from "../scripts/main.mjs";

test("Phase 4 (Non-GM): Trample posts chat button, auto-triggers 1 melee attack, and opens DialogV2 picker for multiple melee attacks", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ level: 5 }));
    const trampleItem = rider.items.get("itmTrample000001");
    const trampleAct = trampleItem.system.activities.get("actTrample000001");

    // 1. Single melee attack steed (Young Zephyr Drake with Rend)
    const drake = env.addActor(
      makeSteedNpc({
        id: "trampleDrake0001",
        name: "Young Zephyr Drake",
        creatureType: "dragon",
        str: 16,
        isOwner: true,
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
        ],
      })
    );
    await assignSteed(rider, drake, { silent: true });

    const postRes = await onPostUseActivity(trampleAct, {}, {});
    assert.equal(postRes.ok, true);
    assert.ok(postRes.message, "Trample must post a follow-up chat message");
    assert.ok(postRes.message.content.includes("Roll Young Zephyr Drake&#39;s Melee Attack"));
    assert.equal(postRes.message.getFlag(MODULE_ID, FLAGS.CHAT_CARD).steedUuid, drake.uuid);

    // Clicking button triggers Rend directly without opening DialogV2
    const clickSingle = await handleTrampleAttackAction(postRes.message);
    assert.equal(clickSingle.ok, true);
    assert.equal(clickSingle.mode, "direct");
    assert.equal(clickSingle.triggered.name, "Rend");
    assert.equal(
      drake.items.get("wpnRend000000001").system.activities.get("actRend000000001").useCalls.length,
      1
    );
    assert.equal(env.DialogV2.calls.length, 0);

    // 2. Multiple melee attacks steed (Griffon with Beak + Claws) -> opens DialogV2 picker
    const griffon = env.addActor(
      makeSteedNpc({
        id: "trampleGrif00001",
        name: "Griffon",
        creatureType: "monstrosity",
        str: 18,
        isOwner: true,
        meleeAttacks: [
          {
            _id: "wpnBeak000000001",
            name: "Beak",
            type: "weapon",
            system: {
              activities: {
                actBeak000000001: {
                  _id: "actBeak000000001",
                  type: "attack",
                  name: "Beak",
                  attack: { type: { value: "melee", classification: "weapon" } },
                },
              },
            },
          },
          {
            _id: "wpnClaws00000001",
            name: "Claws",
            type: "weapon",
            system: {
              activities: {
                actClaws00000001: {
                  _id: "actClaws00000001",
                  type: "attack",
                  name: "Claws",
                  attack: { type: { value: "melee", classification: "weapon" } },
                },
              },
            },
          },
        ],
      })
    );
    await assignSteed(rider, griffon, { silent: true });

    const postMulti = await onPostUseActivity(trampleAct, {}, {});
    assert.equal(postMulti.ok, true);

    // Simulate player picking the second attack ("Claws") in DialogV2
    env.DialogV2.queueResult("attack-1");
    const clickMulti = await handleTrampleAttackAction(postMulti.message);
    assert.equal(clickMulti.ok, true);
    assert.equal(clickMulti.mode, "picker");
    assert.equal(clickMulti.triggered.name, "Claws");
    assert.equal(env.DialogV2.calls.length, 1);
    assert.equal(
      griffon.items.get("wpnClaws00000001").system.activities.get("actClaws00000001").useCalls.length,
      1
    );

    // 3. Steed with 0 melee attacks warns gracefully
    const peacefulSteed = env.addActor(
      makeSteedNpc({ id: "tramplePeace0001", name: "Pony", meleeAttacks: [], isOwner: true })
    );
    await assignSteed(rider, peacefulSteed, { silent: true });
    const postZero = await onPostUseActivity(trampleAct, {}, {});
    const clickZero = await handleTrampleAttackAction(postZero.message);
    assert.equal(clickZero.ok, false);
    assert.equal(clickZero.reason, "no-attacks");
    assert.ok(env.notifications.warn.some((m) => m.includes("no melee attack")));
  } finally {
    env.cleanup();
  }
});

test("Phase 4 (Non-GM): Bonded Steed Long Rest Temp HP grants Math.max(currentTemp, fighterLevel) at Lv 7+ only", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    // Fighter Lv 6 -> no-op on Long Rest
    const lv6 = env.addActor(makeDragonKnightActor({ id: "bondedLv60000001", level: 6 }));
    const horse6 = env.addActor(makeSteedNpc({ id: "bondedHrs6000001", tempHp: 0, isOwner: true }));
    await assignSteed(lv6, horse6, { silent: true });

    const resLv6 = await onRestCompleted(lv6, { longRest: true });
    assert.equal(resLv6.bondedSteed, undefined);
    assert.equal(horse6.system.attributes.hp.temp, 0);

    // Fighter Lv 7 -> Short Rest is no-op; Long Rest grants 7 Temp HP
    const lv7 = env.addActor(makeDragonKnightActor({ id: "bondedLv70000001", level: 7 }));
    const horse7 = env.addActor(makeSteedNpc({ id: "bondedHrs7000001", tempHp: 3, isOwner: true }));
    await assignSteed(lv7, horse7, { silent: true });

    const resShort = await onRestCompleted(lv7, { longRest: false, type: "short" });
    assert.equal(resShort.bondedSteed, undefined);
    assert.equal(horse7.system.attributes.hp.temp, 3);

    const resLong = await onRestCompleted(lv7, { longRest: true, type: "long" });
    assert.equal(resLong.bondedSteed.ok, true);
    assert.equal(resLong.bondedSteed.newTemp, 7);
    assert.equal(horse7.system.attributes.hp.temp, 7);

    // If steed already has higher Temp HP (e.g. 12 > Fighter Lv 7), preserve 12
    await horse7.update({ "system.attributes.hp.temp": 12 });
    const resHigher = await onRestCompleted(lv7, { longRest: true });
    assert.equal(resHigher.bondedSteed.newTemp, 12);
    assert.equal(horse7.system.attributes.hp.temp, 12);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 (Non-GM): Restoring Your Tamed Steed posts reusable chat buttons for 1 HP + unconscious and 1-minute recovery", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ level: 3 }));
    // Odd maxHp (19) verifies Math.floor(19 / 2) === 9
    const warhorse = env.addActor(
      makeSteedNpc({ id: "restoreHorse0001", name: "Warhorse", hp: 0, maxHp: 19, isOwner: true })
    );
    await assignSteed(rider, warhorse, { silent: true });

    const subdueItem = rider.items.get("itmSubdueTam0001");
    const restoreAct = subdueItem.system.activities.get("actRestoreSt0001");

    const triggerRes = await onPostUseActivity(restoreAct, {}, {});
    assert.equal(triggerRes.ok, true);
    assert.equal(triggerRes.halfHp, 9);
    // Does not auto-mutate steed before clicking the chat button
    assert.equal(warhorse.system.attributes.hp.value, 0);
    assert.equal(warhorse.statuses.has("unconscious"), false);
    assert.ok(triggerRes.message);
    assert.ok(triggerRes.message.content.includes(CHAT_ACTIONS.APPLY_RESTORE_INITIAL));
    assert.ok(triggerRes.message.content.includes(CHAT_ACTIONS.COMPLETE_RECOVERY));

    // Render chat card and click Set 1 HP & Unconscious button
    const cardDom = new MockElement("div");
    const initBtn = new MockElement("button", {
      "data-ood-dk-action": CHAT_ACTIONS.APPLY_RESTORE_INITIAL,
    });
    const btn = new MockElement("button", {
      "data-ood-dk-action": CHAT_ACTIONS.COMPLETE_RECOVERY,
    });
    cardDom.appendChild(initBtn);
    cardDom.appendChild(btn);
    onRenderChatMessageHTML(triggerRes.message, cardDom);
    assert.equal(initBtn.disabled, false);
    assert.equal(btn.disabled, false);

    const initRes = await handleApplyRestoreInitialAction(triggerRes.message, initBtn);
    assert.equal(initRes.ok, true);
    assert.equal(warhorse.system.attributes.hp.value, 1);
    assert.equal(warhorse.statuses.has("unconscious"), true);
    assert.equal(initBtn.disabled, false, "Button must stay enabled after click (native Foundry behavior)");

    // Complete recovery
    const recRes = await handleCompleteRecoveryAction(triggerRes.message, btn);
    assert.equal(recRes.ok, true);
    assert.equal(recRes.hp, 9);
    assert.equal(warhorse.system.attributes.hp.value, 9);
    assert.equal(warhorse.statuses.has("unconscious"), false);
    assert.equal(btn.disabled, false, "Recovery button must stay enabled after click");

    // Re-clicking remains allowed (no permanent lockout)
    const secondClick = await handleCompleteRecoveryAction(triggerRes.message, btn);
    assert.equal(secondClick.ok, true);
    assert.equal(secondClick.hp, 9);
    assert.equal(btn.disabled, false);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 (Non-GM): Subjugation Helper checks Eligible Mounts table across levels 3/5/7/9/11/13, computes DC = 8 + CR, and enforces target ownership", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    // Verify Eligible Mounts table cumulative limits at every progression tier
    assert.deepEqual(getEligibleMountsLimits(3), {
      level: 3,
      maxCr: 1,
      allowFly: false,
      eligibleSpecial: [],
    });
    assert.deepEqual(getEligibleMountsLimits(5), {
      level: 5,
      maxCr: 2,
      allowFly: false,
      eligibleSpecial: [],
    });
    assert.deepEqual(getEligibleMountsLimits(7), {
      level: 7,
      maxCr: 3,
      allowFly: true,
      eligibleSpecial: ["Giant Vulture", "Hippogriff"],
    });
    assert.deepEqual(getEligibleMountsLimits(9), {
      level: 9,
      maxCr: 4,
      allowFly: true,
      eligibleSpecial: ["Giant Vulture", "Hippogriff", "Griffon", "Young Zephyr Drake"],
    });
    assert.deepEqual(getEligibleMountsLimits(11), {
      level: 11,
      maxCr: 5,
      allowFly: true,
      eligibleSpecial: [
        "Giant Vulture",
        "Hippogriff",
        "Griffon",
        "Young Zephyr Drake",
        "Zephyr Drake",
      ],
    });
    assert.deepEqual(getEligibleMountsLimits(13), {
      level: 13,
      maxCr: 6,
      allowFly: true,
      eligibleSpecial: [
        "Giant Vulture",
        "Hippogriff",
        "Griffon",
        "Young Zephyr Drake",
        "Zephyr Drake",
        "Wyvern",
      ],
    });

    const riderLv3 = env.addActor(makeDragonKnightActor({ id: "subjLv3000000001", level: 3 }));
    const riderLv7 = env.addActor(makeDragonKnightActor({ id: "subjLv7000000001", level: 7 }));
    const riderLv9 = env.addActor(makeDragonKnightActor({ id: "subjLv9000000001", level: 9 }));
    const riderLv11 = env.addActor(makeDragonKnightActor({ id: "subjLv1100000001", level: 11 }));
    const riderLv13 = env.addActor(makeDragonKnightActor({ id: "subjLv1300000001", level: 13 }));

    // Large Beast CR 1, INT 3, no fly -> eligible at Lv 3, DC = 9
    const direWolf = env.addActor(
      makeSteedNpc({
        id: "subjDireWolf0001",
        name: "Dire Wolf",
        creatureType: "beast",
        size: "lg",
        cr: 1,
        int: 3,
        flySpeed: 0,
        isOwner: false, // unowned wild target!
      })
    );
    const evalWolf = evaluateSubjugationTarget(riderLv3, direWolf);
    assert.equal(evalWolf.eligible, true);
    assert.equal(evalWolf.dc, 9);

    // Medium Beast -> fails size check
    const wolfMed = env.addActor(
      makeSteedNpc({ id: "subjMedWolf00001", name: "Wolf", creatureType: "beast", size: "med", cr: 0.25, int: 3 })
    );
    assert.equal(evaluateSubjugationTarget(riderLv3, wolfMed).checks.size.pass, false);
    assert.equal(evaluateSubjugationTarget(riderLv3, wolfMed).eligible, false);

    // Beast with INT 6 -> fails INT <= 5
    const smartBeast = env.addActor(
      makeSteedNpc({ id: "subjSmartApe0001", name: "Giant Ape", creatureType: "beast", size: "lg", cr: 1, int: 6 })
    );
    assert.equal(evaluateSubjugationTarget(riderLv3, smartBeast).checks.int.pass, false);
    assert.equal(evaluateSubjugationTarget(riderLv3, smartBeast).eligible, false);

    // Flying Beast at Lv 3 -> fails Fly Speed; at Lv 7 -> passes!
    const giantEagle = env.addActor(
      makeSteedNpc({
        id: "subjFlyBeast0001",
        name: "Giant Owl",
        creatureType: "beast",
        size: "lg",
        cr: 1,
        int: 5,
        flySpeed: 60,
      })
    );
    assert.equal(evaluateSubjugationTarget(riderLv3, giantEagle).checks.fly.pass, false);
    assert.equal(evaluateSubjugationTarget(riderLv7, giantEagle).eligible, true);

    // Hippogriff (Monstrosity, CR 1, Fly 60) -> ineligible Lv 3, eligible Lv 7
    const hippogriff = env.addActor(
      makeSteedNpc({
        id: "subjHippo0000001",
        name: "Hippogriff",
        creatureType: "monstrosity",
        size: "lg",
        cr: 1,
        int: 2,
        flySpeed: 60,
      })
    );
    assert.equal(evaluateSubjugationTarget(riderLv3, hippogriff).eligible, false);
    assert.equal(evaluateSubjugationTarget(riderLv7, hippogriff).eligible, true);

    // Young Zephyr Drake (Dragon, CR 2, INT 5, Fly 80) -> ineligible Lv 7, eligible Lv 9, DC = 10
    const youngDrake = env.addActor(
      makeSteedNpc({
        id: "subjYngDrake0001",
        name: "Young Zephyr Drake",
        creatureType: "dragon",
        size: "lg",
        cr: 2,
        int: 5,
        flySpeed: 80,
        isOwner: true,
      })
    );
    assert.equal(evaluateSubjugationTarget(riderLv7, youngDrake).eligible, false);
    const evalYoungDrake = evaluateSubjugationTarget(riderLv9, youngDrake);
    assert.equal(evalYoungDrake.eligible, true);
    assert.equal(evalYoungDrake.dc, 10);

    // Adult Zephyr Drake (Dragon, CR 5, INT 5, Fly 80) -> ineligible Lv 9, eligible Lv 11, DC = 13
    const adultDrake = env.addActor(
      makeSteedNpc({
        id: "subjAdltDrk00001",
        name: "Zephyr Drake",
        creatureType: "dragon",
        size: "lg",
        cr: 5,
        int: 5,
        flySpeed: 80,
      })
    );
    assert.equal(evaluateSubjugationTarget(riderLv9, adultDrake).eligible, false);
    const evalAdultDrake = evaluateSubjugationTarget(riderLv11, adultDrake);
    assert.equal(evalAdultDrake.eligible, true);
    assert.equal(evalAdultDrake.dc, 13);

    // Wyvern (Dragon, CR 6, INT 5, Fly 80) -> ineligible Lv 11, eligible Lv 13, DC = 14
    const wyvern = env.addActor(
      makeSteedNpc({
        id: "subjWyvern000001",
        name: "Wyvern",
        creatureType: "dragon",
        size: "lg",
        cr: 6,
        int: 5,
        flySpeed: 80,
      })
    );
    assert.equal(evaluateSubjugationTarget(riderLv11, wyvern).eligible, false);
    const evalWyvern = evaluateSubjugationTarget(riderLv13, wyvern);
    assert.equal(evalWyvern.eligible, true);
    assert.equal(evalWyvern.dc, 14);

    // End-to-end chat flow: 0 targets -> summary card
    env.game.user.targets = new Set();
    const noTargetRes = await handleSubjugationPostUse(riderLv9);
    assert.equal(noTargetRes.ok, true);
    assert.equal(noTargetRes.hasSingleTarget, false);
    assert.ok(noTargetRes.message.content.includes("Max CR: 4"));

    // End-to-end chat flow: 1 UNOWNED target -> Roll Animal Handling works, Assign warns GM needed (no permission throw!)
    env.game.user.targets = new Set([{ actor: direWolf }]);
    const unownedRes = await handleSubjugationPostUse(riderLv3);
    assert.equal(unownedRes.ok, true);
    assert.equal(unownedRes.hasSingleTarget, true);
    assert.equal(unownedRes.evaluation.dc, 9);

    const rollRes = await handleSubjugationRollAction(unownedRes.message);
    assert.equal(rollRes.ok, true);
    assert.deepEqual(riderLv3.skillRolls[0].config, { skill: "ani" });

    const assignUnowned = await handleSubjugationAssignAction(unownedRes.message);
    assert.equal(assignUnowned.ok, false);
    assert.equal(assignUnowned.reason, "not-owner");
    assert.equal(getLinkedSteedUuid(riderLv3), null);
    assert.ok(env.notifications.warn.some((m) => m.includes("Owner permission")));

    // End-to-end chat flow: 1 OWNED target -> Assign succeeds!
    env.game.user.targets = new Set([{ actor: youngDrake }]);
    const ownedRes = await handleSubjugationPostUse(riderLv9);
    const assignOwned = await handleSubjugationAssignAction(ownedRes.message);
    assert.equal(assignOwned.ok, true);
    assert.equal(getLinkedSteedUuid(riderLv9), youngDrake.uuid);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 (Non-GM): Knight of the Saddle Lv 15+ Initiative regains 1 Mounted Technique use & syncs Active Effect on level-up", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(
      makeDragonKnightActor({
        id: "kosRider00000001",
        level: 14,
        str: 20, // max 5 techniques
        mountedTechniquesSpent: 3,
      })
    );
    await setMounted(rider, true);
    assert.equal(findKnightOfTheSaddleEffect(rider), null, "No KoS effect at Lv 14");

    // Rolling Initiative at Lv 14 -> ineligible
    const initLv14 = await onRollInitiative(rider, []);
    assert.equal(initLv14.ok, false);
    assert.equal(rider.items.get("itmMountTech0001").system.uses.spent, 3);

    // Level up Fighter class to 15 while mounted -> item change hook creates Active Effect!
    const fighterClass = rider.items.get("clsFighter000001");
    fighterClass.system.levels = 15;
    await onClassOrSubclassItemChange(fighterClass);
    const eff = findKnightOfTheSaddleEffect(rider);
    assert.ok(eff, "Leveling Fighter to 15 while mounted must create Knight of the Saddle effect");

    // Rolling Initiative while mounted at Lv 15 -> regains 1 spent Mounted Technique (3 -> 2)
    const initLv15 = await onRollInitiative(rider, []);
    assert.equal(initLv15.ok, true);
    assert.equal(initLv15.regained, 1);
    assert.equal(initLv15.newSpent, 2);
    assert.equal(rider.items.get("itmMountTech0001").system.uses.spent, 2);

    // Rolling Initiative while NOT mounted -> does NOT regain
    await setMounted(rider, false);
    const initUnmounted = await onRollInitiative(rider, []);
    assert.equal(initUnmounted.ok, false);
    assert.equal(rider.items.get("itmMountTech0001").system.uses.spent, 2);

    // Rolling Initiative when mounted with 0 spent uses -> regained: 0, no negative spent
    await setMounted(rider, true);
    await rider.items.get("itmMountTech0001").update({ "system.uses.spent": 0 });
    const initFull = await onRollInitiative(rider, []);
    assert.equal(initFull.ok, true);
    assert.equal(initFull.regained, 0);
    assert.equal(rider.items.get("itmMountTech0001").system.uses.spent, 0);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 (Non-GM): Mastery Level 18 Short Rest restores all spent Mounted Techniques uses", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const lv17 = env.addActor(
      makeDragonKnightActor({ id: "mastLv1700000001", level: 17, mountedTechniquesSpent: 3 })
    );
    const res17 = await onRestCompleted(lv17, { longRest: false, type: "short" });
    assert.equal(res17.mastery, undefined);
    assert.equal(lv17.items.get("itmMountTech0001").system.uses.spent, 3);

    const lv18 = env.addActor(
      makeDragonKnightActor({ id: "mastLv1800000001", level: 18, mountedTechniquesSpent: 4 })
    );
    const res18 = await onRestCompleted(lv18, { longRest: false, type: "short" });
    assert.equal(res18.mastery.ok, true);
    assert.equal(res18.mastery.restored, 4);
    assert.equal(lv18.items.get("itmMountTech0001").system.uses.spent, 0);
    assert.ok(res18.mastery.message);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 (Non-GM): Mounted Technique consumption never double-spends, respects 0 uses, and Second Wind restorations work atomically", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(
      makeDragonKnightActor({
        id: "resPoolRider0001",
        level: 5,
        str: 18, // max 4 Mounted Techniques
        mountedTechniquesSpent: 0,
        secondWindMax: 2,
        secondWindSpent: 0,
        subdueSpent: 0,
      })
    );
    const steed = env.addActor(makeSteedNpc({ isOwner: true }));
    await assignSteed(rider, steed, { silent: true });

    const pool = rider.items.get("itmMountTech0001");
    const secondWind = rider.items.get("itmSecondWnd0001");
    const subdue = rider.items.get("itmSubdueTam0001");
    const trampleAct = rider.items.get("itmTrample000001").system.activities.get("actTrample000001");
    const regainTechSWAct = pool.system.activities.get("actRegainSW00001");
    const restoreSteedSWAct = subdue.system.activities.get("actRestoreSW0001");

    // 1. Native feat:mounted-techniques technique does NOT double-spend in postUseActivity
    assert.equal(onPreUseActivity(trampleAct, {}), undefined);
    // Simulate dnd5e native deduction of 1 use
    await pool.update({ "system.uses.spent": 1 });
    await onPostUseActivity(trampleAct, {}, {});
    assert.equal(pool.system.uses.spent, 1, "Must NOT double-spend when native consumption target exists");

    // 2. Fallback custom technique WITHOUT native target deducts 1 use cleanly
    const customTechActivity = {
      type: "utility",
      name: "Custom Technique",
      actor: rider,
      item: {
        name: "Custom Technique",
        flags: { [MODULE_ID]: { isMountedTechnique: true } },
        system: { identifier: "feigned-shot" },
        actor: rider,
      },
      flags: { [MODULE_ID]: { activityRole: ACTIVITY_ROLES.MOUNTED_TECHNIQUE } },
      consumption: { targets: [] },
    };
    assert.equal(onPreUseActivity(customTechActivity, {}), undefined);
    await onPostUseActivity(customTechActivity, {}, {});
    assert.equal(pool.system.uses.spent, 2, "Fallback deduction should spend 1 use (1 -> 2)");

    // 3. Second Wind -> Regain 1 Mounted Technique use (pool spent 2 -> 1, Second Wind spent 0 -> 1)
    assert.equal(onPreUseActivity(regainTechSWAct, {}), undefined);
    const swTechRes = await onPostUseActivity(regainTechSWAct, {}, {});
    assert.equal(swTechRes.ok, true);
    assert.equal(pool.system.uses.spent, 1);
    assert.equal(secondWind.system.uses.spent, 1);

    // 4. Second Wind -> Restore Subdue and Tame fails when already full (spent === 0)
    assert.equal(onPreUseActivity(restoreSteedSWAct, {}), false);
    assert.equal(secondWind.system.uses.spent, 1, "Must not spend Second Wind when feature is already full");

    // Spend Restoring Your Tamed Steed, then restore via Second Wind (subdue spent 1 -> 0, SW spent 1 -> 2)
    await subdue.update({ "system.uses.spent": 1 });
    assert.equal(onPreUseActivity(restoreSteedSWAct, {}), undefined);
    const swRestoreRes = await onPostUseActivity(restoreSteedSWAct, {}, {});
    assert.equal(swRestoreRes.ok, true);
    assert.equal(subdue.system.uses.spent, 0);
    assert.equal(secondWind.system.uses.spent, 2);

    // 5. Second Wind at 0 remaining uses -> blocks restoration
    assert.equal(onPreUseActivity(regainTechSWAct, {}), false);
    assert.ok(env.notifications.warn.some((m) => m.includes("no remaining Second Wind")));

    // 6. Mounted Techniques at 0 remaining uses -> blocks technique activation
    await pool.update({ "system.uses.spent": 4 });
    assert.equal(onPreUseActivity(trampleAct, {}), false);
    assert.ok(env.notifications.warn.some((m) => m.includes("no remaining Mounted Technique")));

    // 7. No-steed warning fires on preUseActivity when unassigned (non-blocking)
    await pool.update({ "system.uses.spent": 0 });
    await rider.unsetFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID);
    env.notifications.warn.length = 0;
    assert.equal(onPreUseActivity(trampleAct, {}), undefined);
    assert.ok(env.notifications.warn.some((m) => m.includes("does not have an assigned Tamed Steed")));
  } finally {
    env.cleanup();
  }
});

test("Phase 4: main.mjs initializeModule & onReady wire hooks and expose complete module API", () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    let preloaded = [];
    env.foundry.applications.handlebars.loadTemplates = (paths) => {
      preloaded = paths;
    };

    initializeModule();
    onReady();

    assert.equal(preloaded.length, 2, "Must preload both Handlebars templates");
    assert.ok(env.Hooks._listeners.has("renderCharacterActorSheet"));
    assert.ok(env.Hooks._listeners.has("dnd5e.preUseActivity"));
    assert.ok(env.Hooks._listeners.has("dnd5e.postUseActivity"));
    assert.ok(env.Hooks._listeners.has("dnd5e.restCompleted"));
    assert.ok(env.Hooks._listeners.has("dnd5e.rollInitiative"));
    assert.ok(env.Hooks._listeners.has("dnd5e.combatRecovery"));
    assert.ok(env.Hooks._listeners.has("renderChatMessageHTML"));

    const api = env.game.modules.get(MODULE_ID).api;
    assert.ok(api, "Module API must be attached to game.modules.get(MODULE_ID).api");
    assert.equal(typeof api.assignSteed, "function");
    assert.equal(typeof api.clearSteed, "function");
    assert.equal(typeof api.getLinkedSteed, "function");
    assert.equal(typeof api.computeTrampleDC, "function");
    assert.equal(typeof api.SteedPickerApp, "function");
    assert.equal(typeof createModuleApi().buildSteedRollData, "function");
    assert.equal(registerAutomations(), false, "registerAutomations must be idempotent");
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-1): Knight of the Saddle triggers via dnd5e.combatRecovery (Combat Tracker) and deduplicates with dnd5e.rollInitiative", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(
      makeDragonKnightActor({
        id: "rt1Rider00000001",
        level: 15,
        str: 20,
        mountedTechniquesSpent: 3,
      })
    );
    await setMounted(rider, true);
    const combatant = { id: "cmb0000000000001", actor: rider };

    // Non-initiative combatRecovery period does nothing
    const turnStart = await onCombatRecovery(combatant, ["turnStart"], {});
    assert.equal(turnStart.ok, false);
    assert.equal(rider.items.get("itmMountTech0001").system.uses.spent, 3);

    // Combat Tracker initiative roll fires dnd5e.combatRecovery(["initiative"]) -> regains 1 (3 -> 2)
    const trackerRoll = await onCombatRecovery(combatant, ["initiative"], {});
    assert.equal(trackerRoll.ok, true);
    assert.equal(trackerRoll.regained, 1);
    assert.equal(rider.items.get("itmMountTech0001").system.uses.spent, 2);

    // Immediately following dnd5e.rollInitiative from the same sheet roll is deduplicated (remains 2, NOT 1)
    const dupSheetHook = await onRollInitiative(rider, [combatant]);
    assert.equal(dupSheetHook.regained, 0);
    assert.equal(dupSheetHook.reason, "deduplicated");
    assert.equal(rider.items.get("itmMountTech0001").system.uses.spent, 2);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-2): Cloned activity.item in postUseActivity updates live actor item, matches clone by ID, and handles last native Second Wind use", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(
      makeDragonKnightActor({
        id: "rt2Rider00000001",
        level: 5,
        str: 18,
        mountedTechniquesSpent: 2,
        secondWindMax: 2,
        secondWindSpent: 1, // 1 remaining
      })
    );

    const livePool = rider.items.get("itmMountTech0001");
    const liveSecondWind = rider.items.get("itmSecondWnd0001");

    // (a) Simulate dnd5e ActivityMixin#use cloning the item with keepId: true before postUseActivity
    const clonedPool = livePool.clone({}, { keepId: true });
    const clonedRegainAct = clonedPool.system.activities.get("actRegainSW00001");
    assert.notStrictEqual(clonedRegainAct.item, livePool, "Activity item must be a distinct clone");

    const resClone = await onPostUseActivity(clonedRegainAct, {}, {});
    assert.equal(resClone.ok, true);
    assert.equal(livePool.system.uses.spent, 1, "Must decrement LIVE pool item spent (2 -> 1), not clone");
    assert.equal(clonedPool.system.uses.spent, 2, "Stale clone must not be the target of update");
    assert.equal(liveSecondWind.system.uses.spent, 2, "Must spend 1 Second Wind (1 -> 2)");

    // (b) hasNativeItemUsesConsumption matches cloned activity.item against live targetItem by ID
    const selfConsumeClone = livePool.clone({}, { keepId: true });
    const selfConsumeAct = {
      item: selfConsumeClone,
      consumption: { targets: [{ type: "itemUses", target: "", value: "1" }] },
    };
    assert.equal(
      hasNativeItemUsesConsumption(selfConsumeAct, "mounted-techniques", livePool),
      true,
      "Empty target itemUses must match cloned activity.item by ID"
    );

    // (c) Native Second Wind consumption that spends the player's LAST Second Wind use before postUseActivity
    // liveSecondWind now has spent === 2 / max === 2 (0 remaining) because native consume already ran
    const nativeSwActivity = {
      type: "utility",
      name: "Regain via Second Wind",
      actor: rider,
      item: livePool.clone({}, { keepId: true }),
      flags: { [MODULE_ID]: { activityRole: ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND } },
      consumption: {
        targets: [{ type: "itemUses", target: "feat:second-wind", value: "1" }],
      },
    };
    const resLastSw = await handleSecondWindRestoration(
      rider,
      ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND,
      { activity: nativeSwActivity, usageConfig: { consume: { resources: [0] } } }
    );
    assert.equal(resLastSw.ok, true, "Must still restore target use when last Second Wind was already natively spent");
    assert.equal(livePool.system.uses.spent, 0, "Live pool spent should decrement (1 -> 0)");
    assert.equal(liveSecondWind.system.uses.spent, 2, "Must NOT double-spend Second Wind");
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-3): Subjugation targeting synthetic unlinked canvas Token unwraps to World Actor UUID", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt3SubjRider0001", level: 9 }));
    const worldDrake = env.addActor(
      makeSteedNpc({
        id: "rt3WorldDrake001",
        name: "Young Zephyr Drake",
        creatureType: "dragon",
        size: "lg",
        cr: 2,
        int: 5,
        flySpeed: 80,
        isOwner: true,
      })
    );
    const synthTokenDrake = env.addTokenActor(worldDrake, {
      sceneId: "scene00000000009",
      tokenId: "token00000000009",
      isOwner: true,
    });

    env.game.user.targets = new Set([{ actor: synthTokenDrake }]);
    const postRes = await handleSubjugationPostUse(rider);
    assert.equal(postRes.ok, true);
    assert.equal(
      postRes.message.getFlag(MODULE_ID, FLAGS.CHAT_CARD).targetUuid,
      worldDrake.uuid,
      "Subjugation card must store World Actor UUID rather than Scene.*.Token.*.Actor.*"
    );

    const assignRes = await handleSubjugationAssignAction(postRes.message);
    assert.equal(assignRes.ok, true);
    assert.equal(getLinkedSteedUuid(rider), worldDrake.uuid);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-5): Multiplayer item hook guards on userId and syncKnightOfTheSaddleEffect cleans up duplicates", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt5Rider00000001", level: 14 }));
    await setMounted(rider, true);
    const fighterClass = rider.items.get("clsFighter000001");
    fighterClass.system.levels = 15;

    // Hook triggered by another user ("gmUser") must be ignored on player1's client
    const ignored = await onClassOrSubclassItemChange(fighterClass, {}, {}, "gmUser");
    assert.equal(ignored, null);
    assert.equal(findKnightOfTheSaddleEffect(rider), null);

    // Hook triggered by current user ("player1") creates exactly 1 ActiveEffect
    const created = await onClassOrSubclassItemChange(fighterClass, {}, {}, "player1");
    assert.ok(created);
    assert.equal(rider.effects.size, 1);

    // If duplicate KoS effects already exist, syncKnightOfTheSaddleEffect deletes extras
    await rider.createEmbeddedDocuments("ActiveEffect", [
      {
        name: "Duplicate KoS",
        flags: { [MODULE_ID]: { [FLAGS.KNIGHT_OF_THE_SADDLE_EFFECT]: true } },
        system: { changes: [] },
      },
    ]);
    assert.equal(rider.effects.size, 2);
    await syncKnightOfTheSaddleEffect(rider);
    assert.equal(rider.effects.size, 1, "Duplicate Knight of the Saddle effects must be cleaned up");
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-6): Unchecking resources in Usage Dialog (usageConfig.consume.resources = []) bypasses pool guard and consumption", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(
      makeDragonKnightActor({
        id: "rt6Rider00000001",
        level: 5,
        str: 18,
        mountedTechniquesSpent: 4, // 0 remaining
      })
    );
    const steed = env.addActor(makeSteedNpc({ id: "rt6Steed00000001", isOwner: true }));
    await assignSteed(rider, steed, { silent: true });

    const trampleAct = rider.items.get("itmTrample000001").system.activities.get("actTrample000001");

    // Unchecked resources array [] on activity with consumption targets -> consumption disabled
    assert.equal(isResourceConsumptionEnabled({ consume: { resources: [] } }, trampleAct), false);
    assert.equal(isResourceConsumptionEnabled({ consume: { resources: [0] } }, trampleAct), true);

    // preUseActivity must NOT block when user unchecked consumption in Usage Dialog
    assert.equal(onPreUseActivity(trampleAct, { consume: { resources: [] } }), undefined);
    // postUseActivity must still post Trample card without failing
    const postRes = await onPostUseActivity(trampleAct, { consume: { resources: [] } }, {});
    assert.equal(postRes.ok, true);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-10): Subjugation floors fractional CR DC to integer and strips multi-parenthetical name suffixes", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const riderLv7 = env.addActor(makeDragonKnightActor({ id: "rt10Rider0000001", level: 7 }));
    const warhorse = env.addActor(
      makeSteedNpc({
        id: "rt10Horse0000001",
        name: "Warhorse",
        creatureType: "beast",
        size: "lg",
        cr: 0.5,
        int: 2,
        flySpeed: 0,
      })
    );

    const horseEval = evaluateSubjugationTarget(riderLv7, warhorse);
    assert.equal(horseEval.eligible, true);
    assert.equal(horseEval.dc, 8, "CR 1/2 must floor 8 + 0.5 to DC 8");

    env.game.user.targets = new Set([{ actor: warhorse }]);
    const cardRes = await handleSubjugationPostUse(riderLv7);
    assert.ok(cardRes.message.content.includes("DC 8"));
    assert.equal(cardRes.message.content.includes("8.5"), false);

    // Multi-parenthetical token suffix still matches Eligible Mounts table ("Hippogriff")
    const injuredHippo = env.addActor(
      makeSteedNpc({
        id: "rt10Hippo0000001",
        name: "Hippogriff (Injured) (2)",
        creatureType: "monstrosity",
        size: "lg",
        cr: 1,
        int: 2,
        flySpeed: 60,
      })
    );
    const hippoEval = evaluateSubjugationTarget(riderLv7, injuredHippo);
    assert.equal(hippoEval.eligible, true);
    assert.equal(hippoEval.checks.type.isEligibleSpecial, true);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-11): Recovery handles maxHp=1, effectiveMax, concurrent double-click guard, and GM-authored card clicked by Player", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt11Rider0000001", level: 3 }));

    // 1. maxHp = 1 displays halfHp = 1 (never "0 HP")
    const tinySteed = env.addActor(
      makeSteedNpc({ id: "rt11Tiny00000001", name: "Fragile Pony", hp: 0, maxHp: 1, isOwner: true })
    );
    await assignSteed(rider, tinySteed, { silent: true });
    const tinyPost = await handleRestoreSteedPostUse(rider);
    assert.equal(tinyPost.halfHp, 1);
    assert.ok(tinyPost.message.content.includes("recovers to 1 HP"));
    assert.ok(tinyPost.message.content.includes("Complete 1-Minute Recovery (1 HP)"));
    assert.equal(tinyPost.message.content.includes("recovers to 0 HP"), false);

    // 2. effectiveMax overrides raw max (e.g. max HP reduced from 20 to 10 via tempmax)
    const weakenedSteed = env.addActor(
      makeSteedNpc({ id: "rt11Weak00000001", name: "Warhorse", hp: 0, maxHp: 20, isOwner: true })
    );
    weakenedSteed.system.attributes.hp.effectiveMax = 10;
    await assignSteed(rider, weakenedSteed, { silent: true });
    const weakPost = await handleRestoreSteedPostUse(rider);
    assert.equal(weakPost.halfHp, 5);

    // 3. Concurrent double-click race guard disables only while in-flight, then re-enables
    const origSteedUpdate = weakenedSteed.update.bind(weakenedSteed);
    let releaseSteedUpdate;
    weakenedSteed.update = async (changes) => {
      await new Promise((r) => {
        releaseSteedUpdate = r;
      });
      return origSteedUpdate(changes);
    };

    const btn = new MockElement("button", { "data-ood-dk-action": CHAT_ACTIONS.COMPLETE_RECOVERY });
    const firstClickP = handleCompleteRecoveryAction(weakPost.message, btn);
    const secondClickRes = await handleCompleteRecoveryAction(weakPost.message, btn);
    assert.equal(secondClickRes.ok, false);
    assert.equal(secondClickRes.reason, "in-flight");
    assert.equal(btn.disabled, true);

    releaseSteedUpdate();
    const firstClickRes = await firstClickP;
    assert.equal(firstClickRes.ok, true);
    assert.equal(firstClickRes.hp, 5);
    assert.equal(btn.disabled, false, "Button must re-enable after async completion");

    // 4. GM-authored card (message.isOwner === false) clicked by Player who owns steed
    const gmCard = await env.ChatMessage.create({
      content: "<div>GM card</div>",
      flags: {
        [MODULE_ID]: {
          [FLAGS.CHAT_CARD]: {
            type: "restore-steed",
            riderUuid: rider.uuid,
            steedUuid: tinySteed.uuid,
            halfHp: 1,
          },
        },
      },
    });
    gmCard.isOwner = false;
    const gmBtn = new MockElement("button", { "data-ood-dk-action": CHAT_ACTIONS.COMPLETE_RECOVERY });

    const gmClickRes = await handleCompleteRecoveryAction(gmCard, gmBtn);
    assert.equal(gmClickRes.ok, true, "Must heal owned steed without throwing PermissionError on GM card");
    assert.equal(gmBtn.disabled, false);

    // Re-clicking remains allowed (no permanent lockout)
    const gmRetry = await handleCompleteRecoveryAction(gmCard, gmBtn);
    assert.equal(gmRetry.ok, true);
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (RT-13): Subjugation chat actions strictly require rider.isOwner === true", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const rider = env.addActor(makeDragonKnightActor({ id: "rt13SubjRider001" }));
    const horse = env.addActor(makeSteedNpc({ id: "rt13SubjHorse001", isOwner: true }));
    rider.isOwner = undefined;

    const msg = await env.ChatMessage.create({
      content: "",
      flags: {
        [MODULE_ID]: {
          [FLAGS.CHAT_CARD]: {
            type: "subjugation",
            riderUuid: rider.uuid,
            targetUuid: horse.uuid,
          },
        },
      },
    });

    const rollRes = await handleSubjugationRollAction(msg);
    assert.equal(rollRes.ok, false);
    assert.equal(rollRes.reason, "not-owner");

    const assignRes = await handleSubjugationAssignAction(msg);
    assert.equal(assignRes.ok, false);
    assert.equal(assignRes.reason, "rider-not-owner");
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression (C7): Negative techniqueMod with max(0, @dragonKnight.techniqueMod) clamps pool uses to 0", () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const weakFighter = env.addActor(
      makeDragonKnightActor({
        id: "c7WeakFighter001",
        str: 8, // -1
        dex: 8, // -1
        mountedTechniquesMax: "max(0, @dragonKnight.techniqueMod)",
        mountedTechniquesSpent: 0,
      })
    );
    const pool = weakFighter.items.get("itmMountTech0001");
    const info = getItemUsesInfo(pool, weakFighter);
    assert.deepEqual(info, { max: 0, spent: 0, remaining: 0 });
  } finally {
    env.cleanup();
  }
});

test("Phase 4 regression: Usage Dialog deferral via preActivityConsumption, Restore Steed 1/LR charge protection, and DOM click event forwarding", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const { onPreActivityConsumption } = await import("../scripts/automations.mjs");

    const rider = env.addActor(
      makeDragonKnightActor({
        id: "dlgRider00000001",
        level: 5,
        str: 18, // max 4
        mountedTechniquesSpent: 4, // 0 remaining
      })
    );

    const subdue = rider.items.get("itmSubdueTam0001");
    const restoreAct = subdue.system.activities.get("actRestoreSt0001");
    const trampleAct = rider.items.get("itmTrample000001").system.activities.get("actTrample000001");

    // 1. Restoring Your Tamed Steed blocks in preUseActivity when no steed is assigned,
    //    but allows posting the chat card even for GM-owned steeds so GM can click Apply
    assert.equal(onPreUseActivity(restoreAct, {}), false, "Must block Restore Steed when no steed is assigned");
    const unownedSteed = env.addActor(makeSteedNpc({ id: "dlgUnownedSteed1", isOwner: false }));
    await rider.setFlag(MODULE_ID, FLAGS.TAMED_STEED_UUID, unownedSteed.uuid);
    assert.equal(onPreUseActivity(restoreAct, {}), undefined, "Allows posting chat card for GM-owned steed");

    // Assign a valid owned steed -> Restore Steed is now allowed!
    const ownedSteed = env.addActor(
      makeSteedNpc({
        id: "dlgOwnedSteed001",
        name: "Warhorse",
        isOwner: true,
        meleeAttacks: [
          {
            _id: "wpnHooves0000001",
            name: "Hooves",
            type: "weapon",
            system: {
              activities: {
                actHooves0000001: {
                  _id: "actHooves0000001",
                  type: "attack",
                  name: "Hooves",
                  attack: { type: { value: "melee", classification: "weapon" } },
                },
              },
            },
          },
        ],
      })
    );
    await assignSteed(rider, ownedSteed, { silent: true });
    assert.equal(onPreUseActivity(restoreAct, {}), undefined);

    // 2. When ActivityUsageDialog is about to open at 0 pool uses, preUseActivity lets the dialog open
    //    and preActivityConsumption blocks only if consumption remains checked after the dialog closes
    trampleAct._requiresConfigurationDialog = () => true;
    assert.equal(
      onPreUseActivity(trampleAct, { consume: { resources: [0] } }, { configure: true }),
      undefined,
      "Must allow Usage Dialog to open at 0 uses so user can uncheck consumption"
    );
    assert.equal(
      onPreActivityConsumption(trampleAct, { consume: { resources: [0] } }),
      false,
      "Must block in preActivityConsumption if user left consumption checked at 0 uses"
    );
    assert.equal(
      onPreActivityConsumption(trampleAct, { consume: { resources: [] } }),
      undefined,
      "Must allow in preActivityConsumption if user unchecked consumption in Usage Dialog"
    );

    // 3. DOM click events (e.g. Alt-click for Advantage) are forwarded to steed melee attacks and skill rolls
    const tramplePost = await onPostUseActivity(trampleAct, { consume: { resources: [] } }, {});
    const altClickEvent = { altKey: true, preventDefault() {} };
    const trampleDom = new MockElement("div");
    const attackBtn = new MockElement("button", {
      "data-ood-dk-action": CHAT_ACTIONS.ROLL_STEED_ATTACK,
    });
    trampleDom.appendChild(attackBtn);
    onRenderChatMessageHTML(tramplePost.message, trampleDom);
    await attackBtn.listeners.get("click")[0](altClickEvent);

    const hoovesAct = ownedSteed.items.get("wpnHooves0000001").system.activities.get("actHooves0000001");
    assert.equal(hoovesAct.useCalls.length, 1);
    assert.deepEqual(
      hoovesAct.useCalls[0],
      { event: altClickEvent },
      "Alt-click event must be forwarded to steed attack activity.use({ event })"
    );

    env.game.user.targets = new Set([{ actor: ownedSteed }]);
    const subjPost = await handleSubjugationPostUse(rider);
    const subjDom = new MockElement("div");
    const skillBtn = new MockElement("button", {
      "data-ood-dk-action": CHAT_ACTIONS.ROLL_ANIMAL_HANDLING,
    });
    subjDom.appendChild(skillBtn);
    onRenderChatMessageHTML(subjPost.message, subjDom);
    await skillBtn.listeners.get("click")[0](altClickEvent);
    assert.deepEqual(
      rider.skillRolls[0].config,
      { skill: "ani", event: altClickEvent },
      "Click event must be forwarded to rider.rollSkill({ skill: 'ani', event })"
    );
  } finally {
    env.cleanup();
  }
});


