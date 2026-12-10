import { comparisonKey } from "./canonical";
import { reaches, readModel, type Relations } from "./model";
import { isPlainList, isPlainObject, NOT_DATA, readData } from "./plain";
import type { AuthorizationModelLike, Check, Group } from "./types";

/** The most contextual tuples the server accepts on a check. A check with more is sent as is. */
const MAX_CONTEXTUAL_TUPLES = 100;

/**
 * Where every relation in an authorization model ends after following its aliases. Create it once
 * per model and keep it: {@link Aliases.resolve} only looks relations up.
 *
 * Rules: https://github.com/openfga/rfcs/blob/main/20261106-sdk-batch-check-merge-equivalent-checks.md#merge-rules
 *
 * @example
 * const aliases = new Aliases(model);
 * const groups = aliases.resolve(checks);
 */
export class Aliases {
  private readonly types: ReadonlyMap<string, Relations>;

  /**
   * Reads an authorization model in the API's JSON shape.
   *
   * @param model - `response.authorization_model` from ReadAuthorizationModel, or a model's JSON
   *   parsed with `JSON.parse`. Not the whole response, which has no `type_definitions`.
   * @throws TypeError if the model is missing or isn't in the API's JSON shape.
   */
  constructor(model: AuthorizationModelLike) {
    this.types = readModel(model);
  }

  /**
   * Groups checks that are certain to get the same answer. Send one check per group, then copy its
   * answer to every member.
   *
   * The result is deterministic: the same model and checks, in the same order, give the same
   * groups and IDs. Groups are in the order of their first check. Resolve doesn't change the
   * checks, and doesn't throw because of a context value it can't compare: that check is just not
   * merged. It never calls a getter or toJSON in a check's context or contextual tuples, or for the
   * check's context and contextualTuples fields. Context and contextual tuples that aren't plain
   * objects and arrays of data properties aren't merged, since what's sent could differ from what
   * was compared.
   *
   * @param checks - The checks passed to BatchCheck, with unique correlation IDs.
   * @returns One group per check to send.
   */
  resolve(checks: readonly Check[]): Group[] {
    const finals = checks.map((check) => this.finalRelation(check));
    const keys = groupKeys(checks, finals);

    // Maps keep insertion order, so groups keep the order of their first check.
    const groups = new Map<string, number[]>();
    for (let index = 0; index < keys.length; index++) {
      const members = groups.get(keys[index]);
      if (members === undefined) {
        groups.set(keys[index], [index]);
      } else {
        members.push(index);
      }
    }

    return buildGroups(checks, finals, [...groups.values()]);
  }

  /**
   * Returns the relation to send the check with, or undefined to send it as is.
   */
  private finalRelation(check: Check): string | undefined {
    const { user, relation, object } = check;
    if (typeof user !== "string" || typeof relation !== "string" || typeof object !== "string") {
      return undefined;
    }

    const [objectType, objectId] = partition(object, ":");
    const relations = this.types.get(objectType);
    if (objectId === undefined || relations === undefined || !relations.has(relation)) {
      return undefined;
    }

    const [userType, userRest] = partition(user, ":");
    const userRelations = this.types.get(userType);
    if (userRest === undefined || userRelations === undefined) {
      return undefined;
    }

    const [userId, userRelation] = partition(userRest, "#");
    if (userRelation !== undefined && !userRelations.has(userRelation)) {
      return undefined;
    }

    const resolved = relations.get(relation);
    if (resolved === undefined || resolved.final === undefined) {
      return undefined;
    }

    // The legacy Check algorithm says a userset always has its own relation on its own object, at
    // every step of a chain, so a merged check could get a different answer. The weighted graph
    // algorithm drops this rule, so this check can go once supported servers no longer use the
    // legacy one:
    // https://openfga.dev/blog/weighted-graph-upcoming-changes#5-self-referential-usersets
    if (
      userRelation !== undefined &&
      userType === objectType &&
      userId === objectId &&
      reaches(relations, relation, userRelation)
    ) {
      return undefined;
    }

    // The server's answer can depend on which of these tuples it reads first.
    // https://github.com/openfga/openfga/pull/3410 makes the server reject copies with different
    // conditions, but servers without it still accept them.
    if (tuplesSentAsIs(check)) {
      return undefined;
    }

    return resolved.final;
  }
}

/**
 * Returns the key of each check's group.
 */
function groupKeys(checks: readonly Check[], finals: readonly (string | undefined)[]): string[] {
  // The final relation, user and object, or undefined for a check sent as is.
  const shortKeys = checks.map((check, index) => {
    const final = finals[index];
    return final === undefined ? undefined : JSON.stringify([final, check.user, check.object]);
  });

  const counts = new Map<string, number>();
  for (const key of shortKeys) {
    if (key !== undefined) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  // Keys of different lengths, or with a number where others have a string, never collide.
  return shortKeys.map((key, index) => {
    // A check sent as is is a group of its own.
    if (key === undefined) {
      return JSON.stringify([index]);
    }

    // Comparing context and contextual tuples is the slow part, so only do it for checks that
    // share a final relation, user and object with another check.
    if (counts.get(key) === 1) {
      return key;
    }

    // A check whose values can't be compared is a group of its own.
    return JSON.stringify([key, comparisonKey(checks[index]) ?? index]);
  });
}

/**
 * Builds the groups, each from its members' indexes, and gives merged groups their IDs.
 */
function buildGroups(checks: readonly Check[], finals: readonly (string | undefined)[], groups: number[][]): Group[] {
  const callerIds = new Set(checks.map((check) => check.correlationId));
  let next = 1;

  return groups.map((members) => {
    const first = checks[members[0]];
    const final = finals[members[0]];

    if (final === undefined) {
      return { correlationId: first.correlationId, relation: first.relation, members, asIs: true };
    }

    if (members.length === 1) {
      return { correlationId: first.correlationId, relation: final, members, asIs: false };
    }

    // The sent check stands for the whole group, so it gets an ID of its own that no caller uses.
    while (callerIds.has(`merged-${next}`)) {
      next++;
    }
    const correlationId = `merged-${next}`;
    next++;

    return { correlationId, relation: final, members, asIs: false };
  });
}

/**
 * Returns whether a check must be sent as is because of its contextual tuples: there are more than
 * the server accepts, they repeat a user, relation and object, whatever their conditions, or they
 * might not be sent the way they look here. That's anything but a plain list of plain tuples with plain conditions, as a getter,
 * toJSON or class could change what's sent, even into repeated tuples.
 */
function tuplesSentAsIs(check: Check): boolean {
  try {
    // Read without calling a getter, which could throw or return something else when it's sent.
    // A getter is NOT_DATA, which isn't a list.
    const tuples = readData(check, "contextualTuples");
    if (tuples === undefined || tuples === null) {
      return false;
    }

    const keys = tupleKeys(tuples);
    return keys === undefined || keys.length > MAX_CONTEXTUAL_TUPLES || new Set(keys).size !== keys.length;
  } catch {
    // A proxy that threw while it was read.
    return true;
  }
}

/**
 * Returns the user, relation and object of each tuple, or undefined if the tuples aren't a plain
 * list of plain tuples with plain conditions, read without calling a getter.
 */
function tupleKeys(tuples: unknown): string[] | undefined {
  if (!isPlainList(tuples)) {
    return undefined;
  }

  const keys: string[] = [];
  for (let index = 0; index < tuples.length; index++) {
    const tuple = readData(tuples, String(index));
    if (!isPlainObject(tuple) || !isPlainCondition(readData(tuple, "condition"))) {
      return undefined;
    }

    // NOT_DATA isn't a string either.
    const fields = [readData(tuple, "user"), readData(tuple, "relation"), readData(tuple, "object")];
    if (fields.some((field) => typeof field !== "string")) {
      return undefined;
    }
    keys.push(JSON.stringify(fields));
  }

  return keys;
}

/**
 * Returns whether a tuple's condition is absent, or a plain object whose name and context are
 * data properties. What's in the context is compared later, like a check's context.
 */
function isPlainCondition(condition: unknown): boolean {
  if (condition === undefined || condition === null) {
    return true;
  }

  return (
    isPlainObject(condition) && readData(condition, "name") !== NOT_DATA && readData(condition, "context") !== NOT_DATA
  );
}

/**
 * Splits text at the first separator. The second part is undefined if there's no separator.
 */
function partition(text: string, separator: string): [string, string | undefined] {
  const index = text.indexOf(separator);
  return index < 0 ? [text, undefined] : [text.slice(0, index), text.slice(index + separator.length)];
}
