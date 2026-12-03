// Helpers to read values without running the caller's code. A getter, a toJSON or a class can make
// what the SDK sends differ from what Resolve compared, so values with them are never merged.

/**
 * Returned by {@link readData} for a property that isn't a plain data property.
 */
export const NOT_DATA: unique symbol = Symbol("not data");

/**
 * Reads an own property without calling a getter. Returns undefined if the object doesn't have
 * it, and {@link NOT_DATA} if it's a getter or setter, or isn't enumerable (JSON.stringify skips
 * those).
 */
export function readData(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined) {
    return undefined;
  }

  return "value" in descriptor && descriptor.enumerable ? descriptor.value : NOT_DATA;
}

/**
 * Returns whether the value is an object whose prototype is Object.prototype or null, without a
 * toJSON. A Date, Map, class instance, boxed primitive (even with its prototype changed),
 * JSON.rawJSON value or array isn't.
 */
export function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && !hasToJSON(value) && !sendsItsSlot(value);
}

/**
 * Returns whether the value is an array whose prototype is Array.prototype, without a toJSON.
 */
export function isPlainList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && !hasToJSON(value);
}

// JSON.rawJSON and JSON.isRawJSON are newer than ES2020, and Node 20 doesn't have them.
const json = JSON as { isRawJSON?: (value: unknown) => boolean };

// JSON.stringify sends the primitive inside a boxed Boolean, Number or String, and the text of a
// JSON.rawJSON value, whatever their prototype. Object.prototype.toString shows the boxed ones
// unless a Symbol.toStringTag hides them. A boxed BigInt can only be found by a check that throws,
// too slow for every object, but JSON.stringify throws on it anyway.
function sendsItsSlot(value: object): boolean {
  return (
    Object.prototype.toString.call(value) !== "[object Object]" ||
    Symbol.toStringTag in value ||
    (typeof json.isRawJSON === "function" && json.isRawJSON(value))
  );
}

// JSON.stringify sends what toJSON returns. It reads toJSON through getters and prototypes, so
// anything but an own data property that isn't a function counts.
function hasToJSON(value: object): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(value, "toJSON");
  if (descriptor === undefined) {
    return "toJSON" in value;
  }

  return !("value" in descriptor) || typeof descriptor.value === "function";
}
