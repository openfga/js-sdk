/**
 * Groups BatchCheck checks that are certain to get the same answer, so an SDK can send each of them
 * once and copy the answer back to every original check. This is "Resolve"; each SDK copies the
 * answers back itself ("Expand").
 *
 * The rules are the RFC's (openfga/rfcs#40):
 * https://github.com/openfga/rfcs/blob/main/20261106-sdk-batch-check-merge-equivalent-checks.md
 * They match pkg/go/utils/equivalentchecks, and tests/data/equivalent-checks-cases.json pins both.
 *
 * openfga/js-sdk copies this folder at a pinned commit, so import only files in this folder.
 */
export { Aliases } from "./aliases";
export type { AuthorizationModelLike, Check, Condition, Group, Tuple } from "./types";
