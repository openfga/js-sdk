import type { AxiosError } from "axios";
import { afterEach, describe, it, mock } from "node:test";

import { Aliases, Group } from "../../internal/equivalent-checks";
import {
  expand,
  groupChecks,
  mergeEquivalentChecksEnabled,
  requireAuthorizationModelId,
  snapshotChecks,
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
  FgaApiNotFoundError,
  FgaApiRateLimitExceededError,
  FgaApiValidationError,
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
  const aliases = new Aliases({ type_definitions: [{ type: "user" }] });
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

describe("snapshotChecks", () => {
  class TupleKeys {
    constructor(public tuple_keys: TupleKey[]) {}
  }

  it("copies the fields of each check as JSON sends them, and reads each once", () => {
    const tuple = { user: "user:anne", relation: "member", object: "team:eng" };
    let relationReads = 0;
    let tagReads = 0;
    const context = Object.defineProperties({ zero: -0, skipped: () => 1 }, {
      hidden: { value: true, enumerable: false },
      [Symbol.toStringTag]: { get: () => String(++tagReads) },
    });
    const check = Object.defineProperty({
      user: "user:anne",
      object: "document:1",
      correlationId: "a",
      context,
      contextualTuples: new TupleKeys([tuple]),
      extra: true,
    }, "relation", {
      enumerable: true,
      get: () => {
        relationReads++;
        return "viewer";
      },
    }) as unknown as ClientBatchCheckItem;
    const withToJSON = { ...checks()[1], context: { toJSON: () => ({ ip: "10.0.0.2" }) } };

    const snapshot = snapshotChecks([check, withToJSON]);

    expect(snapshot).toEqual([
      {
        user: "user:anne",
        relation: "viewer",
        object: "document:1",
        context: { zero: 0 },
        contextualTuples: { tuple_keys: [tuple] },
        correlationId: "a",
      },
      { user: "user:anne", relation: "can_view", object: "document:1", context: { ip: "10.0.0.2" }, correlationId: "b" },
    ]);
    expect(Object.getPrototypeOf(snapshot[0].contextualTuples)).toBe(Object.prototype);
    expect(snapshot[0].contextualTuples!.tuple_keys[0]).not.toBe(tuple);
    expect([relationReads, tagReads]).toEqual([1, 0]);
  });

  it("throws what JSON.stringify throws", () => {
    const thrownBy = (run: () => unknown): Error => {
      try {
        run();
      } catch (error) {
        return error as Error;
      }
      throw new Error("didn't throw");
    };
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;

    for (const context of [cycle, { n: 1n }, Object.setPrototypeOf(Object(1n), null)]) {
      const error = thrownBy(() => snapshotChecks([{ ...checks()[0], context }]));

      expect(error).toBeInstanceOf(TypeError);
      expect(error.message).toBe(thrownBy(() => JSON.stringify({ context })).message);
    }
  });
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

    const check = toCheck(item);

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

    expect(toCheck(item).contextualTuples).toBeUndefined();
    expect(toCheck({ ...item, contextualTuples: null as unknown as ContextualTupleKeys }).contextualTuples).toBe(null);
    expect(toCheck({ ...item, contextualTuples: { tuple_keys: [] } }).contextualTuples).toEqual([]);
  });

  it("passes contextual tuples whose tuple_keys isn't a list whole", () => {
    for (const contextualTuples of [{}, { tuple_keys: null }, { tuple_keys: "x" }, "tuples"]) {
      const item = { ...checks()[0], contextualTuples: contextualTuples as unknown as ContextualTupleKeys };

      expect(toCheck(item).contextualTuples).toBe(contextualTuples);
    }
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

  it("sends a check marked as is as written", () => {
    const items = checks();

    const sent = toSentItems([{ correlationId: "c", relation: "can_share", members: [2], asIs: true }], items);

    expect(sent).toEqual([toBatchCheckItem(items[2])]);
  });
});

describe("expand", () => {
  it("copies each group's result to its checks, in order, with the caller's check and the ID sent", () => {
    const items = checks();
    const snapshot = snapshotChecks(items);
    items[3].correlationId = "changed";
    const groups: Group[] = [
      { correlationId: "merged-1", relation: "viewer", members: [0, 2], asIs: false },
      { correlationId: "b", relation: "viewer", members: [1], asIs: false },
      { correlationId: "d", relation: "editor", members: [3], asIs: false },
    ];

    const result = expand(items, snapshot, groups, [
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
      ...unmerged(items).filter((group) => [0, 3].includes(group.members[0])),
    ];

    const result = expand(items, items, groups, [{ d: { allowed: true }, unknown: { allowed: true } }, undefined]);

    expect(result.map((r) => [r.correlationId, r.allowed, r.error?.message])).toEqual([
      ["constructor", false, "No result returned for correlation_id (constructor)"],
      ["b", false, "No result returned for correlation_id (merged-1)"],
      ["c", false, "No result returned for correlation_id (merged-1)"],
      ["d", true, undefined],
    ]);
  });
});

describe("groupChecks", () => {
  it("groups the checks with the cached aliases", () => {
    const { metrics, recorded } = recordedMetrics();
    const groups: Group[] = [
      { correlationId: "merged-1", relation: "viewer", members: [0, 1, 2], asIs: false },
      { correlationId: "d", relation: "editor", members: [3], asIs: false },
    ];

    const result = groupChecks({ value: aliasesResolvingTo(() => groups), hit: true }, checks(), metrics);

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

    const result = groupChecks({ error: apiError(FgaApiRateLimitExceededError, 429), hit: false, started: true }, items, metrics);

    expect(result).toEqual(unmerged(items));
    expect(recorded().map((metric) => [metric.name, metric.value, metric.attributes[TelemetryAttribute.HttpResponseStatusCode]])).toEqual([
      ["fga-client.model_cache.lookup", 1, undefined],
      ["fga-client.batch_check.merge_fallback", 1, 429],
      ["fga-client.batch_check.checks_requested", 4, undefined],
    ]);
  });

  it("sends unmerged on a 401 or 403, from its own read or another call's, with the status", () => {
    for (const [error, started] of [
      [apiError(FgaApiAuthenticationError, 401), true],
      [apiError(FgaApiAuthenticationError, 403), true],
      [apiError(FgaApiAuthenticationError, 401), false],
      [apiError(FgaApiAuthenticationError, 403), false],
    ] as const) {
      const { metrics, recorded } = recordedMetrics();
      const items = checks();

      const result = groupChecks({ error, hit: false, started }, items, metrics);

      expect(result).toEqual(unmerged(items));
      expect(recorded().map((metric) => [metric.name, metric.attributes[TelemetryAttribute.HttpResponseStatusCode]])).toEqual([
        ["fga-client.model_cache.lookup", undefined],
        ["fga-client.batch_check.merge_fallback", error.statusCode],
        ["fga-client.batch_check.checks_requested", undefined],
      ]);
    }
  });

  it("sends unmerged when an error that fails the call came from another call's read", () => {
    const missingModel = apiError(FgaApiValidationError, 400, { code: "authorization_model_not_found" });
    const missingStore = apiError(FgaApiNotFoundError, 404, { code: "store_id_not_found" });
    for (const [error, status] of [
      [new TokenRequestError(new FgaError("token request failed")), undefined],
      [missingModel, 400],
      [missingStore, 404],
    ] as const) {
      const { metrics, recorded } = recordedMetrics();
      const items = checks();

      const result = groupChecks({ error, hit: false, started: false }, items, metrics);

      expect(result).toEqual(unmerged(items));
      expect(recorded().map((metric) => [metric.name, metric.attributes[TelemetryAttribute.HttpResponseStatusCode]])).toEqual([
        ["fga-client.model_cache.lookup", undefined],
        ["fga-client.batch_check.merge_fallback", status],
        ["fga-client.batch_check.checks_requested", undefined],
      ]);
    }
  });

  it("fails with the error that fails the call, and records only the lookup", () => {
    const tokenError = new FgaError("token request failed");
    const missingModel = apiError(FgaApiValidationError, 400, { code: "authorization_model_not_found" });
    for (const [lookupError, thrown] of [[new TokenRequestError(tokenError), tokenError], [missingModel, missingModel]]) {
      const { metrics, recorded } = recordedMetrics();

      let error: unknown;
      try {
        groupChecks({ error: lookupError, hit: false, started: true }, checks(), metrics);
      } catch (err) {
        error = err;
      }

      expect(error).toBe(thrown);
      expect(recorded().map((metric) => metric.name)).toEqual(["fga-client.model_cache.lookup"]);
    }
  });

  it("sends the checks unmerged when grouping fails, without a warning", () => {
    const warn = mock.method(console, "warn", () => undefined);
    const { metrics, recorded } = recordedMetrics();
    const items = checks();
    const aliases = aliasesResolvingTo(() => {
      throw new Error("boom");
    });

    const result = groupChecks({ value: aliases, hit: false }, items, metrics);

    expect(result).toEqual(unmerged(items));
    expect(warn.mock.callCount()).toBe(0);
    const fallback = recorded().find((metric) => metric.name === "fga-client.batch_check.merge_fallback");
    expect(fallback?.attributes).toEqual({
      [TelemetryAttribute.FgaClientRequestStoreId]: STORE_ID,
      [TelemetryAttribute.FgaClientRequestModelId]: MODEL_ID,
    });
  });

  it("records nothing for a metric that isn't configured", () => {
    const telemetry = new TelemetryConfiguration({});
    const counter = mock.method(telemetry.recorder, "counter", () => undefined as never);

    groupChecks({ error: apiError(FgaApiRateLimitExceededError, 429), hit: false, started: true }, checks(), new MergeMetrics(telemetry, STORE_ID, MODEL_ID));

    expect(counter.mock.callCount()).toBe(0);
  });

  it("merges checks that JSON sends the same, whatever they were before", () => {
    const { metrics } = recordedMetrics();
    const [a, b, c, d] = checks();
    class CheckItem {
      context = { x: -0 };
      constructor(public user: string, public relation: string, public object: string, public correlationId: string) {}
    }
    const items: ClientBatchCheckItem[] = [
      { ...a, context: { x: 0 } },
      new CheckItem(b.user, b.relation, b.object, b.correlationId!),
      Object.defineProperty({ ...c, context: { toJSON: () => ({ x: 0 }) } }, "relation", { enumerable: true, get: () => c.relation }),
      d,
    ];

    const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, snapshotChecks(items), metrics);

    expect(groups).toEqual([
      { correlationId: "merged-1", relation: "viewer", members: [0, 1, 2], asIs: false },
      { correlationId: "d", relation: "editor", members: [3], asIs: false },
    ]);
  });

  describe("with contextual tuples whose tuple_keys isn't a list", () => {
    const tupleKeys = [{ user: "user:anne", relation: "editor", object: "document:2" }];

    function withTuples(items: ClientBatchCheckItem[]): ClientBatchCheckItem[] {
      return items.map((item) => ({ ...item, context: undefined, contextualTuples: { tuple_keys: tupleKeys } }));
    }

    for (const contextualTuples of [{}, { tuple_keys: null }, { tuple_keys: "x" }, "tuples"]) {
      it(`sends a check with ${JSON.stringify(contextualTuples)} as is, and still merges the others`, () => {
        const { metrics } = recordedMetrics();
        const items = withTuples(checks());
        items[2].contextualTuples = contextualTuples as unknown as ContextualTupleKeys;

        const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, metrics);

        expect(groups).toEqual([
          { correlationId: "merged-1", relation: "viewer", members: [0, 1], asIs: false },
          { correlationId: "c", relation: "can_share", members: [2], asIs: true },
          { correlationId: "d", relation: "editor", members: [3], asIs: false },
        ]);
        expect(toSentItems(groups, items)[1].contextual_tuples).toBe(contextualTuples);
      });
    }

    it("never gives a merged group the ID of a check sent as is", () => {
      const { metrics } = recordedMetrics();
      const items = withTuples(checks());
      items[3] = { ...items[3], correlationId: "merged-1", contextualTuples: {} as ContextualTupleKeys };

      const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, metrics);

      expect(groups.map((group) => [group.correlationId, group.members])).toEqual([["merged-2", [0, 1, 2]], ["merged-1", [3]]]);
    });
  });

  it("doesn't merge checks whose contextual tuple has a condition name that isn't a string", () => {
    const { metrics } = recordedMetrics();
    const tuple = { user: "user:anne", relation: "editor", object: "document:2" };
    const contextualTuples = { tuple_keys: [{ ...tuple, condition: { name: 5 as unknown as string } }] };
    const items: ClientBatchCheckItem[] = checks().slice(0, 2).map((item) => ({ ...item, context: undefined, contextualTuples }));

    const groups = groupChecks({ value: new Aliases(MODEL), hit: true }, items, metrics);

    expect(groups.map((group) => [group.correlationId, group.relation, group.members, group.asIs])).toEqual([
      ["a", "viewer", [0], false],
      ["b", "viewer", [1], false],
    ]);
  });
});
