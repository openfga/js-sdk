import type { Check, Condition, Tuple } from "./types";

/** The most contextual tuples the server accepts on a check. A check with more is sent as is. */
const MAX_CONTEXTUAL_TUPLES = 100;

/** The longest key a check can have and still be merged, in characters. */
export const MAX_KEY_LENGTH = 1_000_000;

// The key of no context, no contextual tuples or no condition.
const ABSENT = "-";

/** A short token for a key, and the length of the key it stands for. */
interface Part {
  readonly token: string;
  readonly length: number;
}

const ABSENT_PART: Part = { token: ABSENT, length: ABSENT.length };

/** Thrown for a value that can't be compared. */
class NotComparable extends Error {}

/** A contextual tuple, read once. Its condition is keyed only for a check that could merge. */
export interface TupleItem {
  /** A key of the tuple's user, relation and object. */
  readonly fields: string;
  readonly condition: unknown;
}

/** What one pass over a check's contextual tuples finds. */
export interface Tuples {
  /** Whether the check must be sent as is. */
  readonly asIs: boolean;
  /** The tuples, or undefined for no contextual tuples. */
  readonly items?: readonly TupleItem[];
}

const AS_IS: Tuples = { asIs: true };
const NO_TUPLES: Tuples = { asIs: false };

/**
 * Reads a check's contextual tuples once. The check is sent as is if they aren't a list of tuples
 * with string fields, if there are more than the server accepts, if they repeat a user, relation
 * and object, whatever their conditions, or if those fields are too long to key.
 */
export function readTuples(check: Check): Tuples {
  try {
    const tuples: unknown = check.contextualTuples;
    if (tuples === undefined || tuples === null) {
      return NO_TUPLES;
    }
    if (!Array.isArray(tuples) || tuples.length > MAX_CONTEXTUAL_TUPLES) {
      return AS_IS;
    }

    const seen = new Set<string>();
    const items: TupleItem[] = [];
    let length = 0;
    for (let index = 0; index < tuples.length; index++) {
      const tuple: unknown = tuples[index];
      if (typeof tuple !== "object" || tuple === null) {
        return AS_IS;
      }

      const { user, relation, object, condition } = tuple as Partial<Tuple>;
      if (typeof user !== "string" || typeof relation !== "string" || typeof object !== "string") {
        return AS_IS;
      }

      // Too long to check for repeats, so sent as is, which is always safe.
      length += user.length + relation.length + object.length;
      if (length > MAX_KEY_LENGTH) {
        return AS_IS;
      }

      const fields = stringsKey(user, relation, object);
      if (seen.has(fields)) {
        return AS_IS;
      }
      seen.add(fields);
      items.push({ fields, condition });
    }

    return { asIs: false, items };
  } catch {
    // A getter or proxy that threw while the tuples were read.
    return AS_IS;
  }
}

/**
 * Builds the keys of checks that could merge. Create one per resolve call: it keeps the key of
 * each context object, so a context shared by many checks is walked once.
 */
export class Keys {
  // An ID for each context key, so a check's key stays short however large its context is.
  private readonly ids = new Map<string, number>();
  // The key of each context object, or null if it can't be compared.
  private readonly contexts = new WeakMap<object, Part | null>();

  /**
   * Returns a key that's equal only for checks with these fields whose context and contextual
   * tuples the server sees as equal, or undefined if they can't be compared or the key, with each
   * context's key in full, would pass MAX_KEY_LENGTH.
   */
  check(check: Check, fields: string, tuples: readonly TupleItem[] | undefined): string | undefined {
    try {
      const context = this.context(check);
      let length = fields.length + context.length + (tuples === undefined ? ABSENT.length : "[]".length);
      const keys: string[] = [];
      for (const tuple of tuples ?? []) {
        const condition = this.condition(tuple.condition);
        length += tuple.fields.length + condition.length;
        if (length > MAX_KEY_LENGTH) {
          return undefined;
        }
        keys.push(tuple.fields + condition.token);
      }
      if (length > MAX_KEY_LENGTH) {
        return undefined;
      }

      // Sorted, so order doesn't matter but repeats would.
      return fields + context.token + (tuples === undefined ? ABSENT : `[${keys.sort().join("")}]`);
    } catch {
      // A value that isn't JSON, a cycle, nesting too deep for the stack, or a getter or proxy that threw.
      return undefined;
    }
  }

  // The key of the owner's context. Throws if it can't be compared.
  private context(owner: { readonly context?: unknown }): Part {
    const context = owner.context;
    if (context === undefined || context === null) {
      return ABSENT_PART;
    }
    if (typeof context !== "object" || Array.isArray(context)) {
      throw new NotComparable();
    }

    let part = this.contexts.get(context);
    if (part === undefined) {
      // Stays null if the walk throws, so a context that can't be compared is walked once.
      this.contexts.set(context, null);
      part = this.intern(appendValue("", context));
      this.contexts.set(context, part);
    }
    if (part === null) {
      throw new NotComparable();
    }
    return part;
  }

  // The key of a tuple's condition. Throws if it can't be compared.
  private condition(condition: unknown): Part {
    if (condition === undefined || condition === null) {
      return ABSENT_PART;
    }

    const { name } = condition as Partial<Condition>;
    if (typeof name !== "string") {
      throw new NotComparable();
    }
    const context = this.context(condition as Partial<Condition>);
    const nameKey = appendString("", name);
    return { token: nameKey + context.token, length: nameKey.length + context.length };
  }

  // Gives each distinct context key a short ID.
  private intern(key: string): Part {
    if (key.length > MAX_KEY_LENGTH) {
      throw new NotComparable();
    }

    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.ids.size;
      this.ids.set(key, id);
    }
    return { token: `{${id}}`, length: key.length };
  }
}

/** Returns a key of the strings, in order. */
export function stringsKey(...texts: string[]): string {
  return texts.reduce(appendString, "");
}

/**
 * Appends a key of the value: equal only for values the server sees as equal, with object keys
 * sorted. Throws for common values that aren't JSON, such as a class instance, Date, undefined or
 * NaN, and once the key passes MAX_KEY_LENGTH.
 */
export function appendValue(key: string, value: unknown): string {
  // Checked before each value, so a value reused many times stops early.
  if (key.length > MAX_KEY_LENGTH) {
    throw new NotComparable();
  }

  switch (typeof value) {
    case "boolean":
      return key + (value ? "t" : "f");
    case "number":
      if (!Number.isFinite(value)) {
        throw new NotComparable();
      }
      // A condition can tell 0 and -0 apart, but String(-0) is "0".
      return appendString(`${key}d`, Object.is(value, -0) ? "-0" : String(value));
    case "string":
      return appendString(`${key}s`, value);
    case "object":
      if (value === null) {
        return `${key}n`;
      }
      return Array.isArray(value) ? appendList(key, value) : appendObject(key, value);
    default:
      // undefined, bigint, symbol or function.
      throw new NotComparable();
  }
}

function appendList(key: string, list: readonly unknown[]): string {
  if (Object.getPrototypeOf(list) !== Array.prototype) {
    throw new NotComparable();
  }

  // Not forEach, which skips holes. A hole reads as undefined, which can't be compared.
  key += "[";
  for (let index = 0; index < list.length; index++) {
    key = appendValue(key, list[index]);
  }
  return `${key}]`;
}

function appendObject(key: string, object: object): string {
  const prototype = Object.getPrototypeOf(object);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new NotComparable();
  }

  key += "{";
  for (const name of Object.keys(object).sort()) {
    key = appendValue(appendString(key, name), (object as Readonly<Record<string, unknown>>)[name]);
  }
  return `${key}}`;
}

// Appends text with its length first, so it can't run into what follows.
function appendString(key: string, text: string): string {
  return `${key}${text.length}:${text}`;
}
