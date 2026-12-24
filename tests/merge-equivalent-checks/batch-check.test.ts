import axios, { AxiosInstance } from "axios";
import nock from "nock";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { Aliases } from "../../internal/equivalent-checks";
import { AUTH_FAILURE_WINDOW_MS, DEFAULT_FAILURE_WINDOW_MS } from "../../merge-equivalent-checks/model-reader";
import {
  AuthorizationModel,
  BatchCheckItem,
  BatchCheckRequest,
  BatchCheckSingleResult,
  ClientBatchCheckItem,
  ClientBatchCheckRequestOpts,
  ClientBatchCheckResponse,
  ClientConfiguration,
  ClientRequestOptsWithConsistency,
  ConsistencyPreference,
  ContextualTupleKeys,
  CredentialsMethod,
  FgaApiAuthenticationError,
  FgaApiNotFoundError,
  FgaApiValidationError,
  FgaError,
  FgaValidationError,
  OpenFgaClient,
  TelemetryAttribute,
  UserClientConfigurationParams,
} from "../../index";
import { baseConfig, defaultConfiguration } from "../helpers";
import { OPENFGA_API_TOKEN_ISSUER } from "../helpers/default-config";
import { expect } from "../helpers/expect";
import { expireRequestTimeouts, skipRetryWaits } from "../helpers/timers";

const BASE_PATH = defaultConfiguration.getBasePath();
const STORE_ID = baseConfig.storeId!;
const MODEL_ID = baseConfig.authorizationModelId!;
const OTHER_STORE_ID = "01HVMMBCMGZNT3SED4Z17ECXCA";
const OTHER_MODEL_ID = "01GXSA8YR785C4FYS3C0RTG7B1";
const TOKEN_ISSUER = `https://${OPENFGA_API_TOKEN_ISSUER}`;
const BULK_REQUEST_ID_HEADER = "X-OpenFGA-Client-Bulk-Request-Id";

// define viewer: [user], can_view: viewer, can_share: can_view, editor: [user]
const MODEL: AuthorizationModel = {
  id: MODEL_ID,
  schema_version: "1.1",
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
      metadata: {
        relations: {
          viewer: { directly_related_user_types: [{ type: "user" }] },
          can_view: { directly_related_user_types: [] },
          can_share: { directly_related_user_types: [] },
          editor: { directly_related_user_types: [{ type: "user" }] },
        },
      },
    },
  ],
};

const MERGED = [["merged-1", "viewer"], ["d", "editor"]];
const UNMERGED = [["a", "viewer"], ["b", "can_view"], ["c", "can_share"], ["d", "editor"]];

type Reply = [number, object] | [number, object, Record<string, string>];

function checks(): ClientBatchCheckItem[] {
  return [
    { user: "user:anne", relation: "viewer", object: "document:1", correlationId: "a" },
    { user: "user:anne", relation: "can_view", object: "document:1", correlationId: "b" },
    { user: "user:anne", relation: "can_share", object: "document:1", correlationId: "c" },
    { user: "user:anne", relation: "editor", object: "document:1", correlationId: "d" },
  ];
}

function allowAll(request: BatchCheckRequest): Reply {
  return [200, { result: Object.fromEntries(request.checks.map((item) => [item.correlation_id, { allowed: true }])) }];
}

/**
 * Answers token requests, model reads and BatchCheck requests, and records what was sent.
 */
class FakeServer {
  modelReply: () => Reply | Promise<Reply> = () => [200, { authorization_model: MODEL }];
  tokenReply: () => Reply = () => [200, { access_token: "token", expires_in: 3600 }];
  answer: (item: BatchCheckItem) => BatchCheckSingleResult | undefined =
    (item) => ({ allowed: item.tuple_key.relation === "viewer" });
  batchCheckReply?: (request: BatchCheckRequest) => Reply;

  readonly modelReads: { path: string; headers: Headers }[] = [];
  readonly sent: BatchCheckRequest[] = [];
  readonly sentPaths: string[] = [];
  readonly sentHeaders: Headers[] = [];
  tokenRequests = 0;

  /**
   * @param tokenError - Fail every token request with this network error
   */
  constructor({ tokenError }: { tokenError?: string } = {}) {
    nock(BASE_PATH).persist().get(/\/stores\/[^/]+\/authorization-models\/[^/]+$/).reply((request: Request) => {
      this.modelReads.push({ path: new URL(request.url).pathname, headers: request.headers });
      return this.modelReply();
    });
    nock(BASE_PATH).persist().post(/\/stores\/[^/]+\/batch-check$/).reply(async (request: Request) => {
      const body = await request.json() as BatchCheckRequest;
      this.sent.push(body);
      this.sentPaths.push(new URL(request.url).pathname);
      this.sentHeaders.push(request.headers);
      return this.batchCheckReply?.(body) ?? [200, { result: this.results(body) }];
    });
    const tokens = nock(TOKEN_ISSUER).persist().post("/oauth/token");
    if (tokenError) {
      tokens.replyWithError(tokenError).on("request", () => this.tokenRequests++);
    } else {
      tokens.reply(() => {
        this.tokenRequests++;
        return this.tokenReply();
      });
    }
  }

  get modelIdsRead(): string[] {
    return this.modelReads.map((read) => read.path.split("/").pop()!);
  }

  // [correlation ID, relation] of every check sent
  get sentChecks(): string[][] {
    return this.sent.flatMap((request) => request.checks.map((item) => [item.correlation_id, item.tuple_key.relation]));
  }

  private results(request: BatchCheckRequest): Record<string, BatchCheckSingleResult> {
    const results: Record<string, BatchCheckSingleResult> = {};
    for (const item of request.checks) {
      const result = this.answer(item);
      if (result) {
        results[item.correlation_id] = result;
      }
    }
    return results;
  }
}

function newClient(
  params: Partial<UserClientConfigurationParams> = {},
  axiosInstance?: AxiosInstance,
): { client: OpenFgaClient; configuration: ClientConfiguration } {
  const configuration = new ClientConfiguration({
    ...baseConfig,
    credentials: { method: CredentialsMethod.None },
    retryParams: { maxRetry: 3, minWaitInMs: 1 },
    ...params,
  });
  return { client: new OpenFgaClient(configuration, axiosInstance), configuration };
}

// A client that gets a token from the issuer, which retries a failed token request 3 times on its own.
function newClientWithToken(): OpenFgaClient {
  return newClient({ credentials: baseConfig.credentials }).client;
}

function merged(
  client: OpenFgaClient,
  items: ClientBatchCheckItem[] = checks(),
  options: ClientRequestOptsWithConsistency & ClientBatchCheckRequestOpts = {},
): Promise<ClientBatchCheckResponse> {
  return client.batchCheck({ checks: items }, { mergeEquivalentChecks: true, ...options });
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the call didn't fail");
}


// Records every console call, so a test can check the SDK logs nothing.
function recordLogs(): () => unknown[][] {
  const methods = (["debug", "info", "log", "warn", "error"] as const)
    .map((method) => mock.method(console, method, () => undefined));
  return () => methods.flatMap((method) => method.mock.calls.map((call) => call.arguments));
}

// Freezes performance.now, which times the model cache's failure window, and returns a function that moves it on.
function mockClock(): (ms: number) => void {
  const start = performance.now();
  let elapsed = 0;
  mock.method(performance, "now", () => start + elapsed);
  return (ms) => {
    elapsed += ms;
  };
}

function errorOf(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("didn't throw");
}

function countersRecorded(configuration: ClientConfiguration) {
  const counter = mock.method(configuration.telemetry.recorder, "counter", () => undefined as never);
  return (name: string) => counter.mock.calls
    .filter((call) => (call.arguments[0] as { name: string }).name === name)
    .map((call) => ({ value: call.arguments[1], attributes: call.arguments[2] as Record<string, unknown> }));
}

describe("batchCheck with mergeEquivalentChecks", () => {
  let server: FakeServer;

  beforeEach(() => {
    server = new FakeServer();
  });

  afterEach(() => {
    mock.restoreAll();
    // The fake server answers every request, so some of its replies are never used.
    nock.cleanAll();
  });

  describe("merging", () => {
    it("merges aliases and copies the answer back", async () => {
      const { client } = newClient();
      const items = checks();

      const response = await merged(client, items);

      expect(server.modelReads).toHaveLength(1);
      expect(server.sentChecks).toEqual(MERGED);
      expect(server.sent[0].authorization_model_id).toBe(MODEL_ID);
      expect(response.checksSent).toBe(2);
      expect(response.result.map((r) => [r.correlationId, r.allowed, r.error])).toEqual([
        ["a", true, undefined],
        ["b", true, undefined],
        ["c", true, undefined],
        ["d", false, undefined],
      ]);
      expect(response.result.map((r) => r.request)).toEqual(items);
    });

    it("sends a merged check with the first check's user, object, context and contextual tuples", async () => {
      const { client } = newClient();
      const items = checks().slice(1, 3).map((item) => ({
        ...item,
        context: { ip: "10.0.0.1", tags: ["a", "b"] },
        contextualTuples: { tuple_keys: [{ user: "user:anne", relation: "editor", object: "document:2" }] },
      }));

      await merged(client, items);

      expect(server.sent[0].checks).toEqual([{
        tuple_key: { user: "user:anne", relation: "viewer", object: "document:1" },
        context: items[0].context,
        contextual_tuples: items[0].contextualTuples,
        correlation_id: "merged-1",
      }]);
    });

    it("merges checks that would land in different requests", async () => {
      const { client } = newClient();

      const response = await merged(client, checks().slice(0, 3), { maxBatchSize: 1 });

      expect(server.sentChecks).toEqual([["merged-1", "viewer"]]);
      expect(response.checksSent).toBe(1);
      expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([["a", true], ["b", true], ["c", true]]);
    });

    it("returns the results in the order of the checks", async () => {
      const { client } = newClient();
      const [a, b, c, d] = checks();

      const response = await merged(client, [d, c, a, b], { maxBatchSize: 1 });

      expect(server.sentChecks).toEqual([["d", "editor"], ["merged-1", "viewer"]]);
      expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([["d", false], ["c", true], ["a", true], ["b", true]]);
    });

    it("copies an error to every check in the group", async () => {
      const { client } = newClient();
      server.answer = (item) => item.correlation_id === "merged-1" ? { error: { message: "boom" } } : { allowed: true };

      const response = await merged(client);

      expect(response.result.map((r) => [r.correlationId, r.allowed, r.error?.message])).toEqual([
        ["a", false, "boom"],
        ["b", false, "boom"],
        ["c", false, "boom"],
        ["d", true, undefined],
      ]);
    });

    it("sends two identical checks unmerged when their context is longer than Resolve compares", async () => {
      const { client } = newClient();
      // Resolve doesn't compare a check whose key passes 1,000,000 characters (MAX_KEY_LENGTH).
      const long = "x".repeat(1_000_001);
      const [a, b] = checks();

      const response = await merged(client, [{ ...a, context: { x: long } }, { ...b, context: { x: long } }]);

      expect(server.sentChecks).toEqual([["a", "viewer"], ["b", "viewer"]]);
      expect(response.checksSent).toBe(2);
      expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([["a", true], ["b", true]]);
    });

    it("merges 0 and -0, which JSON sends as 0", async () => {
      const { client } = newClient();
      const [a, b] = checks();

      const response = await merged(client, [{ ...a, context: { x: 0 } }, { ...b, context: { x: -0 } }]);

      expect(server.sentChecks).toEqual([["merged-1", "viewer"]]);
      expect(server.sent[0].checks[0].context).toEqual({ x: 0 });
      expect(response.checksSent).toBe(1);
    });

    it("doesn't merge a context that's a boxed primitive made to look like {}", async () => {
      const { client } = newClient();
      const [a, b] = checks();
      // No own keys and Object.prototype, like {}, but it's sent as `false`.
      const boxed = Object.setPrototypeOf(new Boolean(false), Object.prototype);
      server.answer = (item) => ({ allowed: item.correlation_id === "a" });

      const response = await merged(client, [{ ...a, context: {} }, { ...b, context: boxed }]);

      expect(server.sentChecks).toEqual([["a", "viewer"], ["b", "viewer"]]);
      expect(server.sent[0].checks.map((item) => item.context)).toEqual([{}, false]);
      expect(response.checksSent).toBe(2);
      expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([["a", true], ["b", false]]);
    });

    it("compares and sends contextual tuples as their toJSON returns them", async () => {
      const { client } = newClient();
      const tuple = { user: "user:anne", relation: "editor", object: "document:2" };
      const items = checks();
      items[1].contextualTuples = { tuple_keys: [tuple] };
      items[2].contextualTuples = { tuple_keys: [], toJSON: () => ({ tuple_keys: [tuple] }) } as ContextualTupleKeys;

      const response = await merged(client, items);

      expect(server.sentChecks).toEqual([["a", "viewer"], ["merged-1", "viewer"], ["d", "editor"]]);
      expect(server.sent[0].checks[1].contextual_tuples).toEqual({ tuple_keys: [tuple] });
      expect(response.checksSent).toBe(3);
      expect(response.result[2].request).toBe(items[2]);
    });

    it("reads a getter once, and merges the value it returned", async () => {
      const { client } = newClient();
      const items = checks();
      let reads = 0;
      items[2] = Object.defineProperty({ ...items[2] }, "relation", {
        enumerable: true,
        get: () => {
          reads++;
          return "can_view";
        },
      });

      const response = await merged(client, items);

      expect(reads).toBe(1);
      expect(server.sentChecks).toEqual(MERGED);
      expect(response.checksSent).toBe(2);
      expect(response.result.map((r) => r.correlationId)).toEqual(["a", "b", "c", "d"]);
    });

    it("fails like the option off for a check JSON can't send, before reading the model", async () => {
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;

      for (const context of [cycle, { n: 1n }]) {
        const errors: unknown[] = [];
        for (const mergeEquivalentChecks of [false, true]) {
          const { client } = newClient();
          const items = checks();
          items[1].context = context;
          errors.push(await rejection(client.batchCheck({ checks: items }, { mergeEquivalentChecks })));
        }

        expect(errors[1]).toBeInstanceOf(TypeError);
        expect((errors[1] as Error).message).toBe((errors[0] as Error).message);
        expect((errors[1] as Error).message).toBe(errorOf(() => JSON.stringify(context)).message);
      }
      expect(server.modelReads).toHaveLength(0);
      expect(server.sent).toHaveLength(0);
    });

    it("sends a check on its own object's userset as is", async () => {
      const { client } = newClient();
      const items: ClientBatchCheckItem[] = [
        { user: "document:1#can_view", relation: "can_share", object: "document:1", correlationId: "a" },
        { user: "document:1#can_view", relation: "can_share", object: "document:1", correlationId: "b" },
      ];

      await merged(client, items);

      expect(server.sentChecks).toEqual([["a", "can_share"], ["b", "can_share"]]);
    });

    // The document type with can_share defined as `relation`.
    const withCanShare = (relation: unknown) => ({
      ...MODEL,
      type_definitions: [
        MODEL.type_definitions[0],
        { ...MODEL.type_definitions[1], relations: { ...MODEL.type_definitions[1].relations, can_share: relation } },
      ],
    });

    for (const [name, model] of [
      ["type definitions that aren't a list", { ...MODEL, type_definitions: "nope" }],
      ["a computedUserset that's a string", withCanShare({ computedUserset: "can_view" })],
      ["a relation that isn't an object", withCanShare("can_view")],
      ["a computedUserset relation that isn't a string", withCanShare({ computedUserset: { relation: 1 } })],
    ] as const) {
      it(`sends the checks unmerged when the model has ${name}, and logs nothing`, async () => {
        const logs = recordLogs();
        const { client, configuration } = newClient();
        const counters = countersRecorded(configuration);
        server.modelReply = () => [200, { authorization_model: model }];

        const response = await merged(client);

        expect(server.sentChecks).toEqual(UNMERGED);
        expect(response.checksSent).toBe(4);
        expect(response.result.map((r) => [r.correlationId, r.allowed, r.error])).toEqual([
          ["a", true, undefined],
          ["b", false, undefined],
          ["c", false, undefined],
          ["d", false, undefined],
        ]);
        expect(logs()).toEqual([]);
        const fallbacks = counters("fga-client.batch_check.merge_fallback");
        expect(fallbacks).toHaveLength(1);
        expect(fallbacks[0].attributes[TelemetryAttribute.HttpResponseStatusCode]).toBeUndefined();
      });
    }
  });

  describe("the option", () => {
    for (const value of ["true", 1, 0, "false", {}]) {
      it(`rejects ${JSON.stringify(value)} before sending anything`, async () => {
        const { client } = newClient();

        const error = await rejection(client.batchCheck({ checks: checks() }, { mergeEquivalentChecks: value as unknown as boolean }));

        expect(error).toBeInstanceOf(FgaValidationError);
        expect((error as Error).message).toBe(`mergeEquivalentChecks must be a boolean, got ${typeof value}`);
        expect(server.modelReads).toHaveLength(0);
        expect(server.sent).toHaveLength(0);
      });
    }

    for (const value of [undefined, null, false]) {
      it(`is off for ${value}: no model read, and the requests and response are unchanged`, async () => {
        const { client } = newClient();
        const items = checks();
        items[3].context = { ip: "10.0.0.1" };
        items[3].contextualTuples = { tuple_keys: [{ user: "user:anne", relation: "editor", object: "document:2" }] };

        const response = await client.batchCheck({ checks: items }, {
          mergeEquivalentChecks: value as unknown as boolean,
          consistency: ConsistencyPreference.HigherConsistency,
        });

        expect(server.modelReads).toHaveLength(0);
        expect(server.sent).toHaveLength(1);
        // Compared as JSON, so the order of the fields is checked too.
        expect(JSON.stringify(server.sent[0])).toBe(JSON.stringify({
          checks: items.map((item) => ({
            tuple_key: { user: item.user, relation: item.relation, object: item.object },
            context: item.context,
            contextual_tuples: item.contextualTuples,
            correlation_id: item.correlationId,
          })),
          authorization_model_id: MODEL_ID,
          consistency: ConsistencyPreference.HigherConsistency,
        }));
        expect(response.checksSent).toBeUndefined();
        expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([
          ["a", true], ["b", false], ["c", false], ["d", false],
        ]);
      });
    }
  });

  describe("validation before anything is sent", () => {
    it("requires a model ID", async () => {
      const { client } = newClient({ authorizationModelId: undefined });

      const error = await rejection(merged(client));

      expect(error).toEqual(
        new FgaValidationError("authorizationModelId", "authorizationModelId is required when mergeEquivalentChecks is on"),
      );
      expect(server.modelReads).toHaveLength(0);
      expect(server.sent).toHaveLength(0);
    });

    it("requires a store ID", async () => {
      const { client } = newClient({ storeId: undefined });

      const error = await rejection(merged(client));

      expect(error).toEqual(new FgaValidationError("storeId", "storeId is required"));
      expect(server.modelReads).toHaveLength(0);
    });

    it("reports the model ID first when both the store and model IDs are invalid, as with the option off", async () => {
      const { client } = newClient();

      const error = await rejection(merged(client, checks(), { storeId: "bad-store", authorizationModelId: "bad-model" }));

      expect(error).toBeInstanceOf(FgaValidationError);
      expect((error as FgaValidationError).field).toBe("authorizationModelId");
      expect(server.modelReads).toHaveLength(0);
      expect(server.sent).toHaveLength(0);
    });

    for (const correlationId of ["has space", "x".repeat(37), "é", "a\n"]) {
      it(`rejects the correlation ID ${JSON.stringify(correlationId)}`, async () => {
        const { client } = newClient();
        const items = checks();
        items[0].correlationId = correlationId;

        const error = await rejection(merged(client, items));

        expect(error).toBeInstanceOf(FgaValidationError);
        expect((error as FgaValidationError).field).toBe("correlationId");
        expect(server.modelReads).toHaveLength(0);
        expect(server.sent).toHaveLength(0);
      });
    }

    it("rejects duplicate correlation IDs", async () => {
      const { client } = newClient();
      const items = checks();
      items[1].correlationId = "a";

      const error = await rejection(merged(client, items));

      expect(error).toEqual(new FgaValidationError("correlationId", "When calling batchCheck, correlation IDs must be unique"));
      expect(server.modelReads).toHaveLength(0);
    });

    it("rejects the same check without an ID passed twice, like with the option off", async () => {
      const { client } = newClient();

      for (const mergeEquivalentChecks of [false, true]) {
        const check: ClientBatchCheckItem = { user: "user:anne", relation: "viewer", object: "document:1" };

        const error = await rejection(client.batchCheck({ checks: [check, check] }, { mergeEquivalentChecks }));

        expect(error).toEqual(new FgaValidationError("correlationId", "When calling batchCheck, correlation IDs must be unique"));
      }
      expect(server.modelReads).toHaveLength(0);
      expect(server.sent).toHaveLength(0);
    });

    it("generates missing correlation IDs", async () => {
      const { client } = newClient();
      const items = checks();
      items[3].correlationId = undefined;

      const response = await merged(client, items);

      expect(items[3].correlationId).toMatch(/^[0-9a-f-]{36}$/);
      expect(response.result[3].correlationId).toBe(items[3].correlationId!);
      expect(server.sentChecks).toEqual([["merged-1", "viewer"], [items[3].correlationId!, "editor"]]);
    });

    it("sends nothing for no checks", async () => {
      const { client } = newClient();

      const response = await merged(client, []);

      expect(response).toEqual({ result: [], checksSent: 0 });
      expect(server.modelReads).toHaveLength(0);
      expect(server.sent).toHaveLength(0);
    });
  });

  describe("the model read", () => {
    it("reads the model once for parallel and later calls", async () => {
      const { client } = newClient();

      await Promise.all(Array.from({ length: 50 }, () => merged(client)));
      await merged(client);

      expect(server.modelReads).toHaveLength(1);
      expect(server.sent).toHaveLength(51);
    });

    it("uses the model ID in the options over the configured one, for the read and the checks", async () => {
      const { client } = newClient();

      await merged(client, checks(), { authorizationModelId: OTHER_MODEL_ID });
      await merged(client);

      expect(server.modelIdsRead).toEqual([OTHER_MODEL_ID, MODEL_ID]);
      expect(server.sent.map((request) => request.authorization_model_id)).toEqual([OTHER_MODEL_ID, MODEL_ID]);
    });

    it("uses the model ID in the options when none is configured", async () => {
      const { client } = newClient({ authorizationModelId: undefined });

      const response = await merged(client, checks(), { authorizationModelId: OTHER_MODEL_ID });

      expect(server.modelIdsRead).toEqual([OTHER_MODEL_ID]);
      expect(server.sent[0].authorization_model_id).toBe(OTHER_MODEL_ID);
      expect(response.checksSent).toBe(server.sentChecks.length);
    });

    it("reads the model with the call's headers, and doesn't change them", async () => {
      const { client } = newClient();
      const headers = { "X-Custom": "1" };

      await merged(client, checks(), { headers });

      expect(server.modelReads[0].headers.get("x-custom")).toBe("1");
      expect(server.modelReads[0].headers.get(BULK_REQUEST_ID_HEADER)).toBe(server.sentHeaders[0].get(BULK_REQUEST_ID_HEADER));
      // The bulk request ID is set on the caller's headers, as with the option off. The read adds nothing.
      expect(Object.keys(headers).sort()).toEqual(["X-Custom", BULK_REQUEST_ID_HEADER]);
    });

    it("doesn't share a read between calls with different Authorization headers", async () => {
      const { client } = newClient();
      server.modelReply = () => {
        const { headers } = server.modelReads[server.modelReads.length - 1];
        return headers.get("authorization") === "Bearer bad" ? [403, {}] : [200, { authorization_model: MODEL }];
      };

      // The second call starts while the first one's read is in flight.
      const bad = merged(client, checks(), { headers: { Authorization: "Bearer bad" } });
      const good = merged(client, checks(), { headers: { authorization: "Bearer good" } });

      expect([(await bad).checksSent, (await good).checksSent]).toEqual([4, 2]);
      expect(server.modelReads.map((read) => read.headers.get("authorization"))).toEqual(["Bearer bad", "Bearer good"]);
    });

    it("sends unmerged instead of failing when another call's read failed in a way that fails the call", async () => {
      const logs = recordLogs();
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      server.modelReply = () => {
        const { headers } = server.modelReads[server.modelReads.length - 1];
        return headers.get("x-api-key") === "bad"
          ? [400, { code: "authorization_model_not_found", message: "not found" }]
          : [200, { authorization_model: MODEL }];
      };

      // Same Authorization header (none), so the second call joins the first one's read.
      const bad = rejection(merged(client, checks(), { headers: { "X-Api-Key": "bad" } }));
      const good = merged(client, checks(), { headers: { "X-Api-Key": "good" } });

      expect(await bad).toBeInstanceOf(FgaApiValidationError);
      expect((await good).checksSent).toBe(4);
      expect(server.modelReads).toHaveLength(1);
      expect(server.sentChecks).toEqual(UNMERGED);
      expect(server.sentHeaders.map((headers) => headers.get("x-api-key"))).toEqual(["good"]);
      expect(counters("fga-client.batch_check.merge_fallback").map((c) => c.attributes[TelemetryAttribute.HttpResponseStatusCode]))
        .toEqual([400]);
      expect(logs()).toEqual([]);

      // Nothing was kept: the next call reads the model again, and merges.
      expect((await merged(client, checks(), { headers: { "X-Api-Key": "good" } })).checksSent).toBe(2);
      expect(server.modelReads).toHaveLength(2);
    });

    it("reads the model and sends the checks to the store the call started with", async () => {
      const { client } = newClient();
      server.modelReply = () => {
        client.storeId = OTHER_STORE_ID;
        return [200, { authorization_model: MODEL }];
      };

      await merged(client);

      expect(server.modelReads[0].path).toBe(`/stores/${STORE_ID}/authorization-models/${MODEL_ID}`);
      expect(server.sentPaths).toEqual([`/stores/${STORE_ID}/batch-check`]);
    });
  });

  describe("when the model can't be read", () => {
    const failures: [string, Reply, number][] = [
      ["a 429 with Retry-After: 2", [429, {}, { "Retry-After": "2" }], 2_000],
      ["a 500 without Retry-After", [500, {}], DEFAULT_FAILURE_WINDOW_MS],
      ["a 429 with Retry-After: 0", [429, {}, { "Retry-After": "0" }], DEFAULT_FAILURE_WINDOW_MS],
      ["a 503 with Retry-After: 600", [503, {}, { "Retry-After": "600" }], 60_000],
    ];
    for (const [name, reply, window] of failures) {
      it(`sends the checks unmerged on ${name}, logs nothing, and doesn't read again for ${window} ms`, async () => {
        const logs = recordLogs();
        const { client, configuration } = newClient();
        const counters = countersRecorded(configuration);
        const advance = mockClock();
        server.modelReply = () => reply;

        const response = await merged(client);
        advance(window - 1);
        const second = await merged(client);

        expect(server.modelReads).toHaveLength(1);
        expect(server.sentChecks).toEqual([...UNMERGED, ...UNMERGED]);
        expect([response.checksSent, second.checksSent]).toEqual([4, 4]);
        expect(second.result.map((r) => r.allowed)).toEqual([true, false, false, false]);
        expect(logs()).toEqual([]);
        expect(counters("fga-client.batch_check.merge_fallback").map((c) => c.attributes[TelemetryAttribute.HttpResponseStatusCode]))
          .toEqual([reply[0], reply[0]]);
        expect(counters("fga-client.model_cache.lookup").map((c) => c.attributes[TelemetryAttribute.FgaClientModelCacheResult]))
          .toEqual(["miss", "miss"]);

        advance(1);
        server.modelReply = () => [200, { authorization_model: MODEL }];
        const third = await merged(client);

        expect(server.modelReads).toHaveLength(2);
        expect(third.checksSent).toBe(2);
      });
    }

    it("keeps a failed read only for calls with the same Authorization header", async () => {
      const { client } = newClient();
      mockClock();
      server.modelReply = () => {
        const { headers } = server.modelReads[server.modelReads.length - 1];
        return headers.get("authorization") === "Bearer a" ? [429, {}, { "Retry-After": "30" }] : [200, { authorization_model: MODEL }];
      };

      const a = await merged(client, checks(), { headers: { Authorization: "Bearer a" } });
      const b = await merged(client, checks(), { headers: { Authorization: "Bearer b" } });

      expect([a.checksSent, b.checksSent]).toEqual([4, 2]);
      expect(server.modelReads.map((read) => read.headers.get("authorization"))).toEqual(["Bearer a", "Bearer b"]);
      expect(server.sentChecks).toEqual([...UNMERGED, ...MERGED]);
    });

    // A timeout fails the same way: an error without a response.
    it("sends the checks unmerged on a network error", async () => {
      const logs = recordLogs();
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      nock.cleanAll();
      nock(BASE_PATH).get(`/stores/${STORE_ID}/authorization-models/${MODEL_ID}`)
        .replyWithError("connection reset");
      server = new FakeServer();

      const response = await merged(client);

      expect(server.sentChecks).toEqual(UNMERGED);
      expect(response.checksSent).toBe(4);
      expect(counters("fga-client.batch_check.merge_fallback").map((c) => c.attributes[TelemetryAttribute.HttpResponseStatusCode]))
        .toEqual([undefined]);
      expect(logs()).toEqual([]);
    });

    it("ends a model read that never answers, even with the caller's axios without a timeout, and reads again after the window", async () => {
      const logs = recordLogs();
      const { client, configuration } = newClient({}, axios.create());
      const counters = countersRecorded(configuration);
      server.modelReply = () => new Promise(() => undefined);
      const advance = mockClock();
      const timeouts = expireRequestTimeouts();

      const response = await merged(client);
      timeouts.mock.restore();

      expect(server.sentChecks).toEqual(UNMERGED);
      expect(response.checksSent).toBe(4);
      expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([["a", true], ["b", false], ["c", false], ["d", false]]);
      expect(logs()).toEqual([]);
      const fallbacks = counters("fga-client.batch_check.merge_fallback");
      expect(fallbacks).toHaveLength(1);
      expect(fallbacks[0].attributes[TelemetryAttribute.HttpResponseStatusCode]).toBeUndefined();

      server.modelReply = () => [200, { authorization_model: MODEL }];
      const readsBefore = server.modelReads.length;
      advance(DEFAULT_FAILURE_WINDOW_MS);
      const next = await merged(client);

      expect(server.modelReads.length).toBe(readsBefore + 1);
      expect(next.checksSent).toBe(2);
      expect(server.sentChecks.slice(4)).toEqual(MERGED);
    });

    it("sends the checks unmerged when the response has no model", async () => {
      const logs = recordLogs();
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      server.modelReply = () => [200, {}];

      const response = await merged(client);

      expect(server.sentChecks).toEqual(UNMERGED);
      expect(response.checksSent).toBe(4);
      expect(counters("fga-client.batch_check.merge_fallback")).toHaveLength(1);
      expect(logs()).toEqual([]);
    });

    it("doesn't retry the read, while the checks keep their retries", async () => {
      const { client } = newClient();
      server.modelReply = () => [429, {}];
      let batchCheckRequests = 0;
      server.batchCheckReply = (request) => {
        batchCheckRequests++;
        return batchCheckRequests === 1 ? [429, {}] : allowAll(request);
      };

      const response = await merged(client, checks(), { retryParams: { maxRetry: 3, minWaitInMs: 1 } });

      expect(server.modelReads).toHaveLength(1);
      expect(batchCheckRequests).toBe(2);
      expect(response.result.map((r) => r.allowed)).toEqual([true, true, true, true]);
    });

    it("sends the checks unmerged when grouping fails, and logs nothing", async () => {
      const logs = recordLogs();
      mock.method(Aliases.prototype, "resolve", () => {
        throw new Error("boom");
      });
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);

      const response = await merged(client);

      expect(server.sentChecks).toEqual(UNMERGED);
      expect(response.checksSent).toBe(4);
      expect(response.result.map((r) => r.allowed)).toEqual([true, false, false, false]);
      expect(logs()).toEqual([]);
      expect(counters("fga-client.batch_check.merge_fallback")[0].attributes[TelemetryAttribute.HttpResponseStatusCode])
        .toBeUndefined();
    });
  });

  describe("when the model read gets a 401 or 403", () => {
    for (const status of [401, 403]) {
      it(`sends unmerged on a ${status} with the status, skips the read for 5 minutes, then reads again`, async () => {
        const logs = recordLogs();
        const { client, configuration } = newClient();
        const counters = countersRecorded(configuration);
        const advance = mockClock();
        // Its Retry-After doesn't shorten the 5 minutes.
        server.modelReply = () => [status, {}, { "Retry-After": "1" }];

        const first = await merged(client);
        advance(AUTH_FAILURE_WINDOW_MS - 1);
        const second = await merged(client);

        expect(server.modelReads).toHaveLength(1);
        expect(server.sentChecks).toEqual([...UNMERGED, ...UNMERGED]);
        expect([first.checksSent, second.checksSent]).toEqual([4, 4]);
        expect(first.result.map((r) => [r.correlationId, r.allowed, r.error])).toEqual([
          ["a", true, undefined], ["b", false, undefined], ["c", false, undefined], ["d", false, undefined],
        ]);
        expect(counters("fga-client.batch_check.merge_fallback").map((c) => c.attributes[TelemetryAttribute.HttpResponseStatusCode]))
          .toEqual([status, status]);
        expect(counters("fga-client.model_cache.lookup").map((c) => c.attributes[TelemetryAttribute.FgaClientModelCacheResult]))
          .toEqual(["miss", "miss"]);
        expect(logs()).toEqual([]);

        advance(1);
        server.modelReply = () => [200, { authorization_model: MODEL }];
        const third = await merged(client);

        expect(server.modelReads).toHaveLength(2);
        expect(third.checksSent).toBe(2);
      });

      it(`sends unmerged for a call that joined a read that got a ${status}`, async () => {
        const { client, configuration } = newClient();
        const counters = countersRecorded(configuration);
        mockClock();
        server.modelReply = () => [status, {}];

        // Same Authorization header (none), so the second call joins the first one's read.
        const responses = await Promise.all([
          merged(client, checks(), { headers: { "X-Api-Key": "a" } }),
          merged(client, checks(), { headers: { "X-Api-Key": "b" } }),
        ]);

        expect(server.modelReads).toHaveLength(1);
        expect(responses.map((response) => response.checksSent)).toEqual([4, 4]);
        expect(counters("fga-client.batch_check.merge_fallback").map((c) => c.attributes[TelemetryAttribute.HttpResponseStatusCode]))
          .toEqual([status, status]);
      });
    }

    it("lets a model cached by other credentials win, and drops the remembered 403 once it's cached", async () => {
      const { client } = newClient();
      mockClock();
      server.modelReply = () => {
        const { headers } = server.modelReads[server.modelReads.length - 1];
        return headers.get("authorization") === "Bearer bad" ? [403, {}] : [200, { authorization_model: MODEL }];
      };
      const bad = { headers: { Authorization: "Bearer bad" } };

      expect((await merged(client, checks(), bad)).checksSent).toBe(4);
      expect((await merged(client, checks(), { headers: { Authorization: "Bearer good" } })).checksSent).toBe(2);
      expect((await merged(client, checks(), bad)).checksSent).toBe(2);

      expect(server.modelReads).toHaveLength(2);
      expect(client["modelCache"]["failures"].size).toBe(0);
    });
  });

  describe("when the model read fails the call", () => {
    for (const [name, reply, errorType] of [
      ["the model doesn't exist", [400, { code: "authorization_model_not_found", message: "not found" }], FgaApiValidationError],
      ["the store doesn't exist", [404, { code: "store_id_not_found", message: "not found" }], FgaApiNotFoundError],
    ] as const) {
      it(`fails before sending anything when ${name}, and reads again on the next call`, async () => {
        const { client, configuration } = newClient();
        const counters = countersRecorded(configuration);
        server.modelReply = () => [...reply];

        expect(await rejection(merged(client))).toBeInstanceOf(errorType);
        expect(await rejection(merged(client))).toBeInstanceOf(errorType);

        expect(server.sent).toHaveLength(0);
        expect(server.modelReads).toHaveLength(2);
        // Only the lookups: calls that fail before sending don't count their checks.
        expect(counters("fga-client.model_cache.lookup")).toHaveLength(2);
        expect(counters("fga-client.batch_check.checks_requested")).toHaveLength(0);
        expect(counters("fga-client.batch_check.checks_sent")).toHaveLength(0);
        expect(counters("fga-client.batch_check.merge_fallback")).toHaveLength(0);
      });
    }

    it("keeps the error code of a missing model", async () => {
      const { client } = newClient();
      server.modelReply = () => [400, { code: "authorization_model_not_found", message: "not found" }];

      const error = await rejection(merged(client));

      expect((error as FgaApiValidationError).apiErrorCode).toBe("authorization_model_not_found");
    });
  });

  describe("when the token request fails", () => {
    for (const [name, tokenReply, errorType] of [
      ["a 401", [401, {}], FgaApiAuthenticationError],
      ["a 400", [400, {}], FgaApiAuthenticationError],
      ["a 429", [429, {}], FgaApiAuthenticationError],
      ["a 500", [500, {}], FgaApiAuthenticationError],
      ["a network error", "connection reset", FgaError],
    ] as const) {
      it(`fails like the option off on ${name}`, async () => {
        skipRetryWaits();
        const tokenRequests: number[] = [];

        for (const mergeEquivalentChecks of [false, true]) {
          nock.cleanAll();
          server = new FakeServer(typeof tokenReply === "string" ? { tokenError: tokenReply } : {});
          if (typeof tokenReply !== "string") {
            server.tokenReply = () => [...tokenReply];
          }
          const client = newClientWithToken();

          const error = await rejection(client.batchCheck({ checks: checks() }, { mergeEquivalentChecks }));

          expect(error).toBeInstanceOf(errorType);
          expect(server.modelReads).toHaveLength(0);
          expect(server.sent).toHaveLength(0);
          tokenRequests.push(server.tokenRequests);
        }

        expect(tokenRequests[1]).toBe(tokenRequests[0]);
      });
    }

    it("recovers within the model read when the token request fails once, as with the option off", async () => {
      skipRetryWaits();
      const client = newClientWithToken();
      server.tokenReply = () => (server.tokenRequests === 1 ? [500, {}] : [200, { access_token: "token", expires_in: 3600 }]);

      const response = await merged(client);

      expect(server.tokenRequests).toBe(2);
      expect(server.modelReads).toHaveLength(1);
      expect(server.modelReads[0].headers.get("authorization")).toBe("Bearer token");
      expect(server.sentChecks).toEqual(MERGED);
      expect(response.checksSent).toBe(2);
    });

    it("works again on the next call", async () => {
      const client = newClientWithToken();
      server.tokenReply = () => [429, {}];

      const waits = skipRetryWaits();
      expect(await rejection(merged(client))).toBeInstanceOf(FgaApiAuthenticationError);
      waits.mock.restore();

      server.tokenReply = () => [200, { access_token: "token", expires_in: 3600 }];
      const response = await merged(client);

      expect(server.modelReads).toHaveLength(1);
      expect(server.sentChecks).toEqual(MERGED);
      expect(response.checksSent).toBe(2);
    });

    for (const renewals of [0, 1]) {
      it(`fails without falling back when renewing the token fails after ${renewals} renewals`, async () => {
        const client = newClientWithToken();
        // Expires within the SDK's renewal buffer, so every request gets a new token.
        const shortLived: Reply = [200, { access_token: "token", expires_in: 1 }];
        server.tokenReply = () => shortLived;
        await client.batchCheck({ checks: checks() });

        let left = renewals;
        server.tokenReply = () => (left-- > 0 ? shortLived : [429, {}]);
        const waits = skipRetryWaits();
        const error = await rejection(merged(client));
        waits.mock.restore();

        expect(error).toBeInstanceOf(FgaApiAuthenticationError);
        expect((error as FgaApiAuthenticationError).statusCode).toBe(429);

        server.tokenReply = () => shortLived;
        const response = await merged(client);

        expect(server.modelReads).toHaveLength(1);
        expect(response.checksSent).toBe(2);
      });
    }

    it("sends unmerged when the read fails after the token was renewed", async () => {
      const client = newClientWithToken();
      server.tokenReply = () => [200, { access_token: "token", expires_in: 1 }];
      server.modelReply = () => [429, {}];

      const response = await merged(client);

      expect(server.modelReads).toHaveLength(1);
      expect(server.sentChecks).toEqual(UNMERGED);
      expect(response.checksSent).toBe(4);
    });
  });

  describe("results", () => {
    it("are in the order of the checks, whatever order the requests finish in", async () => {
      const { client } = newClient();
      nock.cleanAll();
      let releaseFirst!: () => void;
      const firstHeld = new Promise<void>((resolve) => releaseFirst = resolve);
      const answer = async (request: Request): Promise<Reply> => {
        const body = await request.json() as BatchCheckRequest;
        return [200, { result: Object.fromEntries(body.checks.map((item) => [item.correlation_id, { allowed: item.correlation_id === "a" }])) }];
      };
      nock(BASE_PATH).get(`/stores/${STORE_ID}/authorization-models/${MODEL_ID}`).reply(200, { authorization_model: MODEL });
      // The first request finishes only after the second one.
      nock(BASE_PATH).post(`/stores/${STORE_ID}/batch-check`).reply(async (request: Request) => {
        await firstHeld;
        return answer(request);
      });
      nock(BASE_PATH).post(`/stores/${STORE_ID}/batch-check`).reply(async (request: Request) => {
        const reply = await answer(request);
        releaseFirst();
        return reply;
      });

      const items = checks();
      const response = await merged(client, [items[0], items[3]], { maxBatchSize: 1 });

      expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([["a", true], ["d", false]]);
    });

    it("give a check without an answer an error, and ignore unknown answers", async () => {
      const { client } = newClient();
      server.batchCheckReply = () => [200, { result: { d: { allowed: true }, unknown: { allowed: true } } }];

      const response = await merged(client);

      expect(response.result.map((r) => [r.correlationId, r.allowed, r.error?.message])).toEqual([
        ["a", false, "No result returned for correlation_id (merged-1)"],
        ["b", false, "No result returned for correlation_id (merged-1)"],
        ["c", false, "No result returned for correlation_id (merged-1)"],
        ["d", true, undefined],
      ]);
    });

    it("are for the checks passed in, even if the caller empties its array while the call waits", async () => {
      const { client } = newClient();
      const items = checks();

      const pending = merged(client, items);
      items.length = 0;
      const response = await pending;

      expect(response.checksSent).toBe(2);
      expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([["a", true], ["b", true], ["c", true], ["d", false]]);
    });

    it("send each check as it was when the call started, even if the caller changes it during the model read", async () => {
      const { client } = newClient();
      const items = checks();
      server.modelReply = () => {
        items[0].context = { ip: "10.0.0.2" };
        items[3].relation = "viewer";
        return [200, { authorization_model: MODEL }];
      };

      const response = await merged(client, items);

      expect(server.sentChecks).toEqual(MERGED);
      expect(server.sent[0].checks.map((item) => item.context)).toEqual([undefined, undefined]);
      expect(response.result[0].request).toBe(items[0]);
    });

    for (const moment of ["the model read", "the send"] as const) {
      it(`keep the IDs that were validated and sent when the caller changes them during ${moment}`, async () => {
        const { client } = newClient();
        const items = checks();
        const changeIds = () => {
          items[0].correlationId = "changed";
          // A repeat of another check's ID.
          items[3].correlationId = "b";
        };
        if (moment === "the model read") {
          server.modelReply = () => {
            changeIds();
            return [200, { authorization_model: MODEL }];
          };
        } else {
          server.batchCheckReply = (request) => {
            changeIds();
            return [200, {
              result: Object.fromEntries(request.checks.map((item) =>
                [item.correlation_id, { allowed: item.tuple_key.relation === "viewer" }])),
            }];
          };
        }

        const response = await merged(client, items);

        expect(server.sentChecks).toEqual(MERGED);
        expect(response.result.map((r) => [r.correlationId, r.allowed])).toEqual([
          ["a", true],
          ["b", true],
          ["c", true],
          ["d", false],
        ]);
        expect(response.result[3].request).toBe(items[3]);
      });
    }

    it("keep the request of each check", async () => {
      const { client } = newClient();
      const items = checks();

      const response = await merged(client, items);

      expect(response.result.map((r) => r.request)).toEqual(items);
      expect(response.result[2].request).toBe(items[2]);
    });

    it("come from requests sent with the consistency option", async () => {
      const { client } = newClient();

      await merged(client, checks(), { consistency: ConsistencyPreference.HigherConsistency });

      expect(server.sent[0].consistency).toBe(ConsistencyPreference.HigherConsistency);
    });
  });

  describe("a failed request", () => {
    it("fails the call, and counts the checks it sent", async () => {
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      server.batchCheckReply = () => [400, { code: "validation_error", message: "invalid" }];

      expect(await rejection(merged(client))).toBeInstanceOf(FgaApiValidationError);

      expect(counters("fga-client.batch_check.checks_requested").map((c) => c.value)).toEqual([4]);
      expect(counters("fga-client.batch_check.checks_sent").map((c) => c.value)).toEqual([2]);
    });

    it("doesn't count checks that never reached the server because the token renewal failed", async () => {
      const client = newClientWithToken();
      const counters = countersRecorded(client["configuration"]);
      // Expires within the SDK's renewal buffer, so every request gets a new token.
      server.tokenReply = () => [200, { access_token: "token", expires_in: 1 }];
      await merged(client);
      server.tokenReply = () => [401, {}];
      const sentBefore = server.sent.length;

      expect(await rejection(merged(client))).toBeInstanceOf(FgaApiAuthenticationError);

      expect(server.sent.length).toBe(sentBefore);
      expect(counters("fga-client.model_cache.lookup").map((c) => c.attributes[TelemetryAttribute.FgaClientModelCacheResult]))
        .toEqual(["miss", "hit"]);
      expect(counters("fga-client.batch_check.checks_requested").map((c) => c.value)).toEqual([4, 4]);
      expect(counters("fga-client.batch_check.checks_sent").map((c) => c.value)).toEqual([2]);
    });

    it("doesn't count checks whose request got no answer", async () => {
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      nock.cleanAll();
      nock(BASE_PATH).post(`/stores/${STORE_ID}/batch-check`).replyWithError("connection reset");
      server = new FakeServer();

      expect(await rejection(merged(client, checks(), { retryParams: { maxRetry: 0 } }))).toBeInstanceOf(FgaError);

      expect(counters("fga-client.batch_check.checks_requested").map((c) => c.value)).toEqual([4]);
      expect(counters("fga-client.batch_check.checks_sent")).toHaveLength(0);
    });

    const lastAttempts: [string, ("reset" | Reply | "results")[], number[]][] = [
      ["a 500 and then results", [[500, {}], "results"], [2]],
      ["a 500 and then a connection reset", [[500, {}], "reset"], []],
      ["a connection reset and then a 400", ["reset", [400, { code: "validation_error", message: "invalid" }]], [2]],
    ];
    for (const [name, attempts, counted] of lastAttempts) {
      it(`counts the checks only if the last attempt got a response: ${name}`, async () => {
        const { client, configuration } = newClient();
        const counters = countersRecorded(configuration);
        nock.cleanAll();
        nock(BASE_PATH).get(`/stores/${STORE_ID}/authorization-models/${MODEL_ID}`).reply(200, { authorization_model: MODEL });
        for (const attempt of attempts) {
          const reply = nock(BASE_PATH).post(`/stores/${STORE_ID}/batch-check`);
          if (attempt === "reset") {
            reply.replyWithError("connection reset");
          } else if (attempt === "results") {
            reply.reply(async (request: Request) => allowAll(await request.json() as BatchCheckRequest));
          } else {
            reply.reply(attempt[0], attempt[1]);
          }
        }

        await merged(client, checks(), { retryParams: { maxRetry: 1, minWaitInMs: 1 } }).catch(() => undefined);

        expect(nock.isDone()).toBe(true);
        expect(counters("fga-client.batch_check.checks_sent").map((c) => c.value)).toEqual(counted);
      });
    }

    it("stops the requests after it, which aren't counted as sent", async () => {
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      server.batchCheckReply = () => [400, { code: "validation_error", message: "invalid" }];

      const error = await rejection(merged(client, checks(), { maxBatchSize: 1, maxParallelRequests: 1 }));

      expect(error).toBeInstanceOf(FgaApiValidationError);
      expect(server.sent).toHaveLength(1);
      expect(counters("fga-client.batch_check.checks_requested").map((c) => c.value)).toEqual([4]);
      expect(counters("fga-client.batch_check.checks_sent").map((c) => c.value)).toEqual([1]);
    });
  });

  describe("telemetry", () => {
    it("records the lookups and how many checks were requested and sent", async () => {
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      const attributes = {
        [TelemetryAttribute.FgaClientRequestStoreId]: STORE_ID,
        [TelemetryAttribute.FgaClientRequestModelId]: MODEL_ID,
      };

      await merged(client);
      await merged(client, checks().slice(0, 3));

      expect(counters("fga-client.model_cache.lookup")).toEqual([
        { value: 1, attributes: { ...attributes, [TelemetryAttribute.FgaClientModelCacheResult]: "miss" } },
        { value: 1, attributes: { ...attributes, [TelemetryAttribute.FgaClientModelCacheResult]: "hit" } },
      ]);
      expect(counters("fga-client.batch_check.checks_requested")).toEqual([
        { value: 4, attributes },
        { value: 3, attributes },
      ]);
      expect(counters("fga-client.batch_check.checks_sent")).toEqual([
        { value: 2, attributes },
        { value: 1, attributes },
      ]);
      expect(counters("fga-client.batch_check.merge_fallback")).toHaveLength(0);
    });

    it("counts the checks sent per request", async () => {
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);

      const response = await merged(client, checks(), { maxBatchSize: 1 });

      expect(response.checksSent).toBe(2);
      expect(counters("fga-client.batch_check.checks_sent").map((c) => c.value)).toEqual([1, 1]);
    });

    it("records a fallback with the status of the failed read", async () => {
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);
      server.modelReply = () => [429, {}];

      await merged(client);

      expect(counters("fga-client.batch_check.merge_fallback")).toEqual([{
        value: 1,
        attributes: {
          [TelemetryAttribute.FgaClientRequestStoreId]: STORE_ID,
          [TelemetryAttribute.FgaClientRequestModelId]: MODEL_ID,
          [TelemetryAttribute.HttpResponseStatusCode]: 429,
        },
      }]);
    });

    it("records nothing with the option off", async () => {
      const { client, configuration } = newClient();
      const counters = countersRecorded(configuration);

      await client.batchCheck({ checks: checks() });

      for (const name of [
        "fga-client.model_cache.lookup",
        "fga-client.batch_check.checks_requested",
        "fga-client.batch_check.checks_sent",
        "fga-client.batch_check.merge_fallback",
      ]) {
        expect(counters(name)).toHaveLength(0);
      }
    });
  });
});
