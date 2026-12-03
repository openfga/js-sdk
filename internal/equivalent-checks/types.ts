/**
 * The parts of an authorization model that {@link Aliases} reads, in the API's JSON shape:
 * `response.authorization_model` from ReadAuthorizationModel, or `JSON.parse` of a model's JSON.
 * An `AuthorizationModel` from `@openfga/sdk` fits it.
 *
 * Each relation is a userset rewrite: `this`, `computedUserset`, `tupleToUserset`, `union`,
 * `intersection` or `difference`. Only a lone `computedUserset` on the same object is an alias.
 */
export interface AuthorizationModelLike {
  type_definitions?: ReadonlyArray<{
    type: string;
    relations?: { readonly [relation: string]: unknown } | null;
  }> | null;
}

/**
 * A check passed to BatchCheck.
 */
export interface Check {
  /** The caller's ID for the check. Resolve doesn't validate IDs and assumes they're unique. */
  correlationId: string;
  user: string;
  relation: string;
  object: string;
  /** `undefined` or `null` means no context, which differs from `{}`. */
  context?: object | null;
  /** `undefined` or `null` means no contextual tuples, which differs from `[]`. */
  contextualTuples?: Tuple[] | null;
}

/**
 * A contextual tuple.
 */
export interface Tuple {
  user: string;
  relation: string;
  object: string;
  /** `undefined` or `null` means no condition. */
  condition?: Condition | null;
}

/**
 * The condition of a contextual tuple.
 */
export interface Condition {
  name: string;
  /** `undefined` or `null` means no context, which differs from `{}`. */
  context?: object | null;
}

/**
 * A check to send, and the checks passed in that it answers.
 *
 * Build the check to send from `checks[members[0]]`, which supplies the user, object, context and
 * contextual tuples, with `relation` and `correlationId` taken from the group.
 */
export interface Group {
  /**
   * The ID to send the check with: the caller's ID for a group of one or a check sent as is, and
   * `merged-N` for a merged group.
   */
  correlationId: string;
  /** The final relation to send, or the caller's relation when `asIs` is true. */
  relation: string;
  /** Indexes into the checks passed to {@link Aliases.resolve}, in ascending order. */
  members: number[];
  /**
   * True when the check is sent exactly as written, with the caller's relation and ID, and never
   * merged. That happens when merging could change its answer, or when it isn't in the model.
   */
  asIs: boolean;
}
