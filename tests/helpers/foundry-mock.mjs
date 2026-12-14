/**
 * Lightweight Foundry VTT v14 + dnd5e 6.x mock environment for Node.js tests.
 *
 * Enforces non-GM ownership checks on Actor/Item/ChatMessage mutations so tests
 * catch any player-permission violation automatically.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");

/* -------------------------------------------------------------------------- */
/*  Utility helpers                                                           */
/* -------------------------------------------------------------------------- */

export function deepClone(obj) {
  if (obj === null || typeof obj !== "object") return obj;
  if (obj instanceof Date) return new Date(obj.getTime());
  if (obj instanceof Set) return new Set(Array.from(obj, (v) => deepClone(v)));
  if (obj instanceof Map) {
    return new Map(Array.from(obj.entries(), ([k, v]) => [deepClone(k), deepClone(v)]));
  }
  if (Array.isArray(obj)) return obj.map((v) => deepClone(v));
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    return obj;
  }
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = typeof v === "function" ? v : deepClone(v);
  }
  return out;
}

export function getProperty(obj, keyPath) {
  if (!obj || !keyPath) return undefined;
  return String(keyPath)
    .split(".")
    .reduce((acc, part) => (acc != null ? acc[part] : undefined), obj);
}

export function setProperty(obj, keyPath, value) {
  const parts = String(keyPath).split(".");
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (curr[part] == null || typeof curr[part] !== "object") {
      curr[part] = {};
    }
    curr = curr[part];
  }
  curr[parts[parts.length - 1]] = value;
  return true;
}

export function deleteProperty(obj, keyPath) {
  const parts = String(keyPath).split(".");
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (curr == null || typeof curr !== "object") return false;
    curr = curr[parts[i]];
  }
  if (curr && typeof curr === "object") {
    delete curr[parts[parts.length - 1]];
    return true;
  }
  return false;
}

export function mergeObject(original, other = {}, { inplace = true } = {}) {
  const target = inplace ? original : deepClone(original);
  for (const [key, val] of Object.entries(other)) {
    if (
      val &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      target[key] &&
      typeof target[key] === "object" &&
      !Array.isArray(target[key])
    ) {
      mergeObject(target[key], val, { inplace: true });
    } else {
      target[key] = deepClone(val);
    }
  }
  return target;
}

export function expandObject(flat) {
  const out = {};
  for (const [k, v] of Object.entries(flat)) {
    setProperty(out, k, v);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/*  Collection mock (mimics foundry.utils.Collection)                         */
/* -------------------------------------------------------------------------- */

export class MockCollection extends Map {
  constructor(entries = []) {
    super();
    for (const item of entries) {
      if (Array.isArray(item)) {
        this.set(item[0], item[1]);
      } else if (item && item.id) {
        this.set(item.id, item);
      }
    }
  }

  get contents() {
    return Array.from(this.values());
  }

  filter(fn) {
    return this.contents.filter(fn);
  }

  find(fn) {
    return this.contents.find(fn);
  }

  some(fn) {
    return this.contents.some(fn);
  }

  map(fn) {
    return this.contents.map(fn);
  }

  getName(name) {
    return this.contents.find((e) => e.name === name);
  }

  [Symbol.iterator]() {
    return this.values();
  }
}

/* -------------------------------------------------------------------------- */
/*  Lightweight DOM Element mock                                              */
/* -------------------------------------------------------------------------- */

export class MockClassList {
  constructor(initial = []) {
    this._set = new Set(initial);
  }
  add(...names) {
    for (const n of names) if (n) this._set.add(n);
  }
  remove(...names) {
    for (const n of names) this._set.delete(n);
  }
  toggle(name, force) {
    if (force === undefined) {
      if (this._set.has(name)) {
        this._set.delete(name);
        return false;
      }
      this._set.add(name);
      return true;
    }
    if (force) this._set.add(name);
    else this._set.delete(name);
    return !!force;
  }
  contains(name) {
    return this._set.has(name);
  }
  toString() {
    return Array.from(this._set).join(" ");
  }
}

export class MockElement {
  constructor(tagName = "div", attrs = {}) {
    this.tagName = tagName.toUpperCase();
    this.attributes = new Map();
    this.dataset = {};
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.classList = new MockClassList();
    const parseBoolAttr = (v) => (v === "" ? true : Boolean(v));
    this.value = attrs.value ?? "";
    this.checked = parseBoolAttr(attrs.checked ?? false);
    this.disabled = parseBoolAttr(attrs.disabled ?? false);
    this.hidden = parseBoolAttr(attrs.hidden ?? false);
    this.style = {};
    this.innerHTML = "";
    this.textContent = "";

    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class" || k === "className") {
        for (const cls of String(v).split(/\s+/).filter(Boolean)) {
          this.classList.add(cls);
        }
      } else if (k === "value" || k === "checked" || k === "disabled" || k === "hidden") {
        // already assigned
      } else {
        this.setAttribute(k, String(v));
      }
    }
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name.startsWith("data-")) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(value);
    }
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  appendChild(child) {
    if (child.parentElement) {
      child.parentElement.removeChild(child);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  prepend(child) {
    if (child.parentElement) {
      child.parentElement.removeChild(child);
    }
    child.parentElement = this;
    this.children.unshift(child);
    return child;
  }

  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }

  insertBefore(newNode, refNode) {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentElement) {
      newNode.parentElement.removeChild(newNode);
    }
    const idx = this.children.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
    newNode.parentElement = this;
    this.children.splice(idx, 0, newNode);
    return newNode;
  }

  after(node) {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    if (node.parentElement) {
      node.parentElement.removeChild(node);
    }
    const idx = parent.children.indexOf(this);
    if (idx !== -1) {
      node.parentElement = parent;
      parent.children.splice(idx + 1, 0, node);
    }
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }

  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }

  replaceWith(node) {
    if (!this.parentElement) return;
    const parent = this.parentElement;
    const idx = parent.children.indexOf(this);
    if (idx !== -1) {
      node.parentElement = parent;
      parent.children[idx] = node;
      this.parentElement = null;
    }
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  dispatchEvent(event) {
    event.target ??= this;
    event.preventDefault ??= () => {
      event.defaultPrevented = true;
    };
    event.stopPropagation ??= () => {
      event.propagationStopped = true;
    };
    let node = this;
    while (node) {
      event.currentTarget = node;
      const handlers = node.listeners.get(event.type) ?? [];
      for (const fn of handlers) {
        fn.call(node, event);
      }
      if (event.propagationStopped || event.bubbles === false) break;
      node = node.parentElement;
    }
    return !event.defaultPrevented;
  }

  matches(selector) {
    const parts = selector.split(",").map((s) => s.trim());
    return parts.some((part) => this._matchesSingle(part));
  }

  _matchesSingle(selector) {
    // Support simple tag, .class, [attr], [attr="val"] combinations
    let rest = selector.trim();
    const tagMatch = rest.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[1].length);
    }
    const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of classMatches) {
      if (!this.classList.contains(m[1])) return false;
    }
    const attrMatches = [
      ...rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]*)["']?)?\]/g),
    ];
    for (const m of attrMatches) {
      const [, attrName, attrVal] = m;
      if (!this.hasAttribute(attrName)) return false;
      if (attrVal !== undefined && this.getAttribute(attrName) !== attrVal) {
        return false;
      }
    }
    return true;
  }

  closest(selector) {
    let curr = this;
    while (curr) {
      if (curr.matches(selector)) return curr;
      curr = curr.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  insertAdjacentHTML(_pos, html) {
    this.innerHTML += html;
  }

  focus() {}

  select() {}
}

/* -------------------------------------------------------------------------- */
/*  Permission enforcement helper                                             */
/* -------------------------------------------------------------------------- */

function assertCanMutate(doc, action = "update") {
  const user = globalThis.game?.user;
  if (user?.isGM) return;
  if (!doc.isOwner) {
    throw new Error(
      `PermissionError: User "${user?.id ?? "unknown"}" lacks Owner permission to ${action} ${doc.documentName ?? "Document"} "${doc.name ?? doc.id}".`
    );
  }
}

/* -------------------------------------------------------------------------- */
/*  Mock Documents: ActiveEffect, Item, Actor, ChatMessage                    */
/* -------------------------------------------------------------------------- */

let idCounter = 1;
function nextId(prefix = "mock") {
  const num = String(idCounter++).padStart(12, "0");
  return `${prefix.slice(0, 4)}${num}`.slice(0, 16);
}

export class MockActiveEffect {
  constructor(data = {}, parent = null) {
    this.documentName = "ActiveEffect";
    this.id = data._id ?? data.id ?? nextId("eff0");
    this._id = this.id;
    this.name = data.name ?? "Effect";
    this.img = data.img ?? "";
    this.disabled = Boolean(data.disabled ?? false);
    this.transfer = Boolean(data.transfer ?? false);
    this.statuses = new Set(data.statuses ?? []);
    this.flags = deepClone(data.flags ?? {});
    this.system = deepClone(data.system ?? { changes: [] });
    this.parent = parent;
  }

  get isOwner() {
    return this.parent ? this.parent.isOwner : true;
  }

  getFlag(scope, key) {
    return this.flags?.[scope]?.[key];
  }

  async setFlag(scope, key, value) {
    assertCanMutate(this, "setFlag");
    this.flags[scope] ??= {};
    this.flags[scope][key] = deepClone(value);
    return this;
  }

  async update(changes = {}) {
    assertCanMutate(this, "update");
    for (const [k, v] of Object.entries(changes)) {
      setProperty(this, k, deepClone(v));
    }
    return this;
  }

  async delete() {
    assertCanMutate(this, "delete");
    if (this.parent?.effects) {
      this.parent.effects.delete(this.id);
    }
    return this;
  }
}

export class MockItem {
  constructor(data = {}, parent = null) {
    this.documentName = "Item";
    this.id = data._id ?? data.id ?? nextId("itm0");
    this._id = this.id;
    this.name = data.name ?? "Unnamed Item";
    this.type = data.type ?? "feat";
    this.img = data.img ?? "icons/svg/item-bag.svg";
    this.flags = deepClone(data.flags ?? {});
    this.system = deepClone(data.system ?? {});
    this.parent = parent;
    this.useCalls = [];

    // Normalize activities into a Map/Collection-like structure supporting .values() and Object iteration
    const rawActivities = this.system.activities ?? {};
    const activityEntries =
      rawActivities instanceof Map
        ? Array.from(rawActivities.entries())
        : Object.entries(rawActivities);
    this._activitiesMap = new MockCollection();
    for (const [actId, actData] of activityEntries) {
      const plainAct = {};
      for (const [k, v] of Object.entries(actData)) {
        if (k === "item" || k === "actor" || k === "useCalls" || typeof v === "function") continue;
        plainAct[k] = deepClone(v);
      }
      const activity = {
        ...plainAct,
        id: plainAct._id ?? actId,
        _id: plainAct._id ?? actId,
        item: this,
        actor: parent,
        useCalls: [],
        getFlag(scope, key) {
          return this.flags?.[scope]?.[key];
        },
        async use(config = {}) {
          this.useCalls.push(config);
          return { activity: this, config };
        },
      };
      this._activitiesMap.set(activity.id, activity);
    }
    this.system.activities = this._activitiesMap;
  }

  get uuid() {
    return this.parent
      ? `${this.parent.uuid}.Item.${this.id}`
      : `Item.${this.id}`;
  }

  get actor() {
    return this.parent;
  }

  get isOwner() {
    return this.parent ? this.parent.isOwner : true;
  }

  get identifier() {
    return this.system?.identifier ?? "";
  }

  getFlag(scope, key) {
    return this.flags?.[scope]?.[key];
  }

  async setFlag(scope, key, value) {
    assertCanMutate(this, "setFlag");
    this.flags[scope] ??= {};
    this.flags[scope][key] = deepClone(value);
    return this;
  }

  /**
   * Clone this MockItem similarly to `Item#clone({}, { keepId: true })` in dnd5e `ActivityMixin#use`.
   * @param {Record<string, any>} [changes]
   * @param {{ keepId?: boolean }} [options]
   * @returns {MockItem}
   */
  clone(changes = {}, { keepId = false } = {}) {
    const rawSystem = {};
    for (const [k, v] of Object.entries(this.system)) {
      if (k === "activities") continue;
      rawSystem[k] = deepClone(v);
    }
    rawSystem.activities = {};
    for (const [actId, act] of this._activitiesMap.entries()) {
      const copy = {};
      for (const [k, v] of Object.entries(act)) {
        if (k === "item" || k === "actor" || k === "useCalls" || typeof v === "function") continue;
        copy[k] = deepClone(v);
      }
      rawSystem.activities[actId] = copy;
    }

    const clonedData = {
      _id: keepId ? this.id : undefined,
      name: this.name,
      type: this.type,
      img: this.img,
      flags: deepClone(this.flags),
      system: rawSystem,
    };
    for (const [k, v] of Object.entries(changes)) {
      setProperty(clonedData, k, deepClone(v));
    }
    return new MockItem(clonedData, this.parent);
  }

  async update(changes = {}) {
    assertCanMutate(this, "update");
    for (const [k, v] of Object.entries(changes)) {
      setProperty(this, k, deepClone(v));
    }
    // Recompute uses.value convenience getter when uses.max is numeric (leave formula strings dynamic)
    if (this.system?.uses && this.system.uses.max != null) {
      const rawMax = this.system.uses.max;
      const isNumericString = typeof rawMax === "string" && rawMax.trim() !== "" && Number.isFinite(Number(rawMax));
      if (typeof rawMax === "number" && Number.isFinite(rawMax)) {
        this.system.uses.value = Math.max(0, rawMax - (this.system.uses.spent ?? 0));
      } else if (isNumericString) {
        this.system.uses.value = Math.max(0, Number(rawMax) - (this.system.uses.spent ?? 0));
      }
    }
    return this;
  }

  async use(config = {}) {
    this.useCalls.push(config);
    return { item: this, config };
  }
}

export class MockActor {
  constructor(data = {}) {
    this.documentName = "Actor";
    this.id = data._id ?? data.id ?? nextId("act0");
    this._id = this.id;
    this.name = data.name ?? "Unnamed Actor";
    this.type = data.type ?? "character";
    this.img = data.img ?? "icons/svg/mystery-man.svg";
    this.isOwner = data.isOwner ?? true;
    this.ownership = deepClone(data.ownership ?? {});
    this.pack = data.pack ?? null;
    this.inCompendium = Boolean(data.inCompendium ?? data.pack);
    this._customUuid = data.uuid ?? null;
    this.flags = deepClone(data.flags ?? {});
    this.prototypeToken = deepClone(
      data.prototypeToken ?? { actorLink: this.type === "character" }
    );
    this.system = deepClone(data.system ?? {});
    this.statuses = new Set(data.statuses ?? []);

    this.items = new MockCollection();
    for (const itemData of data.items ?? []) {
      const item =
        itemData instanceof MockItem ? itemData : new MockItem(itemData, this);
      item.parent = this;
      for (const act of item.system.activities ?? []) {
        act.actor = this;
      }
      this.items.set(item.id, item);
    }

    this.effects = new MockCollection();
    for (const effData of data.effects ?? []) {
      const eff =
        effData instanceof MockActiveEffect
          ? effData
          : new MockActiveEffect(effData, this);
      eff.parent = this;
      this.effects.set(eff.id, eff);
    }

    this.classes = data.classes ?? this._buildClassesMap();
    this.skillRolls = [];
    this.renderCount = 0;
    this.sheet = {
      rendered: Boolean(data.sheetRendered ?? false),
      render: (...args) => {
        this.renderCount++;
        this.sheet.lastRenderArgs = args;
        return this.sheet;
      },
    };
  }

  testUserPermission(user, level = 3) {
    if (!user) return false;
    if (user.isGM) return true;
    const req = level === "OWNER" ? 3 : Number(level) || 3;
    const explicit = this.ownership?.[user.id] ?? this.ownership?.default;
    if (explicit !== undefined) return Number(explicit) >= req;
    if (user.id && globalThis.game?.user?.id === user.id) return Boolean(this.isOwner);
    return false;
  }

  get uuid() {
    if (this._customUuid) return this._customUuid;
    if (this.pack) return `Compendium.${this.pack}.Actor.${this.id}`;
    return `Actor.${this.id}`;
  }

  /**
   * Mimics dnd5e 6.1.2 `IdentifiedItemsMap` supporting both `"identifier"` and `"type:identifier"`.
   */
  get identifiedItems() {
    const items = this.items;
    const makeSet = (list) => {
      const s = new Set(list);
      s.first = () => list[0] ?? undefined;
      return s;
    };
    return {
      get(key) {
        if (!key || typeof key !== "string") return undefined;
        const colonIdx = key.indexOf(":");
        if (colonIdx !== -1) {
          const typeFilter = key.slice(0, colonIdx);
          const idFilter = key.slice(colonIdx + 1);
          const matched = items.filter(
            (i) => i.type === typeFilter && (i.system?.identifier ?? i.identifier) === idFilter,
          );
          return matched.length > 0 ? makeSet(matched) : undefined;
        }
        const matched = items.filter(
          (i) => (i.system?.identifier ?? i.identifier) === key,
        );
        return matched.length > 0 ? makeSet(matched) : undefined;
      },
    };
  }

  _buildClassesMap() {
    const classes = {};
    for (const item of this.items) {
      if (item.type === "class") {
        const id = item.system?.identifier ?? item.name.toLowerCase();
        classes[id] = {
          id: item.id,
          name: item.name,
          system: item.system,
          subclass: null,
        };
      }
    }
    for (const item of this.items) {
      if (item.type === "subclass") {
        const clsId = item.system?.classIdentifier;
        if (clsId && classes[clsId]) {
          classes[clsId].subclass = {
            id: item.id,
            name: item.name,
            identifier: item.system?.identifier,
            system: item.system,
          };
        }
      }
    }
    return classes;
  }

  getFlag(scope, key) {
    return this.flags?.[scope]?.[key];
  }

  async setFlag(scope, key, value) {
    assertCanMutate(this, "setFlag");
    this.flags[scope] ??= {};
    this.flags[scope][key] = deepClone(value);
    return this;
  }

  async unsetFlag(scope, key) {
    assertCanMutate(this, "unsetFlag");
    if (this.flags?.[scope]) {
      delete this.flags[scope][key];
    }
    return this;
  }

  async update(changes = {}) {
    assertCanMutate(this, "update");
    for (const [k, v] of Object.entries(changes)) {
      if (k.includes("-=")) {
        const clean = k.replace("-=", "");
        deleteProperty(this, clean);
      } else {
        setProperty(this, k, deepClone(v));
      }
    }
    return this;
  }

  async createEmbeddedDocuments(type, dataArray = []) {
    assertCanMutate(this, `createEmbeddedDocuments(${type})`);
    const created = [];
    for (const d of dataArray) {
      if (type === "ActiveEffect") {
        const eff = new MockActiveEffect(d, this);
        this.effects.set(eff.id, eff);
        created.push(eff);
      } else if (type === "Item") {
        const item = new MockItem(d, this);
        this.items.set(item.id, item);
        created.push(item);
      }
    }
    if (type === "Item") {
      this.classes = this._buildClassesMap();
    }
    return created;
  }

  async updateEmbeddedDocuments(type, updates = []) {
    assertCanMutate(this, `updateEmbeddedDocuments(${type})`);
    const updated = [];
    for (const u of updates) {
      const col = type === "ActiveEffect" ? this.effects : this.items;
      const doc = col.get(u._id);
      if (doc) {
        const copy = { ...u };
        delete copy._id;
        await doc.update(copy);
        updated.push(doc);
      }
    }
    if (type === "Item") {
      this.classes = this._buildClassesMap();
    }
    return updated;
  }

  async deleteEmbeddedDocuments(type, ids = []) {
    assertCanMutate(this, `deleteEmbeddedDocuments(${type})`);
    const deleted = [];
    const col = type === "ActiveEffect" ? this.effects : this.items;
    for (const id of ids) {
      const doc = col.get(id);
      if (doc) {
        col.delete(id);
        deleted.push(doc);
      }
    }
    if (type === "Item") {
      this.classes = this._buildClassesMap();
    }
    return deleted;
  }

  async toggleStatusEffect(statusId, { active } = {}) {
    assertCanMutate(this, `toggleStatusEffect(${statusId})`);
    const shouldActivate =
      active === undefined ? !this.statuses.has(statusId) : Boolean(active);
    if (shouldActivate) {
      this.statuses.add(statusId);
      let existing = this.effects.find((e) => e.statuses.has(statusId));
      if (!existing) {
        existing = new MockActiveEffect(
          { name: statusId, statuses: [statusId], disabled: false },
          this
        );
        this.effects.set(existing.id, existing);
      }
      return existing;
    } else {
      this.statuses.delete(statusId);
      for (const eff of this.effects.filter((e) => e.statuses.has(statusId))) {
        this.effects.delete(eff.id);
      }
      return false;
    }
  }

  async rollSkill(config = {}, dialog = {}, message = {}) {
    this.skillRolls.push({ config, dialog, message });
    return [{ total: 15 }];
  }

  getRollData() {
    const data = deepClone(this.system);
    data.prof = this.system?.attributes?.prof ?? 0;
    data.classes = {};
    for (const [k, cls] of Object.entries(this.classes ?? {})) {
      data.classes[k] = { levels: cls.system?.levels ?? 0 };
    }
    return data;
  }
}

export class MockChatMessage {
  constructor(data = {}) {
    this.documentName = "ChatMessage";
    this.id = data._id ?? data.id ?? nextId("msg0");
    this._id = this.id;
    this.content = data.content ?? "";
    this.speaker = deepClone(data.speaker ?? {});
    this.flags = deepClone(data.flags ?? {});
    this.author = data.author ?? globalThis.game?.user?.id ?? "player1";
    this.isOwner = data.isOwner ?? true;
  }

  get uuid() {
    return `ChatMessage.${this.id}`;
  }

  getFlag(scope, key) {
    return this.flags?.[scope]?.[key];
  }

  async setFlag(scope, key, value) {
    assertCanMutate(this, "setFlag");
    this.flags[scope] ??= {};
    this.flags[scope][key] = deepClone(value);
    return this;
  }

  async update(changes = {}) {
    assertCanMutate(this, "update");
    for (const [k, v] of Object.entries(changes)) {
      setProperty(this, k, deepClone(v));
    }
    return this;
  }
}

export class MockJournalEntryPage {
  constructor(data = {}, parent = null) {
    this.documentName = "JournalEntryPage";
    this.id = data._id ?? data.id ?? nextId("jrp0");
    this._id = this.id;
    this.name = data.name ?? "Page";
    this.type = data.type ?? "text";
    this.sort = data.sort ?? 100000;
    this.text = deepClone(data.text ?? { format: 1, content: "" });
    this.flags = deepClone(data.flags ?? {});
    this.parent = parent;
  }

  get isOwner() {
    return this.parent ? this.parent.isOwner : true;
  }

  async update(changes = {}) {
    assertCanMutate(this, "update");
    for (const [k, v] of Object.entries(changes)) {
      setProperty(this, k, deepClone(v));
    }
    return this;
  }
}

export class MockJournalEntry {
  constructor(data = {}) {
    this.documentName = "JournalEntry";
    this.id = data._id ?? data.id ?? nextId("jrn0");
    this._id = this.id;
    this.name = data.name ?? "Journal";
    this.ownership = deepClone(data.ownership ?? {});
    this.flags = deepClone(data.flags ?? {});
    this.isOwner = data.isOwner ?? true;
    this.pages = new MockCollection();
    for (const pageData of data.pages ?? []) {
      const page =
        pageData instanceof MockJournalEntryPage
          ? pageData
          : new MockJournalEntryPage(pageData, this);
      page.parent = this;
      this.pages.set(page.id, page);
    }
    this.renderCount = 0;
    this.sheet = {
      rendered: false,
      render: (...args) => {
        this.renderCount++;
        this.sheet.rendered = true;
        this.sheet.lastRenderArgs = args;
        return this.sheet;
      },
    };
  }

  get uuid() {
    return `JournalEntry.${this.id}`;
  }

  getFlag(scope, key) {
    return this.flags?.[scope]?.[key];
  }

  async setFlag(scope, key, value) {
    assertCanMutate(this, "setFlag");
    this.flags[scope] ??= {};
    this.flags[scope][key] = deepClone(value);
    return this;
  }

  async createEmbeddedDocuments(type, dataArray = []) {
    assertCanMutate(this, `createEmbeddedDocuments(${type})`);
    const created = [];
    if (type === "JournalEntryPage") {
      for (const d of dataArray) {
        const page = new MockJournalEntryPage(d, this);
        this.pages.set(page.id, page);
        created.push(page);
      }
    }
    return created;
  }
}

const VOID_HTML_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);

function parseMockHtmlElement(html) {
  const tokens = String(html ?? "").match(/<[^>]+>|[^<]+/g) ?? [];
  const root = new MockElement("div");
  const stack = [root];

  for (const token of tokens) {
    if (!token.startsWith("<")) {
      const text = token.trim();
      if (text && stack.length > 0) {
        const curr = stack[stack.length - 1];
        curr.textContent = curr.textContent ? `${curr.textContent} ${text}` : text;
      }
      continue;
    }
    if (token.startsWith("<!--")) continue;

    const closeMatch = token.match(/^<\/([a-zA-Z0-9_-]+)/);
    if (closeMatch) {
      const closeTag = closeMatch[1].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const openMatch = token.match(/^<([a-zA-Z0-9_-]+)([\s\S]*?)(\/?)>$/);
    if (!openMatch) continue;
    const tag = openMatch[1].toLowerCase();
    const attrStr = openMatch[2] ?? "";
    const selfClose = Boolean(openMatch[3]) || VOID_HTML_TAGS.has(tag);

    const attrs = {};
    const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    for (const m of attrStr.matchAll(attrRe)) {
      const name = m[1];
      const val = m[2] ?? m[3] ?? m[4] ?? "";
      attrs[name] = val;
    }
    const el = new MockElement(tag, attrs);
    stack[stack.length - 1].appendChild(el);
    if (!selfClose) {
      stack.push(el);
    }
  }

  return root.children[0] ?? null;
}

/* -------------------------------------------------------------------------- */
/*  Mock ApplicationV2 & HandlebarsApplicationMixin                           */
/* -------------------------------------------------------------------------- */

export class MockApplicationV2 {
  static DEFAULT_OPTIONS = {};
  static PARTS = {};

  constructor(options = {}) {
    this.options = mergeObject(
      deepClone(this.constructor.DEFAULT_OPTIONS ?? {}),
      options,
      { inplace: false }
    );
    this.id = this.options.id ?? "";
    this.rendered = false;
    this.renderCalls = 0;
    this.superOnRenderCalls = 0;
    this.element = new MockElement("div");
  }

  async _prepareContext(_options = {}) {
    return {};
  }

  async _onRender(_context, _options) {
    this.superOnRenderCalls++;
  }

  async render(options = {}) {
    this.renderCalls++;
    const context = await this._prepareContext(options);
    this.lastContext = context;
    this.rendered = true;
    if (this.id) {
      globalThis.foundry?.applications?.instances?.set?.(this.id, this);
    }
    await this._onRender(context, options);
    return this;
  }

  async close() {
    this.rendered = false;
    if (this.id) {
      globalThis.foundry?.applications?.instances?.delete?.(this.id);
    }
    return this;
  }
}

export function MockHandlebarsApplicationMixin(Base) {
  return class extends Base {};
}

/* -------------------------------------------------------------------------- */
/*  Environment installer                                                     */
/* -------------------------------------------------------------------------- */

export function createFoundryEnvironment({
  isGM = false,
  userId = "player1",
  libWrapperActive = false,
} = {}) {
  const enJsonPath = path.join(REPO_ROOT, "lang", "en.json");
  const translations = fs.existsSync(enJsonPath)
    ? JSON.parse(fs.readFileSync(enJsonPath, "utf8"))
    : {};

  const actors = new MockCollection();
  const journal = new MockCollection();
  const users = new MockCollection();
  Object.defineProperty(users, "activeGM", {
    get() {
      return users.find((u) => Boolean(u?.isGM && u?.active)) ?? null;
    },
  });
  const currentUser = {
    id: userId,
    isGM,
    active: true,
    targets: new Set(),
  };
  users.set(userId, currentUser);

  const compendiumActors = new Map();
  const tokenActors = new Map();
  const tokenPlaceables = [];
  const messages = [];
  const notifications = { info: [], warn: [], error: [] };
  const hookListeners = new Map();
  const dialogWaitQueue = [];
  const rollResultQueue = [];
  const renderedTemplates = [];
  const appInstances = new Map();

  const registeredSettings = new Map();
  const settingValues = new Map();
  const socketListeners = new Map();
  const socketEmitted = [];

  // Fresh Actor subclass per test environment so prototype wrappers can be tested cleanly
  class EnvActor extends MockActor {}

  const uuidLookupSync = (uuid) => {
    if (!uuid || typeof uuid !== "string") return null;
    if (uuid.startsWith("Compendium.")) {
      // Mimic Foundry v14: fromUuidSync returns a bare Compendium index entry stub
      const fullDoc = compendiumActors.get(uuid);
      if (!fullDoc) return null;
      return {
        _id: fullDoc.id,
        uuid: fullDoc.uuid,
        name: fullDoc.name,
        type: fullDoc.type,
        img: fullDoc.img,
        pack: fullDoc.pack,
      };
    }
    if (tokenActors.has(uuid)) {
      return tokenActors.get(uuid);
    }
    if (uuid.startsWith("Actor.")) {
      const rest = uuid.slice("Actor.".length);
      const parts = rest.split(".");
      const actor = actors.get(parts[0]) ?? null;
      if (!actor) return null;
      if (parts.length === 1) return actor;
      if (parts[1] === "Item" && parts[2]) {
        return actor.items.get(parts[2]) ?? null;
      }
      return null;
    }
    if (uuid.startsWith("JournalEntry.")) {
      const id = uuid.slice("JournalEntry.".length);
      return journal.get(id) ?? null;
    }
    if (uuid.startsWith("ChatMessage.")) {
      const id = uuid.slice("ChatMessage.".length);
      return messages.find((m) => m.id === id) ?? null;
    }
    return null;
  };

  const uuidLookupAsync = async (uuid) => {
    if (!uuid || typeof uuid !== "string") return null;
    if (uuid.startsWith("Compendium.")) {
      return compendiumActors.get(uuid) ?? null;
    }
    return uuidLookupSync(uuid);
  };

  const Hooks = {
    _listeners: hookListeners,
    on(event, fn) {
      if (!hookListeners.has(event)) hookListeners.set(event, []);
      hookListeners.get(event).push({ fn, once: false });
      return hookListeners.get(event).length;
    },
    once(event, fn) {
      if (!hookListeners.has(event)) hookListeners.set(event, []);
      hookListeners.get(event).push({ fn, once: true });
      return hookListeners.get(event).length;
    },
    off(event, fn) {
      const arr = hookListeners.get(event);
      if (!arr) return;
      hookListeners.set(
        event,
        arr.filter((e) => e.fn !== fn)
      );
    },
    call(event, ...args) {
      const arr = [...(hookListeners.get(event) ?? [])];
      for (const entry of arr) {
        if (entry.once) Hooks.off(event, entry.fn);
        const res = entry.fn(...args);
        if (res === false) return false;
      }
      return true;
    },
    callAll(event, ...args) {
      const arr = [...(hookListeners.get(event) ?? [])];
      for (const entry of arr) {
        if (entry.once) Hooks.off(event, entry.fn);
        entry.fn(...args);
      }
      return true;
    },
    async callAllAsync(event, ...args) {
      const arr = [...(hookListeners.get(event) ?? [])];
      for (const entry of arr) {
        if (entry.once) Hooks.off(event, entry.fn);
        await entry.fn(...args);
      }
    },
  };

  const i18n = {
    translations,
    has(key) {
      return getProperty(translations, key) !== undefined;
    },
    localize(key) {
      const val = getProperty(translations, key);
      return typeof val === "string" ? val : key;
    },
    format(key, data = {}) {
      let str = i18n.localize(key);
      for (const [k, v] of Object.entries(data)) {
        str = str.replaceAll(`{${k}}`, String(v));
      }
      return str;
    },
  };

  const moduleObj = {
    id: "ood-dragon-knight",
    active: true,
    api: null,
  };
  const modules = new Map([
    ["ood-dragon-knight", moduleObj],
    ["lib-wrapper", { id: "lib-wrapper", active: libWrapperActive }],
  ]);

  const libWrapperCalls = [];
  const libWrapper = {
    register(moduleId, target, fn, type) {
      libWrapperCalls.push({ moduleId, target, fn, type });
      if (target === "CONFIG.Actor.documentClass.prototype.getRollData") {
        const orig = EnvActor.prototype.getRollData;
        EnvActor.prototype.getRollData = function (...args) {
          return fn.call(this, orig.bind(this), ...args);
        };
      }
    },
  };

  const DialogV2 = {
    calls: [],
    renderOnWait: false,
    onRender: null,
    queueResult(val) {
      dialogWaitQueue.push(val);
    },
    async wait(config = {}) {
      DialogV2.calls.push(config);
      let dialog = null;
      if (DialogV2.renderOnWait || typeof DialogV2.onRender === "function") {
        dialog = {
          element: parseMockHtmlElement(config.content) ?? new MockElement("div"),
        };
        if (typeof config.render === "function") {
          await config.render({}, dialog);
        }
        if (typeof DialogV2.onRender === "function") {
          await DialogV2.onRender(config, dialog);
        }
      }
      if (dialogWaitQueue.length > 0) {
        const next = dialogWaitQueue.shift();
        if (typeof next === "function") return await next(config, dialog);
        return next;
      }
      // Default: pick first button's callback/action if present
      const firstBtn = config.buttons?.[0];
      if (firstBtn?.callback) return await firstBtn.callback({}, firstBtn, dialog);
      return firstBtn?.action ?? null;
    },
    async confirm(config = {}) {
      DialogV2.calls.push(config);
      if (dialogWaitQueue.length > 0) {
        const next = dialogWaitQueue.shift();
        if (typeof next === "function") return await next(config);
        return next;
      }
      return config.defaultYes ?? true;
    },
  };

  const ChatMessage = class extends MockChatMessage {
    static getSpeaker({ actor } = {}) {
      return actor ? { actor: actor.id, alias: actor.name } : {};
    }
    static async create(data = {}) {
      const msg = new MockChatMessage({
        ...data,
        author: game.user.id,
        isOwner: true,
      });
      messages.push(msg);
      return msg;
    }
  };

  const JournalEntry = class extends MockJournalEntry {
    static canUserCreate(_user) {
      return true;
    }
    static async create(data = {}) {
      const entry = new MockJournalEntry({
        ...data,
        isOwner: true,
      });
      journal.set(entry.id, entry);
      return entry;
    }
  };

  class MockRoll {
    static queueResult(val) {
      rollResultQueue.push(val);
    }
    constructor(formula = "1d20", data = {}, options = {}) {
      this.formula = String(formula);
      this.data = data;
      this.options = options;
      this.total = null;
      this.terms = [];
      this.dice = [];
    }
    async evaluate() {
      if (rollResultQueue.length > 0) {
        const queued = rollResultQueue.shift();
        if (typeof queued === "number") {
          this.total = queued;
          const m = /(\d+)d(\d+)/i.exec(this.formula);
          const faces = m ? Number(m[2]) : 20;
          const term = { faces, results: [{ result: queued, active: true }] };
          this.terms = [term];
          this.dice = [term];
          return this;
        }
        if (queued && typeof queued === "object") {
          Object.assign(this, queued);
          if (!this.dice?.length && Array.isArray(this.terms)) this.dice = this.terms;
          return this;
        }
      }
      const m = /^(\d+)d(\d+)(?:min(\d+))?(?:\s*([+-])\s*(\d+))?$/i.exec(
        this.formula.trim()
      );
      if (!m) {
        this.total = 3;
        return this;
      }
      const count = Math.max(1, Number(m[1]) || 1);
      const faces = Math.max(2, Number(m[2]) || 6);
      const minVal = m[3] ? Number(m[3]) : 1;
      const sign = m[4] === "-" ? -1 : 1;
      const bonus = m[5] ? sign * Number(m[5]) : 0;
      const mid = Math.max(minVal, Math.ceil((faces + 1) / 2));
      const results = [];
      let sum = bonus;
      for (let i = 0; i < count; i++) {
        results.push({ result: mid, active: true });
        sum += mid;
      }
      const term = { faces, results };
      this.terms = [term];
      this.dice = [term];
      this.total = sum;
      return this;
    }
  }

  const settings = {
    _registered: registeredSettings,
    _values: settingValues,
    register(namespace, key, config = {}) {
      const fullKey = `${namespace}.${key}`;
      registeredSettings.set(fullKey, { namespace, key, ...config });
      if (!settingValues.has(fullKey) && "default" in config) {
        settingValues.set(fullKey, config.default);
      }
    },
    get(namespace, key) {
      const fullKey = `${namespace}.${key}`;
      if (settingValues.has(fullKey)) return settingValues.get(fullKey);
      return registeredSettings.get(fullKey)?.default;
    },
    async set(namespace, key, value) {
      const fullKey = `${namespace}.${key}`;
      settingValues.set(fullKey, value);
      const cfg = registeredSettings.get(fullKey);
      if (typeof cfg?.onChange === "function") {
        await cfg.onChange(value);
      }
      return value;
    },
  };

  const socket = {
    emitted: socketEmitted,
    _listeners: socketListeners,
    on(channel, fn) {
      if (!socketListeners.has(channel)) socketListeners.set(channel, []);
      socketListeners.get(channel).push(fn);
    },
    off(channel, fn) {
      const list = socketListeners.get(channel);
      if (!list) return;
      socketListeners.set(
        channel,
        list.filter((f) => f !== fn)
      );
    },
    emit(channel, payload) {
      socketEmitted.push({ channel, payload });
      const list = [...(socketListeners.get(channel) ?? [])];
      for (const fn of list) {
        fn(payload);
      }
    },
  };

  const canvas = {
    scene: { grid: { size: 100 } },
    grid: {
      size: 100,
      measurePath(points = []) {
        if (!Array.isArray(points) || points.length < 2) return { distance: 0 };
        const [a, b] = points;
        const dx = Math.abs((b?.x ?? 0) - (a?.x ?? 0));
        const dy = Math.abs((b?.y ?? 0) - (a?.y ?? 0));
        const gridSize = canvas.scene?.grid?.size || 100;
        const squares = Math.max(dx, dy) / gridSize;
        return { distance: Math.round(squares) * 5 };
      },
    },
    tokens: {
      placeables: tokenPlaceables,
      get(id) {
        return tokenPlaceables.find((t) => t.id === id || t.document?.id === id) ?? null;
      },
    },
  };

  const CONST_MOCK = {
    DOCUMENT_OWNERSHIP_LEVELS: {
      NONE: 0,
      LIMITED: 1,
      OBSERVER: 2,
      OWNER: 3,
    },
  };

  const game = {
    user: currentUser,
    users,
    actors,
    journal,
    settings,
    socket,
    i18n,
    modules,
    system: { id: "dnd5e", version: "6.1.2" },
    version: "14.369",
  };

  const ui = {
    notifications: {
      info: (msg) => notifications.info.push(msg),
      warn: (msg) => notifications.warn.push(msg),
      error: (msg) => notifications.error.push(msg),
    },
  };

  const foundry = {
    utils: {
      deepClone,
      getProperty,
      setProperty,
      mergeObject,
      expandObject,
      fromUuidSync: uuidLookupSync,
      fromUuid: uuidLookupAsync,
      randomID(length = 16) {
        const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
        let out = "";
        for (let i = 0; i < length; i++) {
          out += chars[Math.floor(Math.random() * chars.length)];
        }
        return out;
      },
    },
    applications: {
      instances: appInstances,
      api: {
        ApplicationV2: MockApplicationV2,
        HandlebarsApplicationMixin: MockHandlebarsApplicationMixin,
        DialogV2,
      },
      handlebars: {
        loadTemplates: async () => [],
        renderTemplate: async (templatePath, data) => {
          renderedTemplates.push({ templatePath, data });
          return `<div data-rendered-template="${templatePath}"></div>`;
        },
      },
      ux: {
        TextEditor: {
          implementation: {
            getDragEventData(event) {
              try {
                const raw = event?.dataTransfer?.getData?.("text/plain");
                return raw ? JSON.parse(raw) : {};
              } catch {
                return {};
              }
            },
          },
        },
      },
    },
  };

  const CONFIG = {
    Actor: {
      documentClass: EnvActor,
    },
    DND5E: {
      actorSizes: {
        tiny: { label: "Tiny" },
        sm: { label: "Small" },
        med: { label: "Medium" },
        lg: { label: "Large" },
        huge: { label: "Huge" },
        grg: { label: "Gargantuan" },
      },
      creatureTypes: {
        beast: { label: "Beast" },
        monstrosity: { label: "Monstrosity" },
        dragon: { label: "Dragon" },
        humanoid: { label: "Humanoid" },
        undead: { label: "Undead" },
        fiend: { label: "Fiend" },
      },
    },
  };

  const documentMock = {
    createElement(tag) {
      const el = new MockElement(tag);
      if (String(tag).toLowerCase() === "template") {
        let _html = "";
        const content = { firstElementChild: null };
        Object.defineProperty(el, "innerHTML", {
          get: () => _html,
          set: (val) => {
            _html = String(val ?? "");
            if (_html.includes("data-ood-ep-widget")) {
              const parsed = parseMockHtmlElement(_html);
              if (parsed) {
                parsed.innerHTML = _html;
                content.firstElementChild = parsed;
                return;
              }
            }
            // Parse outermost tag + data-ood-dk-widget marker for testing injection & idempotency
            const child = new MockElement("section", {
              class: "ood-dk-steed-panel",
              "data-ood-dk-widget": "",
              "data-dropzone": "",
            });
            child.innerHTML = _html;
            content.firstElementChild = child;
          },
        });
        el.content = content;
      }
      return el;
    },
  };

  // Install globals
  globalThis.foundry = foundry;
  globalThis.Hooks = Hooks;
  globalThis.game = game;
  globalThis.ui = ui;
  globalThis.CONFIG = CONFIG;
  globalThis.CONST = CONST_MOCK;
  globalThis.ChatMessage = ChatMessage;
  globalThis.JournalEntry = JournalEntry;
  globalThis.Roll = MockRoll;
  globalThis.canvas = canvas;
  globalThis.fromUuidSync = uuidLookupSync;
  globalThis.fromUuid = uuidLookupAsync;
  globalThis.libWrapper = libWrapperActive ? libWrapper : undefined;
  globalThis.HTMLElement = MockElement;
  globalThis.document = documentMock;

  return {
    foundry,
    Hooks,
    game,
    ui,
    CONFIG,
    CONST: CONST_MOCK,
    ChatMessage,
    JournalEntry,
    Roll: MockRoll,
    canvas,
    EnvActor,
    actors,
    journal,
    users,
    compendiumActors,
    tokenActors,
    tokenPlaceables,
    appInstances,
    messages,
    notifications,
    DialogV2,
    renderedTemplates,
    libWrapperCalls,
    registeredSettings,
    settingValues,
    socketEmitted,
    addUser({ id, isGM: userIsGM = false, active = true } = {}) {
      const user = { id, isGM: userIsGM, active };
      users.set(id, user);
      return user;
    },
    addActor(actorData) {
      const actor =
        actorData instanceof EnvActor ? actorData : new EnvActor(actorData);
      actors.set(actor.id, actor);
      return actor;
    },
    addCompendiumActor(packId, actorData) {
      const actor = new EnvActor({
        ...actorData,
        pack: packId,
        inCompendium: true,
      });
      compendiumActors.set(actor.uuid, actor);
      return actor;
    },
    addTokenActor(baseActor, { sceneId = "scene00000000001", tokenId = "token00000000001", isOwner } = {}) {
      const tokenUuid = `Scene.${sceneId}.Token.${tokenId}.Actor.${baseActor.id}`;
      const synth = new EnvActor({
        _id: baseActor.id,
        name: baseActor.name,
        type: baseActor.type,
        isOwner: isOwner ?? baseActor.isOwner,
        uuid: tokenUuid,
        prototypeToken: deepClone(baseActor.prototypeToken),
        system: deepClone(baseActor.system),
      });
      synth.isToken = true;
      synth.baseActor = baseActor;
      tokenActors.set(tokenUuid, synth);
      return synth;
    },
    addCanvasToken(actor, { id, x = 0, y = 0, width = 1, height = 1, disposition = 1 } = {}) {
      const gridSize = canvas.scene.grid.size || 100;
      const token = {
        id: id ?? nextId("tok0"),
        actor,
        x,
        y,
        w: width * gridSize,
        h: height * gridSize,
        center: { x: x + (width * gridSize) / 2, y: y + (height * gridSize) / 2 },
        disposition,
        document: {
          id: id ?? nextId("tok0"),
          uuid: `Scene.scene00000000001.Token.${id ?? "tok"}`,
          width,
          height,
          disposition,
        },
      };
      tokenPlaceables.push(token);
      return token;
    },
    cleanup() {
      delete globalThis.foundry;
      delete globalThis.Hooks;
      delete globalThis.game;
      delete globalThis.ui;
      delete globalThis.CONFIG;
      delete globalThis.CONST;
      delete globalThis.ChatMessage;
      delete globalThis.JournalEntry;
      delete globalThis.Roll;
      delete globalThis.canvas;
      delete globalThis.fromUuidSync;
      delete globalThis.fromUuid;
      delete globalThis.libWrapper;
      delete globalThis.HTMLElement;
      delete globalThis.document;
    },
  };
}

/* -------------------------------------------------------------------------- */
/*  Actor factories for Dragon Knight scenarios                               */
/* -------------------------------------------------------------------------- */

export function makeDragonKnightActor({
  id = "fighter000000001",
  name = "Thylean Knight",
  level = 3,
  str = 18,
  dex = 14,
  prof = null,
  isOwner = true,
  mountedTechniquesMax = null,
  mountedTechniquesSpent = 0,
  secondWindSpent = 0,
  secondWindMax = 2,
  subdueSpent = 0,
  flags = {},
} = {}) {
  const computedProf = prof ?? Math.ceil(1 + level / 4);
  const strMod = Math.floor((str - 10) / 2);
  const dexMod = Math.floor((dex - 10) / 2);
  const computedMaxTech = Math.max(0, Math.max(strMod, dexMod));
  const resolvedMaxTech = mountedTechniquesMax ?? computedMaxTech;

  return {
    _id: id,
    name,
    type: "character",
    isOwner,
    flags,
    prototypeToken: { actorLink: true },
    system: {
      abilities: {
        str: { value: str, mod: strMod },
        dex: { value: dex, mod: dexMod },
        con: { value: 16, mod: 3 },
        int: { value: 10, mod: 0 },
        wis: { value: 12, mod: 1 },
        cha: { value: 10, mod: 0 },
      },
      attributes: {
        prof: computedProf,
        hp: { value: 30, max: 30, temp: 0 },
        init: { roll: { bonus: "" } },
      },
    },
    items: [
      {
        _id: "clsFighter000001",
        name: "Fighter",
        type: "class",
        system: { identifier: "fighter", levels: level },
      },
      {
        _id: "subDragonK000001",
        name: "Dragon Knight",
        type: "subclass",
        system: { identifier: "dragon-knight", classIdentifier: "fighter" },
      },
      {
        _id: "itmMountTech0001",
        name: "Mounted Techniques",
        type: "feat",
        system: {
          identifier: "mounted-techniques",
          uses: {
            max: resolvedMaxTech,
            spent: mountedTechniquesSpent,
            value:
              typeof resolvedMaxTech === "number"
                ? Math.max(0, resolvedMaxTech - mountedTechniquesSpent)
                : undefined,
            recovery: [{ period: "lr", type: "recoverAll" }],
          },
          activities: {
            actRegainSW00001: {
              _id: "actRegainSW00001",
              type: "utility",
              name: "Regain via Second Wind",
              flags: {
                "ood-dragon-knight": {
                  activityRole: "regain-technique-second-wind",
                },
              },
              consumption: { targets: [] },
            },
          },
        },
      },
      {
        _id: "itmSecondWnd0001",
        name: "Second Wind",
        type: "feat",
        system: {
          identifier: "second-wind",
          uses: {
            max: secondWindMax,
            spent: secondWindSpent,
            value: Math.max(0, secondWindMax - secondWindSpent),
            recovery: [{ period: "sr", type: "recoverAll" }],
          },
        },
      },
      {
        _id: "itmSubdueTam0001",
        name: "Subdue and Tame",
        type: "feat",
        system: {
          identifier: "subdue-and-tame",
          uses: {
            max: 1,
            spent: subdueSpent,
            value: Math.max(0, 1 - subdueSpent),
            recovery: [{ period: "lr", type: "recoverAll" }],
          },
          activities: {
            actSubjugate0001: {
              _id: "actSubjugate0001",
              type: "utility",
              name: "Subjugation Attempt",
              flags: {
                "ood-dragon-knight": { activityRole: "subjugation" },
              },
              consumption: { targets: [] },
            },
            actRestoreSt0001: {
              _id: "actRestoreSt0001",
              type: "utility",
              name: "Restoring Your Tamed Steed",
              flags: {
                "ood-dragon-knight": { activityRole: "restore-steed" },
              },
              consumption: { targets: [] },
            },
            actRestoreSW0001: {
              _id: "actRestoreSW0001",
              type: "utility",
              name: "Restore via Second Wind",
              flags: {
                "ood-dragon-knight": {
                  activityRole: "restore-steed-second-wind",
                },
              },
              consumption: { targets: [] },
            },
          },
        },
      },
      {
        _id: "itmTrample000001",
        name: "Trample",
        type: "feat",
        flags: { "ood-dragon-knight": { isMountedTechnique: true } },
        system: {
          identifier: "trample",
          activities: {
            actTrample000001: {
              _id: "actTrample000001",
              type: "save",
              name: "Trample",
              flags: {
                "ood-dragon-knight": { activityRole: "trample" },
              },
              save: {
                ability: ["dex"],
                dc: {
                  calculation: "",
                  formula: "8 + @steed.abilities.str.mod + @prof",
                },
              },
              consumption: {
                targets: [
                  {
                    type: "itemUses",
                    target: "feat:mounted-techniques",
                    value: "1",
                  },
                ],
              },
            },
          },
        },
      },
    ],
  };
}

export function makeSteedNpc({
  id = "steed00000000001",
  name = "Warhorse",
  creatureType = "beast",
  size = "lg",
  cr = 0.5,
  str = 18,
  dex = 12,
  int = 2,
  hp = 19,
  maxHp = 19,
  tempHp = 0,
  flySpeed = 0,
  walkSpeed = 60,
  isOwner = true,
  actorLink = true,
  meleeAttacks = [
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
} = {}) {
  const strMod = Math.floor((str - 10) / 2);
  const dexMod = Math.floor((dex - 10) / 2);
  const intMod = Math.floor((int - 10) / 2);
  const prof = Math.max(2, Math.floor((cr - 1) / 4) + 2);

  return {
    _id: id,
    name,
    type: "npc",
    isOwner,
    prototypeToken: { actorLink },
    system: {
      abilities: {
        str: { value: str, mod: strMod },
        dex: { value: dex, mod: dexMod },
        con: { value: 14, mod: 2 },
        int: { value: int, mod: intMod },
        wis: { value: 12, mod: 1 },
        cha: { value: 8, mod: -1 },
      },
      attributes: {
        prof,
        hp: { value: hp, max: maxHp, temp: tempHp },
        movement: {
          speeds: {
            walk: String(walkSpeed),
            fly: flySpeed ? String(flySpeed) : "",
          },
          units: "ft",
        },
      },
      details: {
        cr,
        type: { value: creatureType, subtype: "", custom: "" },
      },
      traits: {
        size,
      },
    },
    items: meleeAttacks,
  };
}
