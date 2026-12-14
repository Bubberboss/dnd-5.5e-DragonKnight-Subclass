/**
 * College of Epic Poetry Compendium, Manifest, Localization, Template, CSS, and Syntax Tests.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { extractPack } from "@foundryvtt/foundryvtt-cli";

import { REPO_ROOT, getProperty } from "./helpers/foundry-mock.mjs";
import {
  MODULE_ID,
  EP_IDS,
  EP_PACKS,
  EP_TEMPLATES,
  EP_UUIDS,
  EP_ITEM_IDENTIFIERS,
  EP_ACTIVITY_ROLES,
} from "../scripts/epic-poetry/constants.mjs";

const ID_16_REGEX = /^[A-Za-z0-9]{16}$/;

function walkFiles(dir, predicate, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, results);
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

function loadEpicPoetrySources() {
  const files = walkFiles(path.join(REPO_ROOT, "packs/_source/epic-poetry"), (f) =>
    f.endsWith(".json")
  ).sort();
  return files.map((absPath) => ({
    file: path.relative(REPO_ROOT, absPath),
    doc: JSON.parse(fs.readFileSync(absPath, "utf8")),
  }));
}

test("Epic Poetry: module.json declares all Dragon Knight & Epic Poetry packs, socket: true, and epic-poetry.css", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "module.json"), "utf8")
  );
  assert.equal(manifest.id, MODULE_ID);
  assert.equal(manifest.socket, true, "module.json must enable socket: true");
  assert.ok(
    manifest.styles?.includes("styles/epic-poetry.css"),
    "module.json must include styles/epic-poetry.css"
  );
  assert.ok(
    fs.existsSync(path.join(REPO_ROOT, "styles/epic-poetry.css")),
    "styles/epic-poetry.css must exist on disk"
  );

  for (const packName of [
    "dragon-knight-items",
    "dragon-knight-actors",
    "epic-poetry-items",
    "epic-poetry-journals",
  ]) {
    const pack = manifest.packs?.find((p) => p.name === packName);
    assert.ok(pack, `module.json must declare pack "${packName}"`);
    assert.equal(pack.system, "dnd5e");
    assert.ok(
      fs.existsSync(path.join(REPO_ROOT, pack.path)),
      `Compiled pack dir missing: ${pack.path}`
    );
  }

  const epItemsPack = manifest.packs.find((p) => p.name === "epic-poetry-items");
  const epJournalsPack = manifest.packs.find((p) => p.name === "epic-poetry-journals");
  assert.equal(epItemsPack.type, "Item");
  assert.equal(epJournalsPack.type, "JournalEntry");

  const tplRel = EP_TEMPLATES.VERSE_WIDGET.replace(`modules/${MODULE_ID}/`, "");
  assert.ok(
    fs.existsSync(path.join(REPO_ROOT, tplRel)),
    `Template missing on disk: ${tplRel}`
  );
});

test("Epic Poetry: all OOD_EP.* localization keys in scripts/epic-poetry/** and templates/epic-verses-widget.hbs exist in lang/en.json", () => {
  const enData = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "lang", "en.json"), "utf8")
  );
  assert.ok(enData.OOD_EP, "lang/en.json must have OOD_EP root object");

  const files = [
    ...walkFiles(path.join(REPO_ROOT, "scripts", "epic-poetry"), (f) =>
      f.endsWith(".mjs")
    ),
    path.join(REPO_ROOT, "scripts", "main.mjs"),
    path.join(REPO_ROOT, "templates", "epic-verses-widget.hbs"),
  ];

  const keyRegex = /["'`](OOD_EP(?:\.[A-Za-z0-9_]+)+)["'`]/g;
  const missing = [];
  const referencedKeys = new Set();

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    for (const match of content.matchAll(keyRegex)) {
      const key = match[1];
      referencedKeys.add(key);
      const resolved = getProperty(enData, key);
      if (typeof resolved !== "string" || resolved.trim().length === 0) {
        missing.push(`${path.relative(REPO_ROOT, file)}: ${key}`);
      }
    }
  }

  assert.ok(referencedKeys.size > 0, "Expected OOD_EP.* key references");
  assert.deepEqual(
    missing,
    [],
    `Missing OOD_EP localization keys:\n${missing.join("\n")}`
  );
});

test("Epic Poetry: epic-verses-widget.hbs omits name= and data-action= (ActorSheetV2 isolation) and epic-poetry.css supports theme-dark", () => {
  const hbs = fs.readFileSync(
    path.join(REPO_ROOT, "templates", "epic-verses-widget.hbs"),
    "utf8"
  );
  assert.equal(
    /\bname\s*=/.test(hbs),
    false,
    "epic-verses-widget.hbs must not use name= inside ActorSheetV2 <form>"
  );
  assert.equal(
    /\bdata-action\s*=/.test(hbs),
    false,
    "epic-verses-widget.hbs must not use data-action= (collides with ApplicationV2)"
  );
  assert.ok(hbs.includes("data-ood-ep-widget"));
  assert.ok(hbs.includes('data-ood-ep-action="decrement-verse"'));
  assert.ok(hbs.includes('data-ood-ep-action="increment-verse"'));
  assert.ok(hbs.includes('data-ood-ep-action="open-chronicle"'));

  const css = fs.readFileSync(
    path.join(REPO_ROOT, "styles", "epic-poetry.css"),
    "utf8"
  );
  assert.equal(
    css.includes("--dnd5e-color-card"),
    false,
    "Must not use static light-only --dnd5e-color-card"
  );
  assert.ok(
    css.includes("--dnd5e-background-card"),
    "Must use theme-aware --dnd5e-background-card"
  );
  assert.ok(
    css.includes(".theme-dark") && css.includes(".dnd5e-theme-dark"),
    "Must include both .theme-dark and .dnd5e-theme-dark overrides"
  );
});

test("Epic Poetry: all 8 source JSONs pass Foundry v14 / dnd5e 6.1.2 schema, UUIDs, and rules checks", () => {
  const sources = loadEpicPoetrySources();
  assert.equal(sources.length, 8, "Expected 8 Epic Poetry JSON source documents");

  const seenIds = new Map();
  const registerId = (id, context) => {
    assert.match(id, ID_16_REGEX, `Invalid 16-char ID "${id}" in ${context}`);
    assert.ok(
      !seenIds.has(id),
      `Duplicate _id "${id}" in ${context} (already in ${seenIds.get(id)})`
    );
    seenIds.set(id, context);
  };

  const itemsById = new Map();

  for (const { file, doc } of sources) {
    registerId(doc._id, file);
    assert.equal(doc._stats?.coreVersion, "14.369", `coreVersion in ${file}`);
    assert.equal(doc._stats?.systemId, "dnd5e", `systemId in ${file}`);

    if (file.includes("_folder-")) {
      assert.equal(doc._key, `!folders!${doc._id}`, `Folder _key in ${file}`);
      continue;
    }

    if (file.includes("/journals/")) {
      assert.equal(doc._key, `!journal!${doc._id}`, `Journal _key in ${file}`);
      assert.ok(Array.isArray(doc.pages) && doc.pages.length === 2);
      for (const page of doc.pages) {
        registerId(page._id, `${file}#page.${page._id}`);
        assert.equal(
          page._key,
          `!journal.pages!${doc._id}.${page._id}`,
          `Page _key in ${file}`
        );
        assert.equal(page._stats?.coreVersion, "14.369");
        assert.equal(page._stats?.systemId, "dnd5e");
      }
      continue;
    }

    // Item documents
    itemsById.set(doc._id, doc);
    assert.equal(doc._key, `!items!${doc._id}`, `Item _key in ${file}`);
    assert.equal(doc.system?.source?.rules, "2024", `source.rules in ${file}`);
    assert.equal(doc.system?.source?.custom, "", `source.custom in ${file}`);
    assert.equal(doc.system?.source?.page, "240", `source.page in ${file}`);

    assert.ok(
      doc.system.advancement &&
        typeof doc.system.advancement === "object" &&
        !Array.isArray(doc.system.advancement),
      `system.advancement must be plain object in ${file}`
    );
    for (const [advKey, adv] of Object.entries(doc.system.advancement)) {
      assert.equal(adv._id, advKey, `Advancement key/id mismatch in ${file}`);
      registerId(adv._id, `${file}#advancement.${advKey}`);
      assert.equal("title" in adv, false, `Must use "name", not "title", in ${file}`);
      assert.equal(typeof adv.name, "string", `Advancement must have "name" in ${file}`);
    }

    for (const [actKey, act] of Object.entries(doc.system.activities ?? {})) {
      assert.equal(act._id, actKey, `Activity key/id mismatch in ${file}`);
      registerId(act._id, `${file}#activity.${actKey}`);
    }
  }

  assert.equal(itemsById.size, 5, "Expected 5 Epic Poetry Item JSONs (1 subclass + 4 features)");

  const itemPrefix = `Compendium.${EP_PACKS.ITEMS}.Item.`;
  const resolveItemUuid = (uuid) => {
    assert.ok(uuid.startsWith(itemPrefix), `UUID "${uuid}" must target ${EP_PACKS.ITEMS}`);
    const id = uuid.slice(itemPrefix.length);
    const found = itemsById.get(id);
    assert.ok(found, `Unresolved @UUID / ItemGrant target: ${uuid}`);
    return found;
  };

  for (const { file, doc } of sources) {
    const htmlBlocks = [];
    if (doc.system?.description?.value) htmlBlocks.push(doc.system.description.value);
    for (const page of doc.pages ?? []) {
      if (page.text?.content) htmlBlocks.push(page.text.content);
    }
    for (const html of htmlBlocks) {
      for (const m of html.matchAll(/@UUID\[([^\]]+)\]/g)) {
        resolveItemUuid(m[1]);
      }
    }
  }

  const subclass = itemsById.get(EP_IDS.SUBCLASS);
  assert.ok(subclass, "College of Epic Poetry subclass JSON must exist");
  assert.equal(subclass.type, "subclass");
  assert.equal(subclass.system.identifier, EP_ITEM_IDENTIFIERS.SUBCLASS);
  assert.equal(subclass.system.classIdentifier, "bard");
  assert.equal(EP_UUIDS.SUBCLASS, `${itemPrefix}${EP_IDS.SUBCLASS}`);

  const advancements = Object.values(subclass.system.advancement);
  const traitAdv = advancements.find((a) => a.type === "Trait");
  assert.ok(traitAdv, "Subclass must include Armored Poet Trait advancement");
  assert.equal(traitAdv.level, 3);
  assert.ok(traitAdv.configuration.grants.includes("armor:med"));

  const grantsByLevel = new Map();
  for (const adv of advancements.filter((a) => a.type === "ItemGrant")) {
    const granted = adv.configuration.items.map(
      (entry) => resolveItemUuid(entry.uuid).system.identifier
    );
    grantsByLevel.set(adv.level, [...(grantsByLevel.get(adv.level) ?? []), ...granted]);
  }
  assert.deepEqual(
    (grantsByLevel.get(3) ?? []).sort(),
    [EP_ITEM_IDENTIFIERS.ARMORED_POET, EP_ITEM_IDENTIFIERS.EPIC_VERSES].sort()
  );
  assert.deepEqual(grantsByLevel.get(6), [EP_ITEM_IDENTIFIERS.INSPIRATIONAL_VERSES]);
  assert.deepEqual(grantsByLevel.get(14), [EP_ITEM_IDENTIFIERS.POETIC_END]);

  const epicVerses = itemsById.get(EP_IDS.EPIC_VERSES);
  const tragedyAct = epicVerses.system.activities[EP_IDS.ACT_TRAGEDY];
  assert.ok(tragedyAct, "EpPoActTraged004 must exist on Epic Verses");
  assert.equal(tragedyAct.type, "heal", "EpPoActTraged004 must be type: heal");
  assert.equal(
    tragedyAct.flags?.[MODULE_ID]?.epActivityRole,
    EP_ACTIVITY_ROLES.TRAGEDY
  );
});

test("Epic Poetry: compiled LevelDB packs round-trip cleanly via extractPack", async () => {
  const itemsPackDir = path.join(REPO_ROOT, "packs", "epic-poetry-items");
  const journalsPackDir = path.join(REPO_ROOT, "packs", "epic-poetry-journals");
  assert.ok(
    fs.readdirSync(itemsPackDir).some((f) => f.endsWith(".ldb")),
    "packs/epic-poetry-items must contain .ldb files"
  );
  assert.ok(
    fs.readdirSync(journalsPackDir).some((f) => f.endsWith(".ldb")),
    "packs/epic-poetry-journals must contain .ldb files"
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ood-ep-unpack-"));
  try {
    const tmpItems = path.join(tmpRoot, "pack-items");
    const tmpJournals = path.join(tmpRoot, "pack-journals");
    fs.cpSync(itemsPackDir, tmpItems, { recursive: true });
    fs.cpSync(journalsPackDir, tmpJournals, { recursive: true });

    const outItems = path.join(tmpRoot, "out-items");
    const outJournals = path.join(tmpRoot, "out-journals");
    await extractPack(tmpItems, outItems, { log: false });
    await extractPack(tmpJournals, outJournals, { log: false });

    const unpackedItems = fs
      .readdirSync(outItems)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(outItems, f), "utf8")));
    const unpackedJournals = fs
      .readdirSync(outJournals)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(fs.readFileSync(path.join(outJournals, f), "utf8")));

    assert.equal(
      unpackedItems.length,
      7,
      "Unpacked epic-poetry-items must contain 5 items + 2 folders"
    );
    assert.equal(
      unpackedJournals.length,
      1,
      "Unpacked epic-poetry-journals must contain 1 journal entry"
    );
    assert.ok(unpackedItems.some((d) => d._id === EP_IDS.SUBCLASS));
    assert.ok(unpackedItems.some((d) => d._id === EP_IDS.EPIC_VERSES));
    assert.equal(unpackedJournals[0]._id, EP_IDS.JOURNAL_GUIDE);
    assert.equal(unpackedJournals[0].pages.length, 2);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Epic Poetry: all scripts/**/*.mjs pass Node ES module syntax validation (node --check)", () => {
  const scriptFiles = walkFiles(path.join(REPO_ROOT, "scripts"), (f) =>
    f.endsWith(".mjs")
  );
  assert.ok(scriptFiles.length > 0);
  for (const file of scriptFiles) {
    assert.doesNotThrow(() => {
      execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    }, `Syntax check failed for ${path.relative(REPO_ROOT, file)}`);
  }
});
