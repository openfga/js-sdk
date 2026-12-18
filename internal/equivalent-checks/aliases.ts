import { Keys, MAX_KEY_LENGTH, readTuples, stringsKey, type TupleItem } from "./keys";
import { reaches, readModel, type Relations } from "./model";
import type { AuthorizationModelLike, Check, Group } from "./types";

/** How to send a check. */
interface Plan {
  /** The relation to send the check with, or undefined to send it as is. */
  readonly final?: string;
  /** A key of the final relation, user and object, or undefined if it would be too long. */
  readonly fields?: string;
  /** The contextual tuples, or undefined for none. */
  readonly tuples?: readonly TupleItem[];
}

const AS_IS: Plan = {};

/**
 * Where every relation in an authorization model ends after following its aliases. Create it once
 * per model and keep it: {@link Aliases.resolve} only looks relations up.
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
   * @throws TypeError if the model is missing, isn't in the API's JSON shape, or has no
   *   `type_definitions` (missing, null or empty), since then no check could be merged.
   */
  constructor(model: AuthorizationModelLike) {
    this.types = readModel(model);
  }

  /**
   * Groups checks that are certain to get the same answer. Send one check per group, then copy its
   * answer to every member. Groups are in the order of their first check, and the same input
   * always gives the same groups and IDs.
   *
   * Resolve doesn't change the checks, and doesn't throw because of a context or contextual tuple:
   * a check whose values it can't compare just isn't merged.
   *
   * @param checks - The checks passed to BatchCheck, shaped like JSON.parse output (see index.ts),
   *   with unique correlation IDs.
   * @returns One group per check to send.
   */
  resolve(checks: readonly Check[]): Group[] {
    const plans = checks.map((check) => this.plan(check));
    const groups = new Map<string, number[]>();

    // Maps keep insertion order, so groups keep the order of their first check.
    groupKeys(checks, plans).forEach((key, index) => {
      const members = groups.get(key);
      if (members === undefined) {
        groups.set(key, [index]);
      } else {
        members.push(index);
      }
    });

    return buildGroups(checks, plans, [...groups.values()]);
  }

  /**
   * Works out how to send a check.
   */
  private plan(check: Check): Plan {
    const { user, relation, object } = check;
    if (typeof user !== "string" || typeof relation !== "string" || typeof object !== "string") {
      return AS_IS;
    }

    const final = this.finalRelation(user, relation, object);
    if (final === undefined) {
      return AS_IS;
    }

    // The server's answer can depend on which repeated tuple it reads first. Servers with
    // https://github.com/openfga/openfga/pull/3410 reject repeats with different conditions.
    const tuples = readTuples(check);
    if (tuples.asIs) {
      return AS_IS;
    }

    // A check too long to key is a group of its own.
    if (final.length + user.length + object.length > MAX_KEY_LENGTH) {
      return { final };
    }

    return { final, fields: stringsKey(final, user, object), tuples: tuples.items };
  }

  /**
   * Returns the relation to send the check with, or undefined to send it as is.
   */
  private finalRelation(user: string, relation: string, object: string): string | undefined {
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

    // The legacy Check algorithm can answer a merged check differently for a userset on its own
    // object. This can go once servers use only the weighted graph algorithm, see
    // https://openfga.dev/blog/weighted-graph-upcoming-changes#5-self-referential-usersets
    if (
      userRelation !== undefined &&
      userType === objectType &&
      userId === objectId &&
      reaches(relations, relation, userRelation)
    ) {
      return undefined;
    }

    return resolved.final;
  }
}

/**
 * Returns the key of each check's group.
 */
function groupKeys(checks: readonly Check[], plans: readonly Plan[]): string[] {
  const keys = new Keys();
  const counts = new Map<string, number>();
  for (const { fields } of plans) {
    if (fields !== undefined) {
      counts.set(fields, (counts.get(fields) ?? 0) + 1);
    }
  }

  // Every key but "#<index>" starts with the fields, whose own key starts with a digit.
  return plans.map(({ fields, tuples }, index) => {
    // A check sent as is, or too long to key, is a group of its own.
    if (fields === undefined) {
      return `#${index}`;
    }

    // Keying contexts is the slow part, so only do it for checks that share a final relation, user
    // and object with another check.
    if (counts.get(fields) === 1) {
      return fields;
    }

    // A check whose values can't be compared is a group of its own.
    return keys.check(checks[index], fields, tuples) ?? `${fields}#${index}`;
  });
}

/**
 * Builds the groups, each from its members' indexes, and gives merged groups their IDs.
 */
function buildGroups(checks: readonly Check[], plans: readonly Plan[], groups: number[][]): Group[] {
  const callerIds = new Set(checks.map((check) => check.correlationId));
  let next = 1;

  return groups.map((members) => {
    const first = checks[members[0]];
    const final = plans[members[0]].final;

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
 * Splits text at the first separator. The second part is undefined if there's no separator.
 */
function partition(text: string, separator: string): [string, string | undefined] {
  const index = text.indexOf(separator);
  return index < 0 ? [text, undefined] : [text.slice(0, index), text.slice(index + separator.length)];
}
