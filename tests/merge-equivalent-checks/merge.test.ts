import type { AxiosError } from "axios";
import { afterEach, describe, it, mock } from "node:test";

import { Aliases, Group } from "../../internal/equivalent-checks";
import {
  checkSentAsCompared,
  contextualTuplesSentAsCompared,
  expand,
  groupChecks,
  mergeEquivalentChecksEnabled,
  requireAuthorizationModelId,
  toBatchCheckItem,
  toCheck,
  toSentItems,
  unmerged,
  validateCorrelationIdFormat,
} from "../../merge-equivalent-checks/merge";
import { MergeMetrics } from "../../merge-equivalent-checks/metrics";
import { TokenRequestError } from "../../merge-equivalent-checks/model-reader";
import {
  ClientBatchCheckItem,
  ContextualTupleKeys,
  FgaApiAuthenticationError,
  FgaApiRateLimitExceededError,
  FgaError,
  FgaValidationError,
  TelemetryAttribute,
  TelemetryConfiguration,
  TupleKey,
} from "../../index";
import { expect } from "../helpers/expect";

const STORE_ID = "01H0H015178Y2V4CX10C2KGHF4";
const MODEL_ID = "01HWBBMZTT7F1M97DVXQK4Z7J3";

// define viewer: [user], can_view: viewer, can_share: can_view, editor: [user]
const MODEL = {
  type_definitions: [
    { type: "user" },
    {
      type: "document",
      relations: {
        viewer: { this: {} },
        can_view: { computedUserset: { relation: "viewer" } },
        can_share: { computedUserset: { relation: "can_view" } },
        editor: { this: {} },
      },
    },
  ],
};

function checks(): ClientBatchCheckItem[] {
  return [
    { user: "user:anne", relation: "viewer", object: "document:1", correlationId: "a" },
    { user: "user:anne", relation: "can_view", object: "document:1", correlationId: "b", context: { ip: "10.0.0.1" } },
    { user: "user:anne", relation: "can_share", object: "document:1", correlationId: "c" },
    { user: "user:anne", relation: "editor", object: "document:1", correlationId: "d" },
  ];
}

// An API error as the SDK builds it from an HTTP response.
function apiError<T>(ErrorType: new (err: AxiosError) => T, status: number, data: object = {}): T {
  return new ErrorType({
    isAxiosError: true,
    message: `Request failed with status code ${status}`,
    response: { status, data, headers: {} },
    config: {},
  } as unknown as AxiosError);
}

// The checks' IDs, as batchCheck reads them before it waits for anything.
function ids(items: ClientBatchCheckItem[]): string[] {
  return items.map((item) => item.correlationId!);
}

function recordedMetrics() {
  const telemetry = new TelemetryConfiguration();
  const counter = mock.method(telemetry.recorder, "counter", () => undefined as never);
  const recorded = () => counter.mock.calls.map((call) => ({
    name: (call.arguments[0] as { name: string }).name,
    value: call.arguments[1],
    attributes: call.arguments[2] as Record<string, unknown>,
  }));
  return { metrics: new MergeMetrics(telemetry, STORE_ID, MODEL_ID), recorded };
}

function aliasesResolvingTo(resolve: () => Group[]): Aliases {
  const aliases = new Aliases({ type_definitions: [] });
  mock.method(aliases, "resolve", resolve);
  return aliases;
}

afterEach(() => {
  mock.restoreAll();
});

describe("mergeEquivalentChecksEnabled", () => {
  for (const [value, enabled] of [[undefined, false], [null, false], [false, false], [true, true]] as const) {
    it(`is ${enabled} for ${value}`, () => {
      expect(mergeEquivalentChecksEnabled(value)).toBe(enabled);
    });
  }

  for (const value of ["true", "false", 1, 0, {}, []]) {
    it(`rejects ${JSON.stringify(value)}`, () => {
      expect(() => mergeEquivalentChecksEnabled(value)).toThrow(FgaValidationError);
    });
  }
});

describe("requireAuthorizationModelId", () => {
  it("returns the model ID", () => {
    expect(requireAuthorizationModelId(MODEL_ID)).toBe(MODEL_ID);
  });

  it("rejects a missing model ID", () => {
    expect(() => requireAuthorizationModelId(undefined)).toThrow(
      new FgaValidationError("authorizationModelId", "authorizationModelId is required when mergeEquivalentChecks is on"),
    );
    expect(() => requireAuthorizationModelId("")).toThrow(FgaValidationError);
  });
});

describe("validateCorrelationIdFormat", () => {
  it("accepts valid IDs and missing ones, and changes nothing", () => {
    const items: ClientBatchCheckItem[] = [
      { user: "user:anne", relation: "viewer", object: "document:1", correlationId: "x".repeat(36) },
      { user: "user:anne", relation: "viewer", object: "document:2", correlationId: "a_B-9" },
      { user: "user:anne", relation: "viewer", object: "document:3" },
      { user: "user:anne", relation: "viewer", object: "document:4", correlationId: "" },
    ];

    validateCorrelationIdFormat(items);

    expect(items.map((item) => item.correlationId)).toEqual(["x".repeat(36), "a_B-9", undefined, ""]);
  });

  for (const correlationId of ["has space", "x".repeat(37), "é", "a\n", "١", "a.b", 5]) {
    it(`rejects ${JSON.stringify(correlationId)} and changes nothing`, () => {
      const items = checks();
      items[0].correlationId = correlationId as string;
      items[1].correlationId = undefined;

      expect(() => validateCorrelationIdFormat(items)).toThrow(FgaValidationError);
      expect(items[1].correlationId).toBeUndefined();
    });
  }
});

describe("toCheck", () => {
  it("passes context and contextual tuples as they are", () => {
    const tupleKeys = [{ user: "user:anne", relation: "member", object: "team:eng" }];
    const item: ClientBatchCheckItem = {
      user: "user:anne",
      relation: "viewer",
      object: "document:1",
      correlationId: "a",
      context: { ip: "10.0.0.1" },
      contextualTuples: { tuple_keys: tupleKeys },
    };

    const check = toCheck(item, item.correlationId!);

    expect(check).toEqual({
      correlationId: "a",
      user: "user:anne",
      relation: "viewer",
      object: "document:1",
      context: { ip: "10.0.0.1" },
      contextualTuples: tupleKeys,
    });
    expect(check.context).toBe(item.context);
    expect(check.contextualTuples).toBe(tupleKeys);
  });

  it("keeps no contextual tuples apart from an empty list", () => {
    const item = checks()[0];

    expect(toCheck(item, item.correlationId!).contextualTuples).toBeUndefined();
    expect(toCheck({ ...item, contextualTuples: { tuple_keys: [] } }, item.correlationId!).contextualTuples).toEqual([]);
  });
});

describe("toSentItems", () => {
  it("sends a group with its relation and ID, and the first check's context and contextual tuples", () => {
    const items = checks();
    items[1].contextualTuples = { tuple_keys: [{ user: "user:anne", relation: "member", object: "team:eng" }] };

    const [sent] = toSentItems([{ correlationId: "merged-1", relation: "viewer", members: [1, 2], asIs: false }], items);

    expect(sent).toEqual({
      tuple_key: { user: "user:anne", relation: "viewer", object: "document:1" },
      context: { ip: "10.0.0.1" },
      contextual_tuples: items[1].contextualTuples,
      correlation_id: "merged-1",
    });
    expect(sent.context).toBe(items[1].context);
    expect(sent.contextual_tuples).toBe(items[1].contextualTuples);
  });

  it("sends a check marked as is exactly as written", () => {
    const items = checks();

    const sent = toSentItems([{ correlationId: "c", relation: "can_share", members: [2], asIs: true }], items);

    expect(sent).toEqual([toBatchCheckItem(items[2])]);
    expect(sent[0].tuple_key.relation).toBe("can_share");
  });
});

describe("expand", () => {
  it("copies each group's result to its checks, in the order of the checks", () => {
    const items = checks();
    const groups: Group[] = [
      { correlationId: "merged-1", relation: "viewer", members: [0, 2], asIs: false },
      { correlationId: "b", relation: "viewer", members: [1], asIs: false },
      { correlationId: "d", relation: "editor", members: [3], asIs: false },
    ];

    const result = expand(items, ids(items), groups, [
      { d: { allowed: false } },
      { "merged-1": { allowed: true }, b: { allowed: false, error: { message: "boom" } } },
    ]);

    expect(result).toEqual([
      { allowed: true, request: items[0], correlationId: "a", error: undefined },
      { allowed: false, request: items[1], correlationId: "b", error: { message: "boom" } },
      { allowed: true, request: items[2], correlationId: "c", error: undefined },
      { allowed: false, request: items[3], correlationId: "d", error: undefined },
    ]);
    expect(result[0].request).toBe(items[0]);
  });

  it("gives every check of a group without a result an error, and ignores unknown results", () => {
    const items = checks();
    items[0].correlationId = "constructor";
    const groups: Group[] = [
      { correlationId: "merged-1", relation: "viewer", members: [1, 2], asIs: false },
      ...unmerged(items, ids(items)).filter((group) => [0, 3].includes(group.members[0])),
    ];

    const result = expand(items, ids(items), groups, [{ d: { allowed: true }, unknown: { allowed: true } }, undefined]);

    expect(result.map((r) => [r.correlationId, r.allowed, r.error?.message])).toEqual([
      ["constructor", false, "No result returned for correlation_id (constructor)"],
      ["b", false, "No result returned for correlation_id (merged-1)"],
      ["c", false, "No result returned for correlation_id (merged-1)"],
      ["d", true, undefined],
    ]);
  });
});

class TupleKeys {
  constructor(public tuple_keys: TupleKey[]) {}
}

// Contextual tuples whose request JSON could differ from the `tuple_keys` Resolve compares.
function unclearContextualTuples(tupleKeys: TupleKey[] = []): [string, ContextualTupleKeys, () => number][] {
  let getterCalls = 0;
  const withGetter = {} as ContextualTupleKeys;
  Object.defineProperty(withGetter, "tuple_keys", {
    enumerable: true,
    get: () => {
      getterCalls++;
      return tupleKeys;
    },
  });
  const hidden = {} as ContextualTupleKeys;
  Object.defineProperty(hidden, "tuple_keys", { enumerable: false, value: tupleKeys });
  const none = () => 0;
  return [
    ["a class instance", new TupleKeys(tupleKeys), none],
    ["an object with toJSON", { tuple_keys: tupleKeys, toJSON: () => ({ tuple_keys: [] }) } as ContextualTupleKeys, none],
    ["a getter for tuple_keys", withGetter, () => getterCalls],
    ["a tuple_keys that isn't serialized", hidden, none],
    ["another key", { tuple_keys: tupleKeys, extra: true } as ContextualTupleKeys, none],
    ["a string", "tuples" as unknown as ContextualTupleKeys, none],
  ];
}

// [v, v], where each v is [v, v] and so on `times` levels down to true: lists that share their items, so a small
// value holds 2^times trues. The lists count the reads of their items in reads.count, and throw after 10 million, so
// a walk that doesn't stop fails the test instead of hanging it.
function sharedLists(times: number, reads: { count: number }): unknown {
  let value: unknown = true;
  for (let level = 0; level < times; level++) {
    value = new Proxy([value, value], {
      getOwnPropertyDescriptor(target, key) {
        reads.count++;
        if (reads.count > 10_000_000) {
          throw new Error("read 10 million values");
        }
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
  }
  return value;
}

class CheckItem {
  constructor(public user: string, public relation: string, public object: string, public correlationId: string) {}
}

// Checks that would merge with a, but whose fields could read differently when the request is built.
function unclearChecks(): [string, ClientBatchCheckItem][] {
  const plain = { user: "user:anne", relation: "can_view", object: "document:1", correlationId: "b" };
  const withGetter = (field: keyof typeof plain | "context" | "contextualTuples") => {
    const check: Record<string, unknown> = { ...plain };
    const value = check[field];
    delete check[field];
    Object.defineProperty(check, field, { enumerable: true, get: () => value });
    return check as unknown as ClientBatchCheckItem;
  };
  return [
    ["a class instance", new CheckItem(plain.user, plain.relation, plain.object, plain.correlationId)],
    ...(["user", "relation", "object", "correlationId", "context", "contextualTuples"] as const).map(
      (field): [string, ClientBatchCheckItem] => [`a getter for ${field}`, withGetter(field)],
    ),
  ];
}

describe("checkSentAsCompared", () => {
  it("is true for a plain check", () => {
    expect(checkSentAsCompared(checks()[1])).toBe(true);
    expect(checkSentAsCompared(Object.assign(Object.create(null), checks()[0]))).toBe(true);
  });

  for (const [name, check] of unclearChecks()) {
    it(`is false for ${name}`, () => {
      expect(checkSentAsCompared(check)).toBe(false);
    });
  }

  it("is false for contextual tuples that aren't sent as compared", () => {
    expect(checkSentAsCompared({ ...checks()[0], contextualTuples: new TupleKeys([]) })).toBe(false);
  });
});

describe("contextualTuplesSentAsCompared", () => {
  for (const [name, contextualTuples] of [
    ["no contextual tuples", undefined],
    ["null", null],
    ["a plain object", { tuple_keys: [] }],
    ["an object without a prototype", Object.assign(Object.create(null), { tuple_keys: [] })],
    ["an empty object", {}],
  ] as const) {
    it(`is true for ${name}`, () => {
      expect(contextualTuplesSentAsCompared(contextualTuples)).toBe(true);
    });
  }

  for (const [name, contextualTuples] of unclearContextualTuples()) {
    it(`is false for ${name}`, () => {
      expect(contextualTuplesSentAsCompared(contextualTuples)).toBe(false);
    });
  }
});

describe("groupChecks", () => {
  it("groups the checks with the cached aliases", () => {
    const { metrics, recorded } = recordedMetrics();
    const groups: Group[] = [
      { correlationId: "merged-1", relation: "viewer", members: [0, 1, 2], asIs: false },
      { correlationId: "d", relation: "editor", members: [3], asIs: false },
    ];

    const result = groupChecks({ value: aliasesResolvingTo(() => groups), hit: true }, checks(), ids(checks()), metrics);

    expect(result).toBe(groups);
    const attributes = {
      [TelemetryAttribute.FgaClientRequestStoreId]: STORE_ID,
      [TelemetryAttribute.FgaClientRequestModelId]: MODEL_ID,
    };
    expect(recorded()).toEqual([
      {
        name: "fga-client.model_cache.lookup",
        value: 1,
        attributes: { ...attributes, [TelemetryAttribute.FgaClientModelCacheResult]: "hit" },
      },
      { name: "fga-client.batch_check.checks_requested", value: 4, attributes },
    ]);
  });

  it("sends the checks unmerged when the model couldn't be read", () => {
    const { metrics, recorded } = recordedMetrics();
    const items = checks();

    const result = groupChecks({ error: apiError(FgaApiRateLimitExceededError, 429), hit: false }, items, ids(items), metrics);

    expect(result).toEqual(unmerged(items, ids(items)));
    expect(recorded().map((metric) => [metric.name, metric.value, metric.attributes[TelemetryAttribute.HttpResponseStatusCode]])).toEqual([
      ["fga-client.model_cache.lookup", 1, undefined],
      ["fga-client.batch_check.merge_fallback", 1, 429],
      ["fga-client.batch_check.checks_requested", 4, undefined],
    ]);
  });

  it("fails with the error that fails the call, and records only the lookup", () => {
    const tokenError = new FgaError("token request failed");
    const forbidden = apiError(FgaApiAuthenticationError, 403);
    for (const [lookupError, thrown] of [[new TokenRequestError(tokenError), tokenError], [forbidden, forbidden]]) {
      const { metrics, recorded } = recordedMetrics();

      let error: unknown;
      try {
        groupChecks({ error: lookupError, hit: false }, checks(), ids(checks()), metrics);
      } catch (err) {
        error = err;
      }

      expect(error).toBe(thrown);
      expect(recorded().map((metric) => metric.name)).toEqual(["fga-client.model_cache.lookup"]);
    }
  });

  it("sends the checks unmerged and warns when grouping fails", () => {
    const warn = mock.method(console, "warn", () => undefined);
    const { metrics, recorded } = recordedMetrics();
    const items = checks();
    const aliases = aliasesResolvingTo(() => {
      throw new Error("boom");
    });

    const result = groupChecks({ value: aliases, hit: false }, items, ids(items), metrics);

    expect(result).toEqual(unmerged(items, ids(items)));
    expect(warn.mock.callCount()).toBe(1);
    expect(warn.mock.calls[0].arguments[0]).toBe("mergeEquivalentChecks: couldn't group the checks. Sending checks unmerged.");
    const fallback = recorded().find((metric) => metric.name === "fga-client.batch_check.merge_fallback");
    expect(fallback?.attributes).toEqual({
      [TelemetryAttribute.FgaClientRequestStoreId]: STORE_ID,
      [TelemetryAttribute.FgaClientRequestModelId]: MODEL_ID,
    });
  });

  it("records nothing for a metric that isn't configured", () => {
    const telemetry = new TelemetryConfiguration({});
    const counter = mock.method(telemetry.recorder, "counter", () => undefined as never);

    groupChecks({ error: apiError(FgaApiRateLimitExceededError, 429), hit: false }, checks(), ids(checks()), new MergeMetrics(telemetry, STORE_ID, MODEL_ID));

    expect(counter.mock.callCount()).toBe(0);
  });

  describe("with contextual tuples the request could send differently", () => {
    const tupleKeys = [{ user: "user:anne", relation: "editor", object: "document:2" }];

    function withTuples(items: ClientBatchCheckItem[]): ClientBatchCheckItem[] {
      return items.map((item) => ({ ...item, context: undefined, contextualTuples: { tuple_keys: tupleKeys } }));
    }

    for (const [name, contextualTuples, getterCalls] of unclearContextualTuples(tupleKeys)) {
      it(`sends a check with ${name} as is, and still merges the others`, () => {
        const { metrics } = recordedMetrics();
        const items = withTuples(checks());
        items[2].contextualTuples = contextualTuples;

        const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, ids(items), metrics);

        expect(getterCalls()).toBe(0);
        expect(groups).toEqual([
          { correlationId: "merged-1", relation: "viewer", members: [0, 1], asIs: false },
          { correlationId: "c", relation: "can_share", members: [2], asIs: true },
          { correlationId: "d", relation: "editor", members: [3], asIs: false },
        ]);
        const sent = toSentItems(groups, items)[1];
        expect([sent.correlation_id, sent.tuple_key.relation]).toEqual(["c", "can_share"]);
        expect(sent.contextual_tuples).toBe(contextualTuples);
      });
    }

    it("takes a check sent as is out of a merged group, and the check left alone keeps its ID", () => {
      const { metrics } = recordedMetrics();
      const items = withTuples(checks().slice(0, 3));
      items[1].contextualTuples = { ...items[1].contextualTuples!, toJSON: () => ({}) } as ContextualTupleKeys;
      const aliases = aliasesResolvingTo(() => [
        { correlationId: "merged-1", relation: "viewer", members: [0, 1], asIs: false },
        { correlationId: "merged-2", relation: "viewer", members: [2], asIs: false },
      ]);

      const groups = groupChecks({ value: aliases, hit: true }, items, ids(items), metrics);

      expect(groups).toEqual([
        { correlationId: "a", relation: "viewer", members: [0], asIs: false },
        { correlationId: "b", relation: "can_view", members: [1], asIs: true },
        { correlationId: "merged-2", relation: "viewer", members: [2], asIs: false },
      ]);
    });

    it("takes a check sent as is out of a merged group, and the rest of the group stays merged", () => {
      const { metrics } = recordedMetrics();
      const items = withTuples(checks().slice(0, 3));
      items[1].contextualTuples = { ...items[1].contextualTuples!, toJSON: () => ({}) } as ContextualTupleKeys;
      const aliases = aliasesResolvingTo(() => [
        { correlationId: "merged-1", relation: "viewer", members: [0, 1, 2], asIs: false },
      ]);

      const groups = groupChecks({ value: aliases, hit: true }, items, ids(items), metrics);

      expect(groups).toEqual([
        { correlationId: "merged-1", relation: "viewer", members: [0, 2], asIs: false },
        { correlationId: "b", relation: "can_view", members: [1], asIs: true },
      ]);
      // The merged check is built from a, not from the check sent as is.
      expect(toSentItems(groups, items)[0].contextual_tuples).toBe(items[0].contextualTuples);
    });

    it("never gives a merged group the ID of a check sent as is", () => {
      const { metrics } = recordedMetrics();
      const items = withTuples(checks());
      items[3] = { ...items[3], correlationId: "merged-1", contextualTuples: new TupleKeys(tupleKeys) };

      const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, ids(items), metrics);

      expect(groups.map((group) => [group.correlationId, group.members])).toEqual([["merged-2", [0, 1, 2]], ["merged-1", [3]]]);
    });
  });

  describe("with a context too big to compare", () => {
    it("doesn't merge two identical contexts that hold 2^50 values through shared lists, and stops early", () => {
      const { metrics } = recordedMetrics();
      const reads = { count: 0 };
      const [a, b, c] = checks().map((item) => ({ ...item, context: undefined }));
      const items: ClientBatchCheckItem[] = [
        { ...a, context: { x: sharedLists(50, reads) } },
        { ...b, context: { x: sharedLists(50, reads) } },
        c,
        { ...a, correlationId: "d" },
      ];

      const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, ids(items), metrics);

      expect(groups.map((group) => [group.correlationId, group.relation, group.members])).toEqual([
        ["a", "viewer", [0]],
        ["b", "viewer", [1]],
        ["merged-1", "viewer", [2, 3]],
      ]);
      expect(reads.count).toBeLessThan(1_000_000);
    });
  });

  describe("with a context that looks like an empty object but isn't one", () => {
    // Checks a, b and c are all the viewer relation. b gets `context`, before or after a, and a and c get an empty
    // context, which still merges.
    function withContext(context: object, first: boolean): ClientBatchCheckItem[] {
      const [a, b, c] = checks();
      const odd = { ...b, context };
      const empty = [{ ...a, context: {} }, { ...c, context: {} }];
      return first ? [odd, ...empty] : [empty[0], odd, empty[1]];
    }

    function grouped(items: ClientBatchCheckItem[]): [string, number[], boolean][] {
      const { metrics } = recordedMetrics();
      const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, ids(items), metrics);
      return groups.map((group) => [group.correlationId, group.members, group.asIs]);
    }

    const unmergedOdd = (first: boolean): [string, number[], boolean][] =>
      first ? [["b", [0], false], ["merged-1", [1, 2], false]] : [["merged-1", [0, 2], false], ["b", [1], false]];

    for (const [name, prototype] of [["a null prototype", null], ["Object.prototype", Object.prototype]] as const) {
      for (const first of [false, true]) {
        it(`doesn't merge a boxed BigInt with ${name} with {}, ${first ? "before" : "after"} it`, () => {
          // It has no members and Object.prototype.toString shows "[object Object]", but the request can't send it.
          const box: object = Object.setPrototypeOf(Object(1n), prototype);
          expect(() => JSON.stringify({ context: box })).toThrow(TypeError);

          expect(grouped(withContext(box, first))).toEqual(unmergedOdd(first));
        });
      }
    }

    for (const first of [false, true]) {
      it(`doesn't merge a context with a Symbol.toStringTag getter with {}, ${first ? "before" : "after"} it, and never calls the getter`, () => {
        let calls = 0;
        const tagged = Object.defineProperty({}, Symbol.toStringTag, {
          get: () => {
            calls++;
            return "Object";
          },
        });

        expect(grouped(withContext(tagged, first))).toEqual(unmergedOdd(first));
        expect(calls).toBe(0);
      });
    }
  });

  describe("with contextual tuples Resolve can't read or compare", () => {
    const tuple = { user: "user:anne", relation: "editor", object: "document:2" };

    it("sends a check as is when reading its contextual tuples throws, and still merges the others", () => {
      const { metrics } = recordedMetrics();
      const items: ClientBatchCheckItem[] = checks().map((item) => ({
        ...item,
        context: undefined,
        contextualTuples: { tuple_keys: [tuple] },
      }));
      const throwing = new Proxy([tuple], {
        getPrototypeOf() {
          throw new Error("boom");
        },
      });
      items[2] = { ...items[2], contextualTuples: { tuple_keys: throwing } };

      const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, ids(items), metrics);

      expect(groups.map((group) => [group.correlationId, group.members, group.asIs])).toEqual([
        ["merged-1", [0, 1], false],
        ["c", [2], true],
        ["d", [3], false],
      ]);
    });

    it("doesn't merge checks whose contextual tuple has a condition name that isn't a string", () => {
      const { metrics } = recordedMetrics();
      const contextualTuples = { tuple_keys: [{ ...tuple, condition: { name: 5 as unknown as string } }] };
      const items: ClientBatchCheckItem[] = checks().slice(0, 2).map((item) => ({ ...item, context: undefined, contextualTuples }));

      const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, ids(items), metrics);

      expect(groups.map((group) => [group.correlationId, group.relation, group.members, group.asIs])).toEqual([
        ["a", "viewer", [0], false],
        ["b", "viewer", [1], false],
      ]);
    });
  });

  describe("with a check the request could read differently", () => {
    for (const [name, check] of unclearChecks()) {
      it(`sends a check with ${name} as is, and still merges the others`, () => {
        const { metrics } = recordedMetrics();
        const items: ClientBatchCheckItem[] = checks().map((item) => ({ ...item, context: undefined }));
        items[1] = check;

        const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, ids(items), metrics);

        expect(groups.map((group) => [group.correlationId, group.members, group.asIs])).toEqual([
          ["merged-1", [0, 2], false],
          ["b", [1], true],
          ["d", [3], false],
        ]);
      });
    }
  });
});
