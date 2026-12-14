/**
 * College of Epic Poetry End-to-End Automation Tests:
 * - socket.mjs (local fast-path, socketlib, native game.socket GM relay, missing-GM warning)
 * - Lv 3 Epic Verses & Armored Poet (Comedy, Excellence, Irony, Tragedy, 5 ft BI waiver, 1-shot expiry)
 * - Lv 6 Inspirational Verses (all 7 tiers, threshold gating, Inspire vs Regain disambiguation, BI roll/expend)
 * - Lv 14 Poetic End (cooldown/0-target guards, strict LR/dawn recoverAll filter, N+1 LR cooldown)
 * - scripts/main.mjs initializeModule & onReady (5 settings + combined Dragon Knight & Epic Poetry API)
 */

import test from "node:test";
import assert from "node:assert/strict";

import { createFoundryEnvironment, MockElement } from "./helpers/foundry-mock.mjs";
import {
  EP_ACTIVITY_ROLES,
  EP_FLAGS,
  EP_ITEM_IDENTIFIERS,
  EP_SETTINGS,
  EP_SUBCLASS_IDENTIFIER,
  MODULE_ID,
  getVerseCount,
} from "../scripts/epic-poetry/constants.mjs";
import {
  applyEffectToActor,
  grantTempHpOrHeal,
  promptOwnerChoice,
  registerEpicPoetrySocket,
  registerSocketDialogHandler,
  removeEffectsFromActor,
  restoreActorItemCharges,
} from "../scripts/epic-poetry/socket.mjs";
import {
  applyOneShotD20Modifiers,
  composeEpicVerse,
  consumeOneShotEffectsAfterRoll,
  detectD20VerseTrigger,
  isWithinArmoredPoetRange,
  onEpicVersesPostUseActivity,
  onEpicVersesPreUseActivity,
  registerBiRollOutcome,
  registerEpicVerses,
} from "../scripts/epic-poetry/epic-verses.mjs";
import {
  applyInspirationalVerse,
  buildInspirationalVerseEffectData,
  getAvailableInspirationalVerses,
  handlePowerAdvantageReroll,
  handleProtectionZeroHpIntercept,
  isConferBardicInspirationActivity,
  onIngenuityPreRollD20Test,
  onIngenuityPreRollSavingThrow,
  onInspirationalPostUseActivity,
  onPowerPreRollAttack,
  onPowerRollAttack,
  registerInspirationalVerses,
  rollAndExpendBardicInspiration,
} from "../scripts/epic-poetry/inspirational-verses.mjs";
import {
  decrementPoeticEndOnLongRest,
  executePoeticEnd,
  getActiveInspiredActorsForBard,
  getEligiblePoeticEndItems,
  getPoeticEndRestsRemaining,
  onPoeticEndPreUseActivity,
  registerPoeticEnd,
} from "../scripts/epic-poetry/poetic-end.mjs";
import { createModuleApi, initializeModule, onReady } from "../scripts/main.mjs";

function makeBard({
  id = "epBard0000000001",
  name = "Orpheus",
  level = 6,
  cha = 18,
  verseCount = 0,
  biMax = 4,
  biSpent = 0,
  poeticEndRests = 0,
  isOwner = true,
  sheetRendered = false,
} = {}) {
  const chaMod = Math.floor((cha - 10) / 2);
  const prof = Math.ceil(1 + level / 4);
  return {
    _id: id,
    name,
    type: "character",
    isOwner,
    sheetRendered,
    flags: { [MODULE_ID]: { [EP_FLAGS.VERSE_COUNT]: verseCount } },
    system: {
      abilities: {
        str: { value: 10, mod: 0 },
        dex: { value: 14, mod: 2 },
        con: { value: 14, mod: 2 },
        int: { value: 12, mod: 1 },
        wis: { value: 10, mod: 0 },
        cha: { value: cha, mod: chaMod },
      },
      attributes: { prof, hp: { value: 45, max: 45, temp: 0 } },
    },
    items: [
      {
        _id: "clsBard000000001",
        name: "Bard",
        type: "class",
        system: { identifier: "bard", levels: level },
      },
      {
        _id: "subEpicPoet00001",
        name: "College of Epic Poetry",
        type: "subclass",
        system: { identifier: EP_SUBCLASS_IDENTIFIER, classIdentifier: "bard" },
      },
      {
        _id: "itmBI00000000001",
        name: "Bardic Inspiration",
        type: "feat",
        system: {
          identifier: EP_ITEM_IDENTIFIERS.BARDIC_INSPIRATION,
          uses: { max: biMax, spent: biSpent, value: Math.max(0, biMax - biSpent) },
          activities: {
            actInspire000001: {
              _id: "actInspire000001",
              type: "utility",
              name: "Inspire",
              activation: { type: "bonus" },
            },
            actRegainInsp001: {
              _id: "actRegainInsp001",
              type: "utility",
              name: "Regain Inspiration",
              activation: { type: "encounter" },
            },
          },
        },
      },
      {
        _id: "itmEpicVerses001",
        name: "Epic Verses",
        type: "feat",
        system: {
          identifier: EP_ITEM_IDENTIFIERS.EPIC_VERSES,
          activities: {
            actComedy0000001: {
              _id: "actComedy0000001",
              type: "utility",
              name: "Comedy (Nat 1)",
              flags: { [MODULE_ID]: { [EP_FLAGS.ACTIVITY_ROLE]: EP_ACTIVITY_ROLES.COMEDY } },
            },
            actExcellence001: {
              _id: "actExcellence001",
              type: "utility",
              name: "Excellence (Nat 20)",
              flags: { [MODULE_ID]: { [EP_FLAGS.ACTIVITY_ROLE]: EP_ACTIVITY_ROLES.EXCELLENCE } },
            },
            actIrony00000001: {
              _id: "actIrony00000001",
              type: "utility",
              name: "Irony (Failed BI Roll)",
              flags: { [MODULE_ID]: { [EP_FLAGS.ACTIVITY_ROLE]: EP_ACTIVITY_ROLES.IRONY } },
            },
            actTragedy000001: {
              _id: "actTragedy000001",
              type: "heal",
              name: "Tragedy (Ally Reduced to 0 HP)",
              flags: { [MODULE_ID]: { [EP_FLAGS.ACTIVITY_ROLE]: EP_ACTIVITY_ROLES.TRAGEDY } },
            },
          },
        },
      },
      ...(level >= 6
        ? [
            {
              _id: "itmInspVerses001",
              name: "Inspirational Verses",
              type: "feat",
              system: { identifier: EP_ITEM_IDENTIFIERS.INSPIRATIONAL_VERSES },
            },
          ]
        : []),
      ...(level >= 14
        ? [
            {
              _id: "itmPoeticEnd0001",
              name: "Poetic End",
              type: "feat",
              flags: { [MODULE_ID]: { [EP_FLAGS.POETIC_END_RESTS]: poeticEndRests } },
              system: {
                identifier: EP_ITEM_IDENTIFIERS.POETIC_END,
                uses: {
                  max: poeticEndRests > 0 ? String(poeticEndRests) : "",
                  spent: poeticEndRests,
                },
                activities: {
                  actPoeticEnd0001: {
                    _id: "actPoeticEnd0001",
                    type: "utility",
                    name: "Poetic End",
                    flags: {
                      [MODULE_ID]: { [EP_FLAGS.ACTIVITY_ROLE]: EP_ACTIVITY_ROLES.POETIC_END },
                    },
                  },
                },
              },
            },
          ]
        : []),
    ],
  };
}

function makeAlly({
  id = "epAlly0000000001",
  name = "Achilles",
  hp = 30,
  maxHp = 30,
  temp = 0,
  isOwner = true,
  items = [],
  ownership = {},
} = {}) {
  return {
    _id: id,
    name,
    type: "character",
    isOwner,
    ownership,
    hasPlayerOwner: true,
    system: {
      attributes: {
        hp: { value: hp, max: maxHp, temp },
      },
    },
    items,
  };
}

/* -------------------------------------------------------------------------- */
/*  1. Socket Layer Tests                                                     */
/* -------------------------------------------------------------------------- */

test("Epic Poetry Socket: local fast-path, socketlib & native game.socket GM relay, and missing-GM warning", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    registerEpicPoetrySocket();

    const ownedActor = env.addActor(
      makeAlly({
        id: "sockOwned0000001",
        hp: 5,
        maxHp: 20,
        isOwner: true,
        items: [
          {
            _id: "itmCharge0000001",
            name: "Divine Sense",
            type: "feat",
            system: { uses: { max: 3, spent: 2, value: 1 } },
          },
        ],
      })
    );
    const unownedNpc = env.addActor({
      _id: "sockUnowned00001",
      name: "Minotaur",
      type: "npc",
      isOwner: false,
      system: { attributes: { hp: { value: 40, max: 40, temp: 0 } } },
    });

    // 1. Local-owner fast-path
    const effRes = await applyEffectToActor({
      targetActorUuid: ownedActor.uuid,
      effectData: { name: "Test Effect", system: { changes: [] } },
    });
    assert.equal(effRes.ok, true);
    assert.equal(ownedActor.effects.size, 1);

    const healRes = await grantTempHpOrHeal({
      targetActorUuid: ownedActor.uuid,
      healAmount: 6,
      tempHp: 4,
    });
    assert.equal(healRes.ok, true);
    assert.equal(ownedActor.system.attributes.hp.value, 11);
    assert.equal(ownedActor.system.attributes.hp.temp, 4);

    const chargeRes = await restoreActorItemCharges({
      targetActorUuid: ownedActor.uuid,
      allocations: [{ itemId: "itmCharge0000001", amount: 2 }],
    });
    assert.equal(chargeRes.ok, true);
    assert.equal(ownedActor.items.get("itmCharge0000001").system.uses.spent, 0);

    const remRes = await removeEffectsFromActor({
      targetActorUuid: ownedActor.uuid,
      effectIds: [effRes.effectId],
    });
    assert.equal(remRes.ok, true);
    assert.equal(ownedActor.effects.size, 0);

    // 2. Missing active GM warns and returns ok: false, reason: "no-gm"
    const noGmRes = await applyEffectToActor({
      targetActorUuid: unownedNpc.uuid,
      effectData: { name: "Blocked", system: { changes: [] } },
    });
    assert.equal(noGmRes.ok, false);
    assert.equal(noGmRes.reason, "no-gm");
    assert.ok(env.notifications.warn.some((w) => w.includes("No active GM")));

    // 3. Add active GM -> native game.socket fallback relays request/response
    env.addUser({ id: "gm1", isGM: true, active: true });
    env.game.socket.on(`module.${MODULE_ID}`, (msg) => {
      if (msg?.kind === "ep-request" && msg.targetUserId === "gm1") {
        env.game.socket.emit(`module.${MODULE_ID}`, {
          kind: "ep-response",
          requestId: msg.requestId,
          targetUserId: msg.senderId,
          result: { ok: true, effectId: "effGmNative00001" },
        });
      }
    });

    const nativeRelayRes = await applyEffectToActor({
      targetActorUuid: unownedNpc.uuid,
      effectData: { name: "Native Relayed", system: { changes: [] } },
    });
    assert.equal(nativeRelayRes.ok, true);
    assert.equal(nativeRelayRes.effectId, "effGmNative00001");

    // 4. socketlib relay takes precedence when globalThis.socketlib is active
    const slCalls = [];
    globalThis.socketlib = {
      registerModule() {
        return {
          register() {},
          async executeAsGM(action, payload) {
            slCalls.push({ action, payload });
            return { ok: true, effectId: "effSocketlib0001" };
          },
          async executeAsUser(action, targetUserId, payload) {
            slCalls.push({ action, targetUserId, payload });
            return { ok: true, result: { accepted: true } };
          },
        };
      },
    };
    const slRes = await applyEffectToActor({
      targetActorUuid: unownedNpc.uuid,
      effectData: { name: "Socketlib Relayed", system: { changes: [] } },
    });
    assert.equal(slRes.ok, true);
    assert.equal(slRes.effectId, "effSocketlib0001");
    assert.equal(slCalls[0].action, "applyEffectToActor");

    // promptOwnerChoice routes to remote non-GM owner via socketlib.executeAsUser
    env.addUser({ id: "player2", isGM: false, active: true });
    const player2Actor = env.addActor(
      makeAlly({
        id: "sockRemoteOwn001",
        isOwner: false,
        ownership: { player2: 3 },
      })
    );
    const promptRes = await promptOwnerChoice({
      targetActorUuid: player2Actor.uuid,
      dialogType: "ep-test-dialog",
      payload: { hello: "world" },
    });
    assert.equal(promptRes.ok, true);
    assert.equal(slCalls[1].action, "promptOwnerChoice");
    assert.equal(slCalls[1].targetUserId, "player2");

    // Local dialog handler fallback
    registerSocketDialogHandler("ep-local-dialog", ({ payload }) => payload.x + 1);
    const localPrompt = await promptOwnerChoice({
      targetActorUuid: ownedActor.uuid,
      dialogType: "ep-local-dialog",
      payload: { x: 41 },
    });
    assert.equal(localPrompt.ok, true);
    assert.equal(localPrompt.result, 42);
  } finally {
    delete globalThis.socketlib;
    env.cleanup();
  }
});

/* -------------------------------------------------------------------------- */
/*  2. Lv 3 Epic Verses & Armored Poet Tests                                  */
/* -------------------------------------------------------------------------- */

test("Epic Poetry Lv 3: Nat 1/Nat 20 detection, Armored Poet <=5 ft waiver vs >5 ft BI deduction, target limit, 1-shot expiry, Irony & Tragedy", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    registerEpicPoetrySocket();
    registerEpicVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, {
      default: true,
    });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, {
      default: true,
    });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.PROMPT_POETRY_CHRONICLE, {
      default: false,
    });

    // 1. D20 trigger detection ignores discarded / inactive dice
    const discardedNat1 = {
      terms: [
        {
          faces: 20,
          results: [
            { result: 1, active: false, discarded: true },
            { result: 14, active: true },
          ],
        },
      ],
    };
    assert.equal(detectD20VerseTrigger(discardedNat1), null);

    const activeNat1 = {
      terms: [{ faces: 20, results: [{ result: 1, active: true }] }],
    };
    assert.equal(detectD20VerseTrigger(activeNat1)?.kind, "comedy");

    const activeNat20 = {
      terms: [{ faces: 20, results: [{ result: 20, active: true }] }],
    };
    assert.equal(detectD20VerseTrigger(activeNat20)?.kind, "excellence");

    // 2. Setup Bard (CHA 16 -> max 3 targets) with 0 BI uses remaining
    const bard = env.addActor(
      makeBard({ id: "epBardLv30000001", level: 3, cha: 16, biMax: 3, biSpent: 3, verseCount: 0 })
    );
    const ally1 = env.addActor(makeAlly({ id: "epAllyOne0000001", name: "Pyrrha", hp: 0, maxHp: 20 }));
    const ally2 = env.addActor(makeAlly({ id: "epAllyTwo0000002", name: "Hector" }));
    const ally3 = env.addActor(makeAlly({ id: "epAllyThr0000003", name: "Athena" }));
    const ally4 = env.addActor(makeAlly({ id: "epAllyFou0000004", name: "Paris" }));

    // Place tokens: Bard at (0,0), ally1 at (100,0) -> 5 ft, ally2 at (200,0) -> 10 ft, ally3 at (200,0), ally4 at (200,0)
    env.addCanvasToken(bard, { id: "tokBard", x: 0, y: 0 });
    env.addCanvasToken(ally1, { id: "tokAlly1", x: 100, y: 0 });
    env.addCanvasToken(ally2, { id: "tokAlly2", x: 200, y: 0 });
    env.addCanvasToken(ally3, { id: "tokAlly3", x: 200, y: 0 });
    env.addCanvasToken(ally4, { id: "tokAlly4", x: 200, y: 0 });

    assert.equal(isWithinArmoredPoetRange(bard, ally1), true);
    assert.equal(isWithinArmoredPoetRange(bard, ally2), false);

    // 3. Target limit max(1, CHA mod) = 3 blocks 4 targets for Excellence/Comedy
    const tooManyRes = await composeEpicVerse({
      bardActor: bard,
      kind: "excellence",
      targets: [ally1, ally2, ally3, ally4],
      triggerActor: ally1,
    });
    assert.equal(tooManyRes.ok, false);
    assert.equal(tooManyRes.reason, "too-many-targets");

    // 4. <= 5 ft Armored Poet waives BI even when 0 BI remaining!
    const comedyAct = bard.items.get("itmEpicVerses001").system.activities.get("actComedy0000001");
    assert.equal(
      onEpicVersesPreUseActivity(comedyAct, { triggerActor: ally1 }),
      undefined,
      "Armored Poet within 5 ft must allow reaction even with 0 BI remaining"
    );
    const freeRes = await onEpicVersesPostUseActivity(
      comedyAct,
      { targets: [ally1, ally2], triggerActor: ally1 },
      {}
    );
    assert.equal(freeRes.ok, true);
    assert.equal(freeRes.within5Ft, true);
    assert.equal(getVerseCount(bard), 1, "Verse count must increment by 1");
    assert.equal(bard.items.get("itmBI00000000001").system.uses.spent, 3, "0 BI spent when within 5 ft");

    // Verify Comedy one-shot Disadvantage applies & expires on next D20 Test
    const d20Config = {};
    applyOneShotD20Modifiers(d20Config, { hookType: "skill", actor: ally2 });
    assert.equal(d20Config.disadvantage, true);
    await consumeOneShotEffectsAfterRoll(ally2, { hookType: "skill" });
    assert.equal(
      ally2.effects.filter((e) => e.getFlag(MODULE_ID, EP_FLAGS.ONE_SHOT_EFFECT)).length,
      0,
      "Comedy one-shot must expire after any D20 Test"
    );

    // Clean up ally1 comedy effect for next test
    await consumeOneShotEffectsAfterRoll(ally1, { hookType: "attack" });

    // 5. > 5 ft blocks when 0 BI remaining
    assert.equal(
      onEpicVersesPreUseActivity(comedyAct, { triggerActor: ally2 }),
      false,
      "Must block when > 5 ft away and 0 BI remaining"
    );

    // Restore 2 BI uses -> > 5 ft deducts 1 BI use
    await bard.items.get("itmBI00000000001").update({ "system.uses.spent": 1 });
    const excelRes = await composeEpicVerse({
      bardActor: bard,
      kind: "excellence",
      targets: [ally2],
      triggerActor: ally2,
    });
    assert.equal(excelRes.ok, true);
    assert.equal(excelRes.within5Ft, false);
    assert.equal(bard.items.get("itmBI00000000001").system.uses.spent, 2, "Must deduct 1 BI when > 5 ft");
    assert.equal(getVerseCount(bard), 2);

    const excelCfg = {};
    applyOneShotD20Modifiers(excelCfg, { hookType: "d20", actor: ally2 });
    assert.equal(excelCfg.advantage, true);
    await consumeOneShotEffectsAfterRoll(ally2, { hookType: "d20" });
    assert.equal(ally2.effects.size, 0);

    // 6. Irony: failed BI roll -> subtracts penalty on attack/save, preserved across skill checks
    const biOut = await registerBiRollOutcome({
      allyActor: ally2,
      biRollTotal: 5,
      bardUuid: bard.uuid,
      postPrompt: true,
    });
    assert.equal(biOut.ok, true);
    assert.equal(biOut.messages.length, 1);

    const ironyRes = await composeEpicVerse({
      bardActor: bard,
      kind: "irony",
      targets: [ally3],
      triggerActor: ally2,
    });
    assert.equal(ironyRes.ok, true);
    assert.equal(ironyRes.penalty, 5);
    assert.equal(getVerseCount(bard), 3);

    // Skill check must NOT apply penalty and must NOT expire Irony
    const skillCfg = { parts: [] };
    applyOneShotD20Modifiers(skillCfg, { hookType: "skill", actor: ally3 });
    assert.deepEqual(skillCfg.parts, []);
    await consumeOneShotEffectsAfterRoll(ally3, { hookType: "skill" });
    assert.equal(ally3.effects.size, 1, "Irony must persist across skill checks");

    // Attack roll applies -5 once and expires Irony
    const atkCfg = { rolls: [{ parts: [] }] };
    applyOneShotD20Modifiers(atkCfg, { hookType: "attack", actor: ally3 });
    applyOneShotD20Modifiers(atkCfg, { hookType: "d20", actor: ally3 }); // dedup test
    assert.deepEqual(atkCfg.rolls[0].parts, ["-5"]);
    await consumeOneShotEffectsAfterRoll(ally3, { hookType: "attack" });
    assert.equal(ally3.effects.size, 0, "Irony must expire after attack/save");

    // 7. Tragedy: 0-HP ally healing via socket (within 5 ft free BI)
    env.Roll.queueResult(4);
    const tragedyRes = await composeEpicVerse({
      bardActor: bard,
      kind: "tragedy",
      triggerActor: ally1,
    });
    assert.equal(tragedyRes.ok, true);
    assert.equal(tragedyRes.within5Ft, true);
    assert.equal(tragedyRes.healAmount, 4);
    assert.equal(ally1.system.attributes.hp.value, 4);
    assert.equal(getVerseCount(bard), 4);
  } finally {
    env.cleanup();
  }
});

/* -------------------------------------------------------------------------- */
/*  3. Lv 6 Inspirational Verses Tests                                        */
/* -------------------------------------------------------------------------- */

test("Epic Poetry Lv 6: Inspire vs Regain disambiguation, enforceVerseThresholds across 7 tiers, all 7 effects, and BI roll/expend", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerEpicPoetrySocket();
    registerInspirationalVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, {
      default: true,
    });

    const bard = env.addActor(
      makeBard({ id: "epBardLv60000001", level: 8, cha: 18, verseCount: 0 })
    );
    const ally = env.addActor(
      makeAlly({ id: "epAllyInsp000001", name: "Perseus", hp: 25, maxHp: 35, temp: 0 })
    );

    // 1. Disambiguate Inspire vs Level 18 Regain Inspiration
    const biItem = bard.items.get("itmBI00000000001");
    assert.equal(
      isConferBardicInspirationActivity(biItem.system.activities.get("actInspire000001")),
      true
    );
    assert.equal(
      isConferBardicInspirationActivity(biItem.system.activities.get("actRegainInsp001")),
      false
    );

    // 2. Threshold enforcement across all 7 tiers
    const checks = [
      { verses: 0, unlocked: ["agility", "vigor"] },
      { verses: 15, unlocked: ["agility", "vigor", "foresight"] },
      { verses: 30, unlocked: ["agility", "vigor", "foresight", "ingenuity"] },
      { verses: 60, unlocked: ["agility", "vigor", "foresight", "ingenuity", "power"] },
      { verses: 90, unlocked: ["agility", "vigor", "foresight", "ingenuity", "power", "protection"] },
      { verses: 120, unlocked: ["agility", "vigor", "foresight", "ingenuity", "power", "protection", "spellheart"] },
    ];
    for (const c of checks) {
      bard.flags[MODULE_ID][EP_FLAGS.VERSE_COUNT] = c.verses;
      const avail = getAvailableInspirationalVerses(bard)
        .filter((v) => v.unlocked)
        .map((v) => v.key);
      assert.deepEqual(avail, c.unlocked, `Unlocked verses mismatch at ${c.verses}`);
    }

    // Disabling enforceVerseThresholds unlocks all 7 even at 0 verses
    bard.flags[MODULE_ID][EP_FLAGS.VERSE_COUNT] = 0;
    await env.game.settings.set(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, false);
    assert.equal(
      getAvailableInspirationalVerses(bard).filter((v) => v.unlocked).length,
      7
    );
    await env.game.settings.set(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, true);
    bard.flags[MODULE_ID][EP_FLAGS.VERSE_COUNT] = 120;

    // 3. Agility (+10 movement + difficult terrain)
    const agilityData = buildInspirationalVerseEffectData({
      bardActor: bard,
      targetActor: ally,
      verseKey: "agility",
    });
    assert.deepEqual(
      agilityData.system.changes.map((c) => [c.key, c.value, c.type]),
      [
        ["system.attributes.movement.bonus", "10", "add"],
        ["system.attributes.movement.ignoredDifficultTerrain", "all", "add"],
      ]
    );

    // 4. Vigor (damage resistance + floor(bardLevel/2) = 4 Temp HP)
    const vigorRes = await applyInspirationalVerse({
      bardActor: bard,
      targetActor: ally,
      verseKey: "vigor",
      damageType: "fire",
    });
    assert.equal(vigorRes.ok, true);
    assert.equal(vigorRes.tempHpGranted, 4);
    assert.equal(ally.system.attributes.hp.temp, 4);
    assert.equal(vigorRes.effectData.system.changes[0].key, "system.traits.dr.value");
    assert.equal(vigorRes.effectData.system.changes[0].value, "fire");

    // 5. Foresight (+1d4 init + min5 BI roll)
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "foresight" });
    const foresightEff = ally.effects.find(
      (e) => e.getFlag(MODULE_ID, EP_FLAGS.INSPIRATION)?.verseKey === "foresight"
    );
    assert.equal(foresightEff.system.changes[0].key, "system.attributes.init.roll.bonus");
    assert.equal(foresightEff.system.changes[0].value, "1d4");

    // Roll & expend BI under Foresight -> uses 1d8min5 and removes ActiveEffect
    const rollExpRes = await rollAndExpendBardicInspiration(ally);
    assert.equal(rollExpRes.ok, true);
    assert.equal(rollExpRes.formula, "1d8min5");
    assert.ok(rollExpRes.total >= 5);
    assert.equal(ally.effects.size, 0, "rollAndExpendBardicInspiration must remove paired ActiveEffect");

    // 6. Ingenuity (INT/CHA save Adv + WIS min10)
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "ingenuity" });
    const intSaveCfg = { subject: ally, ability: "int" };
    onIngenuityPreRollSavingThrow(intSaveCfg);
    assert.equal(intSaveCfg.advantage, true);

    const chaSaveCfg = { subject: ally, ability: "cha", hookNames: ["savingThrow"] };
    onIngenuityPreRollD20Test(chaSaveCfg);
    assert.equal(chaSaveCfg.advantage, true);

    const wisSaveCfg = { subject: ally, ability: "wis", rolls: [{}] };
    onIngenuityPreRollSavingThrow(wisSaveCfg);
    assert.equal(wisSaveCfg.rolls[0].options.minimum, 10);

    // 7. Power (19-20 crit + Advantage reroll button)
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "power" });
    const atkCfg = { subject: ally, attackMode: "mwak", rolls: [{ options: {} }] };
    onPowerPreRollAttack(atkCfg);
    assert.equal(atkCfg.rolls[0].options.criticalSuccess, 19);

    const advRoll = {
      total: 19,
      terms: [{ faces: 20, results: [{ result: 4, active: false }, { result: 16, active: true }] }],
    };
    const powerMsg = await onPowerRollAttack([advRoll], { subject: ally, attackMode: "mwak" });
    assert.ok(powerMsg, "Power must post Advantage lower-d20 reroll button");
    env.Roll.queueResult(18);
    const rerollRes = await handlePowerAdvantageReroll(powerMsg);
    assert.equal(rerollRes.ok, true);
    assert.equal(rerollRes.oldRoll, 4);
    assert.equal(rerollRes.newRoll, 18);
    assert.equal(rerollRes.total, 21); // 18 + (19 - 16)
    // Second click blocked
    assert.equal((await handlePowerAdvantageReroll(powerMsg)).reason, "already-used");

    // 8. Spellheart (+1 spell DC & msak/rsak)
    const spellheartData = buildInspirationalVerseEffectData({
      bardActor: bard,
      targetActor: ally,
      verseKey: "spellheart",
    });
    assert.deepEqual(
      spellheartData.system.changes.map((c) => [c.key, c.value]),
      [
        ["system.bonuses.spell.dc", "1"],
        ["system.rolls.attack.msak.bonus", "1"],
        ["system.rolls.attack.rsak.bonus", "1"],
      ]
    );

    // 9. Protection (0-HP intercept socket prompt + BI die HP restore + removes effect)
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "protection" });
    env.DialogV2.queueResult(true);
    env.Roll.queueResult(7);
    const protRes = await handleProtectionZeroHpIntercept(
      ally,
      { system: { attributes: { hp: { value: 0 } } } },
      { previousHp: 12 }
    );
    assert.equal(protRes.ok, true);
    assert.equal(protRes.hp, 7);
    assert.equal(ally.system.attributes.hp.value, 7);
    assert.equal(ally.effects.size, 0, "Protection effect must be expended on trigger");

    // Post-use picker integration check
    env.game.user.targets = new Set([{ actor: ally }]);
    env.DialogV2.queueResult({ verseKey: "agility", damageType: null });
    const postUseRes = await onInspirationalPostUseActivity(
      biItem.system.activities.get("actInspire000001"),
      {},
      {}
    );
    assert.equal(postUseRes.ok, true);
    assert.equal(ally.effects.size, 1);
  } finally {
    env.cleanup();
  }
});

/* -------------------------------------------------------------------------- */
/*  4. Lv 14 Poetic End Tests                                                 */
/* -------------------------------------------------------------------------- */

test("Epic Poetry Lv 14: Poetic End guards, strict LR/dawn recoverAll filter, charge allocation, and N+1 Long Rest cooldown", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerEpicPoetrySocket();
    registerPoeticEnd();

    const bard = env.addActor(makeBard({ id: "epBard1400000001", level: 14, verseCount: 120 }));
    const poeticEndAct = bard.items.get("itmPoeticEnd0001").system.activities.get("actPoeticEnd0001");

    // 1. 0 inspired targets blocks both preUseActivity and executePoeticEnd
    assert.equal(onPoeticEndPreUseActivity(poeticEndAct), false);
    const zeroRes = await executePoeticEnd(bard);
    assert.equal(zeroRes.ok, false);
    assert.equal(zeroRes.reason, "no-inspired");

    // 2. Add 2 inspired allies with mixed eligible & excluded features
    const ally1 = env.addActor(
      makeAlly({
        id: "epPoetAlly000001",
        name: "Paladin",
        items: [
          {
            _id: "itmSmite00000001",
            name: "Paladin's Smite",
            type: "feat",
            system: {
              uses: { max: 1, spent: 1, recovery: [{ period: "lr", type: "recoverAll" }] },
            },
          },
          {
            _id: "itmDawnWand00001",
            name: "Wand of Dawn",
            type: "equipment",
            system: {
              uses: { max: 3, spent: 2, recovery: [{ period: "dawn", type: "recoverAll" }] },
            },
          },
          // Excluded items:
          {
            _id: "itmSpellcast0001",
            name: "Spellcasting",
            type: "feat",
            system: {
              identifier: "spellcasting",
              uses: { max: 4, spent: 2, recovery: [{ period: "lr", type: "recoverAll" }] },
            },
          },
          {
            _id: "itmMysticArc0001",
            name: "Mystic Arcanum",
            type: "feat",
            system: {
              identifier: "mystic-arcanum",
              uses: { max: 1, spent: 1, recovery: [{ period: "lr", type: "recoverAll" }] },
            },
          },
          {
            _id: "itmSpellSlot0001",
            name: "Fireball",
            type: "spell",
            system: {
              uses: { max: 1, spent: 1, recovery: [{ period: "lr", type: "recoverAll" }] },
            },
          },
          {
            _id: "itmMultiLr000001",
            name: "Epic Boon",
            type: "feat",
            system: {
              uses: {
                max: 1,
                spent: 1,
                recovery: [{ period: "lr", type: "recoverAll", rests: 2 }],
              },
            },
          },
          {
            _id: "itmShortRest0001",
            name: "Second Wind",
            type: "feat",
            system: {
              uses: { max: 2, spent: 1, recovery: [{ period: "sr", type: "recoverAll" }] },
            },
          },
          {
            _id: "itmPartialRec001",
            name: "Staff of Power",
            type: "equipment",
            system: {
              uses: { max: 10, spent: 3, recovery: [{ period: "dawn", type: "formula", formula: "1d6" }] },
            },
          },
        ],
      })
    );
    const ally2 = env.addActor(
      makeAlly({
        id: "epPoetAlly000002",
        name: "Cleric",
        items: [
          {
            _id: "itmChannel000001",
            name: "Channel Divinity",
            type: "feat",
            system: {
              uses: { max: 2, spent: 2, recovery: [{ period: "lr", type: "recoverAll" }] },
            },
          },
        ],
      })
    );

    const eligible1 = getEligiblePoeticEndItems(ally1);
    assert.deepEqual(
      eligible1.map((e) => e.itemId).sort(),
      ["itmDawnWand00001", "itmSmite00000001"].sort(),
      "Must only include LR/dawn recoverAll non-spell/non-Spellcasting/non-MysticArcanum/non-multi-LR items"
    );

    await applyInspirationalVerse({ bardActor: bard, targetActor: ally1, verseKey: "agility" });
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally2, verseKey: "power" });
    assert.equal(getActiveInspiredActorsForBard(bard).length, 2);

    // 3. Execute Poetic End: N=2 -> cooldown = N+1 = 3 Long Rests
    env.Roll.queueResult(3); // ally1 rolls 3
    env.DialogV2.queueResult([
      { itemId: "itmSmite00000001", activityId: null, amount: 1 },
      { itemId: "itmDawnWand00001", activityId: null, amount: 2 },
    ]);
    env.Roll.queueResult(2); // ally2 rolls 2
    env.DialogV2.queueResult([{ itemId: "itmChannel000001", activityId: null, amount: 2 }]);

    const execRes = await executePoeticEnd(bard);
    assert.equal(execRes.ok, true);
    assert.equal(execRes.count, 2);
    assert.equal(execRes.cooldownRests, 3);
    assert.equal(getActiveInspiredActorsForBard(bard).length, 0, "All N inspirations must be removed");
    assert.equal(ally1.items.get("itmSmite00000001").system.uses.spent, 0);
    assert.equal(ally1.items.get("itmDawnWand00001").system.uses.spent, 0);
    assert.equal(ally2.items.get("itmChannel000001").system.uses.spent, 0);
    assert.equal(getPoeticEndRestsRemaining(bard), 3);

    // 4. Cooldown blocks reuse while restsRemaining > 0
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally1, verseKey: "agility" });
    assert.equal(onPoeticEndPreUseActivity(poeticEndAct), false);
    assert.equal((await executePoeticEnd(bard)).reason, "cooldown");

    // 5. Short rest does NOT decrement; 3 Long Rests decrement 3 -> 2 -> 1 -> 0
    await decrementPoeticEndOnLongRest(bard, { longRest: false, type: "short" });
    assert.equal(getPoeticEndRestsRemaining(bard), 3);

    const r1 = await decrementPoeticEndOnLongRest(bard, { longRest: true });
    assert.equal(r1.restsRemaining, 2);
    assert.equal(r1.becameReady, false);

    const r2 = await decrementPoeticEndOnLongRest(bard, { longRest: true });
    assert.equal(r2.restsRemaining, 1);

    const r3 = await decrementPoeticEndOnLongRest(bard, { longRest: true });
    assert.equal(r3.restsRemaining, 0);
    assert.equal(r3.becameReady, true);
    assert.equal(bard.items.get("itmPoeticEnd0001").system.uses.spent, 0);
  } finally {
    env.cleanup();
  }
});

/* -------------------------------------------------------------------------- */
/*  5. scripts/main.mjs Settings & Combined API Tests                         */
/* -------------------------------------------------------------------------- */

test("Epic Poetry Main: initializeModule & onReady register all 5 settings and expose combined Dragon Knight + Epic Poetry API", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const bard = env.addActor(
      makeBard({ id: "mainBard00000001", level: 6, sheetRendered: true })
    );

    initializeModule();
    onReady();

    // All 5 settings registered with expected scopes & defaults
    const expectedSettings = [
      { key: EP_SETTINGS.ALLOW_MANUAL_VERSE_ADJUSTMENT, scope: "world", default: true },
      { key: EP_SETTINGS.ENABLE_REACTION_PROMPTS, scope: "world", default: true },
      { key: EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, scope: "world", default: true },
      { key: EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, scope: "world", default: true },
      { key: EP_SETTINGS.PROMPT_POETRY_CHRONICLE, scope: "client", default: true },
    ];
    for (const s of expectedSettings) {
      const reg = env.registeredSettings.get(`${MODULE_ID}.${s.key}`);
      assert.ok(reg, `Setting ${s.key} must be registered`);
      assert.equal(reg.scope, s.scope);
      assert.equal(reg.config, true);
      assert.equal(reg.type, Boolean);
      assert.equal(reg.default, s.default);
    }

    // Changing allowManualVerseAdjustment re-renders open Epic Poetry Bard sheets
    const beforeRenderCount = bard.renderCount;
    await env.game.settings.set(MODULE_ID, EP_SETTINGS.ALLOW_MANUAL_VERSE_ADJUSTMENT, false);
    assert.equal(bard.renderCount, beforeRenderCount + 1);

    // Combined API preserves Dragon Knight helpers and exposes Epic Poetry helpers
    const api = env.game.modules.get(MODULE_ID).api;
    assert.ok(api);
    assert.equal(typeof api.assignSteed, "function");
    assert.equal(typeof api.SteedPickerApp, "function");
    assert.equal(typeof api.composeEpicVerse, "function");
    assert.equal(typeof api.registerBiRollOutcome, "function");
    assert.ok(api.epicPoetry);
    assert.equal(typeof api.epicPoetry.isEpicPoetryBard, "function");
    assert.equal(typeof api.epicPoetry.prepareEpicVersesWidgetContext, "function");
    assert.equal(typeof api.epicPoetry.applyInspirationalVerse, "function");
    assert.equal(typeof api.epicPoetry.executePoeticEnd, "function");

    const freshApi = createModuleApi();
    assert.equal(typeof freshApi.epicPoetry.openOrCreateEpicChronicle, "function");
  } finally {
    env.cleanup();
  }
});
