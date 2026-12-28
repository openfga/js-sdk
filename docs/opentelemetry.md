# OpenTelemetry

This SDK produces [metrics](https://opentelemetry.io/docs/concepts/signals/metrics/) using [OpenTelemetry](https://opentelemetry.io/) to allow you to view data such as request timings. These metrics also include attributes for the model and store ID and the API called to allow you to build reporting.

When an OpenTelemetry SDK instance is configured, the metrics will be exported and sent to the collector configured as part of your application's configuration. If you are not using OpenTelemetry, the metric functionality is a no-op and the events are never sent.

In cases when metrics events are sent, they will not be viewable outside of infrastructure configured in your application, and are never available to the OpenFGA team or contributors.

## Metrics

### Supported Metrics

| Metric Name                        | Type      | Enabled by default | Description                                                                     |
|------------------------------------|-----------|--------------------|---------------------------------------------------------------------------------|
| `fga-client.request.duration`      | Histogram | Yes                | The total request time for FGA requests                                         |
| `fga-client.query.duration`        | Histogram | Yes                | The amount of time the FGA server took to process the request                   |
| `fga-client.http_request.duration` | Histogram | No                 | The time for a single HTTP request to complete (including retries)              |
| `fga-client.credentials.request`   | Counter   | Yes                | The total number of times a new token was requested when using ClientCredentials|

### Supported attributes

| Attribute Name                 |  Type     | Enabled by default | Description                                                                         |
|--------------------------------|-----------|--------------------|-------------------------------------------------------------------------------------|
| `fga-client.response.model_id` | `string`  | Yes                | The authorization model ID that the FGA server used                                 |
| `fga-client.request.method`    | `string`  | Yes                | The FGA method/action that was performed                                            |
| `fga-client.request.store_id`  | `string`  | Yes                | The store ID that was sent as part of the request                                   |
| `fga-client.request.model_id`  | `string`  | Yes                | The authorization model ID that was sent as part of the request, if any             |
| `fga-client.request.client_id` | `string`  | Yes                | The client ID associated with the request, if any                                   |
| `fga-client.user`              | `string`  | No                 | The user that is associated with the action of the request for check and list users |
| `http.response.status_code`    | `int`     | Yes                | The status code of the response                                                     |
| `http.request.method`          | `string`  | No                 | The HTTP method for the request                                                     |
| `http.host`                    | `string`  | Yes                | Host identifier of the origin the request was sent to                               |
| `user_agent.original`          | `string`  | Yes                | The user agent used in the query                                                    |
| `url.full`                     | `string`  | No                 | The full URL of the request                                                         |
| `url.scheme`                   | `string`  | No                 | HTTP Scheme of the request (http/https)                                             |
| `http.request.resend_count`    | `int`     | Yes                | The number of retries attempted                                                     |
| `http.client.request.duration` | `int`     | No                 | SDK elapsed time in milliseconds, including retries for API calls (see below)        |
| `http.server.request.duration` | `int`     | No                 | Server processing time in milliseconds from the `fga-query-duration-ms` header         |

For `fga-client.credentials.request`, the SDK starts timing after the token request and its retries finish. The `http.client.request.duration` attribute on this counter excludes token request latency.

## Default attributes

Not all attributes are enabled by default.

Some attributes, like `fga-client.user` have been disabled by default due to their high cardinality, which may result in very high costs when using some SaaS metric collectors. If you expect high cardinality for a specific attribute, you can disable it by updating the telemetry configuration accordingly.

Similarly, the `fga-client.http_request.duration` metric is disabled by default because it tracks every individual HTTP request (including each retry attempt), which can generate a high volume of telemetry data and result in increased costs. You can enable it explicitly in your configuration if you need granular per-request metrics.

## Choosing metrics

Omit `telemetry.metrics` to use the default metrics and their default attributes. When you supply a `metrics` object, the SDK disables any metric you omit. An empty object (`metrics: {}`) disables all metrics.

If you omit `attributes` from a histogram entry, the SDK records the histogram without attributes. If you omit `attributes` from `counterCredentialsRequest`, the SDK skips the counter entirely. Use `counterCredentialsRequest: { attributes: new Set() }` to record the counter without attributes.

Setting only `histogramQueryDuration` disables the request duration histogram and the credentials counter. To customize query duration while keeping the other defaults, copy the default metrics before overriding that entry.

```javascript
const { TelemetryConfiguration, TelemetryAttribute } = require("@openfga/sdk");

const telemetry = {
  metrics: {
    ...new TelemetryConfiguration().metrics,
    histogramQueryDuration: {
      attributes: new Set([TelemetryAttribute.FgaClientRequestStoreId]),
    },
  },
};
```

Pass `telemetry` to `OpenFgaClient`. The example below shows how to set the attributes for each metric explicitly.

```javascript
// define desired telemetry options
const telemetryConfig = {
  metrics: {
    counterCredentialsRequest: {
      attributes: new Set([
        TelemetryAttribute.UrlScheme,
        TelemetryAttribute.UserAgentOriginal,
        TelemetryAttribute.HttpRequestMethod,
        TelemetryAttribute.FgaClientRequestClientId,
        TelemetryAttribute.FgaClientRequestStoreId,
        TelemetryAttribute.FgaClientRequestModelId,
        TelemetryAttribute.HttpRequestResendCount,
      ])
    },
    histogramRequestDuration: {
      attributes: new Set([
        TelemetryAttribute.HttpResponseStatusCode,
        TelemetryAttribute.UserAgentOriginal,
        TelemetryAttribute.FgaClientRequestMethod,
        TelemetryAttribute.FgaClientRequestClientId,
        TelemetryAttribute.FgaClientRequestStoreId,
        TelemetryAttribute.FgaClientRequestModelId,
        TelemetryAttribute.HttpRequestResendCount,
      ])
    },
    histogramQueryDuration: {
      attributes: new Set([
        TelemetryAttribute.HttpResponseStatusCode,
        TelemetryAttribute.UserAgentOriginal,
        TelemetryAttribute.FgaClientRequestMethod,
        TelemetryAttribute.FgaClientRequestClientId,
        TelemetryAttribute.FgaClientRequestStoreId,
        TelemetryAttribute.FgaClientRequestModelId,
        TelemetryAttribute.HttpRequestResendCount,
      ])
    },
    // Optional: Enable per-HTTP-request metrics (disabled by default due to high cardinality)
    // histogramHttpRequestDuration: {
    //   attributes: new Set([
    //     TelemetryAttribute.HttpHost,
    //     TelemetryAttribute.HttpResponseStatusCode,
    //     TelemetryAttribute.HttpRequestMethod,
    //     TelemetryAttribute.UserAgentOriginal,
    //   ])
    // }
  }
};

const fgaClient = new OpenFgaClient({
  apiUrl: process.env.FGA_API_URL,
  storeId: process.env.FGA_STORE_ID,
  authorizationModelId: process.env.FGA_MODEL_ID,
  credentials,
  telemetry: telemetryConfig,
});

```

## Example

There is an [example project](https://github.com/openfga/js-sdk/blob/main/example/opentelemetry) that provides some guidance on how to configure OpenTelemetry available in the examples directory.
