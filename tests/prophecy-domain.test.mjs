/**
 * Cleric: Prophecy Domain compendium, LevelDB round-trip, localization, and automation tests.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractPack } from "@foundryvtt/foundryvtt-cli";

import {
  REPO_ROOT,
  MockActor,
  MockActiveEffect,
  MockElement,
  getProperty,
  createFoundryEnvironment,
} from "./helpers/foundry-mock.mjs";
import {
  MODULE_ID,
  PR_ACTIVITY_ROLES,
  PR_FLAGS,
  PR_IDS,
  PR_ITEM_IDENTIFIERS,
  PR_PACKS,
  PR_SPELL_UUIDS,
} from "../scripts/prophecy-domain/constants.mjs";
import {
  computeBlessingTempHp,
  getTranceReactionOptions,
  handleBlessingApplyTempHpAction,
  handleBlessingOfForesight,
  handleEndPropheticTranceAction,
  handleGainTranceExhaustionAction,
  handlePropheticTranceReaction,
  onPreCreateTranceEffect,
  registerProphecyDomain,
} from "../scripts/prophecy-domain/automations.mjs";

const ID_16_REGEX = /^[A-Za-z0-9]{16}$/;

function loadProphecySources() {
  const dir = path.join(REPO_ROOT, "packs/_source/prophecy-domain/items");
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((name) => {
      const abs = path.join(dir, name);
      return {
        file: path.relative(REPO_ROOT, abs),
        doc: JSON.parse(fs.readFileSync(abs, "utf8")),
      };
    });
}

function makeProphecyCleric({ level = 3, wisMod = 3, hasVisions = false, hasPerfect = false, isOwner = true } = {}) {
  const items = [
    { _id: "clericClass00001", name: "Cleric", type: "class", system: { identifier: "cleric", levels: level } },
    {
      _id: PR_IDS.SUBCLASS,
      name: "Prophecy Domain",
      type: "subclass",
      system: { identifier: PR_ITEM_IDENTIFIERS.SUBCLASS, classIdentifier: "cleric" },
    },
    {
      _id: PR_IDS.BLESSING_OF_FORESIGHT,
      name: "Blessing of Foresight",
      type: "feat",
      system: { identifier: PR_ITEM_IDENTIFIERS.BLESSING_OF_FORESIGHT },
    },
    {
      _id: PR_IDS.PROPHETIC_TRANCE,
      name: "Channel Divinity: Prophetic Trance",
      type: "feat",
      system: {
        identifier: PR_ITEM_IDENTIFIERS.PROPHETIC_TRANCE,
        activities: {
          [PR_IDS.ACT_TRANCE_REACTION]: {
            _id: PR_IDS.ACT_TRANCE_REACTION,
            type: "utility",
            name: "Prophetic Trance Reaction",
            activation: { type: "reaction", value: 1 },
            flags: { [MODULE_ID]: { [PR_FLAGS.ACTIVITY_ROLE]: PR_ACTIVITY_ROLES.TRANCE_REACTION } },
          },
        },
      },
    },
  ];
  if (hasVisions) {
    items.push({
      _id: PR_IDS.VISIONS_OF_DANGER,
      name: "Visions of Danger",
      type: "feat",
      system: { identifier: PR_ITEM_IDENTIFIERS.VISIONS_OF_DANGER },
    });
  }
  if (hasPerfect) {
    items.push({
      _id: PR_IDS.PERFECT_FORESIGHT,
      name: "Perfect Foresight",
      type: "feat",
      system: { identifier: PR_ITEM_IDENTIFIERS.PERFECT_FORESIGHT },
    });
  }

  return new MockActor({
    _id: "prClericActor001",
    name: "Cassandra",
    type: "character",
    isOwner,
    system: {
      abilities: { wis: { mod: wisMod } },
      attributes: { hp: { value: 30, max: 30, temp: 0 }, exhaustion: 0 },
    },
    items,
  });
}

test("Prophecy Domain: manifest, source JSON schema, advancements, and localization keys are valid", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "module.json"), "utf8"));
  const pack = manifest.packs?.find((p) => p.name === "prophecy-domain-items");
  assert.ok(pack, "module.json must declare prophecy-domain-items pack");
  assert.equal(pack.type, "Item");
  assert.equal(pack.system, "dnd5e");

  const sources = loadProphecySources();
  assert.equal(sources.length, 8, "Expected 8 Prophecy Domain JSON files (2 folders + 1 subclass + 5 features)");

  const seenIds = new Set();
  const itemsById = new Map();
  for (const { file, doc } of sources) {
    assert.match(doc._id, ID_16_REGEX, `Invalid _id in ${file}`);
    assert.ok(!seenIds.has(doc._id), `Duplicate _id ${doc._id} in ${file}`);
    seenIds.add(doc._id);
    assert.equal(doc._stats?.coreVersion, "14.369");
    assert.equal(doc._stats?.systemId, "dnd5e");

    if (file.includes("_folder-")) {
      assert.equal(doc._key, `!folders!${doc._id}`);
      continue;
    }

    itemsById.set(doc._id, doc);
    assert.equal(doc._key, `!items!${doc._id}`);
    assert.equal(doc.system?.source?.rules, "2024");
    assert.equal(doc.system?.source?.page, "242");

    for (const [advKey, adv] of Object.entries(doc.system.advancement ?? {})) {
      assert.equal(adv._id, advKey);
      assert.match(adv._id, ID_16_REGEX);
      assert.equal("title" in adv, false, "Must use name, not title");
    }
    for (const [actKey, act] of Object.entries(doc.system.activities ?? {})) {
      assert.equal(act._id, actKey);
      assert.match(act._id, ID_16_REGEX);
    }
  }

  const subclass = itemsById.get(PR_IDS.SUBCLASS);
  assert.equal(subclass.type, "subclass");
  assert.equal(subclass.system.classIdentifier, "cleric");
  assert.equal(subclass.system.identifier, "prophecy");

  const advs = Object.values(subclass.system.advancement);
  const spellGrantsByLevel = new Map();
  for (const adv of advs.filter((a) => a.type === "ItemGrant" && a.configuration?.spell)) {
    assert.equal(adv.configuration.spell.prepared, 2, "Domain spells must be Always Prepared (2)");
    spellGrantsByLevel.set(
      adv.level,
      adv.configuration.items.map((i) => i.uuid),
    );
  }
  assert.deepEqual(spellGrantsByLevel.get(3), [
    PR_SPELL_UUIDS.AUGURY,
    PR_SPELL_UUIDS.BLESS,
    PR_SPELL_UUIDS.IDENTIFY,
    PR_SPELL_UUIDS.LESSER_RESTORATION,
  ]);
  assert.deepEqual(spellGrantsByLevel.get(5), [
    PR_SPELL_UUIDS.BEACON_OF_HOPE,
    PR_SPELL_UUIDS.CLAIRVOYANCE,
  ]);
  assert.deepEqual(spellGrantsByLevel.get(7), [
    PR_SPELL_UUIDS.DEATH_WARD,
    PR_SPELL_UUIDS.DIVINATION,
  ]);
  assert.deepEqual(spellGrantsByLevel.get(9), [
    PR_SPELL_UUIDS.TELEPATHIC_BOND,
    PR_SPELL_UUIDS.SCRYING,
  ]);

  const trance = itemsById.get(PR_IDS.PROPHETIC_TRANCE);
  assert.equal(trance.system.type.subtype, "channelDivinity");
  assert.equal(
    trance.system.activities[PR_IDS.ACT_TRANCE_ENTER].consumption.targets[0].target,
    "feat:channel-divinity-cleric",
  );
  assert.equal(trance.effects[0].duration.value, 600);

  const visions = itemsById.get(PR_IDS.VISIONS_OF_DANGER);
  assert.equal(visions.system.uses.max, "2");
  assert.equal(visions.system.uses.recovery[0].period, "sr");

  const blessing = itemsById.get(PR_IDS.BLESSING_OF_FORESIGHT);
  const healAct = blessing.system.activities[PR_IDS.ACT_BLESSING];
  assert.equal(healAct.type, "heal");
  assert.deepEqual(healAct.healing.types, ["temphp"]);
  assert.equal(healAct.healing.custom.formula, "@abilities.wis.mod + @classes.cleric.levels");

  // Verify all OOD_PR.* keys referenced in scripts/prophecy-domain/ exist in lang/en.json
  const enData = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "lang/en.json"), "utf8"));
  const autoSrc = fs.readFileSync(
    path.join(REPO_ROOT, "scripts/prophecy-domain/automations.mjs"),
    "utf8",
  );
  for (const match of autoSrc.matchAll(/["'`](OOD_PR(?:\.[A-Za-z0-9_]+)+)["'`]/g)) {
    const resolved = getProperty(enData, match[1]);
    assert.equal(typeof resolved, "string", `Missing localization key ${match[1]}`);
  }
});

test("Prophecy Domain: compiled LevelDB pack round-trips cleanly via foundryvtt-cli extractPack", async () => {
  const packDir = path.join(REPO_ROOT, "packs", "prophecy-domain-items");
  assert.ok(fs.readdirSync(packDir).some((f) => f.endsWith(".ldb")));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ood-pr-unpack-"));
  try {
    const tmpPack = path.join(tmpRoot, "pack");
    const outDir = path.join(tmpRoot, "out");
    fs.cpSync(packDir, tmpPack, { recursive: true });
    await extractPack(tmpPack, outDir, { log: false });

    const unpacked = fs
      .readdirSync(outDir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(outDir, f), "utf8")));

    assert.equal(unpacked.length, 8, "Unpacked pack must contain 6 items + 2 folders");
    assert.ok(unpacked.some((d) => d._id === PR_IDS.SUBCLASS));
    assert.ok(unpacked.some((d) => d._id === PR_IDS.PROPHETIC_TRANCE));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Prophecy Domain: Blessing of Foresight posts reusable chat Apply Temp HP button and respects higher Temp HP", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  const cleric = makeProphecyCleric({ level: 5, wisMod: 4 });
  const ally = new MockActor({
    _id: "prAllyActor00001",
    name: "Hector",
    isOwner: true,
    system: { attributes: { hp: { value: 40, max: 40, temp: 3 } } },
  });
  const ally2 = new MockActor({
    _id: "prAllyActor00002",
    name: "Patroclus",
    isOwner: true,
    system: { attributes: { hp: { value: 35, max: 35, temp: 12 } } },
  });

  assert.equal(computeBlessingTempHp(cleric), 9);

  // Non-divination spell ignored
  const blessRes = await handleBlessingOfForesight(
    { actor: cleric, item: { name: "Bless", type: "spell", system: { school: "enc", level: 1 } } },
    { consume: { spellSlot: true } },
    {},
    { actor: { "system.spells.spell1.value": 3 } },
  );
  assert.equal(blessRes.triggered, false);

  // Divination cantrip ignored
  const cantripRes = await handleBlessingOfForesight(
    { actor: cleric, item: { name: "Guidance", type: "spell", system: { school: "div", level: 0 } } },
    { consume: { spellSlot: true } },
  );
  assert.equal(cantripRes.triggered, false);

  // Leveled Divination spell with slot posts chat card with reusable Apply button (no modal, no auto-mutate)
  const auguryRes = await handleBlessingOfForesight(
    { actor: cleric, item: { name: "Augury", type: "spell", system: { school: "div", level: 2 } } },
    { consume: { spellSlot: true } },
    {},
    { actor: { "system.spells.spell2.value": 2 } },
  );
  assert.equal(auguryRes.triggered, true);
  assert.equal(auguryRes.tempHp, 9);
  assert.ok(auguryRes.message);
  assert.ok(auguryRes.message.content.includes('data-ood-pr-action="apply-blessing-temp-hp"'));
  assert.equal(ally.system.attributes.hp.temp, 3, "Must not auto-mutate before Apply click");

  // Selecting an owned token and clicking Apply grants Temp HP = 9 (beats existing 3) and keeps button enabled
  globalThis.canvas.tokens.controlled = [{ actor: ally }];
  const btn = new MockElement("button", { "data-ood-pr-action": "apply-blessing-temp-hp" });
  const applyRes1 = await handleBlessingApplyTempHpAction(auguryRes.message, btn);
  assert.equal(applyRes1.ok, true);
  assert.equal(ally.system.attributes.hp.temp, 9);
  assert.equal(btn.disabled, false, "Apply button must stay enabled for reuse");

  // Re-clicking on another owned token with higher existing Temp HP (12) keeps 12
  globalThis.canvas.tokens.controlled = [{ actor: ally2 }];
  const applyRes2 = await handleBlessingApplyTempHpAction(auguryRes.message, btn);
  assert.equal(applyRes2.ok, true);
  assert.equal(ally2.system.attributes.hp.temp, 12);
  assert.equal(btn.disabled, false);

  // Unowned token is skipped cleanly without PermissionError
  const remoteAlly = new MockActor({
    _id: "prRemoteAlly0001",
    name: "Achilles",
    isOwner: false,
    system: { attributes: { hp: { value: 50, max: 50, temp: 0 } } },
  });
  globalThis.canvas.tokens.controlled = [{ actor: remoteAlly }];
  const remoteApply = await handleBlessingApplyTempHpAction(auguryRes.message, btn);
  assert.equal(remoteApply.ok, false);
  assert.equal(remoteApply.reason, "no-targets");
  assert.equal(remoteAlly.system.attributes.hp.temp, 0);
  assert.equal(env.messages.length >= 1, true);
});

test("Prophecy Domain: Prophetic Trance scales options at Lv 3/6/17, injects Lv 17 senses, tracks free uses, and posts reusable End/Exhaustion chat buttons", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  registerProphecyDomain();

  const lv3 = makeProphecyCleric({ level: 3, wisMod: 3 });
  const lv6 = makeProphecyCleric({ level: 6, wisMod: 4, hasVisions: true });
  const lv17 = env.addActor(makeProphecyCleric({ level: 17, wisMod: 2, hasVisions: true, hasPerfect: true }));

  assert.equal(getTranceReactionOptions(lv3).length, 3);
  assert.equal(getTranceReactionOptions(lv6).length, 5);
  assert.equal(getTranceReactionOptions(lv17).length, 8);

  // Level 17 preCreateActiveEffect injects free uses = WIS mod (2) + 120 ft Darkvision + See Invisible
  const tranceEffect = new MockActiveEffect(
    {
      _id: PR_IDS.EFF_PROPHETIC_TRANCE,
      name: "Prophetic Trance",
      flags: { [MODULE_ID]: { [PR_FLAGS.TRANCE_EFFECT]: true } },
      system: { changes: [] },
    },
    lv17,
  );
  onPreCreateTranceEffect(tranceEffect, {}, {}, globalThis.game.user.id);
  lv17.effects.set(tranceEffect.id, tranceEffect);

  assert.equal(tranceEffect.getFlag(MODULE_ID, PR_FLAGS.FREE_REACTIONS), 2);
  assert.ok(
    tranceEffect.system.changes.some(
      (c) => c.key === "system.attributes.senses.darkvision" && c.value === 120 && c.type === "upgrade",
    ),
  );
  assert.ok(
    tranceEffect.system.changes.some(
      (c) => c.key === "system.attributes.senses.special" && String(c.value).includes("Invisible"),
    ),
  );

  const reactionAct = lv17.items.get(PR_IDS.PROPHETIC_TRANCE).system.activities.get(PR_IDS.ACT_TRANCE_REACTION);

  // 1st Reaction (2 -> 1 free remaining): keeps trance, no End/Exhaustion buttons needed
  let dialogCalls = [];
  globalThis.foundry.applications.api.DialogV2.wait = async (cfg) => {
    dialogCalls.push(cfg.window.title);
    return "add-1d10";
  };
  const r1 = await handlePropheticTranceReaction(reactionAct);
  assert.equal(r1.ok, true);
  assert.equal(r1.freeReactionsRemaining, 1);
  assert.equal(dialogCalls.length, 1);
  assert.equal(r1.message.content.includes("end-prophetic-trance"), false);

  // 2nd Reaction (1 -> 0 free remaining): posts reusable End Trance / Gain Exhaustion buttons (no second modal!)
  dialogCalls = [];
  globalThis.foundry.applications.api.DialogV2.wait = async (cfg) => {
    dialogCalls.push(cfg.window.title);
    return "set-19";
  };
  const r2 = await handlePropheticTranceReaction(reactionAct);
  assert.equal(r2.ok, true);
  assert.equal(r2.freeReactionsRemaining, 0);
  assert.equal(dialogCalls.length, 1, "Must not open a forced second modal");
  assert.ok(r2.message.content.includes('data-ood-pr-action="end-prophetic-trance"'));
  assert.ok(r2.message.content.includes('data-ood-pr-action="gain-trance-exhaustion"'));

  // Clicking Gain 1 Level of Exhaustion increments exhaustion and keeps button enabled
  const exhBtn = new MockElement("button", { "data-ood-pr-action": "gain-trance-exhaustion" });
  const exhRes = await handleGainTranceExhaustionAction(r2.message, exhBtn);
  assert.equal(exhRes.ok, true);
  assert.equal(lv17.system.attributes.exhaustion, 1);
  assert.equal(exhBtn.disabled, false);
  assert.ok(lv17.effects.get(tranceEffect.id), "Trance effect must remain active after taking Exhaustion");

  // Clicking End Prophetic Trance deletes trance effect and keeps button enabled
  const endBtn = new MockElement("button", { "data-ood-pr-action": "end-prophetic-trance" });
  const endRes = await handleEndPropheticTranceAction(r2.message, endBtn);
  assert.equal(endRes.ok, true);
  assert.equal(endRes.tranceEnded, true);
  assert.equal(endBtn.disabled, false);
  assert.equal(lv17.effects.get(tranceEffect.id), undefined, "Trance effect must be deleted on End");

  // Even without active trance effect, Reaction still works (soft warning, no hard block)
  const rNoEffect = await handlePropheticTranceReaction(reactionAct);
  assert.equal(rNoEffect.ok, true);
});
