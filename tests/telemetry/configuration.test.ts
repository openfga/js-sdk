import { TelemetryConfiguration, TelemetryMetricConfig } from "../../telemetry/configuration";
import { TelemetryAttribute } from "../../telemetry/attributes";
import { TelemetryMetric } from "../../telemetry/metrics";
import { FgaValidationError } from "../../errors";
import { describe, test } from "node:test";
import { expect } from "../helpers/expect";

describe("TelemetryConfiguration", () => {
  test("should use defaults if not all metrics defined", () => {
    const config = new TelemetryConfiguration({
      [TelemetryMetric.CounterCredentialsRequest]: {},
      [TelemetryMetric.HistogramQueryDuration]: {
        attributes: new Set<TelemetryAttribute>([
          TelemetryAttribute.FgaClientRequestClientId,
          TelemetryAttribute.HttpResponseStatusCode,
          TelemetryAttribute.UrlScheme,
          TelemetryAttribute.HttpRequestMethod,
        ])
      }
    });

    expect(config.metrics?.counterCredentialsRequest?.attributes).toEqual(undefined);
    expect(config.metrics?.histogramQueryDuration?.attributes).toEqual(new Set<TelemetryAttribute>(
      new Set<TelemetryAttribute>([
        TelemetryAttribute.FgaClientRequestClientId,
        TelemetryAttribute.HttpResponseStatusCode,
        TelemetryAttribute.UrlScheme,
        TelemetryAttribute.HttpRequestMethod,
      ])));
    expect(config.metrics?.histogramRequestDuration?.attributes).toEqual(undefined);
  });

  test("should use defaults", () => {
    const config = new TelemetryConfiguration();

    expect(config.metrics?.counterCredentialsRequest?.attributes).toEqual(TelemetryConfiguration.defaultAttributes);
    expect(config.metrics?.histogramQueryDuration?.attributes).toEqual(TelemetryConfiguration.defaultAttributes);
    expect(config.metrics?.histogramRequestDuration?.attributes).toEqual(TelemetryConfiguration.defaultAttributes);
    // histogramHttpRequestDuration is disabled by default due to high cardinality
    expect(config.metrics?.histogramHttpRequestDuration?.attributes).toEqual(undefined);
  });

  test("should be undefined if empty object passed", () => {
    const config = new TelemetryConfiguration({});

    expect(config.metrics?.counterCredentialsRequest?.attributes).toEqual(undefined);
    expect(config.metrics?.histogramQueryDuration?.attributes).toEqual(undefined);
    expect(config.metrics?.histogramRequestDuration?.attributes).toEqual(undefined);
    expect(config.metrics?.histogramHttpRequestDuration?.attributes).toEqual(undefined);
    expect(config.metrics?.counterBatchCheckChecksRequested).toEqual(undefined);
    expect(config.metrics?.counterBatchCheckChecksSent).toEqual(undefined);
    expect(config.metrics?.counterBatchCheckMergeFallback).toEqual(undefined);
    expect(config.metrics?.counterModelCacheLookup).toEqual(undefined);
  });

  describe("batch check merge metrics", () => {
    const mergeMetrics = [
      TelemetryMetric.CounterBatchCheckChecksRequested,
      TelemetryMetric.CounterBatchCheckChecksSent,
      TelemetryMetric.CounterBatchCheckMergeFallback,
      TelemetryMetric.CounterModelCacheLookup,
    ];

    test("should be on by default, with the model cache result", () => {
      const config = new TelemetryConfiguration();

      for (const metric of mergeMetrics) {
        expect(config.metrics?.[metric]?.attributes).toEqual(TelemetryConfiguration.defaultAttributes);
      }
      expect(TelemetryConfiguration.defaultAttributes.has(TelemetryAttribute.FgaClientModelCacheResult)).toBe(true);
      expect(TelemetryConfiguration.validAttributes.has(TelemetryAttribute.FgaClientModelCacheResult)).toBe(true);
    });

    test("should keep the configured attributes", () => {
      const attributes = new Set<TelemetryAttribute>([TelemetryAttribute.FgaClientModelCacheResult]);
      const config = new TelemetryConfiguration(Object.fromEntries(mergeMetrics.map(metric => [metric, { attributes }])));

      for (const metric of mergeMetrics) {
        expect(config.metrics?.[metric]?.attributes).toEqual(attributes);
      }
      config.ensureValid();
    });

    test("should reject an invalid attribute", () => {
      for (const metric of mergeMetrics) {
        const config = new TelemetryConfiguration({
          [metric]: { attributes: new Set(["not-an-attribute" as TelemetryAttribute]) },
        });

        expect(() => config.ensureValid()).toThrow(FgaValidationError);
      }
    });
  });

  test("should still reject an invalid attribute on the existing metrics", () => {
    for (const metric of [
      TelemetryMetric.CounterCredentialsRequest,
      TelemetryMetric.HistogramRequestDuration,
      TelemetryMetric.HistogramQueryDuration,
      TelemetryMetric.HistogramHttpRequestDuration,
    ]) {
      const config = new TelemetryConfiguration({
        [metric]: { attributes: new Set(["not-an-attribute" as TelemetryAttribute]) },
      });

      expect(() => config.ensureValid()).toThrow(FgaValidationError);
    }
  });
});
