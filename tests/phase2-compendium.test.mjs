/**
 * Phase 2 verification tests: Compendium JSON source schema (Foundry v14 / dnd5e 6.1.2),
 * rules accuracy against Odyssey of the Dragonlords reference pages, UUID integrity,
 * and compiled LevelDB round-trip extraction.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractPack } from "@foundryvtt/foundryvtt-cli";

import { REPO_ROOT } from "./helpers/foundry-mock.mjs";
import {
  MODULE_ID,
  PACKS,
  ITEM_IDENTIFIERS,
  MOUNTED_TECHNIQUE_IDENTIFIERS,
  ACTIVITY_ROLES,
} from "../scripts/constants.mjs";

const ID_16_REGEX = /^[A-Za-z0-9]{16}$/;

function readJsonDir(relDir) {
  const fullDir = path.join(REPO_ROOT, relDir);
  assert.ok(fs.existsSync(fullDir), `Directory missing: ${relDir}`);
  return fs
    .readdirSync(fullDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((file) => ({
      file: path.join(relDir, file),
      doc: JSON.parse(fs.readFileSync(path.join(fullDir, file), "utf8")),
    }));
}

function loadAllSources() {
  const subclasses = readJsonDir("packs/_source/subclasses");
  const features = readJsonDir("packs/_source/features");
  const techniques = readJsonDir("packs/_source/techniques");
  const actors = readJsonDir("packs/_source/actors");
  const items = [...subclasses, ...features, ...techniques];
  return { subclasses, features, techniques, items, actors };
}

test("Phase 2: expected 15 Item JSONs and 1 NPC Actor JSON exist with valid unique 16-char IDs and _keys", () => {
  const { subclasses, features, techniques, items, actors } = loadAllSources();

  assert.equal(subclasses.length, 1, "Expected 1 subclass JSON");
  assert.equal(features.length, 7, "Expected 7 core feature JSONs");
  assert.equal(techniques.length, 7, "Expected 7 mounted technique JSONs");
  assert.equal(items.length, 15, "Expected 15 total Item JSONs");
  assert.equal(actors.length, 1, "Expected 1 NPC Actor JSON");

  const seenIds = new Map();
  const registerId = (id, context) => {
    assert.match(id, ID_16_REGEX, `Invalid 16-char alphanumeric _id "${id}" in ${context}`);
    assert.ok(
      !seenIds.has(id),
      `Duplicate _id "${id}" in ${context} (already used in ${seenIds.get(id)})`
    );
    seenIds.set(id, context);
  };

  for (const { file, doc } of items) {
    registerId(doc._id, file);
    assert.equal(doc._key, `!items!${doc._id}`, `Invalid _key in ${file}`);
    assert.match(
      String(doc._stats?.coreVersion ?? ""),
      /^14\./,
      `coreVersion should target Foundry v14 in ${file}`
    );
    assert.equal(doc._stats?.systemId, "dnd5e", `systemId must be dnd5e in ${file}`);

    // dnd5e 6.x: system.advancement must be a plain object, never an Array
    assert.ok(
      doc.system.advancement &&
        typeof doc.system.advancement === "object" &&
        !Array.isArray(doc.system.advancement),
      `system.advancement must be an Object (not Array) in ${file}`
    );
    for (const [advKey, adv] of Object.entries(doc.system.advancement)) {
      assert.equal(adv._id, advKey, `Advancement key/id mismatch in ${file}`);
      registerId(adv._id, `${file}#advancement.${advKey}`);
      assert.equal(
        "title" in adv,
        false,
        `dnd5e 6.x advancement must use "name", not legacy "title" in ${file}`
      );
    }

    // Activities
    for (const [actKey, act] of Object.entries(doc.system.activities ?? {})) {
      assert.equal(act._id, actKey, `Activity key/id mismatch in ${file}`);
      registerId(act._id, `${file}#activity.${actKey}`);
    }

    // Embedded ActiveEffects (v14 schema: system.changes, no legacy top-level changes)
    assert.ok(Array.isArray(doc.effects), `effects must be array in ${file}`);
    for (const eff of doc.effects) {
      registerId(eff._id, `${file}#effect.${eff._id}`);
      assert.equal(
        eff._key,
        `!items.effects!${doc._id}.${eff._id}`,
        `Invalid embedded effect _key in ${file}`
      );
      assert.equal(
        "changes" in eff,
        false,
        `v14 ActiveEffect must not use top-level "changes" in ${file}`
      );
      assert.ok(
        Array.isArray(eff.system?.changes),
        `v14 ActiveEffect must have system.changes array in ${file}`
      );
      for (const ch of eff.system.changes) {
        assert.equal(typeof ch.type, "string", `v14 ActiveEffect change must use string type in ${file}`);
        assert.equal("mode" in ch, false, `v14 ActiveEffect change must not use numeric mode in ${file}`);
      }
    }
  }

  for (const { file, doc } of actors) {
    registerId(doc._id, file);
    assert.equal(doc._key, `!actors!${doc._id}`, `Invalid Actor _key in ${file}`);
    assert.match(String(doc._stats?.coreVersion ?? ""), /^14\./);
    assert.equal(doc._stats?.systemId, "dnd5e");

    for (const embItem of doc.items ?? []) {
      registerId(embItem._id, `${file}#item.${embItem._id}`);
      assert.equal(
        embItem._key,
        `!actors.items!${doc._id}.${embItem._id}`,
        `Invalid embedded actor item _key in ${file}`
      );
      for (const [actKey, act] of Object.entries(embItem.system?.activities ?? {})) {
        assert.equal(act._id, actKey);
        registerId(act._id, `${file}#item.${embItem._id}.activity.${actKey}`);
      }
    }
  }
});

test("Phase 2: Dragon Knight subclass advancements schedule and all UUIDs resolve cleanly", () => {
  const { subclasses, items } = loadAllSources();
  const subclass = subclasses[0].doc;
  const itemsById = new Map(items.map(({ doc }) => [doc._id, doc]));

  assert.equal(subclass.type, "subclass");
  assert.equal(subclass.system.identifier, ITEM_IDENTIFIERS.SUBCLASS);
  assert.equal(subclass.system.classIdentifier, "fighter");

  const prefix = `Compendium.${PACKS.ITEMS}.Item.`;
  const resolvePackUuid = (uuid) => {
    assert.ok(
      uuid.startsWith(prefix),
      `UUID "${uuid}" must target pack ${PACKS.ITEMS}`
    );
    const id = uuid.slice(prefix.length);
    const found = itemsById.get(id);
    assert.ok(found, `UUID "${uuid}" does not resolve to any source item _id`);
    return found;
  };

  // Validate all @UUID[...] references inside subclass description
  const desc = subclass.system.description?.value ?? "";
  for (const match of desc.matchAll(/@UUID\[([^\]]+)\]/g)) {
    resolvePackUuid(match[1]);
  }

  const advancements = Object.values(subclass.system.advancement);

  // ItemGrants by level
  const grantsByLevel = new Map();
  for (const adv of advancements.filter((a) => a.type === "ItemGrant")) {
    const resolvedIds = adv.configuration.items.map(
      (entry) => resolvePackUuid(entry.uuid).system.identifier
    );
    grantsByLevel.set(adv.level, [...(grantsByLevel.get(adv.level) ?? []), ...resolvedIds]);
  }

  assert.deepEqual(
    (grantsByLevel.get(3) ?? []).sort(),
    [
      ITEM_IDENTIFIERS.MOUNTED_MASTERY,
      ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES,
      ITEM_IDENTIFIERS.SUBDUE_AND_TAME,
    ].sort()
  );
  assert.deepEqual(grantsByLevel.get(7), [ITEM_IDENTIFIERS.BONDED_STEED]);
  assert.deepEqual(grantsByLevel.get(10), [ITEM_IDENTIFIERS.KNIGHTS_REPRISAL]);
  assert.deepEqual(grantsByLevel.get(15), [ITEM_IDENTIFIERS.KNIGHT_OF_THE_SADDLE]);
  assert.deepEqual(grantsByLevel.get(18), [ITEM_IDENTIFIERS.MASTERY]);

  // Trait advancement: Animal Handling proficiency + expertise at level 3
  const traitAdv = advancements.find((a) => a.type === "Trait");
  assert.ok(traitAdv, "Subclass must include a Trait advancement for Animal Handling");
  assert.equal(traitAdv.level, 3);
  assert.equal(traitAdv.configuration.mode, "forcedExpertise");
  assert.equal(traitAdv.configuration.allowReplacements, true);
  assert.ok(traitAdv.configuration.grants.includes("skills:ani"));

  // ItemChoice advancement: all 7 Mounted Techniques with 3:2, 7:1, 10:1, 15:1, 18:2
  const choiceAdv = advancements.find((a) => a.type === "ItemChoice");
  assert.ok(choiceAdv, "Subclass must include an ItemChoice advancement for Mounted Techniques");
  const poolIdentifiers = choiceAdv.configuration.pool
    .map((entry) => resolvePackUuid(entry.uuid).system.identifier)
    .sort();
  assert.deepEqual(poolIdentifiers, [...MOUNTED_TECHNIQUE_IDENTIFIERS].sort());

  const choices = choiceAdv.configuration.choices;
  assert.equal(choices["3"]?.count, 2);
  assert.equal(choices["7"]?.count, 1);
  assert.equal(choices["10"]?.count, 1);
  assert.equal(choices["15"]?.count, 1);
  assert.equal(choices["18"]?.count, 2);
  const totalChosen = Object.values(choices).reduce((sum, c) => sum + c.count, 0);
  assert.equal(totalChosen, 7, "Total techniques learned through Level 18 must equal 7");
});

test("Phase 2: core features and all 7 Mounted Techniques match exact rules & activity contracts", () => {
  const { items } = loadAllSources();
  const byIdentifier = new Map(items.map(({ doc }) => [doc.system.identifier, doc]));

  // Subdue and Tame
  const subdue = byIdentifier.get(ITEM_IDENTIFIERS.SUBDUE_AND_TAME);
  assert.ok(subdue);
  assert.equal(subdue.system.uses.max, "1");
  assert.equal(subdue.system.uses.recovery?.[0]?.period, "lr");
  const subdueDesc = subdue.system.description.value;
  for (const term of [
    "Giant Vulture",
    "Hippogriff",
    "Griffon",
    "Young Zephyr Drake",
    "Zephyr Drake",
    "Wyvern",
    "Giant Lizard",
    "Giant Seahorse",
    "Warhorse",
    "Bond of the Dragonlords",
  ]) {
    assert.ok(subdueDesc.includes(term), `Subdue and Tame description missing "${term}"`);
  }
  const subdueActs = Object.values(subdue.system.activities);
  const actSubjugation = subdueActs.find(
    (a) => a.flags?.[MODULE_ID]?.activityRole === ACTIVITY_ROLES.SUBJUGATION
  );
  const actRestore = subdueActs.find(
    (a) => a.flags?.[MODULE_ID]?.activityRole === ACTIVITY_ROLES.RESTORE_STEED
  );
  const actRestoreSW = subdueActs.find(
    (a) => a.flags?.[MODULE_ID]?.activityRole === ACTIVITY_ROLES.RESTORE_STEED_SECOND_WIND
  );
  assert.ok(actSubjugation, "Subdue and Tame needs subjugation activity");
  assert.ok(actRestore, "Subdue and Tame needs restore-steed activity");
  assert.ok(
    actRestore.consumption.targets.some((t) => t.type === "itemUses" && t.value === "1"),
    "restore-steed activity should consume 1 own use"
  );
  assert.ok(actRestoreSW, "Subdue and Tame needs restore-steed-second-wind activity");
  assert.deepEqual(actRestoreSW.consumption.targets, []);

  // Mounted Techniques resource pool
  const pool = byIdentifier.get(ITEM_IDENTIFIERS.MOUNTED_TECHNIQUES);
  assert.ok(pool);
  assert.equal(pool.system.uses.max, "@dragonKnight.techniqueMod");
  assert.equal(pool.system.uses.recovery?.[0]?.period, "lr");
  const actRegainSW = Object.values(pool.system.activities).find(
    (a) => a.flags?.[MODULE_ID]?.activityRole === ACTIVITY_ROLES.REGAIN_TECHNIQUE_SECOND_WIND
  );
  assert.ok(actRegainSW, "Mounted Techniques needs regain-technique-second-wind activity");
  assert.deepEqual(actRegainSW.consumption.targets, []);

  // Bonded Steed & Knight's Reprisal reaction activities
  const bonded = byIdentifier.get(ITEM_IDENTIFIERS.BONDED_STEED);
  assert.ok(bonded);
  assert.ok(
    Object.values(bonded.system.activities).some(
      (a) =>
        a.activation?.type === "reaction" &&
        a.flags?.[MODULE_ID]?.activityRole === ACTIVITY_ROLES.BONDED_STEED_REACTION
    )
  );
  const reprisal = byIdentifier.get(ITEM_IDENTIFIERS.KNIGHTS_REPRISAL);
  assert.ok(reprisal);
  assert.ok(
    Object.values(reprisal.system.activities).some(
      (a) =>
        a.activation?.type === "reaction" &&
        a.flags?.[MODULE_ID]?.activityRole === ACTIVITY_ROLES.KNIGHTS_REPRISAL_REACTION
    )
  );

  // All 7 Mounted Techniques
  for (const techId of MOUNTED_TECHNIQUE_IDENTIFIERS) {
    const tech = byIdentifier.get(techId);
    assert.ok(tech, `Missing Mounted Technique: ${techId}`);
    assert.equal(tech.type, "feat");
    assert.equal(tech.system.type?.value, "class");
    assert.equal(tech.flags?.[MODULE_ID]?.isMountedTechnique, true);

    const acts = Object.values(tech.system.activities);
    assert.ok(acts.length >= 1, `${techId} must have at least 1 activity`);
    const primary = acts[0];
    assert.ok(
      primary.consumption?.targets?.some(
        (t) =>
          t.type === "itemUses" &&
          t.target === "feat:mounted-techniques" &&
          String(t.value) === "1"
      ),
      `${techId} must consume 1 use from feat:mounted-techniques`
    );
  }

  // Specific technique checks
  const feigned = byIdentifier.get(ITEM_IDENTIFIERS.FEIGNED_SHOT);
  assert.equal(Object.values(feigned.system.activities)[0].activation.type, "bonus");

  const braced = byIdentifier.get(ITEM_IDENTIFIERS.BRACED_CHARGE);
  const bracedAct = Object.values(braced.system.activities)[0];
  assert.equal(bracedAct.type, "damage");
  assert.equal(bracedAct.damage.parts[0].custom.formula, "@classes.fighter.levels");

  const pivot = byIdentifier.get(ITEM_IDENTIFIERS.PIVOT_SHOT);
  assert.equal(Object.values(pivot.system.activities)[0].activation.type, "bonus");
  assert.ok(pivot.system.description.value.includes("18"));

  const trample = byIdentifier.get(ITEM_IDENTIFIERS.TRAMPLE);
  const trampleAct = Object.values(trample.system.activities)[0];
  assert.equal(trampleAct.type, "save");
  assert.equal(trampleAct.flags?.[MODULE_ID]?.activityRole, ACTIVITY_ROLES.TRAMPLE);
  assert.deepEqual(trampleAct.save.ability, ["dex"]);
  assert.equal(trampleAct.save.dc.calculation, "");
  assert.equal(trampleAct.save.dc.formula, "8 + @steed.abilities.str.mod + @prof");
  const trampleProneId = trampleAct.effects[0]?._id;
  assert.ok(
    trample.effects.some((e) => e._id === trampleProneId && e.statuses.includes("prone")),
    "Trample must link to an embedded Prone ActiveEffect"
  );

  const sweeping = byIdentifier.get(ITEM_IDENTIFIERS.SWEEPING_CHARGE);
  const sweepingAct = Object.values(sweeping.system.activities)[0];
  assert.equal(sweepingAct.type, "damage");
  assert.equal(sweepingAct.damage.parts[0].custom.formula, "@dragonKnight.techniqueMod");

  const swaying = byIdentifier.get(ITEM_IDENTIFIERS.SWAYING_SEAT);
  const swayingAct = Object.values(swaying.system.activities)[0];
  assert.equal(swayingAct.type, "utility");
  assert.ok(
    swaying.effects.some((e) => e._id === swayingAct.effects[0]?._id),
    "Swaying Seat must link to an embedded Dodge ActiveEffect"
  );

  const parting = byIdentifier.get(ITEM_IDENTIFIERS.PARTING_WIND);
  const partingAct = Object.values(parting.system.activities)[0];
  assert.equal(partingAct.type, "utility");
  assert.ok(
    parting.effects.some(
      (e) => e._id === partingAct.effects[0]?._id && e.statuses.includes("prone")
    ),
    "Parting Wind must link to an embedded Prone ActiveEffect"
  );
});

test("Phase 2: Young Zephyr Drake NPC Actor statblock matches image.png verbatim", () => {
  const { actors } = loadAllSources();
  const drake = actors[0].doc;

  assert.equal(drake.name, "Young Zephyr Drake");
  assert.equal(drake.type, "npc");
  assert.equal(drake.system.traits.size, "lg");
  assert.equal(drake.system.details.type.value, "dragon");
  assert.equal(drake.system.details.alignment, "Unaligned");
  assert.equal(drake.system.details.cr, 2);

  // AC, HP, Movement, Senses (dnd5e 6.1.2 nested speeds & ranges)
  assert.equal(drake.system.attributes.ac.flat, 15);
  assert.equal(drake.system.attributes.hp.value, 52);
  assert.equal(drake.system.attributes.hp.max, 52);
  assert.equal(drake.system.attributes.hp.formula, "7d10 + 14");
  assert.equal(drake.system.attributes.movement.speeds.walk, "30");
  assert.equal(drake.system.attributes.movement.speeds.fly, "80");
  assert.equal(drake.system.attributes.senses.ranges.blindsight, 20);
  assert.equal(drake.system.attributes.senses.ranges.darkvision, 120);

  // Ability scores: STR 16, DEX 12, CON 15, INT 5, WIS 13, CHA 10
  assert.equal(drake.system.abilities.str.value, 16);
  assert.equal(drake.system.abilities.dex.value, 12);
  assert.equal(drake.system.abilities.con.value, 15);
  assert.equal(drake.system.abilities.int.value, 5);
  assert.equal(drake.system.abilities.wis.value, 13);
  assert.equal(drake.system.abilities.cha.value, 10);

  // Skills & Languages
  assert.equal(drake.system.skills.prc.value, 1);
  assert.deepEqual(drake.system.traits.languages.value, []);
  assert.equal(drake.system.traits.languages.custom, "");

  // Embedded Rend melee attack
  const rend = drake.items.find((i) => i.name === "Rend");
  assert.ok(rend, "Young Zephyr Drake must have Rend embedded weapon");
  assert.equal(rend.type, "weapon");
  assert.equal(rend.system.type.value, "natural");
  assert.equal(rend.system.range.reach, 5);
  assert.equal(rend.system.damage.base.number, 2);
  assert.equal(rend.system.damage.base.denomination, 6);
  assert.deepEqual(rend.system.damage.base.types, ["slashing"]);

  const rendAct = Object.values(rend.system.activities)[0];
  assert.equal(rendAct.type, "attack");
  assert.equal(rendAct.attack.ability, "str");
  assert.equal(rendAct.attack.type.value, "melee");
  assert.equal(rendAct.damage.includeBase, true);

  // Lore text
  assert.ok(drake.system.details.biography.value.includes("Forgotten Sea"));
  assert.ok(drake.system.details.biography.value.includes("Pythor"));
});

test("Phase 2: compiled LevelDB packs exist, are non-empty, and round-trip cleanly via extractPack", async () => {
  const itemsPackDir = path.join(REPO_ROOT, "packs", "dragon-knight-items");
  const actorsPackDir = path.join(REPO_ROOT, "packs", "dragon-knight-actors");

  assert.ok(fs.existsSync(itemsPackDir), "packs/dragon-knight-items must exist");
  assert.ok(fs.existsSync(actorsPackDir), "packs/dragon-knight-actors must exist");

  const itemsLdb = fs.readdirSync(itemsPackDir).filter((f) => f.endsWith(".ldb"));
  const actorsLdb = fs.readdirSync(actorsPackDir).filter((f) => f.endsWith(".ldb"));
  assert.ok(itemsLdb.length > 0, "dragon-knight-items must contain compiled .ldb files");
  assert.ok(actorsLdb.length > 0, "dragon-knight-actors must contain compiled .ldb files");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ood-dk-unpack-"));
  try {
    const outItems = path.join(tmpRoot, "items");
    const outActors = path.join(tmpRoot, "actors");
    await extractPack(itemsPackDir, outItems, { log: false });
    await extractPack(actorsPackDir, outActors, { log: false });

    const unpackedItems = fs
      .readdirSync(outItems)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(outItems, f), "utf8")));
    const unpackedActors = fs
      .readdirSync(outActors)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(outActors, f), "utf8")));

    assert.equal(unpackedItems.length, 15, "Unpacked items pack must contain all 15 Items");
    assert.equal(unpackedActors.length, 1, "Unpacked actors pack must contain Young Zephyr Drake");

    const unpackedTrample = unpackedItems.find((d) => d.system?.identifier === "trample");
    assert.ok(unpackedTrample, "Unpacked pack must include Trample");
    assert.equal(unpackedTrample.effects.length, 1, "Unpacked Trample must preserve Prone ActiveEffect");

    const unpackedDrake = unpackedActors[0];
    assert.equal(unpackedDrake.name, "Young Zephyr Drake");
    assert.equal(unpackedDrake.items.length, 1, "Unpacked Drake must preserve Rend weapon");
    assert.equal(unpackedDrake.items[0].name, "Rend");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
