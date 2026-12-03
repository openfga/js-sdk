import { TelemetryCounters } from "../../telemetry/counters";
import { describe, test } from "node:test";
import { expect } from "../helpers/expect";

describe("TelemetryCounters", () => {
  test("should have correct counter details", () => {
    expect(TelemetryCounters.credentialsRequest.name).toBe("fga-client.credentials.request");
    expect(TelemetryCounters.credentialsRequest.unit).toBe("milliseconds");
    expect(TelemetryCounters.credentialsRequest.description).toBe("The number of times an access token is requested.");
  });

  test("should name the batch check merge counters like the other SDKs", () => {
    expect(TelemetryCounters.batchCheckChecksRequested.name).toBe("fga-client.batch_check.checks_requested");
    expect(TelemetryCounters.batchCheckChecksSent.name).toBe("fga-client.batch_check.checks_sent");
    expect(TelemetryCounters.batchCheckMergeFallback.name).toBe("fga-client.batch_check.merge_fallback");
    expect(TelemetryCounters.modelCacheLookup.name).toBe("fga-client.model_cache.lookup");
  });
});
