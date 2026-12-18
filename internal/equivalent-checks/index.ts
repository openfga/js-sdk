/**
 * Groups BatchCheck checks that are certain to get the same answer, so an SDK can send each of them
 * once and copy the answer back to every original check. This is "Resolve"; each SDK copies the
 * answers back itself ("Expand").
 *
 * The rules are the RFC's (openfga/rfcs#40):
 * https://github.com/openfga/rfcs/blob/main/20261106-sdk-batch-check-merge-equivalent-checks.md
 * They match pkg/go/utils/equivalentchecks, and tests/data/equivalent-checks-cases.json pins both.
 *
 * Resolve assumes checks shaped like JSON.parse output, and only catches common mistakes in a
 * context, such as a class instance, Date, undefined or NaN, whose check then isn't merged. Unless
 * the checks already are JSON.parse output, pass a JSON.parse(JSON.stringify(checks)) copy and send
 * that copy, as openfga/js-sdk does.
 *
 * A check that takes more than 1,000,000 characters to compare (MAX_KEY_LENGTH) isn't merged.
 *
 * openfga/js-sdk copies this folder at a pinned commit, so import only files in this folder.
 */
export { Aliases } from "./aliases";
export type { AuthorizationModelLike, Check, Condition, Group, Tuple } from "./types";
