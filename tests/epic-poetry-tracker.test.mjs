/**
 * College of Epic Poetry Tests:
 * Constants/Actor helpers, Epic Verses Widget Context, CharacterSheetV2 Injection,
 * Manual Adjustment Settings, Async Render Guard, and Poetry Chronicle Journal.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  createFoundryEnvironment,
  makeDragonKnightActor,
  MockElement,
} from "./helpers/foundry-mock.mjs";
import {
  EP_FLAGS,
  EP_ITEM_IDENTIFIERS,
  EP_SETTINGS,
  EP_SUBCLASS_IDENTIFIER,
  MODULE_ID,
  getBardInspirationDie,
  getBardLevel,
  getVerseCount,
  isEpicPoetryBard,
} from "../scripts/epic-poetry/constants.mjs";
import {
  appendChronicleVerseEntry,
  incrementVerseCount,
  onRenderEpicPoetryCharacterSheet,
  openOrCreateEpicChronicle,
  prepareEpicVersesWidgetContext,
  setVerseCount,
} from "../scripts/epic-poetry/verse-tracker.mjs";
import { registerEpicPoetrySocket } from "../scripts/epic-poetry/socket.mjs";

function makeEpicPoetryBard({
  id = "bard000000000001",
  name = "Calliope of Mytros",
  level = 6,
  cha = 18,
  verseCount = 0,
  biMax = 4,
  biSpent = 0,
  poeticEndRests = 0,
  isOwner = true,
  sheetRendered = false,
  effects = [],
} = {}) {
  const chaMod = Math.floor((cha - 10) / 2);
  const prof = Math.ceil(1 + level / 4);
  const items = [
    {
      _id: "clsBard000000001",
      name: "Bard",
      type: "class",
      system: { identifier: "bard", levels: level },
    },
    {
      _id: "subEpicPoetry001",
      name: "College of Epic Poetry",
      type: "subclass",
      system: { identifier: EP_SUBCLASS_IDENTIFIER, classIdentifier: "bard" },
    },
    {
      _id: "itmBardInsp00001",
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
        },
      },
    },
    {
      _id: "itmEpicVerses001",
      name: "Epic Verses",
      type: "feat",
      system: { identifier: EP_ITEM_IDENTIFIERS.EPIC_VERSES },
    },
  ];
  if (level >= 6) {
    items.push({
      _id: "itmInspVerses001",
      name: "Inspirational Verses",
      type: "feat",
      system: { identifier: EP_ITEM_IDENTIFIERS.INSPIRATIONAL_VERSES },
    });
  }
  if (level >= 14) {
    items.push({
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
      },
    });
  }

  return {
    _id: id,
    name,
    type: "character",
    isOwner,
    sheetRendered,
    flags: {
      [MODULE_ID]: {
        [EP_FLAGS.VERSE_COUNT]: verseCount,
      },
    },
    system: {
      abilities: {
        str: { value: 10, mod: 0 },
        dex: { value: 14, mod: 2 },
        con: { value: 14, mod: 2 },
        int: { value: 12, mod: 1 },
        wis: { value: 10, mod: 0 },
        cha: { value: cha, mod: chaMod },
      },
      attributes: {
        prof,
        hp: { value: 45, max: 45, temp: 0 },
      },
    },
    items,
    effects,
  };
}

function buildWidgetMarkupFromContext(ctx) {
  const manualHtml = ctx.canManualEdit
    ? `
      <button type="button" data-ood-ep-action="decrement-verse">-1</button>
      <button type="button" data-ood-ep-action="increment-verse">+1</button>
      <button type="button" data-ood-ep-action="toggle-set-verse">Set</button>
      <div data-ood-ep-set-row hidden>
        <input type="number" value="${ctx.verseCount}" data-ood-ep-input="set-verse" />
        <button type="button" data-ood-ep-action="apply-set-verse">Apply</button>
        <button type="button" data-ood-ep-action="cancel-set-verse">Cancel</button>
      </div>
    `
    : `<div class="ood-ep-hint">Locked</div>`;
  return `
    <section class="ood-ep-verse-panel" data-ood-ep-widget>
      ${manualHtml}
      <button type="button" data-ood-ep-action="open-chronicle">Chronicle</button>
    </section>
  `.trim();
}

test("Epic Poetry Tracker: isEpicPoetryBard, getBardLevel, getBardInspirationDie, and getVerseCount", () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const dk = env.addActor(makeDragonKnightActor({ level: 10 }));
    assert.equal(isEpicPoetryBard(dk), false);
    assert.equal(getBardLevel(dk), 0);

    const bard3 = env.addActor(makeEpicPoetryBard({ id: "bardLv3000000001", level: 3, verseCount: -5 }));
    assert.equal(isEpicPoetryBard(bard3), true);
    assert.equal(getBardLevel(bard3), 3);
    assert.equal(getBardInspirationDie(bard3), "1d6");
    assert.equal(getVerseCount(bard3), 0, "Negative verse count clamps to 0");

    const bard5 = env.addActor(makeEpicPoetryBard({ id: "bardLv5000000001", level: 5, verseCount: 12.9 }));
    assert.equal(getBardInspirationDie(bard5), "1d8");
    assert.equal(getVerseCount(bard5), 12, "Fractional verse count floors");

    const bard10 = env.addActor(makeEpicPoetryBard({ id: "bardLv1000000001", level: 10 }));
    assert.equal(getBardInspirationDie(bard10), "1d10");

    const bard15 = env.addActor(makeEpicPoetryBard({ id: "bardLv1500000001", level: 15 }));
    assert.equal(getBardInspirationDie(bard15), "1d12");

    // System scale override takes precedence when present
    bard15.system.scale = { bard: { inspiration: { faces: 20 } } };
    assert.equal(getBardInspirationDie(bard15), "1d20");
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry Tracker: prepareEpicVersesWidgetContext across 0, 14, 15, 30, 60, 90, 120, 150 verses + Lv < 6 & Lv 14 Poetic End", () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    // Lv 4 notice
    const bard4 = env.addActor(makeEpicPoetryBard({ id: "ctxBardLv4000001", level: 4, verseCount: 0 }));
    const ctx4 = prepareEpicVersesWidgetContext(bard4);
    assert.equal(ctx4.hasInspirationalVerses, false);
    assert.equal(ctx4.showPoeticEndStatus, false);

    // Lv 14 with Poetic End on 2 LR cooldown & 1 inspired ally
    const ally = env.addActor({
      _id: "ctxAlly000000001",
      name: "Ally",
      effects: [
        {
          _id: "effInspAlly00001",
          disabled: false,
          flags: { [MODULE_ID]: { [EP_FLAGS.INSPIRATION]: { bardUuid: "Actor.ctxBard140000001", verseKey: "agility" } } },
        },
      ],
    });
    assert.ok(ally);

    const bard14 = env.addActor(
      makeEpicPoetryBard({ id: "ctxBard140000001", level: 14, verseCount: 0, poeticEndRests: 2 })
    );

    const expectedCases = [
      { count: 0, next: 15, pct: 0, states: ["unlocked", "next", "locked", "locked", "locked", "locked"] },
      { count: 14, next: 15, pct: 93, states: ["unlocked", "next", "locked", "locked", "locked", "locked"] },
      { count: 15, next: 30, pct: 50, states: ["unlocked", "unlocked", "next", "locked", "locked", "locked"] },
      { count: 30, next: 60, pct: 50, states: ["unlocked", "unlocked", "unlocked", "next", "locked", "locked"] },
      { count: 60, next: 90, pct: 67, states: ["unlocked", "unlocked", "unlocked", "unlocked", "next", "locked"] },
      { count: 90, next: 120, pct: 75, states: ["unlocked", "unlocked", "unlocked", "unlocked", "unlocked", "next"] },
      { count: 120, next: null, pct: 100, states: ["unlocked", "unlocked", "unlocked", "unlocked", "unlocked", "unlocked"] },
      { count: 150, next: null, pct: 100, states: ["unlocked", "unlocked", "unlocked", "unlocked", "unlocked", "unlocked"] },
    ];

    for (const c of expectedCases) {
      bard14.flags[MODULE_ID][EP_FLAGS.VERSE_COUNT] = c.count;
      const ctx = prepareEpicVersesWidgetContext(bard14);
      assert.equal(ctx.verseCount, c.count);
      assert.equal(ctx.nextThreshold, c.next);
      assert.equal(ctx.progressPercent, c.pct);
      assert.equal(ctx.allUnlocked, c.next === null);
      assert.deepEqual(
        ctx.milestones.map((m) => m.state),
        c.states,
        `Milestone states mismatch at ${c.count} verses`
      );
      assert.equal(ctx.hasInspirationalVerses, true);
      assert.equal(ctx.showPoeticEndStatus, true);
      assert.equal(ctx.poeticEndRestsRemaining, 2);
      assert.equal(ctx.poeticEndReady, false);
      assert.equal(ctx.inspiredCount, 1);
      assert.equal(ctx.canDecrement, c.count > 0);
    }

    // Poetic End ready when cooldown is 0
    bard14.items.get("itmPoeticEnd0001").flags[MODULE_ID][EP_FLAGS.POETIC_END_RESTS] = 0;
    const readyCtx = prepareEpicVersesWidgetContext(bard14);
    assert.equal(readyCtx.poeticEndReady, true);
    assert.equal(readyCtx.poeticEndRestsRemaining, 0);
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry Tracker: onRenderEpicPoetryCharacterSheet injects once, skips non-Bards, enforces manual setting + GM override, handles controls + stopPropagation, and guards async overlaps", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    env.game.settings.register(MODULE_ID, EP_SETTINGS.ALLOW_MANUAL_VERSE_ADJUSTMENT, {
      scope: "world",
      type: Boolean,
      default: true,
    });
    env.foundry.applications.handlebars.renderTemplate = async (_path, ctx) =>
      buildWidgetMarkupFromContext(ctx);

    // 1. Skips Dragon Knight / non-Bards
    const dk = env.addActor(makeDragonKnightActor({ level: 5 }));
    const dkSheetRoot = new MockElement("form");
    const dkFeaturesTab = new MockElement("section", { class: "tab", "data-tab": "features" });
    dkSheetRoot.appendChild(dkFeaturesTab);
    await onRenderEpicPoetryCharacterSheet({ document: dk }, dkSheetRoot);
    assert.equal(dkSheetRoot.querySelectorAll("[data-ood-ep-widget]").length, 0);

    // 2. Injects widget once for Epic Poetry Bard with manual controls when setting is true
    const bard = env.addActor(makeEpicPoetryBard({ level: 6, verseCount: 10 }));
    const bardRoot = new MockElement("form");
    const featuresTab = new MockElement("section", { class: "tab", "data-tab": "features" });
    bardRoot.appendChild(featuresTab);

    await onRenderEpicPoetryCharacterSheet({ document: bard, isEditable: true }, bardRoot);
    assert.equal(featuresTab.querySelectorAll("[data-ood-ep-widget]").length, 1);

    // Re-render does not duplicate
    await onRenderEpicPoetryCharacterSheet({ document: bard, isEditable: true }, bardRoot);
    assert.equal(featuresTab.querySelectorAll("[data-ood-ep-widget]").length, 1);

    // Test +1 / -1 / Set input + stopPropagation
    const incBtn = featuresTab.querySelector('[data-ood-ep-action="increment-verse"]');
    const decBtn = featuresTab.querySelector('[data-ood-ep-action="decrement-verse"]');
    const toggleBtn = featuresTab.querySelector('[data-ood-ep-action="toggle-set-verse"]');
    const applyBtn = featuresTab.querySelector('[data-ood-ep-action="apply-set-verse"]');
    const setRow = featuresTab.querySelector("[data-ood-ep-set-row]");
    const setInput = featuresTab.querySelector('[data-ood-ep-input="set-verse"]');

    const clickEvt = { preventDefault() {}, stopPropagation() { this.stopped = true; } };
    await incBtn.listeners.get("click")[0](clickEvt);
    assert.equal(clickEvt.stopped, true);
    assert.equal(getVerseCount(bard), 11);

    await decBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(getVerseCount(bard), 10);

    toggleBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(setRow.hidden, false);

    // Verify input/change/click stopPropagation on setInput
    const inputEvt = { stopPropagation() { this.stopped = true; } };
    setInput.listeners.get("input")[0](inputEvt);
    assert.equal(inputEvt.stopped, true);
    const changeEvt = { stopPropagation() { this.stopped = true; } };
    setInput.listeners.get("change")[0](changeEvt);
    assert.equal(changeEvt.stopped, true);

    setInput.value = "42";
    await applyBtn.listeners.get("click")[0]({ preventDefault() {}, stopPropagation() {} });
    assert.equal(getVerseCount(bard), 42);

    // Invalid value rejected cleanly
    const badRes = await setVerseCount(bard, "-3");
    assert.equal(badRes.ok, false);
    assert.equal(getVerseCount(bard), 42);

    // Floor at 0 on decrement
    await setVerseCount(bard, 0);
    await incrementVerseCount(bard, -5);
    assert.equal(getVerseCount(bard), 0);

    // 3. allowManualVerseAdjustment: false hides manual controls for player, GM still sees them
    await env.game.settings.set(MODULE_ID, EP_SETTINGS.ALLOW_MANUAL_VERSE_ADJUSTMENT, false);
    await onRenderEpicPoetryCharacterSheet({ document: bard, isEditable: true }, bardRoot);
    assert.equal(featuresTab.querySelector('[data-ood-ep-action="increment-verse"]'), null);

    env.game.user.isGM = true;
    await onRenderEpicPoetryCharacterSheet({ document: bard, isEditable: true }, bardRoot);
    assert.ok(featuresTab.querySelector('[data-ood-ep-action="increment-verse"]'));
    env.game.user.isGM = false;

    // 4. Overlapping async renders never duplicate
    let releaseFirst;
    let callIdx = 0;
    env.foundry.applications.handlebars.renderTemplate = async (_path, ctx) => {
      callIdx += 1;
      if (callIdx === 1) {
        await new Promise((r) => {
          releaseFirst = r;
        });
      }
      return buildWidgetMarkupFromContext(ctx);
    };
    const overlapRoot = new MockElement("form");
    const overlapTab = new MockElement("section", { class: "tab", "data-tab": "features" });
    overlapRoot.appendChild(overlapTab);

    const firstP = onRenderEpicPoetryCharacterSheet({ document: bard }, overlapRoot);
    const secondP = onRenderEpicPoetryCharacterSheet({ document: bard }, overlapRoot);
    await secondP;
    releaseFirst();
    await firstP;
    assert.equal(
      overlapTab.querySelectorAll("[data-ood-ep-widget]").length,
      1,
      "Overlapping async renders must abort stale render and inject only 1 widget"
    );
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry Tracker: openOrCreateEpicChronicle and appendChronicleVerseEntry create & append 2-page Actor Chronicle", async () => {
  const env = createFoundryEnvironment({ isGM: false });
  try {
    const bard = env.addActor(makeEpicPoetryBard({ id: "chronBard0000001", name: "Lyra", verseCount: 1 }));
    const journal = await openOrCreateEpicChronicle(bard, { renderSheet: true });
    assert.ok(journal, "Chronicle journal must be created");
    assert.equal(journal.pages.size, 2, "Chronicle must have 2 pages (Heroic Epithets & The Epic Poem)");
    assert.equal(journal.renderCount, 1);
    assert.equal(bard.getFlag(MODULE_ID, EP_FLAGS.CHRONICLE_JOURNAL_UUID), journal.uuid);

    // Calling again reuses the existing journal instead of creating a duplicate
    const reopened = await openOrCreateEpicChronicle(bard, { renderSheet: false });
    assert.equal(reopened.id, journal.id);
    assert.equal(env.journal.size, 1);

    const appendRes = await appendChronicleVerseEntry(bard, {
      verseNumber: 1,
      verseType: "excellence",
      note: "Pierced the manticore's wing!",
    });
    assert.equal(appendRes.ok, true);
    const poemPage = appendRes.page;
    assert.ok(poemPage.text.content.includes("Verse #1"));
    assert.ok(poemPage.text.content.includes("Excellence"));
    assert.ok(poemPage.text.content.includes("Pierced the manticore&#39;s wing!"));
  } finally {
    env.cleanup();
  }
});

test("Epic Poetry Tracker regression: GM-relayed Chronicle creation, concurrent in-flight lock, chronicleActorUuid fallback, and Observer guard", async () => {
  const env = createFoundryEnvironment({ isGM: false, userId: "player1" });
  try {
    registerEpicPoetrySocket();
    env.addUser({ id: "gm1", isGM: true, active: true });

    // 1. Non-GM with JournalEntry.canUserCreate = () => false creates Chronicle via GM-relayed socket
    env.JournalEntry.canUserCreate = () => false;
    const origCreate = env.JournalEntry.create;
    let gmRelayedCreates = 0;
    env.game.socket.on(`module.${MODULE_ID}`, async (msg) => {
      if (msg?.kind === "ep-request" && msg.targetUserId === "gm1" && msg.action === "createChronicleJournal") {
        gmRelayedCreates += 1;
        const created = await origCreate({
          name: msg.payload.title,
          flags: { [MODULE_ID]: { chronicleActorUuid: msg.payload.actorUuid } },
          pages: msg.payload.pages,
        });
        env.game.socket.emit(`module.${MODULE_ID}`, {
          kind: "ep-response",
          requestId: msg.requestId,
          targetUserId: msg.senderId,
          result: { ok: true, journalUuid: created.uuid, journalId: created.id },
        });
      }
    });

    const bard = env.addActor(makeEpicPoetryBard({ id: "chronRelayBard01", name: "Thalia" }));
    const relayedJournal = await openOrCreateEpicChronicle(bard, { renderSheet: true });
    assert.ok(relayedJournal, "Non-GM must receive Chronicle journal via GM relay");
    assert.equal(gmRelayedCreates, 1);
    assert.equal(relayedJournal.pages.size, 2);
    assert.equal(relayedJournal.renderCount, 1);
    assert.equal(bard.getFlag(MODULE_ID, EP_FLAGS.CHRONICLE_JOURNAL_UUID), relayedJournal.uuid);
    assert.equal(env.notifications.warn.length, 0);

    // 2. Concurrent double-click on openOrCreateEpicChronicle creates only 1 journal (in-flight lock)
    env.JournalEntry.canUserCreate = () => true;
    let createCalls = 0;
    let releaseCreate;
    const createGate = new Promise((resolve) => {
      releaseCreate = resolve;
    });
    env.JournalEntry.create = async (data) => {
      createCalls += 1;
      await createGate;
      return origCreate(data);
    };

    const bard2 = env.addActor(makeEpicPoetryBard({ id: "chronLockBard001", name: "Erato" }));
    const firstOpen = openOrCreateEpicChronicle(bard2, { renderSheet: true });
    const secondOpen = openOrCreateEpicChronicle(bard2, { renderSheet: true });
    await new Promise((r) => setTimeout(r, 5));
    releaseCreate();
    const [j1, j2] = await Promise.all([firstOpen, secondOpen]);
    assert.equal(createCalls, 1, "In-flight lock must coalesce concurrent Chronicle creation");
    assert.equal(j1?.id, j2?.id);
    assert.equal(env.journal.size, 2);
    env.JournalEntry.create = origCreate;

    // 3. Clearing actor flag falls back to chronicleActorUuid scan and re-caches UUID
    await bard2.unsetFlag(MODULE_ID, EP_FLAGS.CHRONICLE_JOURNAL_UUID);
    assert.equal(bard2.getFlag(MODULE_ID, EP_FLAGS.CHRONICLE_JOURNAL_UUID), undefined);
    const recovered = await openOrCreateEpicChronicle(bard2, { renderSheet: false });
    assert.equal(recovered?.id, j1.id, "Must recover existing Chronicle via chronicleActorUuid");
    assert.equal(env.journal.size, 2, "Must not create duplicate journal on cleared flag");
    assert.equal(bard2.getFlag(MODULE_ID, EP_FLAGS.CHRONICLE_JOURNAL_UUID), j1.uuid);

    // 4. Observer (actor.isOwner === false) must NOT create an orphan Chronicle journal
    const observerBard = env.addActor(
      makeEpicPoetryBard({ id: "chronObsBard0001", name: "Clio", isOwner: false })
    );
    const obsResult = await openOrCreateEpicChronicle(observerBard, { renderSheet: true });
    assert.equal(obsResult, null);
    assert.equal(env.journal.size, 2, "Observer must not create orphan journal");

    // 5. Delayed document sync after GM relay (custom socket response arrives before game.journal sync)
    env.JournalEntry.canUserCreate = () => false;
    const delayedBard = env.addActor(
      makeEpicPoetryBard({ id: "chronDelayBard01", name: "Calliope" })
    );
    const origEmit = env.game.socket.emit.bind(env.game.socket);
    env.game.socket.emit = (ch, msg) => {
      if (msg?.kind === "ep-request" && msg.action === "createChronicleJournal" && msg.payload.actorUuid === delayedBard.uuid) {
        const delayedId = "jrnDelayedSync01";
        const delayedUuid = `JournalEntry.${delayedId}`;
        // Reply immediately, then populate game.journal 60ms later (simulating core broadcast lag)
        setTimeout(() => {
          origCreate({
            _id: delayedId,
            name: msg.payload.title,
            flags: { [MODULE_ID]: { chronicleActorUuid: msg.payload.actorUuid } },
            pages: msg.payload.pages,
          });
        }, 60);
        origEmit(ch, {
          kind: "ep-response",
          requestId: msg.requestId,
          targetUserId: msg.senderId,
          result: { ok: true, journalUuid: delayedUuid, journalId: delayedId },
        });
        return;
      }
      origEmit(ch, msg);
    };
    const appendDelayed = await appendChronicleVerseEntry(delayedBard, {
      verseNumber: 3,
      verseType: "comedy",
      note: "Survived broadcast lag!",
    });
    assert.equal(appendDelayed.ok, true, "Must wait for delayed Foundry journal sync and append stanza");
    assert.ok(appendDelayed.page.text.content.includes("Survived broadcast lag!"));
  } finally {
    env.cleanup();
  }
});
