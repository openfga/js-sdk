import { FgaApiAuthenticationError, FgaApiError } from "../errors";
import { TelemetryAttribute, TelemetryAttributes } from "../telemetry/attributes";
import type { TelemetryConfiguration } from "../telemetry/configuration";
import { TelemetryCounter, TelemetryCounters } from "../telemetry/counters";
import { TelemetryMetric } from "../telemetry/metrics";

/**
 * Records the metrics of one batchCheck call with `mergeEquivalentChecks` on. They have the store and model IDs,
 * and never users, objects or context.
 */
export class MergeMetrics {
  private readonly attributes: Record<string, string>;

  constructor(private readonly telemetry: TelemetryConfiguration, storeId: string, authorizationModelId: string) {
    this.attributes = {
      [TelemetryAttribute.FgaClientRequestStoreId]: storeId,
      [TelemetryAttribute.FgaClientRequestModelId]: authorizationModelId,
    };
  }

  modelCacheLookup(hit: boolean): void {
    this.record(TelemetryMetric.CounterModelCacheLookup, TelemetryCounters.modelCacheLookup, 1, {
      [TelemetryAttribute.FgaClientModelCacheResult]: hit ? "hit" : "miss",
    });
  }

  /**
   * @param status - The HTTP status of the failed model read, if there is one
   */
  fallback(status?: number): void {
    this.record(
      TelemetryMetric.CounterBatchCheckMergeFallback,
      TelemetryCounters.batchCheckMergeFallback,
      1,
      status === undefined ? {} : { [TelemetryAttribute.HttpResponseStatusCode]: status },
    );
  }

  checksRequested(count: number): void {
    this.record(TelemetryMetric.CounterBatchCheckChecksRequested, TelemetryCounters.batchCheckChecksRequested, count);
  }

  /**
   * @param count - The checks in a request whose last attempt got an HTTP response from the FGA API
   */
  checksSent(count: number): void {
    this.record(TelemetryMetric.CounterBatchCheckChecksSent, TelemetryCounters.batchCheckChecksSent, count);
  }

  private record(
    metric: TelemetryMetric,
    counter: TelemetryCounter,
    value: number,
    attributes: Record<string, string | number> = {},
  ): void {
    const config = this.telemetry.metrics?.[metric];
    if (!config) {
      return;
    }
    this.telemetry.recorder.counter(
      counter,
      value,
      TelemetryAttributes.prepare({ ...this.attributes, ...attributes }, config.attributes),
    );
  }
}

/**
 * Whether a failed request got an HTTP answer from the FGA API. A failed token request has a status too, but the
 * SDK sets its grant type; a network error or timeout has no status.
 */
export function answeredByApi(error: unknown): boolean {
  return error instanceof FgaApiError && error.statusCode !== undefined
    && !(error instanceof FgaApiAuthenticationError && error.grantType !== undefined);
}
