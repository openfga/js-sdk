import type { AuthorizationModelLike } from "./types";

/** One relation of a type. */
export interface Relation {
  /** The relation it aliases, or undefined if it isn't an alias. */
  readonly aliasOf: string | undefined;
  /** Where its chain of aliases ends, or undefined if the chain loops or points to a missing relation. */
  readonly final: string | undefined;
}

/** The relations of a type, by name. */
export type Relations = ReadonlyMap<string, Relation>;

/**
 * Returns whether following the aliases of `from`, `from` included, reaches `target`. The walk ends
 * because `from` must have a final relation.
 */
export function reaches(relations: Relations, from: string, target: string): boolean {
  for (let name: string | undefined = from; name !== undefined; name = relations.get(name)?.aliasOf) {
    if (name === target) {
      return true;
    }
  }

  return false;
}

/**
 * Reads the relations of every type in the model. Throws a TypeError if the model isn't in the
 * API's JSON shape or has no type definitions. Like the Go version, it checks the type of every
 * field it reads, and accepts anything in the fields it only checks are there: this,
 * tupleToUserset, union, intersection and difference.
 */
export function readModel(model: AuthorizationModelLike): Map<string, Relations> {
  if (!isRecord(model)) {
    throw new TypeError("The authorization model must be an object");
  }

  const typeDefinitions = model.type_definitions ?? [];
  if (!Array.isArray(typeDefinitions)) {
    throw new TypeError("The authorization model's type_definitions must be a list");
  }
  // Without types every check would be sent as is, so merging would be silently off.
  if (typeDefinitions.length === 0) {
    throw new TypeError(
      "The authorization model has no type_definitions (for a ReadAuthorizationModel response, pass its authorization_model)",
    );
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
 * Works out the final relation of every relation of a type. Each relation is followed once and
 * nothing recurses, so a long chain can't make this slow.
 */
function resolveAliases(rewrites: Readonly<Record<string, unknown>>, path: string): Map<string, Relation> {
  const targets = new Map<string, string | undefined>();
  // Object.keys, not Object.entries, which is newer than ES2015.
  for (const relation of Object.keys(rewrites)) {
    targets.set(relation, aliasTarget(rewrites[relation], `${path}[${JSON.stringify(relation)}]`));
  }

  // A relation gets its entry once its chain is followed, so one with an entry is done.
  const relations = new Map<string, Relation>();
  const onChain = new Set<string>();
  for (const name of targets.keys()) {
    const chain: string[] = [];
    let final: string | undefined;

    for (let current = name; ;) {
      if (!targets.has(current) || onChain.has(current)) {
        // A missing relation or a loop: the chain has no final relation.
        break;
      }

      const done = relations.get(current);
      if (done !== undefined) {
        final = done.final;
        break;
      }

      chain.push(current);
      onChain.add(current);

      const target = targets.get(current);
      if (target === undefined) {
        final = current;
        break;
      }
      current = target;
    }

    for (const link of chain) {
      relations.set(link, { aliasOf: targets.get(link), final });
      onChain.delete(link);
    }
  }

  return relations;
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
