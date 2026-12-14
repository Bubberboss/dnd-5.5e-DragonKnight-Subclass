/**
 * Epic Verses Character Sheet v2 Tracker, Verse Count Persistence,
 * and Poetry Chronicle Journal workflow for College of Epic Poetry Bards.
 */

import {
  EP_FLAGS,
  EP_ITEM_IDENTIFIERS,
  EP_SETTINGS,
  EP_TEMPLATES,
  INSPIRATIONAL_VERSES,
  MODULE_ID,
  VERSE_THRESHOLDS,
  epLocalize,
  getActorEpicFeature,
  getBardLevel,
  getEpSetting,
  getVerseCount,
  isEpicPoetryBard,
} from "./constants.mjs";

import { createChronicleJournal } from "./socket.mjs";

const registeredHooks = new WeakSet();
const renderSequenceByRoot = new WeakMap();
const warmedTemplateLoaders = new WeakSet();
const CHRONICLE_IN_FLIGHT = new Map();

const VERSE_TYPE_KEYS = Object.freeze({
  comedy: "OOD_EP.Verses.Comedy",
  excellence: "OOD_EP.Verses.Excellence",
  irony: "OOD_EP.Verses.Irony",
  tragedy: "OOD_EP.Verses.Tragedy",
});

function iterateCollection(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection.values === "function") return Array.from(collection.values());
  if (typeof collection[Symbol.iterator] === "function") return Array.from(collection);
  if (typeof collection === "object") return Object.values(collection);
  return [];
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function readFlag(doc, key) {
  if (!doc || !key) return undefined;
  if (typeof doc.getFlag === "function") return doc.getFlag(MODULE_ID, key);
  return doc.flags?.[MODULE_ID]?.[key];
}

async function renderTemplateCompat(templatePath, data) {
  const fn =
    globalThis.foundry?.applications?.handlebars?.renderTemplate ??
    globalThis.renderTemplate;
  if (typeof fn !== "function") {
    throw new Error(`renderTemplate is not available for ${templatePath}`);
  }
  return fn(templatePath, data);
}

function countInspiredAlliesForBard(bardActor) {
  const bardUuid = bardActor?.uuid;
  if (!bardUuid) return 0;

  const seenActors = new Set();
  const candidates = [
    ...iterateCollection(globalThis.game?.actors),
    ...iterateCollection(globalThis.canvas?.tokens?.placeables).map((t) => t?.actor),
  ];

  let count = 0;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const key = candidate.uuid ?? candidate.id;
    if (!key || seenActors.has(key)) continue;
    seenActors.add(key);

    const hasInspiration = iterateCollection(candidate.effects).some((eff) => {
      if (!eff || eff.disabled) return false;
      const insp = readFlag(eff, EP_FLAGS.INSPIRATION);
      return insp?.bardUuid === bardUuid;
    });
    if (hasInspiration) count += 1;
  }

  return count;
}

function getPoeticEndRests(actor, poeticEndItem) {
  const item = poeticEndItem ?? getActorEpicFeature(actor, EP_ITEM_IDENTIFIERS.POETIC_END);
  if (!item) return 0;
  const raw = readFlag(item, EP_FLAGS.POETIC_END_RESTS);
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.floor(num);
}

/**
 * Set an Actor's Epic Verse count to an exact non-negative integer.
 * @param {any} actor
 * @param {number | string} nextCount
 * @returns {Promise<{ ok: boolean, count: number, reason?: string }>}
 */
export async function setVerseCount(actor, nextCount) {
  const current = getVerseCount(actor);
  if (!actor || actor.isOwner === false) {
    return { ok: false, count: current, reason: "not-owner" };
  }

  const parsed =
    typeof nextCount === "string"
      ? /^\s*\d+\s*$/.test(nextCount)
        ? Number(nextCount.trim())
        : NaN
      : Number(nextCount);

  if (!Number.isInteger(parsed) || parsed < 0) {
    globalThis.ui?.notifications?.warn?.(
      epLocalize("OOD_EP.Notifications.InvalidVerseValue"),
    );
    return { ok: false, count: current, reason: "invalid-value" };
  }

  if (typeof actor.setFlag === "function") {
    await actor.setFlag(MODULE_ID, EP_FLAGS.VERSE_COUNT, parsed);
  } else if (typeof actor.update === "function") {
    await actor.update({ [`flags.${MODULE_ID}.${EP_FLAGS.VERSE_COUNT}`]: parsed });
  } else {
    actor.flags ??= {};
    actor.flags[MODULE_ID] ??= {};
    actor.flags[MODULE_ID][EP_FLAGS.VERSE_COUNT] = parsed;
  }

  if (actor.sheet?.rendered && typeof actor.sheet.render === "function") {
    actor.sheet.render();
  }

  return { ok: true, count: parsed };
}

/**
 * Increment (or decrement) an Actor's Epic Verse count, clamped to >= 0.
 * @param {any} actor
 * @param {number} [delta=1]
 * @returns {Promise<{ ok: boolean, count: number, reason?: string }>}
 */
export async function incrementVerseCount(actor, delta = 1) {
  const current = getVerseCount(actor);
  const numericDelta = Number(delta);
  if (!Number.isInteger(numericDelta)) {
    globalThis.ui?.notifications?.warn?.(
      epLocalize("OOD_EP.Notifications.InvalidVerseValue"),
    );
    return { ok: false, count: current, reason: "invalid-value" };
  }
  const nextCount = Math.max(0, current + numericDelta);
  return setVerseCount(actor, nextCount);
}

/**
 * Prepare pure, unit-testable Handlebars context for `templates/epic-verses-widget.hbs`.
 * @param {any} actor
 * @param {{ editable?: boolean }} [options]
 * @returns {Record<string, any>}
 */
export function prepareEpicVersesWidgetContext(actor, { editable = true } = {}) {
  const verseCount = getVerseCount(actor);
  const bardLevel = getBardLevel(actor);
  const hasInspirationalVerses =
    bardLevel >= 6 ||
    Boolean(getActorEpicFeature(actor, EP_ITEM_IDENTIFIERS.INSPIRATIONAL_VERSES));

  const isEditable = Boolean(editable && actor?.isOwner !== false);
  const isGM = Boolean(globalThis.game?.user?.isGM);
  const allowManual = Boolean(
    getEpSetting(EP_SETTINGS.ALLOW_MANUAL_VERSE_ADJUSTMENT, true),
  );
  const canManualEdit = isEditable && (allowManual || isGM);
  const showManualDisabledHint = isEditable && !canManualEdit;

  const nextThreshold = VERSE_THRESHOLDS.find((t) => verseCount < t) ?? null;
  const allUnlocked = nextThreshold === null;
  const nextVerseDef =
    nextThreshold !== null
      ? INSPIRATIONAL_VERSES.find((v) => v.threshold === nextThreshold) ?? null
      : null;
  const nextVerseLabel = nextVerseDef ? epLocalize(nextVerseDef.labelKey) : null;
  const remainingToNext = nextThreshold !== null ? nextThreshold - verseCount : 0;
  const progressPercent =
    nextThreshold === null
      ? 100
      : Math.min(100, Math.max(0, Math.round((verseCount / nextThreshold) * 100)));

  const progressLabel =
    nextThreshold !== null
      ? epLocalize("OOD_EP.Tracker.ProgressLabel", {
          count: verseCount,
          next: nextThreshold,
        })
      : epLocalize("OOD_EP.Tracker.VerseCount", { count: verseCount });

  const nextUnlockLabel =
    nextThreshold !== null
      ? epLocalize("OOD_EP.Tracker.NextUnlock", {
          verse: nextVerseLabel ?? "",
          remaining: remainingToNext,
        })
      : epLocalize("OOD_EP.Tracker.AllUnlocked");

  const milestones = VERSE_THRESHOLDS.map((threshold) => {
    const versesAtTier = INSPIRATIONAL_VERSES.filter((v) => v.threshold === threshold);
    const unlocked = verseCount >= threshold;
    const isNext = nextThreshold === threshold;
    const state = unlocked ? "unlocked" : isNext ? "next" : "locked";
    const statusLabel = unlocked
      ? epLocalize("OOD_EP.Tracker.TierUnlocked")
      : isNext
        ? epLocalize("OOD_EP.Tracker.TierNext")
        : epLocalize("OOD_EP.Tracker.TierLocked", { threshold });
    const label = versesAtTier.map((v) => epLocalize(v.labelKey)).join(" / ");
    const summaries = versesAtTier
      .map((v) => `${epLocalize(v.labelKey)}: ${epLocalize(v.summaryKey)}`)
      .join(" | ");

    return {
      threshold,
      thresholdLabel: threshold === 0 ? "0+" : String(threshold),
      keys: versesAtTier.map((v) => v.key),
      label,
      unlocked,
      isNext,
      state,
      statusLabel,
      tooltip: `${summaries} (${statusLabel})`,
    };
  });

  const poeticEndItem = getActorEpicFeature(actor, EP_ITEM_IDENTIFIERS.POETIC_END);
  const showPoeticEndStatus = bardLevel >= 14 || Boolean(poeticEndItem);
  const poeticEndRestsRemaining = showPoeticEndStatus
    ? getPoeticEndRests(actor, poeticEndItem)
    : 0;
  const poeticEndReady = poeticEndRestsRemaining === 0;
  const poeticEndStatusLabel = poeticEndReady
    ? epLocalize("OOD_EP.Tracker.PoeticEndReady")
    : epLocalize("OOD_EP.Tracker.PoeticEndCooldown", {
        rests: poeticEndRestsRemaining,
      });

  return {
    verseCount,
    bardLevel,
    hasInspirationalVerses,
    editable: isEditable,
    canManualEdit,
    showManualDisabledHint,
    canDecrement: verseCount > 0,
    nextThreshold,
    nextVerseLabel,
    remainingToNext,
    progressPercent,
    progressLabel,
    nextUnlockLabel,
    allUnlocked,
    milestones,
    inspiredCount: countInspiredAlliesForBard(actor),
    poeticEndRestsRemaining,
    poeticEndReady,
    poeticEndStatusLabel,
    showPoeticEndStatus,
  };
}

function activateWidgetListeners(panel, actor, { canManualEdit = false } = {}) {
  const chronicleBtn = panel.querySelector('[data-ood-ep-action="open-chronicle"]');
  if (chronicleBtn) {
    chronicleBtn.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await openOrCreateEpicChronicle(actor, { renderSheet: true });
    });
  }

  if (!canManualEdit) return;

  const decBtn = panel.querySelector('[data-ood-ep-action="decrement-verse"]');
  if (decBtn) {
    decBtn.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await incrementVerseCount(actor, -1);
    });
  }

  const incBtn = panel.querySelector('[data-ood-ep-action="increment-verse"]');
  if (incBtn) {
    incBtn.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await incrementVerseCount(actor, 1);
    });
  }

  const setRow = panel.querySelector("[data-ood-ep-set-row]");
  const setInput = /** @type {HTMLInputElement | null} */ (
    panel.querySelector('[data-ood-ep-input="set-verse"]')
  );
  const toggleSetBtn = panel.querySelector('[data-ood-ep-action="toggle-set-verse"]');
  const applySetBtn = panel.querySelector('[data-ood-ep-action="apply-set-verse"]');
  const cancelSetBtn = panel.querySelector('[data-ood-ep-action="cancel-set-verse"]');

  const closeSetRow = () => {
    if (setRow) setRow.hidden = true;
    if (setInput) setInput.value = String(getVerseCount(actor));
  };

  const applySetValue = async () => {
    if (!setInput) return;
    const res = await setVerseCount(actor, setInput.value);
    if (res.ok) closeSetRow();
  };

  if (toggleSetBtn && setRow) {
    toggleSetBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      setRow.hidden = !setRow.hidden;
      if (!setRow.hidden && setInput) {
        setInput.value = String(getVerseCount(actor));
        setInput.focus();
        setInput.select?.();
      }
    });
  }

  if (applySetBtn) {
    applySetBtn.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      await applySetValue();
    });
  }

  if (cancelSetBtn) {
    cancelSetBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeSetRow();
    });
  }

  if (setInput) {
    // Stop propagation so ActorSheetV2's DocumentSheet submitOnChange never intercepts this input.
    for (const evtName of ["click", "change", "input"]) {
      setInput.addEventListener(evtName, (event) => {
        event.stopPropagation();
      });
    }
    setInput.addEventListener("keydown", async (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        await applySetValue();
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeSetRow();
      }
    });
  }
}

/**
 * Handler for `renderCharacterActorSheet` — injects the Epic Verses Tracker into the Features tab.
 * Guarded with a WeakMap render sequence so overlapping async renders never duplicate the panel.
 * @param {any} app
 * @param {HTMLElement | any} html
 */
export async function onRenderEpicPoetryCharacterSheet(app, html) {
  const root =
    typeof globalThis.HTMLElement === "function" && html instanceof globalThis.HTMLElement
      ? html
      : html?.[0] ?? html;
  if (!root || typeof root.querySelector !== "function") return;

  const renderSeq = (renderSequenceByRoot.get(root) ?? 0) + 1;
  renderSequenceByRoot.set(root, renderSeq);

  const actor = app?.document ?? app?.actor;

  for (const existing of root.querySelectorAll("[data-ood-ep-widget]")) {
    existing.remove();
  }

  if (!isEpicPoetryBard(actor)) return;

  const featuresTab = root.querySelector(
    'section.tab[data-tab="features"], .tab[data-tab="features"]',
  );
  if (!featuresTab) return;

  const editable = app?.isEditable !== false;
  const context = prepareEpicVersesWidgetContext(actor, { editable });

  const loadTemplates = globalThis.foundry?.applications?.handlebars?.loadTemplates;
  if (typeof loadTemplates === "function" && !warmedTemplateLoaders.has(loadTemplates)) {
    warmedTemplateLoaders.add(loadTemplates);
    try {
      await loadTemplates([EP_TEMPLATES.VERSE_WIDGET]);
    } catch {
      // renderTemplate loads and caches on demand even if preload fails.
    }
  }

  const renderedHtml = await renderTemplateCompat(EP_TEMPLATES.VERSE_WIDGET, context);

  if (renderSequenceByRoot.get(root) !== renderSeq) return;

  for (const existing of featuresTab.querySelectorAll("[data-ood-ep-widget]")) {
    existing.remove();
  }

  const templateEl = globalThis.document.createElement("template");
  templateEl.innerHTML = renderedHtml.trim();
  const widgetEl = templateEl.content.firstElementChild;
  if (!widgetEl) return;

  featuresTab.prepend(widgetEl);
  activateWidgetListeners(/** @type {HTMLElement} */ (widgetEl), actor, {
    canManualEdit: context.canManualEdit,
  });
}

/* --------------------------------------------------------------------------
 * Poetry Chronicle JournalEntry Workflow
 * -------------------------------------------------------------------------- */

async function resolveJournalByUuid(uuid) {
  if (!uuid) return null;

  const journals = globalThis.game?.journal;
  if (journals) {
    const directId = uuid.startsWith("JournalEntry.") ? uuid.slice(13) : uuid;
    const byId = journals.get?.(directId);
    if (byId) return byId;
    for (const entry of iterateCollection(journals)) {
      if (entry?.uuid === uuid || entry?.id === directId) return entry;
    }
  }

  const fromUuidFn = globalThis.foundry?.utils?.fromUuid ?? globalThis.fromUuid;
  if (typeof fromUuidFn === "function") {
    try {
      return await fromUuidFn(uuid);
    } catch {
      return null;
    }
  }
  return null;
}

async function waitForJournalByUuid(uuid, { attempts = 10, intervalMs = 50 } = {}) {
  if (!uuid) return null;
  for (let i = 0; i < attempts; i += 1) {
    const found = await resolveJournalByUuid(uuid);
    if (found) return found;
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  return null;
}

async function cacheChronicleUuidOnActor(actor, journalUuid) {
  if (!actor || !journalUuid || actor.isOwner === false) return;
  try {
    if (typeof actor.setFlag === "function") {
      await actor.setFlag(MODULE_ID, EP_FLAGS.CHRONICLE_JOURNAL_UUID, journalUuid);
    } else if (typeof actor.update === "function") {
      await actor.update({
        [`flags.${MODULE_ID}.${EP_FLAGS.CHRONICLE_JOURNAL_UUID}`]: journalUuid,
      });
    }
  } catch {
    // Non-fatal if flag caching fails.
  }
}

async function resolveChronicleJournal(actor) {
  if (!actor) return null;

  const storedUuid = readFlag(actor, EP_FLAGS.CHRONICLE_JOURNAL_UUID);
  const byStored = await resolveJournalByUuid(storedUuid);
  if (byStored) return byStored;

  const actorUuid = actor.uuid;
  if (!actorUuid) return null;

  for (const entry of iterateCollection(globalThis.game?.journal)) {
    if (readFlag(entry, "chronicleActorUuid") === actorUuid) {
      if (entry?.uuid) await cacheChronicleUuidOnActor(actor, entry.uuid);
      return entry;
    }
  }

  return null;
}

/**
 * Find or create the Actor's 2-page Poetry Chronicle JournalEntry (Heroic Epithets & The Epic Poem).
 * @param {any} actor
 * @param {{ renderSheet?: boolean }} [options]
 * @returns {Promise<any | null>}
 */
export async function openOrCreateEpicChronicle(actor, { renderSheet = true } = {}) {
  if (!actor) return null;

  const lockKey = actor.uuid ?? actor.id;
  if (lockKey && CHRONICLE_IN_FLIGHT.has(lockKey)) {
    const existing = await CHRONICLE_IN_FLIGHT.get(lockKey);
    if (renderSheet && typeof existing?.sheet?.render === "function") {
      existing.sheet.render({ force: true });
    }
    return existing;
  }

  const work = (async () => {
    let journal = await resolveChronicleJournal(actor);
    const ownerLevel = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3;
    const userId = globalThis.game?.user?.id;
    const defaultOwnership = Number(actor.ownership?.default ?? 0) || 0;
    const ownership = {
      default: defaultOwnership >= ownerLevel ? ownerLevel : 0,
      ...(actor.ownership && typeof actor.ownership === "object" ? actor.ownership : {}),
      ...(userId ? { [userId]: ownerLevel } : {}),
    };
    const ownerUserIds = Array.from(
      new Set([
        ...(userId ? [userId] : []),
        ...Object.entries(ownership)
          .filter(([uid, lvl]) => uid !== "default" && Number(lvl) >= ownerLevel)
          .map(([uid]) => uid),
      ]),
    );

    if (
      journal &&
      journal.isOwner === false &&
      actor.isOwner !== false &&
      !globalThis.game?.user?.isGM
    ) {
      const syncRes = await createChronicleJournal({
        actorUuid: actor.uuid ?? null,
        title: journal.name ?? epLocalize("OOD_EP.Chronicle.Title", { name: actor.name ?? "" }),
        pages: [],
        ownerUserIds,
        defaultOwnership,
        forceRelay: true,
      });
      if (!syncRes?.ok) {
        if (syncRes?.reason !== "no-gm") {
          globalThis.ui?.notifications?.warn?.(
            syncRes?.reason ?? "Could not sync Poetry Chronicle ownership.",
          );
        }
        return null;
      }
      journal =
        (await waitForJournalByUuid(syncRes.journalUuid ?? journal.uuid)) ??
        (await resolveChronicleJournal(actor));
    }

    if (!journal) {
      if (actor.isOwner === false) return null;

      const JournalEntryCls = globalThis.JournalEntry;
      if (!JournalEntryCls || typeof JournalEntryCls.create !== "function") {
        return null;
      }

      const title = epLocalize("OOD_EP.Chronicle.Title", { name: actor.name ?? "" });
      const epithetsName = epLocalize("OOD_EP.Chronicle.PageEpithets");
      const poemName = epLocalize("OOD_EP.Chronicle.PagePoem");
      const actorSafe = escapeHtml(actor.name ?? "");
      const pages = [
        {
          name: epithetsName,
          type: "text",
          sort: 100000,
          text: {
            format: 1,
            content: `<h2>${escapeHtml(epithetsName)}</h2><p>Record heroic epithets for ${actorSafe}'s companions and foes.</p><ul></ul>`,
          },
        },
        {
          name: poemName,
          type: "text",
          sort: 200000,
          text: {
            format: 1,
            content: `<h2>${escapeHtml(poemName)}</h2><p><em>Composed by ${actorSafe}</em></p>`,
          },
        },
      ];

      try {
        const canUserCreate =
          typeof JournalEntryCls?.canUserCreate === "function"
            ? JournalEntryCls.canUserCreate(globalThis.game?.user)
            : true;

        if (!canUserCreate && !globalThis.game?.user?.isGM) {
          const relayRes = await createChronicleJournal({
            actorUuid: actor.uuid ?? null,
            title,
            pages,
            ownerUserIds,
            defaultOwnership,
          });
          if (!relayRes?.ok) {
            if (relayRes?.reason !== "no-gm") {
              globalThis.ui?.notifications?.warn?.(
                relayRes?.reason ?? "Could not create Poetry Chronicle journal.",
              );
            }
            return null;
          }
          journal =
            (await waitForJournalByUuid(relayRes.journalUuid)) ??
            (await resolveChronicleJournal(actor));
          if (!journal && relayRes.journalUuid) {
            await cacheChronicleUuidOnActor(actor, relayRes.journalUuid);
            return null;
          }
        } else {
          journal = await JournalEntryCls.create({
            name: title,
            ownership,
            flags: {
              [MODULE_ID]: {
                chronicleActorUuid: actor.uuid ?? null,
              },
            },
            pages,
          });
        }
      } catch (err) {
        globalThis.ui?.notifications?.warn?.(
          err?.message ?? "Could not create Poetry Chronicle journal.",
        );
        return null;
      }

      if (journal?.uuid) {
        await cacheChronicleUuidOnActor(actor, journal.uuid);
      }

      if (journal) {
        globalThis.ui?.notifications?.info?.(
          epLocalize("OOD_EP.Notifications.ChronicleCreated", { name: actor.name ?? "" }),
        );
      }
    }

    return journal;
  })();

  if (lockKey) {
    CHRONICLE_IN_FLIGHT.set(lockKey, work);
  }
  try {
    const journal = await work;
    if (renderSheet && typeof journal?.sheet?.render === "function") {
      journal.sheet.render({ force: true });
    }
    return journal;
  } finally {
    if (lockKey) {
      CHRONICLE_IN_FLIGHT.delete(lockKey);
    }
  }
}

function formatVerseTypeLabel(verseType) {
  if (!verseType) return "";
  const key = VERSE_TYPE_KEYS[String(verseType).trim().toLowerCase()];
  return key ? epLocalize(key) : String(verseType);
}

/**
 * Append a formatted verse entry to "The Epic Poem" page of the Actor's Poetry Chronicle.
 * @param {any} actor
 * @param {{ verseNumber?: number, verseType?: string, note?: string }} params
 * @returns {Promise<{ ok: boolean, journal?: any, page?: any, reason?: string }>}
 */
export async function appendChronicleVerseEntry(
  actor,
  { verseNumber, verseType = "", note = "" } = {},
) {
  try {
    const journal = await openOrCreateEpicChronicle(actor, { renderSheet: false });
    if (!journal) {
      return { ok: false, reason: "no-journal" };
    }

    const poemPageTitle = epLocalize("OOD_EP.Chronicle.PagePoem");
    const pages = iterateCollection(journal.pages);
    let poemPage =
      pages.find((p) => p?.name === poemPageTitle) ??
      pages.find((p) => String(p?.name ?? "").toLowerCase().includes("epic poem")) ??
      pages[pages.length - 1] ??
      null;

    if (!poemPage && typeof journal.createEmbeddedDocuments === "function") {
      const created = await journal.createEmbeddedDocuments("JournalEntryPage", [
        {
          name: poemPageTitle,
          type: "text",
          text: { format: 1, content: `<h2>${escapeHtml(poemPageTitle)}</h2>` },
        },
      ]);
      poemPage = Array.isArray(created) ? created[0] : created;
    }

    if (!poemPage || typeof poemPage.update !== "function") {
      globalThis.ui?.notifications?.warn?.("Poetry Chronicle page could not be updated.");
      return { ok: false, journal, reason: "no-page" };
    }

    const countNum = Number.isFinite(Number(verseNumber))
      ? Math.max(0, Math.floor(Number(verseNumber)))
      : getVerseCount(actor);
    const typeLabel = formatVerseTypeLabel(verseType);
    const headerText = typeLabel
      ? `Verse #${countNum} — ${typeLabel}`
      : `Verse #${countNum}`;

    const trimmedNote = String(note ?? "").trim();
    const noteHtml = trimmedNote
      ? `: <em>${escapeHtml(trimmedNote).replaceAll("\n", "<br>")}</em>`
      : "";
    const entryHtml = `<p><strong>${escapeHtml(headerText)}</strong>${noteHtml}</p>`;

    const existing = String(poemPage.text?.content ?? "");
    const nextContent = existing ? `${existing}\n${entryHtml}` : entryHtml;
    await poemPage.update({ "text.content": nextContent });

    return { ok: true, journal, page: poemPage };
  } catch (err) {
    globalThis.ui?.notifications?.warn?.(
      err?.message ?? "Failed to record entry in Poetry Chronicle.",
    );
    return { ok: false, reason: err?.message ?? "append-failed" };
  }
}

/**
 * If the Poetry Chronicle prompt setting is enabled, open a non-blocking DialogV2
 * asking the player for an optional stanza or note and append it on save.
 * @param {any} actor
 * @param {{ verseNumber?: number, verseType?: string }} [params]
 * @returns {Promise<{ prompted: boolean, saved?: boolean, note?: string }>}
 */
export async function promptChronicleEntryIfEnabled(
  actor,
  { verseNumber, verseType = "" } = {},
) {
  if (!actor || actor.isOwner === false) return { prompted: false };
  if (!getEpSetting(EP_SETTINGS.PROMPT_POETRY_CHRONICLE, false)) {
    return { prompted: false };
  }

  const DialogV2 = globalThis.foundry?.applications?.api?.DialogV2;
  if (!DialogV2 || typeof DialogV2.wait !== "function") {
    return { prompted: false };
  }

  const countNum = Number.isFinite(Number(verseNumber))
    ? Math.max(0, Math.floor(Number(verseNumber)))
    : getVerseCount(actor);

  const title = epLocalize("OOD_EP.Chronicle.PromptTitle");
  const label = epLocalize("OOD_EP.Chronicle.PromptLabel", { count: countNum });
  const placeholder = epLocalize("OOD_EP.Chronicle.NotePlaceholder");

  const content = `<div class="ood-ep-dialog">
    <label>${escapeHtml(label)}</label>
    <textarea class="ood-ep-chronicle-textarea" name="chronicleNote" rows="3" placeholder="${escapeHtml(placeholder)}"></textarea>
  </div>`;

  const result = await DialogV2.wait({
    window: { title },
    content,
    rejectClose: false,
    buttons: [
      {
        action: "save",
        label: epLocalize("OOD_EP.Chronicle.Save"),
        icon: "fa-solid fa-feather-pointed",
        default: true,
        callback: (_event, button, dialog) => {
          const val =
            button?.form?.elements?.chronicleNote?.value ??
            dialog?.element?.querySelector?.('textarea[name="chronicleNote"]')?.value ??
            "";
          return { save: true, note: String(val) };
        },
      },
      {
        action: "skip",
        label: epLocalize("OOD_EP.Chronicle.Skip"),
        icon: "fa-solid fa-xmark",
        callback: () => null,
      },
    ],
  });

  if (!result || result === "skip" || result?.save !== true) {
    return { prompted: true, saved: false };
  }

  const note = String(result.note ?? "");
  try {
    const appendRes = await appendChronicleVerseEntry(actor, {
      verseNumber: countNum,
      verseType,
      note,
    });
    return { prompted: true, saved: Boolean(appendRes?.ok), note };
  } catch (err) {
    globalThis.ui?.notifications?.warn?.(
      err?.message ?? "Failed to record entry in Poetry Chronicle.",
    );
    return { prompted: true, saved: false, note };
  }
}

/* --------------------------------------------------------------------------
 * Hook Registration & Live Inspired-Ally Counter Sync
 * -------------------------------------------------------------------------- */

function rerenderAffectedBardSheets(effect) {
  const insp = readFlag(effect, EP_FLAGS.INSPIRATION);
  if (!insp) return;

  const bardUuid = insp.bardUuid ?? null;
  for (const actor of iterateCollection(globalThis.game?.actors)) {
    if (!actor || !isEpicPoetryBard(actor)) continue;
    if (bardUuid && actor.uuid !== bardUuid) continue;
    if (actor.sheet?.rendered && typeof actor.sheet.render === "function") {
      actor.sheet.render();
    }
  }
}

/**
 * Register CharacterActorSheet injection and active-inspiration re-render hooks idempotently.
 * @returns {boolean}
 */
export function registerVerseTracker() {
  const hooks = globalThis.Hooks;
  if (!hooks || typeof hooks.on !== "function") return false;
  if (registeredHooks.has(hooks)) return false;

  hooks.on("renderCharacterActorSheet", onRenderEpicPoetryCharacterSheet);
  hooks.on("createActiveEffect", rerenderAffectedBardSheets);
  hooks.on("updateActiveEffect", rerenderAffectedBardSheets);
  hooks.on("deleteActiveEffect", rerenderAffectedBardSheets);

  registeredHooks.add(hooks);
  return true;
}
