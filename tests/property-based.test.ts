import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { describe, it, mock } from "node:test";
import { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from "axios";
import fc from "fast-check";

import { attemptHttpRequest } from "../common";
import { GetDefaultRetryParams } from "../configuration";
import SdkConstants from "../constants";
import { FgaApiError } from "../errors";
import { parseNDJSONStream } from "../streaming";
import { OPENFGA_API_URL, OPENFGA_STORE_ID } from "./helpers/default-config";
import { expect } from "./helpers/expect";

const requestPath = `/stores/${OPENFGA_STORE_ID}/check`;
const requestUrl = `${OPENFGA_API_URL}${requestPath}`;

function httpError(status: number, data: unknown, headers: Record<string, string> = {}, config: object = {}): AxiosError {
  const requestConfig = { url: requestUrl, method: "post", ...config } as InternalAxiosRequestConfig;
  return new AxiosError(`Request failed with status code ${status}`, "ERR_BAD_RESPONSE", requestConfig, { path: requestPath }, {
    status,
    statusText: "",
    headers,
    data,
    config: requestConfig,
  });
}

function splitAt(bytes: Buffer, cuts: number[]): Buffer[] {
  const offsets = [...new Set(cuts.map(cut => cut % (bytes.length + 1)))].sort((a, b) => a - b);
  return [0, ...offsets].map((start, i) => bytes.subarray(start, offsets[i] ?? bytes.length));
}

describe("parseNDJSONStream", () => {
  it("yields every record in order, however the response body is chunked", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.json({ stringUnit: "binary" })),
      fc.constantFrom("\n", "\r\n", "\n\n"),
      fc.boolean(),
      fc.array(fc.nat()),
      async (records, separator, trailingSeparator, cuts) => {
        const body = Buffer.from(records.join(separator) + (trailingSeparator ? separator : ""));

        const parsed: unknown[] = [];
        for await (const value of parseNDJSONStream(Readable.from(splitAt(body, cuts)))) {
          parsed.push(value);
        }

        expect(parsed).toEqual(records.map(record => JSON.parse(record)));
      },
    ));
  });
});

describe("attemptHttpRequest", () => {
  it("waits within the documented bounds whatever Retry-After the server sends", async () => {
    const retryableStatus = fc.oneof(fc.constant(429), fc.integer({ min: 500, max: 599 }).filter(status => status !== 501));
    const retryAfter = fc.oneof(
      fc.integer({ min: -60, max: 3600 }).map(String),
      fc.integer({ min: -60, max: 3600 }).map(seconds => new Date(Date.now() + seconds * 1000).toUTCString()),
      fc.string(),
    );

    await fc.assert(fc.asyncProperty(retryableStatus, retryAfter, async (status, retryAfterValue) => {
      const delays: number[] = [];
      // Record the backoff instead of sleeping through it.
      const setTimeoutMock = mock.method(global, "setTimeout", ((callback: () => void, delayMs: number) => {
        delays.push(delayMs);
        callback();
        return {} as NodeJS.Timeout;
      }) as typeof setTimeout);

      try {
        let attempts = 0;
        const axios = (async () => {
          if (attempts++ === 0) {
            throw httpError(status, {}, { "retry-after": retryAfterValue });
          }
          return { status: 200, data: {} };
        }) as unknown as AxiosInstance;

        await attemptHttpRequest({ url: requestUrl }, GetDefaultRetryParams(), axios);
      } finally {
        setTimeoutMock.mock.restore();
      }

      expect(delays).toHaveLength(1);
      assert.ok(
        delays[0] >= SdkConstants.DefaultMinWaitInMs && delays[0] <= SdkConstants.RetryHeaderMaxAllowableDurationInSec * 1000,
        `waited ${delays[0]}ms`,
      );
    }));
  });
});

describe("FgaApiError", () => {
  it("redacts every form field except the allow-listed ones", () => {
    const allowedFields = ["grant_type", "client_id", "audience", "scope"];
    const fieldName = fc.oneof(fc.constantFrom(...allowedFields, "client_secret", "client_assertion"), fc.string());

    fc.assert(fc.property(fc.array(fc.tuple(fieldName, fc.string())), (fields) => {
      const body = new URLSearchParams(fields).toString();
      const error = new FgaApiError(httpError(401, {}, {}, {
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        data: body,
      }));

      expect([...new URLSearchParams(error.requestData)]).toEqual(
        [...new URLSearchParams(body)].map(([name, value]) => [name, allowedFields.includes(name) ? value : "[REDACTED]"]),
      );
    }));
  });
});
