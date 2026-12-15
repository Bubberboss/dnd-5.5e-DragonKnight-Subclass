/**
 * Shared constants for the Odyssey of the Dragonlords: Dragon Knight module.
 */

export const MODULE_ID = "ood-dragon-knight";
export const SUBCLASS_IDENTIFIER = "dragon-knight";
export const CLASS_IDENTIFIER = "fighter";

export const PACKS = Object.freeze({
  ITEMS: `${MODULE_ID}.dragon-knight-items`,
  ACTORS: `${MODULE_ID}.dragon-knight-actors`,
});

export const FLAGS = Object.freeze({
  TAMED_STEED_UUID: "tamedSteedUuid",
  TECHNIQUE_ABILITY: "techniqueAbility",
  IS_MOUNTED: "isMounted",
  KNIGHT_OF_THE_SADDLE_EFFECT: "knightOfTheSaddleEffect",
  IS_MOUNTED_TECHNIQUE: "isMountedTechnique",
  ACTIVITY_ROLE: "activityRole",
  CHAT_CARD: "chatCard",
});

export const KNIGHT_OF_THE_SADDLE_EFFECT_FLAG = FLAGS.KNIGHT_OF_THE_SADDLE_EFFECT;

export const TECHNIQUE_ABILITY_MODES = Object.freeze({
  AUTO: "auto",
  STR: "str",
  DEX: "dex",
});

export const ALLOWED_STEED_TYPES = Object.freeze([
  "beast",
  "monstrosity",
  "dragon",
]);

export const FEATURE_LEVELS = Object.freeze({
  SUBCLASS: 3,
  BONDED_STEED: 7,
  KNIGHTS_REPRISAL: 10,
  KNIGHT_OF_THE_SADDLE: 15,
  MASTERY: 18,
});

export const ITEM_IDENTIFIERS = Object.freeze({
  // Subclass
  SUBCLASS: "dragon-knight",

  // Core subclass features
  MOUNTED_MASTERY: "mounted-mastery",
  SUBDUE_AND_TAME: "subdue-and-tame",
  MOUNTED_TECHNIQUES: "mounted-techniques",
  BONDED_STEED: "bonded-steed",
  KNIGHTS_REPRISAL: "knights-reprisal",
  KNIGHT_OF_THE_SADDLE: "knight-of-the-saddle",
  MASTERY: "mastery",

  // Base Fighter feature referenced by restoration activities
  SECOND_WIND: "second-wind",

  // Mounted Techniques (7)
  FEIGNED_SHOT: "feigned-shot",
  BRACED_CHARGE: "braced-charge",
  PIVOT_SHOT: "pivot-shot",
  TRAMPLE: "trample",
  SWEEPING_CHARGE: "sweeping-charge",
  SWAYING_SEAT: "swaying-seat",
  PARTING_WIND: "parting-wind",
});

export const MOUNTED_TECHNIQUE_IDENTIFIERS = Object.freeze([
  ITEM_IDENTIFIERS.FEIGNED_SHOT,
  ITEM_IDENTIFIERS.BRACED_CHARGE,
  ITEM_IDENTIFIERS.PIVOT_SHOT,
  ITEM_IDENTIFIERS.TRAMPLE,
  ITEM_IDENTIFIERS.SWEEPING_CHARGE,
  ITEM_IDENTIFIERS.SWAYING_SEAT,
  ITEM_IDENTIFIERS.PARTING_WIND,
]);

export const STEED_DEPENDENT_IDENTIFIERS = Object.freeze([
  ...MOUNTED_TECHNIQUE_IDENTIFIERS,
  ITEM_IDENTIFIERS.BONDED_STEED,
  ITEM_IDENTIFIERS.KNIGHTS_REPRISAL,
]);

export const ACTIVITY_ROLES = Object.freeze({
  SUBJUGATION: "subjugation",
  RESTORE_STEED: "restore-steed",
  RESTORE_STEED_SECOND_WIND: "restore-steed-second-wind",
  REGAIN_TECHNIQUE_SECOND_WIND: "regain-technique-second-wind",
  MOUNTED_TECHNIQUE: "mounted-technique",
  TRAMPLE: "trample",
  BONDED_STEED_REACTION: "bonded-steed-reaction",
  KNIGHTS_REPRISAL_REACTION: "knights-reprisal-reaction",
});

export const CHAT_ACTIONS = Object.freeze({
  ROLL_STEED_ATTACK: "roll-steed-attack",
  APPLY_RESTORE_INITIAL: "apply-restore-initial",
  COMPLETE_RECOVERY: "complete-recovery",
  ROLL_ANIMAL_HANDLING: "roll-animal-handling",
  ASSIGN_SUBJUGATED_STEED: "assign-subjugated-steed",
});

/**
 * Eligible Mounts progression table from Odyssey of the Dragonlords (Subdue and Tame).
 * Ordered by ascending Fighter level.
 */
export const ELIGIBLE_MOUNTS_TABLE = Object.freeze([
  Object.freeze({
    level: 3,
    maxCr: 1,
    allowFly: false,
    eligibleSpecial: Object.freeze([]),
  }),
  Object.freeze({
    level: 5,
    maxCr: 2,
    allowFly: false,
    eligibleSpecial: Object.freeze([]),
  }),
  Object.freeze({
    level: 7,
    maxCr: 3,
    allowFly: true,
    eligibleSpecial: Object.freeze(["Giant Vulture", "Hippogriff"]),
  }),
  Object.freeze({
    level: 9,
    maxCr: 4,
    allowFly: true,
    eligibleSpecial: Object.freeze(["Griffon", "Young Zephyr Drake"]),
  }),
  Object.freeze({
    level: 11,
    maxCr: 5,
    allowFly: true,
    eligibleSpecial: Object.freeze(["Zephyr Drake"]),
  }),
  Object.freeze({
    level: 13,
    maxCr: 6,
    allowFly: true,
    eligibleSpecial: Object.freeze(["Wyvern"]),
  }),
]);

export const SUBJUGATION_RULES = Object.freeze({
  MAX_INT: 5,
  REQUIRED_BEAST_SIZE: "lg",
  INHERITED_STEED_MAX_CR: 0.5,
  INHERITED_STEEDS: Object.freeze([
    "Giant Lizard",
    "Giant Seahorse",
    "Warhorse",
  ]),
});

export const TEMPLATES = Object.freeze({
  STEED_WIDGET: `modules/${MODULE_ID}/templates/steed-widget.hbs`,
  STEED_PICKER: `modules/${MODULE_ID}/templates/steed-picker.hbs`,
});
