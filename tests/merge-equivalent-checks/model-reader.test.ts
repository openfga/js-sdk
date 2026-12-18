import axios from "axios";
import type { AxiosError } from "axios";
import nock from "nock";
import { afterEach, describe, it, mock } from "node:test";

import {
  DEFAULT_FAILURE_WINDOW_MS,
  MAX_FAILURE_WINDOW_MS,
  modelReadFailsCall,
  modelReadFailureWindow,
  modelReadTimeout,
  readAuthorizationModel,
  TokenRequestError,
  warnModelReadFailed,
} from "../../merge-equivalent-checks/model-reader";
import {
  AuthorizationModel,
  CredentialsMethod,
  FgaApiAuthenticationError,
  FgaApiInternalError,
  FgaApiNotFoundError,
  FgaApiRateLimitExceededError,
  FgaApiValidationError,
  FgaError,
  OpenFgaClient,
} from "../../index";
import { baseConfig, defaultConfiguration } from "../helpers";
import { OPENFGA_API_TOKEN_ISSUER } from "../helpers/default-config";
import { expect } from "../helpers/expect";
import { expireRequestTimeouts, skipRetryWaits } from "../helpers/timers";

const BASE_PATH = defaultConfiguration.getBasePath();
const STORE_ID = baseConfig.storeId!;
const MODEL_ID = baseConfig.authorizationModelId!;
const OTHER_STORE_ID = "01HVMMBCMGZNT3SED4Z17ECXCA";
const MODEL_PATH = `/stores/${STORE_ID}/authorization-models/${MODEL_ID}`;
const MODEL: AuthorizationModel = { id: MODEL_ID, schema_version: "1.1", type_definitions: [{ type: "user" }] };

function clientWithoutCredentials(): OpenFgaClient {
  return new OpenFgaClient({ ...baseConfig, credentials: { method: CredentialsMethod.None } });
}

// Counts model reads, so a retry would show up as a second read.
function modelReadReplies(status: number, body: object = {}) {
  const reads = { count: 0 };
  nock(BASE_PATH).get(MODEL_PATH).times(5).reply(() => {
    reads.count++;
    return [status, body];
  });
  return reads;
}

async function readError(client: OpenFgaClient): Promise<unknown> {
  try {
    await readAuthorizationModel(client.api, STORE_ID, MODEL_ID);
  } catch (error) {
    return error;
  }
  throw new Error("the read didn't fail");
}

// Some tests leave replies for retries that must not happen.
function cleanUpReplies() {
  afterEach(() => {
    mock.restoreAll();
    nock.cleanAll();
  });
}


describe("readAuthorizationModel", () => {
  cleanUpReplies();

  it("reads the model from the given store with the given headers, and doesn't change them", async () => {
    const client = clientWithoutCredentials();
    const headers = { "X-Custom": "1" };
    nock(BASE_PATH)
      .get(`/stores/${OTHER_STORE_ID}/authorization-models/${MODEL_ID}`)
      .matchHeader("X-Custom", "1")
      .reply(200, { authorization_model: MODEL });

    const model = await readAuthorizationModel(client.api, OTHER_STORE_ID, MODEL_ID, headers);

    expect(model).toEqual(MODEL);
    expect(headers).toEqual({ "X-Custom": "1" });
  });

  for (const [name, status, errorType] of [
    ["a 429", 429, FgaApiRateLimitExceededError],
    ["a 500", 500, FgaApiInternalError],
  ] as const) {
    it(`sends the read once on ${name}, even when the client retries`, async () => {
      const client = new OpenFgaClient({
        ...baseConfig,
        credentials: { method: CredentialsMethod.None },
        retryParams: { maxRetry: 3, minWaitInMs: 1 },
      });
      const reads = modelReadReplies(status);

      const error = await readError(client);

      expect(error).toBeInstanceOf(errorType);
      expect(reads.count).toBe(1);
    });
  }

  it("sends the read once on a network error", async () => {
    const client = clientWithoutCredentials();
    const reads = { count: 0 };
    nock(BASE_PATH).get(MODEL_PATH).times(5).replyWithError("connection reset")
      .on("request", () => reads.count++);

    const error = await readError(client);

    expect(error).toBeInstanceOf(FgaError);
    expect(reads.count).toBe(1);
  });

  it("ends a read that never answers, even when the caller's axios instance has no timeout", async () => {
    const client = new OpenFgaClient({ ...baseConfig, credentials: { method: CredentialsMethod.None } }, axios.create());
    nock(BASE_PATH).get(MODEL_PATH).reply(() => new Promise(() => undefined));
    expireRequestTimeouts();

    const error = await readError(client);

    expect(error).toBeInstanceOf(FgaError);
    expect((error as Error).message).toMatch(/timeout of 10000ms exceeded/);
    expect(modelReadFailsCall(error)).toBe(false);
  });

  it("fails when the response has no model", async () => {
    const client = clientWithoutCredentials();
    modelReadReplies(200, {});

    const error = await readError(client);

    expect(error).toBeInstanceOf(FgaError);
    expect((error as Error).message).toBe("The authorization model response is empty");
  });

  it("shares the access token of the client's API", async () => {
    const client = new OpenFgaClient(baseConfig);
    const tokens = nock(`https://${OPENFGA_API_TOKEN_ISSUER}`)
      .post("/oauth/token")
      .reply(200, { access_token: "token", expires_in: 3600 });
    nock(BASE_PATH)
      .get(MODEL_PATH)
      .matchHeader("Authorization", "Bearer token")
      .reply(200, { authorization_model: MODEL });
    nock(BASE_PATH)
      .post(`/stores/${STORE_ID}/check`)
      .matchHeader("Authorization", "Bearer token")
      .reply(200, { allowed: true });

    await readAuthorizationModel(client.api, STORE_ID, MODEL_ID);
    await client.check({ user: "user:anne", relation: "viewer", object: "document:1" });

    expect(tokens.isDone()).toBe(true);
  });

  for (const [name, reply, errorType] of [
    ["a 500", (scope: nock.Interceptor) => scope.reply(500, {}), FgaApiAuthenticationError],
    ["a 429", (scope: nock.Interceptor) => scope.reply(429, {}), FgaApiAuthenticationError],
    ["a 401", (scope: nock.Interceptor) => scope.reply(401, {}), FgaApiAuthenticationError],
    ["a network error", (scope: nock.Interceptor) => scope.replyWithError("connection reset"), FgaError],
  ] as const) {
    it(`tags the token request error on ${name}, and doesn't read the model`, async () => {
      skipRetryWaits();
      const client = new OpenFgaClient(baseConfig);
      const tokenRequests = { count: 0 };
      reply(nock(`https://${OPENFGA_API_TOKEN_ISSUER}`).post("/oauth/token").times(10))
        .on("request", () => tokenRequests.count++);
      const reads = modelReadReplies(200, { authorization_model: MODEL });

      const error = await readError(client);

      expect(error).toBeInstanceOf(TokenRequestError);
      expect((error as TokenRequestError).error).toBeInstanceOf(errorType);
      expect(modelReadFailsCall(error)).toBe(true);
      expect(reads.count).toBe(0);
      // The token request keeps its own retries.
      expect(tokenRequests.count).toBe(name === "a 401" ? 1 : 4);
    });
  }
});

describe("warnModelReadFailed", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it("names the status of a failed read, or else its error, even one that isn't an Error", () => {
    const warn = mock.method(console, "warn", () => undefined);

    warnModelReadFailed(new FgaError("socket hang up"), STORE_ID, MODEL_ID);
    warnModelReadFailed("socket hang up", STORE_ID, MODEL_ID);

    const message = `mergeEquivalentChecks: couldn't read authorization model ${MODEL_ID} in store ${STORE_ID} ` +
      "(error: socket hang up). Sending checks unmerged.";
    expect(warn.mock.calls.map((call) => call.arguments[0])).toEqual([message, message]);
  });
});

describe("modelReadTimeout", () => {
  for (const [name, baseOptions, instance, timeout] of [
    ["the axios instance's timeout", undefined, axios.create({ timeout: 1234 }), 1234],
    ["the timeout in baseOptions, which other requests use first", { timeout: 50 }, axios.create({ timeout: 1234 }), 50],
    ["the SDK's default without a timeout", undefined, axios.create(), 10000],
    ["the SDK's default for a timeout of 0, which means none", { timeout: 0 }, axios.create({ timeout: 0 }), 10000],
  ] as const) {
    it(`is ${name}`, () => {
      expect(modelReadTimeout(baseOptions, instance)).toBe(timeout);
    });
  }
});

describe("modelReadFailsCall", () => {
  cleanUpReplies();

  for (const [name, status, body, errorType, failsCall] of [
    ["the model doesn't exist", 400, { code: "authorization_model_not_found", message: "not found" }, FgaApiValidationError, true],
    ["the store doesn't exist", 404, { code: "store_id_not_found", message: "not found" }, FgaApiNotFoundError, true],
    ["the credentials are rejected", 401, {}, FgaApiAuthenticationError, true],
    ["the credentials can't read the model", 403, {}, FgaApiAuthenticationError, true],
    ["another validation error", 400, { code: "validation_error", message: "invalid" }, FgaApiValidationError, false],
    ["another not found error", 404, { code: "undefined_endpoint", message: "not found" }, FgaApiNotFoundError, false],
    ["the read is rate limited", 429, {}, FgaApiRateLimitExceededError, false],
    ["the server fails", 500, {}, FgaApiInternalError, false],
    ["the response has no model", 200, {}, FgaError, false],
  ] as const) {
    it(`is ${failsCall} when ${name}`, async () => {
      modelReadReplies(status, body);

      const error = await readError(clientWithoutCredentials());

      expect(error).toBeInstanceOf(errorType);
      expect(modelReadFailsCall(error)).toBe(failsCall);
    });
  }

  // A timeout fails the same way: an error without a response.
  it("is false for a network error", async () => {
    nock(BASE_PATH).get(MODEL_PATH).replyWithError("connection reset");

    const error = await readError(clientWithoutCredentials());

    expect(error).toBeInstanceOf(FgaError);
    expect(modelReadFailsCall(error)).toBe(false);
  });

  it("is true for a failed token request and false for anything else", () => {
    expect(modelReadFailsCall(new TokenRequestError(new FgaError("token")))).toBe(true);
    expect(modelReadFailsCall(new Error("boom"))).toBe(false);
    expect(modelReadFailsCall(undefined)).toBe(false);
  });
});

describe("modelReadFailureWindow", () => {
  cleanUpReplies();

  function failedRead(status: number, headers: Record<string, string> = {}, body: object = {}): Promise<unknown> {
    nock(BASE_PATH).get(MODEL_PATH).reply(status, body, headers);
    return readError(clientWithoutCredentials());
  }

  for (const [name, status, headers, window] of [
    ["a 429 with Retry-After in seconds", 429, { "Retry-After": "5" }, 5_000],
    ["a 503 with a Retry-After over the cap", 503, { "Retry-After": "600" }, MAX_FAILURE_WINDOW_MS],
    ["a 429 with Retry-After: 0", 429, { "Retry-After": "0" }, DEFAULT_FAILURE_WINDOW_MS],
    ["a 429 with a negative Retry-After", 429, { "Retry-After": "-5" }, DEFAULT_FAILURE_WINDOW_MS],
    ["a 500 without Retry-After", 500, {}, DEFAULT_FAILURE_WINDOW_MS],
    ["a 429 with a Retry-After that isn't a number or a date", 429, { "Retry-After": "soon" }, DEFAULT_FAILURE_WINDOW_MS],
    ["a 429 with a Retry-After that isn't a whole number", 429, { "Retry-After": "1.5" }, DEFAULT_FAILURE_WINDOW_MS],
  ] as const) {
    it(`is ${window} ms for ${name}`, async () => {
      expect(modelReadFailureWindow(await failedRead(status, headers))).toBe(window);
    });
  }

  it("reads a Retry-After date, and is the default for one that's past", async () => {
    const soon = await failedRead(429, { "Retry-After": "Fri, 18 Dec 2026 12:00:03 GMT" });
    const past = await failedRead(429, { "Retry-After": "Fri, 18 Dec 2026 11:59:00 GMT" });
    mock.method(Date, "now", () => Date.parse("Fri, 18 Dec 2026 12:00:00 GMT"));

    expect(modelReadFailureWindow(soon)).toBe(3_000);
    expect(modelReadFailureWindow(past)).toBe(DEFAULT_FAILURE_WINDOW_MS);
  });

  it("is the default for a read without a response, an API error without headers, or a model that can't be read", async () => {
    nock(BASE_PATH).get(MODEL_PATH).replyWithError("connection reset");
    const withoutHeaders = new FgaApiInternalError({ isAxiosError: true, message: "boom", config: {} } as AxiosError);

    expect(modelReadFailureWindow(await readError(clientWithoutCredentials()))).toBe(DEFAULT_FAILURE_WINDOW_MS);
    expect(withoutHeaders.responseHeader).toBeUndefined();
    expect(modelReadFailureWindow(withoutHeaders)).toBe(DEFAULT_FAILURE_WINDOW_MS);
    expect(modelReadFailureWindow(new TypeError("not a model"))).toBe(DEFAULT_FAILURE_WINDOW_MS);
  });

  it("is 0 for an error that fails the call, even with a Retry-After", async () => {
    const forbidden = await failedRead(403, { "Retry-After": "5" });
    const missing = await failedRead(400, {}, { code: "authorization_model_not_found", message: "not found" });

    expect(modelReadFailureWindow(forbidden)).toBe(0);
    expect(modelReadFailureWindow(missing)).toBe(0);
    expect(modelReadFailureWindow(new TokenRequestError(new FgaError("token")))).toBe(0);
  });
});
