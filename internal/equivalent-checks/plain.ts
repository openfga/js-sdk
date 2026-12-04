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
  return (
    (prototype === Object.prototype || prototype === null) &&
    !hasToJSON(value) &&
    !sendsItsSlot(value) &&
    !mightBeRawJSON(value, prototype) &&
    !isBoxedBigInt(value)
  );
}

/**
 * Returns whether the value is an array whose prototype is Array.prototype, without a toJSON.
 */
export function isPlainList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && !hasToJSON(value);
}

// JSON.stringify sends the primitive inside a boxed Boolean, Number or String, whatever its
// prototype. Object.prototype.toString shows the boxed ones unless a Symbol.toStringTag hides them.
// It reads that tag, which could run a getter, so an object with one is rejected first.
function sendsItsSlot(value: object): boolean {
  return Symbol.toStringTag in value || Object.prototype.toString.call(value) !== "[object Object]";
}

// JSON.stringify sends a JSON.rawJSON value as its text. JSON.isRawJSON is newer than ES2015, so
// reject the shape every such value has: no prototype and an own rawJSON property. That also
// rejects a few ordinary objects without a prototype, which is safe.
function mightBeRawJSON(value: object, prototype: object | null): boolean {
  return prototype === null && Object.getOwnPropertyDescriptor(value, "rawJSON") !== undefined;
}

// JSON.stringify can't send a BigInt, even boxed, and a boxed BigInt with its prototype changed
// looks like any other object: Object.prototype.toString doesn't show it, and BigInt is newer than
// ES2015. Serializing the object with an empty list of keys to send throws only for a boxed BigInt,
// and reads no member, so it runs no getter. It must come after the other checks: for a boxed
// Number, String or Boolean it would call valueOf or toString.
function isBoxedBigInt(value: object): boolean {
  try {
    JSON.stringify(value, []);
    return false;
  } catch {
    return true;
  }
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
