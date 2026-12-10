/**
 * Phase 1 verification tests: Manifest, Localization, Constants, Templates, and ES Module Syntax.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { REPO_ROOT, getProperty } from "./helpers/foundry-mock.mjs";
import {
  MODULE_ID,
  SUBCLASS_IDENTIFIER,
  CLASS_IDENTIFIER,
  PACKS,
  FLAGS,
  ALLOWED_STEED_TYPES,
  ITEM_IDENTIFIERS,
  MOUNTED_TECHNIQUE_IDENTIFIERS,
  ELIGIBLE_MOUNTS_TABLE,
  SUBJUGATION_RULES,
  TEMPLATES,
} from "../scripts/constants.mjs";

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

test("Phase 1: module.json is valid Foundry v14 manifest with existing asset paths", () => {
  const manifestPath = path.join(REPO_ROOT, "module.json");
  assert.ok(fs.existsSync(manifestPath), "module.json must exist");

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.id, MODULE_ID);
  assert.equal(manifest.compatibility?.minimum, "14");
  assert.equal(manifest.compatibility?.verified, "14");

  const dnd5eRel = manifest.relationships?.systems?.find((s) => s.id === "dnd5e");
  assert.ok(dnd5eRel, "module.json must declare a dnd5e system relationship");
  assert.equal(dnd5eRel.type, "system");

  assert.ok(
    Array.isArray(manifest.esmodules) && manifest.esmodules.length > 0,
    "esmodules must be non-empty"
  );
  for (const modPath of manifest.esmodules) {
    assert.ok(
      fs.existsSync(path.join(REPO_ROOT, modPath)),
      `esmodule file missing: ${modPath}`
    );
  }

  assert.ok(
    Array.isArray(manifest.styles) && manifest.styles.length > 0,
    "styles must be non-empty"
  );
  for (const cssPath of manifest.styles) {
    assert.ok(
      fs.existsSync(path.join(REPO_ROOT, cssPath)),
      `style file missing: ${cssPath}`
    );
  }

  assert.ok(
    Array.isArray(manifest.languages) && manifest.languages.length > 0,
    "languages must be non-empty"
  );
  for (const lang of manifest.languages) {
    assert.ok(
      fs.existsSync(path.join(REPO_ROOT, lang.path)),
      `language file missing: ${lang.path}`
    );
  }

  const itemsPack = manifest.packs?.find((p) => p.name === "dragon-knight-items");
  const actorsPack = manifest.packs?.find((p) => p.name === "dragon-knight-actors");
  assert.ok(itemsPack, "dragon-knight-items pack must be declared");
  assert.equal(itemsPack.type, "Item");
  assert.equal(itemsPack.system, "dnd5e");
  assert.equal(itemsPack.path, "packs/dragon-knight-items");

  assert.ok(actorsPack, "dragon-knight-actors pack must be declared");
  assert.equal(actorsPack.type, "Actor");
  assert.equal(actorsPack.system, "dnd5e");
  assert.equal(actorsPack.path, "packs/dragon-knight-actors");
});

test("Phase 1: templates referenced in constants.mjs exist on disk", () => {
  for (const [key, tplPath] of Object.entries(TEMPLATES)) {
    const rel = tplPath.replace(`modules/${MODULE_ID}/`, "");
    const abs = path.join(REPO_ROOT, rel);
    assert.ok(fs.existsSync(abs), `Template ${key} missing on disk: ${rel}`);
  }
});

test("Phase 1: every OOD_DK.* localization key referenced in scripts/ and templates/ exists in lang/en.json", () => {
  const enPath = path.join(REPO_ROOT, "lang", "en.json");
  const enData = JSON.parse(fs.readFileSync(enPath, "utf8"));
  assert.ok(enData.OOD_DK, "lang/en.json must have OOD_DK root object");

  const files = [
    ...walkFiles(path.join(REPO_ROOT, "scripts"), (f) => f.endsWith(".mjs")),
    ...walkFiles(path.join(REPO_ROOT, "templates"), (f) => f.endsWith(".hbs")),
  ];
  assert.ok(files.length > 0, "Expected script and template files to scan");

  const keyRegex = /["'`](OOD_DK(?:\.[A-Za-z0-9_]+)+)["'`]/g;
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

  assert.ok(referencedKeys.size > 0, "Expected at least one OOD_DK.* key reference");
  assert.deepEqual(
    missing,
    [],
    `Missing OOD_DK localization keys:\n${missing.join("\n")}`
  );
});

test("Phase 1: all scripts/**/*.mjs pass Node ES module syntax validation (node --check)", () => {
  const scriptFiles = walkFiles(path.join(REPO_ROOT, "scripts"), (f) =>
    f.endsWith(".mjs")
  );
  assert.ok(scriptFiles.length > 0, "Expected .mjs files under scripts/");

  for (const file of scriptFiles) {
    assert.doesNotThrow(() => {
      execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
    }, `Syntax check failed for ${path.relative(REPO_ROOT, file)}`);
  }
});

test("Phase 1: constants.mjs rules tables match Odyssey of the Dragonlords reference", () => {
  assert.equal(MODULE_ID, "ood-dragon-knight");
  assert.equal(SUBCLASS_IDENTIFIER, "dragon-knight");
  assert.equal(CLASS_IDENTIFIER, "fighter");
  assert.equal(PACKS.ITEMS, "ood-dragon-knight.dragon-knight-items");
  assert.equal(PACKS.ACTORS, "ood-dragon-knight.dragon-knight-actors");
  assert.equal(FLAGS.TAMED_STEED_UUID, "tamedSteedUuid");
  assert.equal(FLAGS.TECHNIQUE_ABILITY, "techniqueAbility");
  assert.equal(FLAGS.IS_MOUNTED, "isMounted");
  assert.deepEqual([...ALLOWED_STEED_TYPES], ["beast", "monstrosity", "dragon"]);
  assert.equal(MOUNTED_TECHNIQUE_IDENTIFIERS.length, 7);
  assert.equal(ITEM_IDENTIFIERS.TRAMPLE, "trample");

  // Eligible Mounts table (image_2.png)
  assert.deepEqual(
    ELIGIBLE_MOUNTS_TABLE.map((r) => ({
      level: r.level,
      maxCr: r.maxCr,
      allowFly: r.allowFly,
      eligibleSpecial: [...r.eligibleSpecial],
    })),
    [
      { level: 3, maxCr: 1, allowFly: false, eligibleSpecial: [] },
      { level: 5, maxCr: 2, allowFly: false, eligibleSpecial: [] },
      {
        level: 7,
        maxCr: 3,
        allowFly: true,
        eligibleSpecial: ["Giant Vulture", "Hippogriff"],
      },
      {
        level: 9,
        maxCr: 4,
        allowFly: true,
        eligibleSpecial: ["Griffon", "Young Zephyr Drake"],
      },
      { level: 11, maxCr: 5, allowFly: true, eligibleSpecial: ["Zephyr Drake"] },
      { level: 13, maxCr: 6, allowFly: true, eligibleSpecial: ["Wyvern"] },
    ]
  );

  assert.equal(SUBJUGATION_RULES.MAX_INT, 5);
  assert.equal(SUBJUGATION_RULES.REQUIRED_BEAST_SIZE, "lg");
  assert.deepEqual(
    [...SUBJUGATION_RULES.INHERITED_STEEDS],
    ["Giant Lizard", "Giant Seahorse", "Warhorse"]
  );
});

test("Phase 1 regression (C4/RT-4): steed-widget.hbs omits form name attributes and uses data-ood-dk-action", () => {
  const widgetPath = path.join(REPO_ROOT, "templates", "steed-widget.hbs");
  const hbs = fs.readFileSync(widgetPath, "utf8");

  assert.equal(
    /name\s*=\s*["']oodDkMounted["']/.test(hbs),
    false,
    "Injected mounted checkbox must not carry a name= attribute inside ActorSheetV2 <form>"
  );
  assert.equal(
    /name\s*=\s*["']oodDkTechniqueAbility["']/.test(hbs),
    false,
    "Injected techniqueAbility select must not carry a name= attribute inside ActorSheetV2 <form>"
  );
  assert.equal(
    /\bdata-action\s*=/.test(hbs),
    false,
    "Widget buttons must not use data-action= (collides with ApplicationV2 action delegation)"
  );
  assert.ok(hbs.includes('data-ood-dk-action="assign-steed"'));
  assert.ok(hbs.includes('data-ood-dk-action="clear-steed"'));
  assert.ok(hbs.includes('data-ood-dk-action="open-steed"'));
});

test("Phase 1 regression (C5): dragon-knight.css uses theme-aware --dnd5e-background-card and dark-mode contrast overrides", () => {
  const cssPath = path.join(REPO_ROOT, "styles", "dragon-knight.css");
  const css = fs.readFileSync(cssPath, "utf8");

  assert.equal(
    css.includes("--dnd5e-color-card"),
    false,
    "Must not use static light-only --dnd5e-color-card token"
  );
  assert.ok(
    css.includes("--dnd5e-background-card"),
    "Must use theme-aware --dnd5e-background-card token for --ood-dk-surface"
  );
  assert.ok(
    css.includes(".theme-dark .ood-dk-steed-picker") ||
      css.includes(".dnd5e-theme-dark .ood-dk-steed-picker"),
    "Dark mode overrides must cover .ood-dk-steed-picker"
  );
  assert.ok(
    css.includes(".theme-dark .ood-dk-chat-card") ||
      css.includes(".dnd5e-theme-dark .ood-dk-chat-card"),
    "Dark mode overrides must cover .ood-dk-chat-card"
  );
  assert.ok(
    css.includes("--ood-dk-danger:") &&
      css.includes("--ood-dk-success:") &&
      css.includes("--ood-dk-warn:"),
    "Dark mode must define high-contrast danger/success/warn variables"
  );
});

test("Phase 1 regression (RT-3): lang/en.json defines OOD_DK.Notifications.CompendiumActorNotAllowed", () => {
  const enPath = path.join(REPO_ROOT, "lang", "en.json");
  const enData = JSON.parse(fs.readFileSync(enPath, "utf8"));
  const msg = getProperty(enData, "OOD_DK.Notifications.CompendiumActorNotAllowed");
  assert.equal(typeof msg, "string");
  assert.ok(msg.includes("{name}"), "CompendiumActorNotAllowed must include {name} placeholder");
});

