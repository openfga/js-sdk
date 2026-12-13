import { Readable } from "node:stream";
import { describe, it, mock } from "node:test";
import { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from "axios";
import fc from "fast-check";

import { attemptHttpRequest } from "../common";
import { GetDefaultRetryParams } from "../configuration";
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
  it("waits exactly as long as an integer Retry-After of 1 to 1800 seconds asks", async () => {
    const retryableStatus = fc.oneof(fc.constant(429), fc.integer({ min: 500, max: 599 }).filter(status => status !== 501));

    await fc.assert(fc.asyncProperty(retryableStatus, fc.integer({ min: 1, max: 1800 }), async (status, seconds) => {
      const delays: number[] = [];
      // Record the wait instead of sleeping through it.
      const setTimeoutMock = mock.method(global, "setTimeout", ((callback: () => void, delayMs: number) => {
        delays.push(delayMs);
        callback();
        return {} as NodeJS.Timeout;
      }) as typeof setTimeout);

      try {
        let attempts = 0;
        const axios = (async () => {
          if (attempts++ === 0) {
            throw httpError(status, {}, { "retry-after": String(seconds) });
          }
          return { status: 200, data: {} };
        }) as unknown as AxiosInstance;

        await attemptHttpRequest({ url: requestUrl }, GetDefaultRetryParams(), axios);
      } finally {
        setTimeoutMock.mock.restore();
      }

      expect(delays).toEqual([seconds * 1000]);
    }));
  });
});

describe("FgaApiError", () => {
  const allowedFields = ["grant_type", "client_id", "audience", "scope"];
  const fieldName = fc.oneof(fc.constantFrom(...allowedFields, "client_secret", "client_assertion"), fc.string());
  const formEncoded = { "Content-Type": "application/x-www-form-urlencoded" };

  it("redacts every form field except the allow-listed ones", () => {
    fc.assert(fc.property(fc.array(fc.tuple(fieldName, fc.string())), (fields) => {
      const body = new URLSearchParams(fields).toString();
      const error = new FgaApiError(httpError(401, {}, {}, { headers: formEncoded, data: body }));

      expect([...new URLSearchParams(error.requestData)]).toEqual(
        [...new URLSearchParams(body)].map(([name, value]) => [name, allowedFields.includes(name) ? value : "[REDACTED]"]),
      );
    }));
  });

  it("keeps only the allow-listed fields of a token request object", () => {
    fc.assert(fc.property(fc.array(fc.tuple(fieldName, fc.string())), (fields) => {
      const data = Object.fromEntries(fields);
      const error = new FgaApiError(httpError(401, {}, {}, { headers: formEncoded, data }));

      for (const name of allowedFields.filter(name => name in data)) {
        expect(error.requestData[name]).toBe(data[name]);
      }
      // Any other field that remains is redacted ("__proto__" cannot be assigned, so it is dropped).
      for (const [name, value] of Object.entries(error.requestData)) {
        expect(value).toBe(allowedFields.includes(name) ? data[name] : "[REDACTED]");
      }
    }));
  });
});
