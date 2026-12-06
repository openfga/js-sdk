import type { AuthorizationModelLike } from "./types";

/**
 * Where a relation ends after following its aliases.
 *
 * The relations that end at the same final relation form a tree, with each relation under the one
 * it aliases. A depth-first walk of the tree gives each relation a `start` when the walk reaches
 * it, and an `end` when the walk has finished everything under it. So the relations under a
 * relation, and only those, have a `start` in its [start, end).
 *
 * For example, with `define owner: [user]`, `define writer: owner`, `define admin: owner` and
 * `define member: writer`, the walk gives:
 *
 *     owner          [0, 4)
 *         admin      [1, 2)
 *         writer     [2, 4)
 *             member [3, 4)
 *
 * Following member's aliases reaches writer, because 2 <= 3 < 4, and owner, because 0 <= 3 < 4.
 * It doesn't reach admin, because 3 isn't in [1, 2).
 */
export interface ResolvedRelation {
  readonly final: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The relations of a type: where each ends, or null if its chain points to a missing relation or
 * loops.
 */
export type Relations = ReadonlyMap<string, ResolvedRelation | null>;

/**
 * Returns whether following `relation`'s aliases reaches `other`.
 */
export function passesThrough(relation: ResolvedRelation, other: ResolvedRelation | null | undefined): boolean {
  return other !== null && other !== undefined && other.start <= relation.start && relation.start < other.end;
}

/**
 * Reads the relations of every type in the model. Throws a TypeError if the model isn't in the
 * API's JSON shape. Like the Go version, it checks the type of every field it reads, and accepts
 * anything in the fields it only checks are there: this, tupleToUserset, union, intersection and
 * difference.
 */
export function readModel(model: AuthorizationModelLike): Map<string, Relations> {
  if (!isRecord(model)) {
    throw new TypeError("The authorization model must be an object");
  }

  const typeDefinitions = model.type_definitions ?? [];
  if (!Array.isArray(typeDefinitions)) {
    throw new TypeError("The authorization model's type_definitions must be a list");
  }

  const types = new Map<string, Relations>();
  for (const [index, typeDefinition] of (typeDefinitions as readonly unknown[]).entries()) {
    if (!isRecord(typeDefinition) || typeof typeDefinition.type !== "string" || typeDefinition.type === "") {
      throw new TypeError(`type_definitions[${index}] must be an object with a type`);
    }

    const relations = typeDefinition.relations ?? {};
    if (!isRecord(relations)) {
      throw new TypeError(`type_definitions[${index}].relations must be an object`);
    }

    // As in a JSON object with a repeated key, the last one wins.
    types.set(typeDefinition.type, resolveAliases(relations, `type_definitions[${index}].relations`));
  }

  return types;
}

/**
 * Follows the aliases of every relation of a type.
 *
 * Each relation that isn't an alias is a final relation. A depth-first walk of its tree of aliases
 * numbers every relation in it, as described in {@link ResolvedRelation}. A chain that points to a
 * missing relation or loops never reaches a final relation, so its relations aren't in any tree
 * and stay null.
 *
 * Each relation is visited at most twice and nothing recurses, so a long chain can't make this
 * slow or run out of stack.
 */
function resolveAliases(
  rewrites: Readonly<Record<string, unknown>>,
  path: string,
): Map<string, ResolvedRelation | null> {
  const targets = new Map<string, string | undefined>();
  // Object.keys, not Object.entries, which is newer than ES2015.
  for (const relation of Object.keys(rewrites)) {
    targets.set(relation, aliasTarget(rewrites[relation], `${path}[${JSON.stringify(relation)}]`));
  }

  const aliasedBy = new Map<string, string[]>();
  const resolved = new Map<string, ResolvedRelation | null>();
  for (const [relation, target] of targets) {
    resolved.set(relation, null);
    if (target !== undefined) {
      const aliases = aliasedBy.get(target);
      if (aliases === undefined) {
        aliasedBy.set(target, [relation]);
      } else {
        aliases.push(relation);
      }
    }
  }

  // Walk each tree depth-first from its final relation to set each relation's [start, end). A
  // relation stays on the stack until everything under it is done, so it's seen twice: first to
  // set its start, then its end. A relation aliases only one relation, so no walk reaches a
  // relation twice.
  const starts = new Map<string, number>();
  let position = 0;
  for (const [final, target] of targets) {
    if (target !== undefined) {
      continue;
    }

    const stack = [final];
    while (stack.length > 0) {
      const relation = stack[stack.length - 1];
      const start = starts.get(relation);
      if (start !== undefined) {
        // Everything under it is done.
        stack.pop();
        resolved.set(relation, { final, start, end: position });
      } else {
        starts.set(relation, position);
        position++;
        for (const alias of aliasedBy.get(relation) ?? []) {
          stack.push(alias);
        }
      }
    }
  }

  return resolved;
}

/**
 * Returns the relation an alias points to, or undefined if the rewrite isn't a lone
 * computedUserset on the same object. Throws a TypeError if the rewrite or its computedUserset
 * isn't an object, or the computedUserset's object or relation isn't a string. null counts as
 * absent.
 */
function aliasTarget(rewrite: unknown, path: string): string | undefined {
  if (isAbsent(rewrite)) {
    return undefined;
  }
  if (!isRecord(rewrite)) {
    throw new TypeError(`${path} must be an object`);
  }

  const computedUserset = rewrite.computedUserset;
  if (isAbsent(computedUserset)) {
    return undefined;
  }
  if (!isRecord(computedUserset)) {
    throw new TypeError(`${path}.computedUserset must be an object`);
  }

  // Checked before anything else can return, so the same model is rejected whatever else the
  // rewrite has.
  const { object, relation } = computedUserset;
  if (!isAbsent(object) && typeof object !== "string") {
    throw new TypeError(`${path}.computedUserset.object must be a string`);
  }
  if (!isAbsent(relation) && typeof relation !== "string") {
    throw new TypeError(`${path}.computedUserset.relation must be a string`);
  }

  const others = [rewrite.this, rewrite.tupleToUserset, rewrite.union, rewrite.intersection, rewrite.difference];
  if (
    others.some((other) => !isAbsent(other)) ||
    (object ?? "") !== "" ||
    typeof relation !== "string" ||
    relation === ""
  ) {
    return undefined;
  }

  return relation;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbsent(value: unknown): value is null | undefined {
  return value === undefined || value === null;
}
