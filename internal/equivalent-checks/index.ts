/**
 * Groups BatchCheck checks that are certain to get the same answer, so an SDK can send each of them
 * once and copy the answer back to every original check. This is "Resolve"; each SDK copies the
 * answers back itself ("Expand").
 *
 * The rules are the RFC's (openfga/rfcs#40):
 * https://github.com/openfga/rfcs/blob/main/20261106-sdk-batch-check-merge-equivalent-checks.md
 * They match pkg/go/equivalentchecks, and tests/data/equivalent-checks-cases.json pins both.
 *
 * Experimental: this API may change in any release, including a minor one. The SDKs copy this
 * folder rather than import the `equivalentChecks` export, so it can change to fit them.
 *
 * Keep this folder self-contained: import only files in it, and no packages, Node or DOM APIs,
 * nothing newer than ES2015. openfga/js-sdk copies the folder at a pinned commit, because depending
 * on @openfga/syntax-transformer would add antlr4, ajv and yaml to every SDK install.
 * tests/equivalent-checks-self-contained.test.ts checks this.
 */
export { Aliases } from "./aliases";
export type { AuthorizationModelLike, Check, Condition, Group, Tuple } from "./types";
