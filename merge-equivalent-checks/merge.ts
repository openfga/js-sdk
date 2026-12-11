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
 * Groups the checks with the model's aliases, or sends each one as is if the model couldn't be read or grouping
 * failed. Throws if the model read error fails the call, before anything is sent.
 *
 * `correlationIds` are the checks' IDs, read when they were validated: the caller can change a check while the call
 * waits, and the IDs sent and reported must be the ones validated.
 */
export function groupChecks(
  lookup: ModelLookup<Aliases>,
  checks: ClientBatchCheckItem[],
  correlationIds: readonly string[],
  metrics: MergeMetrics,
): Group[] {
  metrics.modelCacheLookup(lookup.hit);

  let groups: Group[];
  if ("error" in lookup) {
    // BatchCheck would fail too without a token or if the model or store is missing, and falling back on a 401
    // or 403 would hide wrong credentials.
    if (modelReadFailsCall(lookup.error)) {
      throw callError(lookup.error);
    }
    groups = unmerged(checks, correlationIds);
    metrics.fallback(statusOf(lookup.error));
  } else {
    groups = resolve(lookup.value, checks, correlationIds, metrics);
  }

  // Counted before any request, since a request can fail. A call the model read fails has already thrown, so it
  // isn't counted. The checks sent are counted per request.
  metrics.checksRequested(checks.length);
  return groups;
}

/**
 * The checks to send: one per group, built from its first check, with the group's relation and correlation ID.
 * A check sent as is goes out exactly as written, with the ID it was validated with.
 */
export function toSentItems(groups: Group[], checks: ClientBatchCheckItem[]): BatchCheckItem[] {
  return groups.map((group) => {
    const first = checks[group.members[0]];
    return toBatchCheckItem(first, group.asIs ? first.relation : group.relation, group.correlationId);
  });
}

/**
 * Copies each group's result to every check in it, in the order of `checks`, with the check's ID from
 * `correlationIds`. A group without a result gives each of its checks an error, never "not allowed". Results with
 * unknown correlation IDs are ignored.
 */
export function expand(
  checks: ClientBatchCheckItem[],
  correlationIds: readonly string[],
  groups: Group[],
  responses: ({ [key: string]: BatchCheckSingleResult } | undefined)[],
): ClientBatchCheckSingleResponse[] {
  // A Map, so a correlation ID like "constructor" can't match something on Object.prototype.
  const results = new Map(responses.flatMap((response) => Object.entries(response ?? {})));
  const expanded = new Array<ClientBatchCheckSingleResponse>(checks.length);

  for (const group of groups) {
    const result = results.get(group.correlationId);
    for (const index of group.members) {
      expanded[index] = {
        allowed: result?.allowed || false,
        request: checks[index],
        correlationId: correlationIds[index],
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
 * The Resolve input for a check, with its validated ID. Context and contextual tuples are passed as they are, so
 * they're compared as the server would get them.
 */
export function toCheck(check: ClientBatchCheckItem, correlationId: string): Check {
  return {
    correlationId,
    user: check.user,
    relation: check.relation,
    object: check.object,
    context: check.context,
    contextualTuples: check.contextualTuples?.tuple_keys,
  };
}

const CHECK_FIELDS = ["user", "relation", "object", "correlationId", "context", "contextualTuples"] as const;

/**
 * Whether the request sends the check Resolve compares. The request is built from the check after grouping, so it
 * must be a plain object whose fields are data properties, which read the same every time: a getter could return
 * something else then. Its contextual tuples must be sent as compared too.
 */
export function checkSentAsCompared(check: ClientBatchCheckItem): boolean {
  return isPlainObject(check)
    && CHECK_FIELDS.every((field) => isDataPropertyOrMissing(check, field))
    && contextualTuplesSentAsCompared(check.contextualTuples);
}

/**
 * Whether the request sends the contextual tuples Resolve compares. Resolve gets `tuple_keys`, but the request
 * serializes the whole object, so it must be a plain object without `toJSON`, whose only key is an enumerable
 * `tuple_keys` data property.
 */
export function contextualTuplesSentAsCompared(contextualTuples: unknown): boolean {
  if (contextualTuples === undefined || contextualTuples === null) {
    return true;
  }
  if (typeof contextualTuples !== "object" || !isPlainObject(contextualTuples) || "toJSON" in contextualTuples) {
    return false;
  }
  return Object.entries(Object.getOwnPropertyDescriptors(contextualTuples)).every(([key, descriptor]) =>
    key === "tuple_keys" && "value" in descriptor && descriptor.enumerable);
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isDataPropertyOrMissing(value: object, key: string): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor === undefined ? !(key in value) : "value" in descriptor;
}

/**
 * One group per check, sent as is.
 */
export function unmerged(checks: ClientBatchCheckItem[], correlationIds: readonly string[]): Group[] {
  return checks.map((check, index) => asIsGroup(check, index, correlationIds[index]));
}

function resolve(
  aliases: Aliases,
  checks: ClientBatchCheckItem[],
  correlationIds: readonly string[],
  metrics: MergeMetrics,
): Group[] {
  try {
    const asIs = checks.map((check) => !checkSentAsCompared(check));
    // Checks sent as is still go to Resolve, so a merged group's ID never matches theirs. Only their ID is read.
    const groups = aliases.resolve(checks.map((check, index) =>
      asIs[index] ? idOnly(correlationIds[index]) : toCheck(check, correlationIds[index])));
    return asIs.includes(true) ? sendAsIs(groups, checks, correlationIds, asIs) : groups;
  } catch (error) {
    // A bug in grouping mustn't break the call.
    console.warn("mergeEquivalentChecks: couldn't group the checks. Sending checks unmerged.", error);
    metrics.fallback();
    return unmerged(checks, correlationIds);
  }
}

// A Resolve input that carries only the check's ID. It's sent as is whatever Resolve makes of it.
function idOnly(correlationId: string): Check {
  return { correlationId, user: "", relation: "", object: "" };
}

/**
 * Takes the checks marked `asIs` out of their groups and sends each of them as is. The rest of a group stays
 * merged, and a group left with one check keeps that check's ID. Groups stay in the order of their first check.
 */
function sendAsIs(
  groups: Group[],
  checks: ClientBatchCheckItem[],
  correlationIds: readonly string[],
  asIs: boolean[],
): Group[] {
  const result: Group[] = [];
  for (const group of groups) {
    const kept = group.members.filter((index) => !asIs[index]);
    if (kept.length === group.members.length) {
      result.push(group);
    } else if (kept.length > 1) {
      result.push({ ...group, members: kept });
    } else if (kept.length === 1) {
      result.push({ ...group, correlationId: correlationIds[kept[0]], members: kept });
    }
    for (const index of group.members.filter((member) => asIs[member])) {
      result.push(asIsGroup(checks[index], index, correlationIds[index]));
    }
  }
  return result.sort((a, b) => a.members[0] - b.members[0]);
}

function asIsGroup(check: ClientBatchCheckItem, index: number, correlationId: string): Group {
  return { correlationId, relation: check.relation, members: [index], asIs: true };
}
