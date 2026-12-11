import { isPlainList, isPlainObject, NOT_DATA, readData } from "./plain";
import type { Check } from "./types";

// Values nested deeper than this can't be compared, so comparing them can't run out of stack.
const MAX_DEPTH = 100;

// A context holding more values than this can't be compared. Objects and lists can be shared, so a
// small context can hold 2^50 values ([v, v] fifty times over), and walking it would never end.
// Each JSON value counts once, of any type: the context itself, and every object member's value and
// list item at any depth. Keys don't count, and a shared value counts each time it appears, so the
// count is the size of the context's JSON. Same as maxValues in pkg/go/utils/equivalentchecks.
const MAX_VALUES = 100000;

// How many values of one context the walk has seen.
interface Visits {
  count: number;
}

// No context, contextual tuples or condition. Every other key starts with "{" or "[".
const MISSING = "-";

/**
 * Thrown for a value that can't be compared exactly.
 */
class CantCompare extends Error {}

/**
 * Returns a key that's equal for two checks only if the server gets the same context and
 * contextual tuples for both, or undefined if they can't be compared.
 */
export function comparisonKey(check: Check): string | undefined {
  try {
    return JSON.stringify([contextKey(data(check, "context")), contextualTuplesKey(data(check, "contextualTuples"))]);
  } catch {
    // A value that can't be compared, or a proxy that threw while it was read.
    return undefined;
  }
}

function contextKey(context: unknown): string {
  if (context === undefined || context === null) {
    return MISSING;
  }

  // The context itself is the first value.
  return canonicalObject(context, 0, { count: 1 });
}

function contextualTuplesKey(tuples: unknown): string {
  if (tuples === undefined || tuples === null) {
    return MISSING;
  }

  if (!isPlainList(tuples)) {
    throw new CantCompare();
  }

  const items: string[] = [];
  for (let index = 0; index < tuples.length; index++) {
    const tuple = data(tuples, String(index));
    if (!isPlainObject(tuple)) {
      throw new CantCompare();
    }

    const condition = conditionKey(data(tuple, "condition"));
    items.push(JSON.stringify([data(tuple, "user"), data(tuple, "relation"), data(tuple, "object"), condition]));
  }

  // Order doesn't matter, repeats do.
  return JSON.stringify(items.sort());
}

function conditionKey(condition: unknown): string {
  if (condition === undefined || condition === null) {
    return MISSING;
  }

  if (!isPlainObject(condition)) {
    throw new CantCompare();
  }

  const name = data(condition, "name");
  if (typeof name !== "string") {
    throw new CantCompare();
  }

  return JSON.stringify([name, contextKey(data(condition, "context"))]);
}

/**
 * The value as JSON with object keys sorted and -0 kept, so it's equal only for values the server
 * sees as equal. Numbers compare as doubles: 1 and 1.0 are the same number in JavaScript.
 */
function canonical(value: unknown, depth: number, visits: Visits): string {
  visits.count++;
  if (depth > MAX_DEPTH || visits.count > MAX_VALUES) {
    throw new CantCompare();
  }

  if (value === null) {
    return "null";
  }

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      return canonicalNumber(value);
    case "string":
      return JSON.stringify(value);
    case "object":
      return Array.isArray(value) ? canonicalList(value, depth, visits) : canonicalObject(value, depth, visits);
    default:
      // undefined, bigint, symbol or function
      throw new CantCompare();
  }
}

function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new CantCompare();
  }

  // A condition can tell 0 and -0 apart, but String(-0) is "0".
  return Object.is(value, -0) ? "-0" : String(value);
}

function canonicalList(value: unknown, depth: number, visits: Visits): string {
  if (!isPlainList(value)) {
    throw new CantCompare();
  }

  checkRoom(visits, value.length);

  // Not map, which skips holes. A hole reads as undefined here, so like undefined it can't be
  // compared (JSON.stringify sends both as null).
  const items: string[] = [];
  for (let index = 0; index < value.length; index++) {
    items.push(canonical(data(value, String(index)), depth + 1, visits));
  }

  return `[${items.join(",")}]`;
}

function canonicalObject(value: unknown, depth: number, visits: Visits): string {
  if (!isPlainObject(value)) {
    throw new CantCompare();
  }

  const keys = Object.keys(value);
  checkRoom(visits, keys.length);
  const entries = keys.sort().map((key) => `${JSON.stringify(key)}:${canonical(data(value, key), depth + 1, visits)}`);

  return `{${entries.join(",")}}`;
}

// Each member of an object or list is at least one more value, so one with more members than the
// values left can't be compared either way. Checking first skips sorting a million keys, or reading
// members, only to give up at the limit; the count is the same as without it.
function checkRoom(visits: Visits, members: number): void {
  if (members > MAX_VALUES - visits.count) {
    throw new CantCompare();
  }
}

// Reads a property without calling a getter. A getter could return one value here and another
// when the SDK sends the value.
function data(target: object, key: string): unknown {
  const value = readData(target, key);
  if (value === NOT_DATA) {
    throw new CantCompare();
  }
  return value;
}
