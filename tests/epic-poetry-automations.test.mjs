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
  getBardInspirationDie,
  getVerseCount,
} from "../scripts/epic-poetry/constants.mjs";
import {
  applyEffectToActor,
  createChronicleJournal,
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
  onEpicVersesRenderChatMessageHTML,
  registerBiRollOutcome,
  registerEpicVerses,
  triggerTragedyPromptForActor,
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
  onInspirationalPreRollFormula,
  onInspirationalPreUseActivity,
  onInspirationalRenderChatMessageHTML,
  onInspirationalRollFormula,
  onPowerPreRollAttack,
  onPowerRollAttack,
  onProtectionPreUpdateActor,
  onProtectionUpdateActor,
  promptInspirationalVersePicker,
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

    const clickApplyEpicVerse = async (message, actors) => {
      env.canvas.tokens.controlled = actors.map((actor) => ({ actor }));
      const root = new MockElement("div");
      const btn = new MockElement("button", { "data-ood-ep-action": "apply-verse-effect" });
      root.appendChild(btn);
      onEpicVersesRenderChatMessageHTML(message, root);
      await btn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
      assert.equal(btn.disabled, false, "Apply button must stay enabled after click");
    };

    // 3. <= 5 ft Armored Poet waives BI even when 0 BI remaining and posts reusable Apply button
    const comedyAct = bard.items.get("itmEpicVerses001").system.activities.get("actComedy0000001");
    assert.equal(
      onEpicVersesPreUseActivity(comedyAct, { triggerActor: ally1 }),
      undefined,
      "Armored Poet within 5 ft must allow reaction even with 0 BI remaining"
    );
    const freeRes = await onEpicVersesPostUseActivity(
      comedyAct,
      { triggerActor: ally1 },
      {}
    );
    assert.equal(freeRes.ok, true);
    assert.equal(freeRes.within5Ft, true);
    assert.ok(freeRes.message?.content.includes('data-ood-ep-action="apply-verse-effect"'));
    assert.equal(getVerseCount(bard), 1, "Verse count must increment by 1");
    assert.equal(bard.items.get("itmBI00000000001").system.uses.spent, 3, "0 BI spent when within 5 ft");

    // Apply Comedy from chat button onto selected owned tokens
    await clickApplyEpicVerse(freeRes.message, [ally1, ally2]);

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

    // 4. > 5 ft blocks when 0 BI remaining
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
      triggerActor: ally2,
    });
    assert.equal(excelRes.ok, true);
    assert.equal(excelRes.within5Ft, false);
    assert.equal(bard.items.get("itmBI00000000001").system.uses.spent, 2, "Must deduct 1 BI when > 5 ft");
    assert.equal(getVerseCount(bard), 2);

    await clickApplyEpicVerse(excelRes.message, [ally2]);
    const excelCfg = {};
    applyOneShotD20Modifiers(excelCfg, { hookType: "d20", actor: ally2 });
    assert.equal(excelCfg.advantage, true);
    await consumeOneShotEffectsAfterRoll(ally2, { hookType: "d20" });
    assert.equal(ally2.effects.size, 0);

    // 5. Irony: failed BI roll -> subtracts penalty on attack/save, preserved across skill checks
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
      triggerActor: ally2,
    });
    assert.equal(ironyRes.ok, true);
    assert.equal(ironyRes.penalty, 5);
    assert.equal(getVerseCount(bard), 3);

    await clickApplyEpicVerse(ironyRes.message, [ally3]);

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

    // 6. Tragedy: 0-HP ally healing via chat Apply button (within 5 ft free BI)
    env.Roll.queueResult(4);
    const tragedyRes = await composeEpicVerse({
      bardActor: bard,
      kind: "tragedy",
      triggerActor: ally1,
    });
    assert.equal(tragedyRes.ok, true);
    assert.equal(tragedyRes.within5Ft, true);
    assert.equal(tragedyRes.healAmount, 4);
    assert.equal(ally1.system.attributes.hp.value, 0, "Must not auto-heal before clicking Apply button");
    await clickApplyEpicVerse(tragedyRes.message, [ally1]);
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
    const powerBtn = new MockElement("button", { "data-ood-ep-action": "power-reroll" });
    const rerollRes = await handlePowerAdvantageReroll(powerMsg, powerBtn);
    assert.equal(rerollRes.ok, true);
    assert.equal(rerollRes.oldRoll, 4);
    assert.equal(rerollRes.newRoll, 18);
    assert.equal(rerollRes.total, 21); // 18 + (19 - 16)
    assert.equal(powerBtn.disabled, false, "Power reroll button must stay enabled (native Foundry behavior)");
    // Second click stays allowed (no permanent lockout)
    env.Roll.queueResult(12);
    assert.equal((await handlePowerAdvantageReroll(powerMsg, powerBtn)).ok, true);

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

    // Post-use picker integration check: always posts reusable Apply button in chat
    env.game.user.targets = new Set([{ actor: ally }]);
    env.DialogV2.queueResult({ verseKey: "agility", damageType: null });
    const postUseRes = await onInspirationalPostUseActivity(
      biItem.system.activities.get("actInspire000001"),
      {},
      {}
    );
    assert.equal(postUseRes.ok, true);
    assert.equal(postUseRes.pendingApply, true);
    assert.equal(ally.effects.size, 0, "Must not auto-apply before clicking chat Apply button");

    env.canvas.tokens.controlled = [{ actor: ally }];
    const applyRoot = new MockElement("div");
    const applyBtn = new MockElement("button", { "data-ood-ep-action": "apply-inspirational-verse" });
    applyRoot.appendChild(applyBtn);
    onInspirationalRenderChatMessageHTML(postUseRes.message, applyRoot);
    await applyBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(ally.effects.size, 1);
    assert.equal(applyBtn.disabled, false);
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

    // 4. Cooldown warns gently instead of hard-blocking reuse while restsRemaining > 0
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally1, verseKey: "agility" });
    const warnBefore = env.notifications.warn.length;
    assert.equal(onPoeticEndPreUseActivity(poeticEndAct), undefined, "Cooldown must warn without hard-blocking");
    assert.ok(env.notifications.warn.length > warnBefore);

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

/* -------------------------------------------------------------------------- */
/*  6. Regression Tests (#31 & #32 Fixes)                                     */
/* -------------------------------------------------------------------------- */

test("Epic Poetry Socket regression: stale effectIds guard, socketlib rejections & GM fallback, GM self-relay, and null max HP / empty setExactHp", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    registerEpicPoetrySocket();
    env.addUser({ id: "gm1", isGM: true, active: true });
    env.addUser({ id: "player2", isGM: false, active: true });

    // 1. removeEffectsFromActor with stale effectIds on empty effects never calls deleteEmbeddedDocuments
    const owned = env.addActor(
      makeAlly({ id: "regSockOwn000001", hp: 5, maxHp: null, isOwner: true })
    );
    owned.system.attributes.hp.effectiveMax = 0;
    let deleteCalls = 0;
    const origDelete = owned.deleteEmbeddedDocuments.bind(owned);
    owned.deleteEmbeddedDocuments = async (...args) => {
      deleteCalls += 1;
      return origDelete(...args);
    };
    const remStale = await removeEffectsFromActor({
      targetActorUuid: owned.uuid,
      effectIds: ["staleEff00000001"],
    });
    assert.equal(remStale.ok, true);
    assert.deepEqual(remStale.removedIds, []);
    assert.equal(deleteCalls, 0, "Must never call deleteEmbeddedDocuments when actor.effects is empty");

    // 2. grantTempHpOrHeal with hp.max = null (effectiveMax = 0) heals instead of clamping to 0,
    //    and setExactHp: "" does not zero HP
    const healNullMax = await grantTempHpOrHeal({
      targetActorUuid: owned.uuid,
      healAmount: 7,
    });
    assert.equal(healNullMax.ok, true);
    assert.equal(healNullMax.hp, 12);
    assert.equal(owned.system.attributes.hp.value, 12);

    const emptyExact = await grantTempHpOrHeal({
      targetActorUuid: owned.uuid,
      setExactHp: "",
    });
    assert.equal(emptyExact.ok, true);
    assert.equal(owned.system.attributes.hp.value, 12, "Empty setExactHp must not zero HP");

    // 3. socketlib executeAsGM / executeAsUser rejections return { ok: false } cleanly and promptOwnerChoice falls back to GM
    const unownedNpc = env.addActor({
      _id: "regSockNpc000001",
      name: "Cyclops",
      type: "npc",
      isOwner: false,
      system: { attributes: { hp: { value: 30, max: 30, temp: 0 } } },
    });
    const player2Actor = env.addActor(
      makeAlly({ id: "regSockP2Act0001", isOwner: false, ownership: { player2: 3 } })
    );

    const userExecTargets = [];
    let gmExecShouldReject = false;
    globalThis.socketlib = {
      registerModule() {
        return {
          register() {},
          async executeAsGM() {
            throw new Error("SocketlibNoGMConnectedError");
          },
          async executeAsUser(_action, targetUserId) {
            userExecTargets.push(targetUserId);
            if (targetUserId === "player2") throw new Error("SocketlibInvalidUserError");
            if (gmExecShouldReject) throw new Error("GMDisconnected");
            return { ok: true, result: "gm-fallback-ok" };
          },
        };
      },
    };

    const gmRejectRes = await applyEffectToActor({
      targetActorUuid: unownedNpc.uuid,
      effectData: { name: "Blocked", system: { changes: [] } },
    });
    assert.equal(gmRejectRes.ok, false);
    assert.equal(gmRejectRes.reason, "SocketlibNoGMConnectedError");

    const promptFallback = await promptOwnerChoice({
      targetActorUuid: player2Actor.uuid,
      dialogType: "ep-test",
      payload: {},
    });
    assert.deepEqual(userExecTargets, ["player2", "gm1"]);
    assert.equal(promptFallback.ok, true);
    assert.equal(promptFallback.result, "gm-fallback-ok");

    gmExecShouldReject = true;
    const bothReject = await promptOwnerChoice({
      targetActorUuid: player2Actor.uuid,
      dialogType: "ep-test",
      payload: {},
    });
    assert.equal(bothReject.ok, false);
    assert.equal(bothReject.reason, "GMDisconnected");
  } finally {
    delete globalThis.socketlib;
    env.cleanup();
  }

  // 4. GM self-relay executes directly without emitting/hanging on game.socket
  const gmEnv = createFoundryEnvironment({ isGM: true, userId: "gmSelf" });
  try {
    registerEpicPoetrySocket();
    const unownedByFlag = gmEnv.addActor({
      _id: "regGmSelfNpc0001",
      name: "Harpy",
      type: "npc",
      isOwner: false,
      system: { attributes: { hp: { value: 20, max: 20, temp: 0 } } },
    });
    const res = await applyEffectToActor({
      targetActorUuid: unownedByFlag.uuid,
      effectData: { name: "Direct GM Self-Relay", system: { changes: [] } },
    });
    assert.equal(res.ok, true);
    assert.equal(unownedByFlag.effects.size, 1);
    assert.equal(gmEnv.socketEmitted.length, 0, "GM self-relay must not emit via game.socket");
  } finally {
    gmEnv.cleanup();
  }
});

test("Epic Poetry Lv 3 regression: Tragedy subsequentActions=false, rollSavingThrow+rollDeathSave/rollConcentration dedup, preConfigureInitiative, Protection vs Tragedy, Armored Poet cancel, preUse no-targets, and token disposition override", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    registerEpicPoetrySocket();
    registerEpicVerses();
    registerInspirationalVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.PROMPT_POETRY_CHRONICLE, { default: false });

    const bard = env.addActor(
      makeBard({ id: "regLv3Bard000001", level: 6, cha: 18, biMax: 4, biSpent: 0, verseCount: 2 })
    );
    const ally = env.addActor(makeAlly({ id: "regLv3Ally000001", name: "Patroclus", hp: 0, maxHp: 30 }));
    env.addCanvasToken(bard, { id: "regTokBard", x: 0, y: 0 });
    env.addCanvasToken(ally, { id: "regTokAlly", x: 100, y: 0 });

    // 1. Dismissing Armored Poet DialogV2.confirm (null) cancels composeEpicVerse cleanly,
    //    and preUseActivity allows targetless activation
    const excelAct = bard.items.get("itmEpicVerses001").system.activities.get("actExcellence001");
    env.game.user.targets = new Set();
    assert.equal(onEpicVersesPreUseActivity(excelAct, {}), undefined, "preUseActivity must allow activation with no targets");

    const noTokenAlly = env.addActor(makeAlly({ id: "regNoTokAlly0001", name: "Odysseus" }));
    const spentBefore = bard.items.get("itmBI00000000001").system.uses.spent;
    const versesBefore = getVerseCount(bard);
    env.DialogV2.queueResult(null);
    const cancelRes = await composeEpicVerse({
      bardActor: bard,
      kind: "excellence",
      targets: [noTokenAlly],
    });
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.reason, "cancelled");
    assert.equal(bard.items.get("itmBI00000000001").system.uses.spent, spentBefore);
    assert.equal(getVerseCount(bard), versesBefore);

    // 2. Tragedy sets usageConfig.subsequentActions = false on preUseActivity and postUseActivity
    const tragedyAct = bard.items.get("itmEpicVerses001").system.activities.get("actTragedy000001");
    const preCfg = { triggerActor: ally };
    assert.equal(onEpicVersesPreUseActivity(tragedyAct, preCfg), undefined);
    assert.equal(preCfg.subsequentActions, false);

    const postCfg = { triggerActor: ally };
    env.Roll.queueResult(6);
    const tragRes = await onEpicVersesPostUseActivity(tragedyAct, postCfg, {});
    assert.equal(postCfg.subsequentActions, false);
    assert.equal(tragRes.ok, true);
    assert.equal(tragRes.healAmount, 6);
    assert.equal(ally.system.attributes.hp.value, 0, "Tragedy must not auto-heal before clicking Apply");
    env.canvas.tokens.controlled = [{ actor: ally }];
    const tragRoot = new MockElement("div");
    const tragBtn = new MockElement("button", { "data-ood-ep-action": "apply-verse-effect" });
    tragRoot.appendChild(tragBtn);
    onEpicVersesRenderChatMessageHTML(tragRes.message, tragRoot);
    await tragBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(ally.system.attributes.hp.value, 6);
    assert.equal(tragBtn.disabled, false);

    // 3. Firing rollSavingThrow + rollDeathSave (and rollSavingThrow + rollConcentration) with same rolls array
    //    only triggers 1 Reaction prompt and 1 effect removal
    let deleteCalls = 0;
    const origDelete = ally.deleteEmbeddedDocuments.bind(ally);
    ally.deleteEmbeddedDocuments = async (...args) => {
      deleteCalls += 1;
      return origDelete(...args);
    };

    await applyEffectToActor({
      targetActorUuid: ally.uuid,
      effectData: {
        name: "Excellence One-Shot",
        flags: { [MODULE_ID]: { [EP_FLAGS.ONE_SHOT_EFFECT]: { kind: "excellence", bardUuid: bard.uuid } } },
        system: { changes: [] },
      },
    });
    const beforeMsgs = env.messages.length;
    const sharedDeathRolls = [{ terms: [{ faces: 20, results: [{ result: 20, active: true }] }] }];
    env.Hooks.callAll("dnd5e.rollSavingThrow", sharedDeathRolls, { subject: ally });
    env.Hooks.callAll("dnd5e.rollDeathSave", sharedDeathRolls, { subject: ally });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(env.messages.length - beforeMsgs, 1, "SavingThrow + DeathSave must trigger only 1 prompt");
    assert.equal(deleteCalls, 1, "SavingThrow + DeathSave must remove one-shot effect only once");

    await applyEffectToActor({
      targetActorUuid: ally.uuid,
      effectData: {
        name: "Comedy One-Shot",
        flags: { [MODULE_ID]: { [EP_FLAGS.ONE_SHOT_EFFECT]: { kind: "comedy", bardUuid: bard.uuid } } },
        system: { changes: [] },
      },
    });
    const beforeConcMsgs = env.messages.length;
    const sharedConcRolls = [{ terms: [{ faces: 20, results: [{ result: 1, active: true }] }] }];
    env.Hooks.callAll("dnd5e.rollSavingThrow", sharedConcRolls, { subject: ally });
    env.Hooks.callAll("dnd5e.rollConcentration", sharedConcRolls, { subject: ally });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(env.messages.length - beforeConcMsgs, 1, "SavingThrow + Concentration must trigger only 1 prompt");
    assert.equal(deleteCalls, 2, "SavingThrow + Concentration must remove one-shot effect only once");

    // 4. preConfigureInitiative (no .rolls, has .options) sets config.options.advantage / disadvantage
    await applyEffectToActor({
      targetActorUuid: ally.uuid,
      effectData: {
        name: "Excellence Init",
        flags: { [MODULE_ID]: { [EP_FLAGS.ONE_SHOT_EFFECT]: { kind: "excellence", bardUuid: bard.uuid } } },
        system: { changes: [] },
      },
    });
    const initAdvCfg = { parts: [], data: {}, options: {} };
    env.Hooks.call("dnd5e.preConfigureInitiative", ally, initAdvCfg);
    assert.equal(initAdvCfg.options.advantage, true);
    await consumeOneShotEffectsAfterRoll(ally, { hookType: "initiative" });

    await applyEffectToActor({
      targetActorUuid: ally.uuid,
      effectData: {
        name: "Comedy Init",
        flags: { [MODULE_ID]: { [EP_FLAGS.ONE_SHOT_EFFECT]: { kind: "comedy", bardUuid: bard.uuid } } },
        system: { changes: [] },
      },
    });
    const initDisCfg = { parts: [], data: {}, options: {} };
    env.Hooks.call("dnd5e.preConfigureInitiative", ally, initDisCfg);
    assert.equal(initDisCfg.options.disadvantage, true);
    await consumeOneShotEffectsAfterRoll(ally, { hookType: "initiative" });

    // 5. Canvas token disposition override (1 Friendly on hostile prototype) makes ally eligible for Tragedy
    const hostileProtoNpc = env.addActor({
      _id: "regNpcDisp000001",
      name: "Reformed Gorgon",
      type: "npc",
      hasPlayerOwner: false,
      prototypeToken: { disposition: -1 },
      system: { attributes: { hp: { value: 0, max: 30, temp: 0 } } },
    });
    env.addCanvasToken(hostileProtoNpc, { id: "regTokGorgon", x: 100, y: 100, disposition: 1 });
    const dispMsgs = await triggerTragedyPromptForActor(hostileProtoNpc);
    assert.equal(dispMsgs.length, 1, "Token disposition=1 override must make NPC eligible for Tragedy");

    // 6. Ally holding active Protection dropping to 0 HP defers Tragedy; declining Protection triggers Tragedy
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "protection" });
    await ally.update({ "system.attributes.hp.value": 10 });
    const zeroChanges = { system: { attributes: { hp: { value: 0 } } } };

    // Accept Protection -> no Tragedy prompt emitted
    env.messages.length = 0;
    env.Hooks.callAll("preUpdateActor", ally, zeroChanges, {});
    await ally.update({ "system.attributes.hp.value": 0 });
    env.DialogV2.queueResult(true);
    env.Roll.queueResult(5);
    env.Hooks.callAll("updateActor", ally, zeroChanges, {}, "player1");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      env.messages.filter((m) => m.flags?.[MODULE_ID]?.[EP_FLAGS.CHAT_CARD]?.kind === "tragedy").length,
      0,
      "Accepting Protection must not trigger Tragedy prompt"
    );
    assert.equal(ally.system.attributes.hp.value, 5);

    // Decline Protection -> Tragedy prompt triggered via oodEpProtectionDeclined
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "protection" });
    env.messages.length = 0;
    env.Hooks.callAll("preUpdateActor", ally, zeroChanges, {});
    await ally.update({ "system.attributes.hp.value": 0 });
    env.DialogV2.queueResult(false);
    env.Hooks.callAll("updateActor", ally, zeroChanges, {}, "player1");
    await new Promise((r) => setTimeout(r, 15));
    const tragedyCards = env.messages.filter(
      (m) => m.flags?.[MODULE_ID]?.[EP_FLAGS.CHAT_CARD]?.kind === "tragedy"
    );
    assert.equal(tragedyCards.length, 1, "Declining Protection must trigger Tragedy via oodEpProtectionDeclined");
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry Lv 6 regression: isWeaponOrUnarmedAttack spell+attackMode, Power reroll GM relay & total=0 delta, COMPOSE_IRONY_FROM_BI disable, PRE_HP_CACHE guard, and Foresight modified formula", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    registerEpicPoetrySocket();
    registerInspirationalVerses();
    env.addUser({ id: "gm1", isGM: true, active: true });

    const bard = env.addActor(makeBard({ id: "regLv6Bard000001", level: 8, verseCount: 120 }));
    const ally = env.addActor(makeAlly({ id: "regLv6Ally000001", name: "Bellerophon", hp: 10, maxHp: 30 }));

    // 1. isWeaponOrUnarmedAttack does NOT treat msak with attackMode: "oneHanded" as weapon attack
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "power" });
    const spellCfg = {
      subject: { actor: ally, actionType: "msak" },
      attackMode: "oneHanded",
      rolls: [{ options: {} }],
    };
    onPowerPreRollAttack(spellCfg);
    assert.equal(spellCfg.rolls[0].options.criticalSuccess, undefined);

    // 2. primaryRoll.total === 0 computes modifierDelta accurately (-oldHigherDie, not 0)
    //    and non-owner handlePowerAdvantageReroll works cleanly without locking the chat card
    const zeroRoll = {
      total: 0,
      terms: [{ faces: 20, results: [{ result: 2, active: false }, { result: 5, active: true }] }],
    };
    const powerMsg = await onPowerRollAttack([zeroRoll], { subject: ally, attackMode: "mwak" });
    const cardFlags = powerMsg.getFlag(MODULE_ID, EP_FLAGS.CHAT_CARD);
    assert.equal(cardFlags.oldTotal, 0);
    assert.equal(cardFlags.modifierDelta, -5);

    powerMsg.isOwner = false;
    powerMsg.author = "gm1";

    env.Roll.queueResult(15);
    const rerollBtn = new MockElement("button", { "data-ood-ep-action": "power-reroll" });
    const rerollRes = await handlePowerAdvantageReroll(powerMsg, rerollBtn);
    assert.equal(rerollRes.ok, true);
    assert.equal(rerollRes.total, 10, "15 + (-5) = 10");
    assert.equal(rerollBtn.disabled, false, "Button must stay enabled after reroll");

    // 3. COMPOSE_IRONY_FROM_BI disables button during execution
    const biMsg = await env.ChatMessage.create({
      flags: {
        [MODULE_ID]: {
          [EP_FLAGS.CHAT_CARD]: {
            type: "bi-roll",
            targetActorUuid: ally.uuid,
            bardUuid: bard.uuid,
            biRollTotal: 6,
            verseKey: "power",
          },
        },
      },
    });
    const chatRoot = new MockElement("div");
    const ironyBtn = new MockElement("button", { type: "button", "data-ood-ep-action": "compose-irony-from-bi" });
    chatRoot.appendChild(ironyBtn);
    onInspirationalRenderChatMessageHTML(biMsg, chatRoot);

    let disabledDuringCall = null;
    env.game.modules.get(MODULE_ID).api = {
      composeEpicVerse: async () => {
        disabledDuringCall = ironyBtn.disabled;
        return { ok: true };
      },
    };
    await ironyBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(disabledDuringCall, true, "Button must be disabled during composeEpicVerse execution");
    assert.equal(ironyBtn.disabled, false, "Button must re-enable after execution");

    // 4. PRE_HP_CACHE does not retain non-Protection actors
    const nonProtActor = env.addActor(makeAlly({ id: "regNoProt0000001", hp: 10, maxHp: 20 }));
    onProtectionPreUpdateActor(nonProtActor, { system: { attributes: { hp: { value: 0 } } } });
    await applyInspirationalVerse({ bardActor: bard, targetActor: nonProtActor, verseKey: "protection" });
    await nonProtActor.update({ "system.attributes.hp.value": 0 });
    const zeroIntercept = await handleProtectionZeroHpIntercept(
      nonProtActor,
      { system: { attributes: { hp: { value: 0 } } } },
      { previousHp: 0 }
    );
    assert.equal(zeroIntercept.ok, false);
    assert.equal(zeroIntercept.reason, "already-at-zero");

    // 5. Foresight applies min5 to modified formula "1d8 + 1" -> "1d8min5 + 1"
    bard.system.scale = { bard: { inspiration: { formula: "1d8 + 1" } } };
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "foresight" });
    const foresRes = await rollAndExpendBardicInspiration(ally);
    assert.equal(foresRes.ok, true);
    assert.equal(foresRes.formula, "1d8min5 + 1");
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry Lv 14 regression: decrementPoeticEndOnLongRest updates both system.uses.max and system.uses.spent mid-cooldown, and DialogV2.wait render drives stepper", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerEpicPoetrySocket();
    registerPoeticEnd();

    const bard = env.addActor(makeBard({ id: "regLv14Bard00001", level: 14, verseCount: 120 }));
    const ally = env.addActor(
      makeAlly({
        id: "regLv14Ally00001",
        items: [
          {
            _id: "itmRegSmite00001",
            name: "Divine Smite",
            type: "feat",
            system: {
              uses: { max: 2, spent: 2, recovery: [{ period: "lr", type: "recoverAll" }] },
            },
          },
        ],
      })
    );
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "agility" });

    // Exercise DialogV2.wait config.render stepper UI in poetic-end.mjs
    env.DialogV2.renderOnWait = true;
    env.DialogV2.onRender = (_cfg, dialog) => {
      const plusBtn = dialog.element.querySelector('button[data-step="1"]');
      assert.ok(plusBtn, "Poetic End stepper + button must render");
      plusBtn.listeners.get("click")[0]({ preventDefault() {} });
    };
    env.Roll.queueResult(3);
    const execRes = await executePoeticEnd(bard);
    assert.equal(execRes.ok, true);
    assert.equal(execRes.cooldownRests, 2);
    assert.equal(ally.items.get("itmRegSmite00001").system.uses.spent, 1);

    const poeticEndItem = bard.items.get("itmPoeticEnd0001");
    assert.equal(poeticEndItem.system.uses.max, "2");
    assert.equal(poeticEndItem.system.uses.spent, 2);
    assert.equal(poeticEndItem.system.uses.value, 0);

    // Mid-cooldown Long Rest (2 -> 1) updates BOTH system.uses.max and system.uses.spent so value stays 0
    const lr1 = await decrementPoeticEndOnLongRest(bard, { longRest: true });
    assert.equal(lr1.ok, true);
    assert.equal(lr1.restsRemaining, 1);
    assert.equal(poeticEndItem.system.uses.max, "1");
    assert.equal(poeticEndItem.system.uses.spent, 1);
    assert.equal(poeticEndItem.system.uses.value, 0, "uses.value must stay 0 mid-cooldown");

    const lr2 = await decrementPoeticEndOnLongRest(bard, { longRest: true });
    assert.equal(lr2.restsRemaining, 0);
    assert.equal(lr2.becameReady, true);
    assert.equal(poeticEndItem.system.uses.max, "");
    assert.equal(poeticEndItem.system.uses.spent, 0);
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry second-audit regression: single BI Irony button, valid picker HTML, null criticalSuccess, confirm fallback, target check, and persistent used flags", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerEpicPoetrySocket();
    registerEpicVerses();
    registerInspirationalVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.PROMPT_POETRY_CHRONICLE, { default: false });

    const bard = env.addActor(
      makeBard({ id: "aud2Bard00000001", level: 6, cha: 16, biMax: 3, biSpent: 0, verseCount: 65 })
    );
    const ally = env.addActor(makeAlly({ id: "aud2Ally00000001", name: "Iason" }));
    const foe = env.addActor(makeAlly({ id: "aud2Foe000000001", name: "Harpy", isOwner: true }));

    // 1. rollAndExpendBardicInspiration does NOT whisper a duplicate reaction-prompt card
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "power" });
    const countBefore = env.messages.length;
    env.Roll.queueResult(6);
    const biRes = await rollAndExpendBardicInspiration(ally);
    assert.equal(biRes.ok, true);
    const addedCards = env.messages.slice(countBefore);
    assert.equal(
      addedCards.length,
      1,
      "Rolling BI must post only the single bi-roll card (no duplicate whispered reaction-prompt)"
    );
    assert.equal(addedCards[0].flags[MODULE_ID][EP_FLAGS.CHAT_CARD].type, "bi-roll");
    assert.ok(addedCards[0].content.includes("compose-irony-from-bi"));

    // Respects enableReactionPrompts: false on bi-roll card
    env.game.settings.set(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, false);
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "agility" });
    env.Roll.queueResult(4);
    const biResNoPrompt = await rollAndExpendBardicInspiration(ally);
    assert.equal(biResNoPrompt.message.content.includes("compose-irony-from-bi"), false);
    env.game.settings.set(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, true);

    // 2. Inspirational Verse picker emits NO nested <label> inside <label>
    let capturedContent = "";
    env.DialogV2.nextResult = "cancel";
    const origWait = env.DialogV2.wait;
    env.DialogV2.wait = async (cfg) => {
      capturedContent = cfg.content ?? "";
      return origWait(cfg);
    };
    await promptInspirationalVersePicker(bard, ally);
    env.DialogV2.wait = origWait;
    assert.equal(
      /<label\b[^>]*>(?:(?!<\/label>).)*<label\b/is.test(capturedContent),
      false,
      "Picker markup must not nest <label> inside <label>"
    );

    // 3. onPowerPreRollAttack treats criticalSuccess: null or "" as 19 (never 0!)
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "power" });
    const nullCritCfg = {
      subject: { actor: ally, actionType: "mwak", item: { type: "weapon", name: "Spear" } },
      rolls: [{ options: { criticalSuccess: null } }],
    };
    onPowerPreRollAttack(nullCritCfg);
    assert.equal(nullCritCfg.rolls[0].options.criticalSuccess, 19);

    const emptyCritCfg = {
      subject: { actor: ally, actionType: "mwak", item: { type: "weapon", name: "Spear" } },
      rolls: [{ options: { criticalSuccess: "" } }],
    };
    onPowerPreRollAttack(emptyCritCfg);
    assert.equal(emptyCritCfg.rolls[0].options.criticalSuccess, 19);

    // 4. Comedy preUseActivity allows targetless activation (effects can be applied from chat)
    const comedyAct = bard.items.get("itmEpicVerses001").system.activities.get("actComedy0000001");
    assert.equal(
      onEpicVersesPreUseActivity(comedyAct, { triggerActor: foe }),
      undefined,
      "Comedy must allow activation without pre-selected targets"
    );

    // 5. Missing DialogV2.confirm falls back to spending 1 BI (does not silently cancel)
    const savedConfirm = env.DialogV2.confirm;
    env.DialogV2.confirm = undefined;
    const noDialogRes = await composeEpicVerse({
      bardActor: bard,
      kind: "comedy",
      targets: [foe],
    });
    env.DialogV2.confirm = savedConfirm;
    assert.equal(noDialogRes.ok, true, "Unavailable DialogV2.confirm must fall back to normal 1-BI cost");
    assert.equal(noDialogRes.within5Ft, false);

    // 6. Reaction Prompt compose-verse stays reusable after clicking (native Foundry behavior)
    env.game.user.targets.add({ actor: foe });
    const promptMsg = await env.ChatMessage.create({
      content: `<button type="button" data-ood-ep-action="compose-verse" data-kind="comedy">Compose</button>`,
      flags: {
        [MODULE_ID]: {
          [EP_FLAGS.CHAT_CARD]: {
            type: "reaction-prompt",
            kind: "comedy",
            bardUuid: bard.uuid,
            within5Ft: true,
          },
        },
      },
    });
    const cardRoot = new MockElement("div");
    const composeBtn = new MockElement("button", { "data-ood-ep-action": "compose-verse" });
    cardRoot.appendChild(composeBtn);
    onEpicVersesRenderChatMessageHTML(promptMsg, cardRoot);
    await composeBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(composeBtn.disabled, false, "Reaction Prompt button must stay enabled after click");

    const reloadedRoot = new MockElement("div");
    const reloadedBtn = new MockElement("button", { "data-ood-ep-action": "compose-verse" });
    reloadedRoot.appendChild(reloadedBtn);
    onEpicVersesRenderChatMessageHTML(promptMsg, reloadedRoot);
    assert.equal(reloadedBtn.disabled, false, "Reaction Prompt button must stay enabled after reload");
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry review round 3: Tragedy posts reusable healing Apply button, shorthand d8 normalizes to 1d8, and Lv 3-5 rollFormula triggers Irony", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    registerEpicPoetrySocket();
    registerEpicVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.PROMPT_POETRY_CHRONICLE, { default: false });

    const bard = env.addActor(
      makeBard({ id: "aud3Bard00000001", level: 3, cha: 18, biMax: 4, biSpent: 0, verseCount: 0 })
    );
    // Simulate real dnd5e 6.1.2 ScaleValueTypeDice returning shorthand "d6" / "d8"
    bard.system.scale = { bard: { inspiration: { formula: "d8", faces: 8, number: null } } };

    const downedAlly = env.addActor(
      makeAlly({ id: "aud3Ally00000001", name: "Leonidas", hp: 0, maxHp: 35, isOwner: true })
    );
    const enemy = env.addActor(
      makeAlly({ id: "aud3Foe000000001", name: "Hydra", hp: 40, maxHp: 120, isOwner: true })
    );
    enemy.type = "npc";
    enemy.hasPlayerOwner = false;
    enemy.prototypeToken = { disposition: -1 };

    // 1. Shorthand "d8" normalizes cleanly to "1d8"
    assert.equal(getBardInspirationDie(bard), "1d8");

    // 2. Tragedy posts reusable healing Apply button (never auto-heals a stale targeted enemy)
    env.game.user.targets.add({ actor: enemy });
    const res = await composeEpicVerse({
      bardActor: bard,
      kind: "tragedy",
      triggerActor: downedAlly,
      triggerWithin5Ft: true,
      healRollTotal: 6,
    });
    assert.equal(res.ok, true);
    assert.equal(enemy.system.attributes.hp.value, 40, "Stale targeted enemy must NOT be healed by Tragedy");
    env.canvas.tokens.controlled = [{ actor: downedAlly }];
    const root = new MockElement("div");
    const applyBtn = new MockElement("button", { "data-ood-ep-action": "apply-verse-effect" });
    root.appendChild(applyBtn);
    onEpicVersesRenderChatMessageHTML(res.message, root);
    await applyBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(downedAlly.system.attributes.hp.value, 6, "Downed ally must be healed when clicking Apply");
    assert.equal(applyBtn.disabled, false);

    // 3. Level 3-5 native Bardic Inspiration UtilityActivity rollFormula triggers whispered Irony prompt
    const beforeCount = env.messages.length;
    const biItem = bard.items.get("itmBI00000000001");
    const inspireAct = biItem.system.activities.get("actInspire000001");
    env.Hooks.callAll("dnd5e.rollFormula", [{ total: 5 }], { subject: inspireAct });
    await new Promise((r) => setTimeout(r, 10));
    const ironyMsgs = env.messages
      .slice(beforeCount)
      .filter((m) => m.flags?.[MODULE_ID]?.[EP_FLAGS.CHAT_CARD]?.kind === "irony");
    assert.equal(ironyMsgs.length, 1, "Native Lv 3-5 BI rollFormula must whisper an Irony reaction prompt");
    assert.equal(ironyMsgs[0].flags[MODULE_ID][EP_FLAGS.CHAT_CARD].penalty, 5);
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry final 4-agent sweep (Lv 3): TokenDocument unwrap+elevation, downed Bard guard, 0-BI unknown-range prompt, hidden token suppression, Tragedy messageConfig.create=false, and midi-qol system.changes", async () => {
  const env = createFoundryEnvironment({ isGM: true });
  try {
    registerEpicPoetrySocket();
    registerEpicVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.PROMPT_POETRY_CHRONICLE, { default: false });

    const bard = env.addActor(
      makeBard({ id: "swp3Bard00000001", level: 6, cha: 18, biMax: 4, biSpent: 0, verseCount: 15 })
    );
    const ally = env.addActor(makeAlly({ id: "swp3Ally00000001", name: "Patroclus", hp: 20, maxHp: 35 }));
    const foe = env.addActor(makeAlly({ id: "swp3Foe000000001", name: "Harpy", hp: 30, maxHp: 30 }));
    foe.type = "npc";
    foe.hasPlayerOwner = false;
    foe.prototypeToken = { disposition: -1 };

    // A1-1: TokenDocument from getActiveTokens(true, true) unwraps .object and passes elevation to measurePath
    let seenPoints = null;
    env.canvas.grid.measurePath = (pts) => {
      seenPoints = pts;
      const dx = (pts[1].x - pts[0].x) / 20;
      const dy = (pts[1].y - pts[0].y) / 20;
      const dz = (pts[1].elevation ?? 0) - (pts[0].elevation ?? 0);
      return { distance: Math.hypot(dx, dy, dz) };
    };
    const bardPlaceable = { id: "tokBard", center: { x: 50, y: 50 }, document: { id: "tokBard", elevation: 0, hidden: false }, actor: bard };
    const foePlaceable = { id: "tokFoe", center: { x: 50, y: 50 }, document: { id: "tokFoe", elevation: 60, hidden: false }, actor: foe };
    bard.getActiveTokens = () => [{ id: "tokBard", x: 0, y: 0, object: bardPlaceable }];
    foe.getActiveTokens = () => [{ id: "tokFoe", x: 0, y: 0, object: foePlaceable }];

    assert.equal(isWithinArmoredPoetRange(bard, foe), false, "Flying foe 60 ft above must NOT be within 5 ft");
    assert.equal(seenPoints[0].x, 50, "TokenDocument must unwrap .object center");
    assert.equal(seenPoints[1].elevation, 60, "Elevation must be included in measurePath waypoints");

    // A1-2: Downed 0-HP Bard cannot trigger Tragedy
    bard.system.attributes.hp.value = 0;
    const selfPrompts = await triggerTragedyPromptForActor(bard);
    assert.equal(selfPrompts.length, 0, "0-HP Bard must never receive a self-Tragedy prompt");
    const downedRes = await composeEpicVerse({ bardActor: bard, kind: "tragedy", triggerWithin5Ft: true });
    assert.equal(downedRes.ok, false);
    assert.equal(downedRes.reason, "incapacitated");

    bard.system.attributes.hp.value = 40;

    // A1-4: 0 BI + unmeasured range (within5Ft === null) still posts reaction prompt
    const biItem = bard.items.get("itmBI00000000001");
    biItem.system.uses.spent = 4;
    biItem.system.uses.value = 0;
    env.game.settings.set(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, false);
    const beforeZeroBi = env.messages.length;
    env.Hooks.callAll("dnd5e.rollAttack", [{ terms: [{ faces: 20, results: [{ result: 1, active: true }] }] }], { subject: { actor: foe } });
    await new Promise((r) => setTimeout(r, 10));
    const zeroBiCards = env.messages.slice(beforeZeroBi).filter((m) => m.flags?.[MODULE_ID]?.[EP_FLAGS.CHAT_CARD]?.kind === "comedy");
    assert.equal(zeroBiCards.length, 1, "0-BI Bard with unknown range must still receive reaction prompt");

    // A1-5: Hidden token Nat 1 must NOT whisper reaction prompt
    foePlaceable.document.hidden = true;
    const beforeHidden = env.messages.length;
    env.Hooks.callAll("dnd5e.rollAttack", [{ terms: [{ faces: 20, results: [{ result: 1, active: true }] }] }], { subject: { actor: foe } });
    await new Promise((r) => setTimeout(r, 10));
    const hiddenCards = env.messages.slice(beforeHidden).filter((m) => m.flags?.[MODULE_ID]?.[EP_FLAGS.CHAT_CARD]?.type === "reaction-prompt");
    assert.equal(hiddenCards.length, 0, "Hidden enemy token must not leak reaction prompts");
    foePlaceable.document.hidden = false;

    // A1-6 / A4-2: onEpicVersesPreUseActivity suppresses native Tragedy usage card (messageConfig.create = false)
    biItem.system.uses.spent = 0;
    biItem.system.uses.value = 4;
    const tragedyAct = bard.items.get("itmEpicVerses001").system.activities.get("actTragedy000001");
    const uCfg = { triggerWithin5Ft: true };
    const mCfg = { create: true };
    assert.equal(onEpicVersesPreUseActivity(tragedyAct, uCfg, {}, mCfg), undefined);
    assert.equal(uCfg.subsequentActions, false);
    assert.equal(mCfg.create, false);

    // A1-7: midi-qol active puts disadvantage.all into Foundry v14 system.changes (not effect.flags)
    foePlaceable.document.elevation = 0;
    env.game.modules.set("midi-qol", { id: "midi-qol", active: true });
    const midiRes = await composeEpicVerse({ bardActor: bard, kind: "comedy", triggerWithin5Ft: true });
    assert.equal(midiRes.ok, true);
    env.canvas.tokens.controlled = [{ actor: foe }];
    const midiRoot = new MockElement("div");
    const midiBtn = new MockElement("button", { "data-ood-ep-action": "apply-verse-effect" });
    midiRoot.appendChild(midiBtn);
    onEpicVersesRenderChatMessageHTML(midiRes.message, midiRoot);
    await midiBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    const comedyEff = Array.from(foe.effects.values()).find((e) => e.flags?.[MODULE_ID]?.[EP_FLAGS.ONE_SHOT_EFFECT]?.kind === "comedy");
    assert.ok(comedyEff);
    assert.equal(comedyEff.flags["midi-qol"], undefined, "midi-qol must not be written to effect.flags");
    assert.ok(
      comedyEff.system.changes.some((c) => c.key === "flags.midi-qol.disadvantage.all" && c.type === "override" && c.phase === "initial"),
      "midi-qol compat must use Foundry v14 system.changes"
    );
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry final 4-agent sweep (Lv 6, Lv 14, Socket & Chronicle): native BI rollFormula Foresight/expiry, picker Cancel refund via deltas, Protection post-dialog re-validation, Ingenuity suppression, 2024 Paladin's Smite spell eligibility, Poetic End guards, socket try/catch, and Chronicle ownership sync", async () => {
  const env = createFoundryEnvironment({ isGM: true });
  try {
    registerEpicPoetrySocket();
    registerInspirationalVerses();
    registerPoeticEnd();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, { default: true });

    const bard = env.addActor(
      makeBard({ id: "swp6Bard00000001", level: 14, cha: 18, biMax: 4, biSpent: 0, verseCount: 120 })
    );
    const ally = env.addActor(makeAlly({ id: "swp6Ally00000001", name: "Achilles", hp: 20, maxHp: 40 }));
    const biItem = bard.items.get("itmBI00000000001");
    const inspireAct = biItem.system.activities.get("actInspire000001");

    // A2-1: Native dnd5e Inspire rollFormula upgrades Foresight to min5 and expends epInspiration
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "foresight" });
    env.game.user.character = ally;
    const rollCfg = { subject: inspireAct, rolls: [{ parts: ["@scale.bard.inspiration"] }] };
    onInspirationalPreRollFormula(rollCfg);
    assert.equal(rollCfg.rolls[0].parts[0], "1d10min5", "Native BI rollFormula must upgrade Foresight with min5");
    await onInspirationalRollFormula([{ total: 6 }], { subject: inspireAct });
    assert.equal(ally.effects.size, 0, "Native BI rollFormula must expend active epInspiration effect");

    // A2-2: Picker cancel refunds BI via activity.refund(results.message.system.deltas) and clears deltas
    let refundedArg = null;
    inspireAct.refund = async (deltas) => {
      refundedArg = deltas;
      biItem.system.uses.spent = Math.max(0, biItem.system.uses.spent - 1);
    };
    biItem.system.uses.spent = 1;
    const mockDeltas = { actor: [], item: { [biItem.id]: [{ keyPath: "system.uses.spent", delta: 1 }] } };
    let clearedDeltas = false;
    const mockMsg = {
      system: { deltas: mockDeltas },
      async update(u) {
        if (u["system.deltas"] === null) clearedDeltas = true;
      },
    };
    env.DialogV2.queueResult("cancel");
    const cancelRes = await onInspirationalPostUseActivity(inspireAct, {}, { message: mockMsg }, { targetActor: ally });
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.reason, "cancelled");
    assert.strictEqual(refundedArg, mockDeltas, "Refund must pass results.message.system.deltas (not results.updates)");
    assert.equal(clearedDeltas, true, "Message deltas must be cleared after refund");
    assert.equal(biItem.system.uses.spent, 0);

    // A2-3: Protection aborts without overwriting HP if healed above 0 while dialog is open
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "protection" });
    ally.system.attributes.hp.value = 0;
    const origWait = env.DialogV2.wait;
    env.DialogV2.wait = async () => {
      // Simulate Healing Word bringing ally to 12 HP while player is deciding
      ally.system.attributes.hp.value = 12;
      return true;
    };
    const healedRes = await handleProtectionZeroHpIntercept(ally, { system: { attributes: { hp: { value: 0 } } } }, { previousHp: 20 });
    env.DialogV2.wait = origWait;
    assert.equal(healedRes.ok, false);
    assert.equal(healedRes.reason, "already-healed");
    assert.equal(ally.system.attributes.hp.value, 12, "Protection must not overwrite Healing Word HP downward");

    // A2-4: Ingenuity respects advantage-suppressing ActiveEffect (rollOpts.advantage === false)
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally, verseKey: "ingenuity" });
    const suppressedCfg = {
      subject: ally,
      ability: "int",
      rolls: [{ options: { advantage: false, disadvantage: true } }],
    };
    onIngenuityPreRollSavingThrow(suppressedCfg);
    assert.equal(suppressedCfg.advantage, undefined, "Suppressed advantage must not be overwritten with config.advantage = true");

    // A3-1: Poetic End includes 2024 Paladin's Smite granted spell (sourceItem: feat:paladins-smite) while excluding bare spells and Mystic Arcanum
    ally.items.set("splSmite00000001", {
      id: "splSmite00000001",
      name: "Divine Smite",
      type: "spell",
      system: {
        identifier: "divine-smite",
        sourceItem: "feat:paladins-smite",
        uses: { max: 1, spent: 1, recovery: [{ period: "lr", type: "recoverAll" }] },
      },
      async update() {},
    });
    ally.items.set("splMystic0000001", {
      id: "splMystic0000001",
      name: "Mass Suggestion",
      type: "spell",
      system: {
        identifier: "mass-suggestion",
        sourceItem: "feat:mystic-arcanum",
        uses: { max: 1, spent: 1, recovery: [{ period: "lr", type: "recoverAll" }] },
      },
      async update() {},
    });
    const eligible = getEligiblePoeticEndItems(ally);
    assert.ok(eligible.some((e) => e.itemId === "splSmite00000001"), "2024 Paladin's Smite spell must be eligible for Poetic End");
    assert.equal(eligible.some((e) => e.itemId === "splMystic0000001"), false, "Mystic Arcanum spell must remain excluded");

    // A3-4: Local fast-path deleteEmbeddedDocuments throwing returns { ok: false } cleanly
    const origDelete = ally.deleteEmbeddedDocuments.bind(ally);
    ally.deleteEmbeddedDocuments = async () => {
      throw new Error("ActiveEffect does not exist");
    };
    const safeRem = await removeEffectsFromActor({ targetActorUuid: ally.uuid, matchFlagKey: EP_FLAGS.INSPIRATION });
    ally.deleteEmbeddedDocuments = origDelete;
    assert.equal(safeRem.ok, false);
    assert.ok(safeRem.reason.includes("does not exist"));

    // A4-1: Existing GM-created Chronicle updates ownership when player owner syncs
    const existingJournal = {
      id: "jrnChronicle0001",
      uuid: "JournalEntry.jrnChronicle0001",
      name: "Chronicle",
      ownership: { default: 0, userGM: 3 },
      flags: { [MODULE_ID]: { chronicleActorUuid: bard.uuid } },
      getFlag(scope, key) {
        return this.flags?.[scope]?.[key];
      },
      async update(changes) {
        if (changes.ownership) this.ownership = changes.ownership;
      },
    };
    env.game.journal = new Map([[existingJournal.id, existingJournal]]);
    const syncRes = await createChronicleJournal({
      actorUuid: bard.uuid,
      title: "Chronicle",
      ownerUserIds: ["usrPlayer1"],
      defaultOwnership: 0,
    });
    assert.equal(syncRes.ok, true);
    assert.equal(existingJournal.ownership.usrPlayer1, 3, "Existing Chronicle must grant OWNER to newly added player owner");
  } finally {
    env.cleanup();
  }
});

test("Final sweep regressions: picker locked-tier guard, preUseActivity target checks, flat HP keys, GM-controlled BI ally, and Poetic End parent multi-LR", async () => {
  const env = createFoundryEnvironment({ isGM: true });
  try {
    registerEpicPoetrySocket();
    registerEpicVerses();
    registerInspirationalVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENABLE_REACTION_PROMPTS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, { default: true });

    const bard = env.addActor(makeBard({ id: "fsBard0000000001", name: "Orpheus", level: 14, cha: 14, verseCount: 10 }));
    const ally1 = env.addActor(makeAlly({ id: "fsAlly0000000001", name: "Jason", hp: 12, maxHp: 30 }));
    const ally2 = env.addActor(makeAlly({ id: "fsAlly0000000002", name: "Atalanta", hp: 15, maxHp: 30 }));
    const ally3 = env.addActor(makeAlly({ id: "fsAlly0000000003", name: "Heracles", hp: 20, maxHp: 40 }));
    const foe = env.addActor({
      _id: "fsFoe00000000001",
      name: "Gorgon",
      type: "npc",
      isOwner: false,
      hasPlayerOwner: false,
      prototypeToken: { disposition: -1 },
      system: { attributes: { hp: { value: 25, max: 25, temp: 0 } } },
    });

    const bardTok = env.addCanvasToken(bard, { id: "fsTokBard", x: 0, y: 0 });
    const ally1Tok = env.addCanvasToken(ally1, { id: "fsTokAlly1", x: 100, y: 0 }); // 5 ft
    const ally2Tok = env.addCanvasToken(ally2, { id: "fsTokAlly2", x: 200, y: 0 }); // 10 ft
    const farTok = env.addCanvasToken(ally3, { id: "fsTokAlly3", x: 800, y: 0 }); // 40 ft (> 30 ft)
    const foeTok = env.addCanvasToken(foe, { id: "fsTokFoe", x: 100, y: 0, disposition: -1 });
    assert.ok(bardTok && ally1Tok && ally2Tok && farTok && foeTok);

    // 1. promptInspirationalVersePicker rejects locked verse even if dialog returns it
    await env.game.settings.set(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, true);
    env.DialogV2.queueResult({ verseKey: "spellheart", damageType: null });
    const lockedPick = await promptInspirationalVersePicker(bard, ally1);
    assert.equal(lockedPick, null, "Picker must reject locked verse (threshold 120 > count 10)");

    env.DialogV2.queueResult({ verseKey: "agility", damageType: null });
    const unlockedPick = await promptInspirationalVersePicker(bard, ally1);
    assert.deepEqual(unlockedPick, { verseKey: "agility", damageType: null });

    await env.game.settings.set(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, false);
    env.DialogV2.queueResult({ verseKey: "spellheart", damageType: null });
    const overridePick = await promptInspirationalVersePicker(bard, ally1);
    assert.deepEqual(overridePick, { verseKey: "spellheart", damageType: null });
    await env.game.settings.set(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, true);

    // 2. onEpicVersesPreUseActivity trusts players/GMs and does not hard-block on targets or 30-ft range
    const evItem = bard.items.get("itmEpicVerses001");
    const comedyAct = evItem.system.activities.get("actComedy0000001");
    const ironyAct = evItem.system.activities.get("actIrony00000001");
    const tragedyAct = evItem.system.activities.get("actTragedy000001");

    assert.equal(onEpicVersesPreUseActivity(comedyAct, { targets: [ally1, ally2, foe] }), undefined);
    assert.equal(onEpicVersesPreUseActivity(comedyAct, { targets: [ally3] }), undefined);
    assert.equal(onEpicVersesPreUseActivity(ironyAct, { targets: [ally1, ally2] }), undefined);
    assert.equal(onEpicVersesPreUseActivity(tragedyAct, { targets: [foe] }), undefined);
    assert.equal(onEpicVersesPreUseActivity(tragedyAct, { targets: [bard] }), undefined);

    // 3. Flat dot-notation HP update triggers Tragedy and Protection hooks
    env.messages.length = 0;
    const flatZero = { "system.attributes.hp.value": 0 };
    env.Hooks.callAll("preUpdateActor", ally1, flatZero, {});
    ally1.system.attributes.hp.value = 0;
    await env.Hooks.callAll("updateActor", ally1, flatZero, {}, env.game.user.id);
    const flatTragedyCards = env.messages.filter(
      (m) => m.flags?.[MODULE_ID]?.[EP_FLAGS.CHAT_CARD]?.kind === "tragedy"
    );
    assert.equal(flatTragedyCards.length, 1, "Flat dot-notation HP=0 update must trigger Tragedy prompt");

    ally2.system.attributes.hp.value = 10;
    await applyInspirationalVerse({ bardActor: bard, targetActor: ally2, verseKey: "protection" });
    env.DialogV2.queueResult(true);
    env.Roll.queueResult(6);
    onProtectionPreUpdateActor(ally2, flatZero);
    ally2.system.attributes.hp.value = 0;
    const flatProtRes = await onProtectionUpdateActor(ally2, flatZero, {}, env.game.user.id);
    assert.equal(flatProtRes?.ok, true, "Flat dot-notation HP=0 update must trigger Protection intercept");
    assert.equal(ally2.system.attributes.hp.value, 6);

    // 4. onRollFormulaEpicVerses resolves GM-controlled ally token when game.user.character is null
    env.messages.length = 0;
    env.game.user.character = null;
    env.canvas.tokens.controlled = [ally1Tok];
    const biItem = bard.items.get("itmBI00000000001");
    const inspireAct = biItem.system.activities.get("actInspire000001");
    await env.Hooks.callAll("dnd5e.rollFormula", [{ total: 7 }], { subject: inspireAct });
    const ironyPrompt = env.messages.find(
      (m) => m.flags?.[MODULE_ID]?.[EP_FLAGS.CHAT_CARD]?.kind === "irony"
    );
    assert.ok(ironyPrompt, "GM-controlled ally BI roll must dispatch Irony prompt");
    assert.equal(
      ironyPrompt.flags[MODULE_ID][EP_FLAGS.CHAT_CARD].triggerActorUuid,
      ally1.uuid,
      "Irony prompt must identify GM-controlled ally token for Armored Poet 5-ft check"
    );
    assert.equal(
      ironyPrompt.flags[MODULE_ID][EP_FLAGS.CHAT_CARD].within5Ft,
      true,
      "Ally at 5 ft must be detected as within Armored Poet range"
    );

    // 5. getEligiblePoeticEndItems excludes activities whose parent item is multi-Long-Rest restricted
    ally1.items.set("featParentMultiLR", {
      id: "featParentMultiLR",
      name: "Divine Intervention",
      type: "feat",
      flags: { [MODULE_ID]: { multiLongRest: true } },
      system: {
        identifier: "divine-intervention",
        uses: { max: 0, spent: 0, recovery: [] },
        activities: new Map([
          [
            "actDivine0000001",
            {
              id: "actDivine0000001",
              name: "Invoke",
              uses: { max: 1, spent: 1, recovery: [{ period: "lr", type: "recoverAll" }] },
            },
          ],
        ]),
      },
      async update() {},
    });
    const eligAfterParentMulti = getEligiblePoeticEndItems(ally1);
    assert.equal(
      eligAfterParentMulti.some((e) => e.itemId === "featParentMultiLR"),
      false,
      "Activity under a multi-Long-Rest parent item must be excluded from Poetic End"
    );
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry: targetless Bardic Inspiration & Epic Verses allow activation and apply effects from chat respecting permissions", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    registerEpicPoetrySocket();
    registerEpicVerses();
    registerInspirationalVerses();
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ENFORCE_VERSE_THRESHOLDS, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.AUTO_ARMORED_POET_RANGE_CHECK, { default: true });
    env.game.settings.register(MODULE_ID, EP_SETTINGS.PROMPT_POETRY_CHRONICLE, { default: false });

    const bard = env.addActor(
      makeBard({ id: "epNoTgtBard00001", level: 6, cha: 18, biMax: 4, biSpent: 0, verseCount: 0 })
    );
    const ownedAlly = env.addActor(makeAlly({ id: "epNoTgtAlly00001", name: "Jason", hp: 0, maxHp: 25, isOwner: true }));
    const unownedNpc = env.addActor({
      _id: "epNoTgtFoe000001",
      name: "Harpy",
      type: "npc",
      isOwner: false,
      system: { attributes: { hp: { value: 20, max: 20, temp: 0 } } },
    });

    const ownedTok = env.addCanvasToken(ownedAlly, { id: "tokNoTgtAlly", x: 100, y: 0 });
    const unownedTok = env.addCanvasToken(unownedNpc, { id: "tokNoTgtFoe", x: 200, y: 0 });
    env.game.user.targets = new Set();
    env.canvas.tokens.controlled = [];

    // 1. Bardic Inspiration (Inspirational Verses) works with no target and posts Apply button
    const inspireAct = bard.items.get("itmBI00000000001").system.activities.get("actInspire000001");
    assert.equal(onInspirationalPreUseActivity(inspireAct), undefined);

    env.DialogV2.queueResult({ verseKey: "vigor", damageType: "cold" });
    const biRes = await onInspirationalPostUseActivity(inspireAct, {}, {});
    assert.equal(biRes.ok, true);
    assert.equal(biRes.pendingApply, true);
    assert.ok(biRes.message.content.includes('data-ood-ep-action="apply-inspirational-verse"'));

    const clickBtn = (btn) =>
      btn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });

    const biRoot = new MockElement("div");
    const biBtn = new MockElement("button", {
      "data-ood-ep-action": "apply-inspirational-verse",
    });
    biRoot.appendChild(biBtn);
    onInspirationalRenderChatMessageHTML(biRes.message, biRoot);

    // Clicking Apply with no controlled/targeted token warns and applies nothing
    await clickBtn(biBtn);
    assert.equal(ownedAlly.effects.size, 0);

    // Non-GM selecting unowned token cannot apply
    env.canvas.tokens.controlled = [unownedTok];
    await clickBtn(biBtn);
    assert.equal(unownedNpc.effects.size, 0);

    // Owner selecting owned ally applies Vigor effect + floor(6/2) = 3 Temp HP
    env.canvas.tokens.controlled = [ownedTok];
    await clickBtn(biBtn);
    assert.equal(ownedAlly.effects.size, 1);
    assert.equal(ownedAlly.system.attributes.hp.temp, 3);

    // 2. Epic Verses (Comedy) works with no target and applies via chat Apply button
    env.canvas.tokens.controlled = [];
    env.DialogV2.queueResult(false); // manual Armored Poet check -> not within 5 ft (spends 1 BI)
    const comedyRes = await composeEpicVerse({ bardActor: bard, kind: "comedy" });
    assert.equal(comedyRes.ok, true);
    assert.equal(getVerseCount(bard), 1);
    assert.equal(bard.items.get("itmBI00000000001").system.uses.spent, 1);

    const comedyMsg = env.messages[env.messages.length - 1];
    assert.ok(comedyMsg.content.includes('data-ood-ep-action="apply-verse-effect"'));

    const comedyRoot = new MockElement("div");
    const comedyBtn = new MockElement("button", {
      "data-ood-ep-action": "apply-verse-effect",
    });
    comedyRoot.appendChild(comedyBtn);
    onEpicVersesRenderChatMessageHTML(comedyMsg, comedyRoot);

    // Non-GM cannot apply to unowned NPC
    env.canvas.tokens.controlled = [unownedTok];
    await clickBtn(comedyBtn);
    assert.equal(unownedNpc.effects.size, 0);

    // GM can apply to unowned NPC
    env.game.user.isGM = true;
    await clickBtn(comedyBtn);
    assert.equal(unownedNpc.effects.size, 1);
    assert.equal(
      unownedNpc.effects.values().next().value.getFlag(MODULE_ID, EP_FLAGS.ONE_SHOT_EFFECT)?.kind,
      "comedy"
    );

    // 3. Epic Verses (Tragedy) works with no target and heals via chat Apply button
    env.game.user.isGM = false;
    env.canvas.tokens.controlled = [];
    env.DialogV2.queueResult(true); // manual Armored Poet check -> within 5 ft (free)
    env.Roll.queueResult(5);
    const tragedyRes = await composeEpicVerse({ bardActor: bard, kind: "tragedy", targets: [] });
    assert.equal(tragedyRes.ok, true);
    assert.equal(tragedyRes.healAmount, 5);
    assert.equal(ownedAlly.system.attributes.hp.value, 0);

    const tragedyMsg = env.messages[env.messages.length - 1];
    assert.ok(tragedyMsg.content.includes('data-ood-ep-action="apply-verse-effect"'));

    const tragedyRoot = new MockElement("div");
    const tragedyBtn = new MockElement("button", {
      "data-ood-ep-action": "apply-verse-effect",
    });
    tragedyRoot.appendChild(tragedyBtn);
    onEpicVersesRenderChatMessageHTML(tragedyMsg, tragedyRoot);

    env.canvas.tokens.controlled = [ownedTok];
    await clickBtn(tragedyBtn);
    assert.equal(ownedAlly.system.attributes.hp.value, 5);
  } finally {
    env.cleanup();
  }
});


