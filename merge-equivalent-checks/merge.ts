import type { OpenFgaApi } from "../api";
import type { BatchCheckItem, BatchCheckSingleResult } from "../apiModel";
import type { ClientBatchCheckItem, ClientBatchCheckSingleResponse } from "../client";
import { FgaValidationError } from "../errors";
// Resolve, which groups the checks: a pinned copy of openfga/language's pkg/js/util/equivalent-checks (see its README).
import { Aliases, Check, Group } from "../internal/equivalent-checks";
import { MergeMetrics } from "./metrics";
import type { ModelLookup } from "./model-cache";
import { callError, modelReadFailsCall, readAuthorizationModel, statusOf, warnModelReadFailed } from "./model-reader";

// Same rule the server applies to BatchCheckItem.correlation_id (`\w` is ASCII only without the `u` flag):
// https://github.com/openfga/api/blob/c0650ce2169bcb39a72d73841fb531c200e32248/openfga/v1/openfga_service.proto#L1447
const CORRELATION_ID_PATTERN = /^[\w\d-]{1,36}$/;

/**
 * Whether the `mergeEquivalentChecks` option is on. Leaving it out or setting it to `null` keeps it off. Any other
 * value that isn't a boolean throws, so `"true"` can't silently leave it off.
 */
export function mergeEquivalentChecksEnabled(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value !== "boolean") {
    throw new FgaValidationError("mergeEquivalentChecks", `mergeEquivalentChecks must be a boolean, got ${typeof value}`);
  }
  return value;
}

/**
 * Returns the model ID, which merging needs. It never falls back to sending unmerged: the mistake is in the
 * caller's setup, so the option would silently never work.
 */
export function requireAuthorizationModelId(authorizationModelId: string | undefined): string {
  if (!authorizationModelId) {
    throw new FgaValidationError("authorizationModelId", "authorizationModelId is required when mergeEquivalentChecks is on");
  }
  return authorizationModelId;
}

/**
 * Checks that every correlation ID passed in matches the API's rule, before anything is sent, so merging can't hide
 * one the server would reject. That's the only check merging adds: missing IDs are generated, and repeats rejected,
 * by assignCorrelationIds as with the option off.
 */
export function validateCorrelationIdFormat(checks: ClientBatchCheckItem[]): void {
  for (const { correlationId } of checks) {
    if (correlationId && (typeof correlationId !== "string" || !CORRELATION_ID_PATTERN.test(correlationId))) {
      throw new FgaValidationError(
        "correlationId",
        `correlationId (${correlationId}) is invalid: it must match ${CORRELATION_ID_PATTERN.source}`,
      );
    }
  }
}

/**
 * Reads a model and works out its aliases, for the model cache. Warns once per failed read that the checks go out
 * unmerged, unless the error fails the call.
 */
export async function readAliases(
  api: OpenFgaApi,
  storeId: string,
  authorizationModelId: string,
  headers?: Record<string, string>,
): Promise<Aliases> {
  try {
    return new Aliases(await readAuthorizationModel(api, storeId, authorizationModelId, headers));
  } catch (error) {
    if (!modelReadFailsCall(error)) {
      warnModelReadFailed(error, storeId, authorizationModelId);
    }
    throw error;
  }
}

/**
 * The checks' fields as JSON sends them, read once. Grouping and sending from this copy sends what was compared.
 * Throws what JSON.stringify throws, as the request would.
 */
export function snapshotChecks(checks: ClientBatchCheckItem[]): ClientBatchCheckItem[] {
  const fields = checks.map(({ user, relation, object, context, contextualTuples, correlationId }) =>
    ({ user, relation, object, context, contextualTuples, correlationId }));
  return JSON.parse(JSON.stringify(fields));
}

/**
 * Groups the checks with the model's aliases, or sends each one unmerged if the model couldn't be read or grouping
 * failed. Throws, before anything is sent, if the call's own model read failed in a way that fails the call.
 */
export function groupChecks(lookup: ModelLookup<Aliases>, checks: ClientBatchCheckItem[], metrics: MergeMetrics): Group[] {
  metrics.modelCacheLookup(lookup.hit);

  let groups: Group[];
  if ("error" in lookup) {
    // BatchCheck would fail too without a token or if the model or store is missing, and falling back on a 401
    // or 403 would hide wrong credentials. A call that joined another call's read sends unmerged instead, so its
    // own credentials decide, as with the option off.
    if (lookup.started && modelReadFailsCall(lookup.error)) {
      throw callError(lookup.error);
    }
    groups = unmerged(checks);
    metrics.fallback(statusOf(lookup.error));
  } else {
    groups = resolve(lookup.value, checks, metrics);
  }

  // Counted before any request, since a request can fail. A call the model read fails has already thrown, so it
  // isn't counted. The checks sent are counted per request.
  metrics.checksRequested(checks.length);
  return groups;
}

/**
 * The checks to send: one per group, built from its first check, with the group's relation and correlation ID.
 */
export function toSentItems(groups: Group[], checks: ClientBatchCheckItem[]): BatchCheckItem[] {
  return groups.map((group) => toBatchCheckItem(checks[group.members[0]], group.relation, group.correlationId));
}

/**
 * Copies each group's result to its checks, with the caller's check as `request` and the ID sent. A group without
 * a result gives its checks an error, never "not allowed". Unknown results are ignored.
 */
export function expand(
  requests: ClientBatchCheckItem[],
  checks: ClientBatchCheckItem[],
  groups: Group[],
  responses: ({ [key: string]: BatchCheckSingleResult } | undefined)[],
): ClientBatchCheckSingleResponse[] {
  // A Map, so a correlation ID like "constructor" can't match something on Object.prototype.
  const results = new Map(responses.flatMap((response) => Object.entries(response ?? {})));
  const expanded = new Array<ClientBatchCheckSingleResponse>(requests.length);

  for (const group of groups) {
    const result = results.get(group.correlationId);
    for (const index of group.members) {
      expanded[index] = {
        allowed: result?.allowed || false,
        request: requests[index],
        correlationId: checks[index].correlationId!,
        error: result ? result.error : { message: `No result returned for correlation_id (${group.correlationId})` },
      };
    }
  }
  return expanded;
}

/**
 * Builds the request item for a check. The relation and correlation ID can be replaced, for a check that stands for
 * a group of checks.
 */
export function toBatchCheckItem(
  check: ClientBatchCheckItem,
  relation: string = check.relation,
  correlationId: string = check.correlationId!,
): BatchCheckItem {
  return {
    tuple_key: {
      user: check.user,
      relation,
      object: check.object,
    },
    context: check.context,
    contextual_tuples: check.contextualTuples,
    correlation_id: correlationId,
  };
}

/**
 * The Resolve input for a check. Contextual tuples whose `tuple_keys` isn't a list are passed whole, so Resolve sends
 * the check as is.
 */
export function toCheck(check: ClientBatchCheckItem): Check {
  const tuples = check.contextualTuples;
  const tupleKeys = tuples?.tuple_keys;
  return {
    correlationId: check.correlationId!,
    user: check.user,
    relation: check.relation,
    object: check.object,
    context: check.context,
    contextualTuples: Array.isArray(tupleKeys) ? tupleKeys : tuples as Check["contextualTuples"],
  };
}

/**
 * One group per check, sent as is.
 */
export function unmerged(checks: ClientBatchCheckItem[]): Group[] {
  return checks.map((check, index) =>
    ({ correlationId: check.correlationId!, relation: check.relation, members: [index], asIs: true }));
}

function resolve(aliases: Aliases, checks: ClientBatchCheckItem[], metrics: MergeMetrics): Group[] {
  try {
    return aliases.resolve(checks.map(toCheck));
  } catch (error) {
    // A bug in grouping mustn't break the call.
    console.warn("mergeEquivalentChecks: couldn't group the checks. Sending checks unmerged.", error);
    metrics.fallback();
    return unmerged(checks);
  }
}
