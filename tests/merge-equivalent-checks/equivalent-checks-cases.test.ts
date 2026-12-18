/**
 * Runs the shared equivalent-checks cases from openfga/language through the SDK: its checks are grouped as batchCheck
 * groups them, with the model's aliases from the cache, and the groups come back as the BatchCheck items it sends.
 * The checks skip batchCheck's JSON snapshot, which would send -0 as 0 and so merge the cases that keep it apart.
 *
 * The cases file is copied from openfga/language. Run `make update-equivalent-checks-cases` to update it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, it, mock } from "node:test";

import { Aliases, AuthorizationModelLike } from "../../internal/equivalent-checks";
import { groupChecks, toSentItems } from "../../merge-equivalent-checks/merge";
import { MergeMetrics } from "../../merge-equivalent-checks/metrics";
import { BatchCheckItem, ClientBatchCheckItem, TelemetryConfiguration, TupleKey } from "../../index";
import { expect } from "../helpers/expect";

interface CaseCheck {
  id: string;
  user: string;
  relation: string;
  object: string;
  context?: object;
  contextual_tuples?: TupleKey[];
}

interface Case {
  name: string;
  model: AuthorizationModelLike;
  checks: CaseCheck[];
  expected_sent: (CaseCheck & { for: string[] })[];
}

// Compiled to .test-dist/tests/merge-equivalent-checks, so the repo root is three levels up.
const CASES_FILE = join(__dirname, "..", "..", "..", "tests", "data", "equivalent-checks-cases.json");
const CASES: Case[] = JSON.parse(readFileSync(CASES_FILE, "utf8")).cases;

function toItem(check: CaseCheck): ClientBatchCheckItem {
  return {
    user: check.user,
    relation: check.relation,
    object: check.object,
    correlationId: check.id,
    context: check.context,
    contextualTuples: check.contextual_tuples === undefined ? undefined : { tuple_keys: check.contextual_tuples },
  };
}

// The sent item in the cases' shape, without the fields it doesn't have.
function asCase(item: BatchCheckItem, members: string[]): CaseCheck & { for: string[] } {
  return {
    id: item.correlation_id,
    user: item.tuple_key.user,
    relation: item.tuple_key.relation,
    object: item.tuple_key.object,
    ...(item.context === undefined ? {} : { context: item.context }),
    ...(item.contextual_tuples === undefined ? {} : { contextual_tuples: item.contextual_tuples.tuple_keys }),
    for: members,
  };
}

describe("equivalent-checks cases", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it("has cases", () => {
    expect(CASES.length).toBeGreaterThan(0);
  });

  for (const testCase of CASES) {
    it(testCase.name, () => {
      const items = testCase.checks.map(toItem);
      const telemetry = new TelemetryConfiguration();
      const counter = mock.method(telemetry.recorder, "counter", () => undefined as never);
      const warn = mock.method(console, "warn", () => undefined);

      const groups = groupChecks({ value: new Aliases(testCase.model), hit: true }, items, new MergeMetrics(telemetry, "store", "model"));
      const sent = toSentItems(groups, items);

      // Sending them unmerged would warn and count a fallback.
      expect(warn.mock.callCount()).toBe(0);
      expect(counter.mock.calls.map((call) => (call.arguments[0] as { name: string }).name))
        .toEqual(["fga-client.model_cache.lookup", "fga-client.batch_check.checks_requested"]);

      expect(sent.map((item, index) => asCase(item, groups[index].members.map((member) => items[member].correlationId!))))
        .toEqual(testCase.expected_sent);

      // Deep equality can't tell a copy from the original, so also check the first check's values are sent as they are.
      for (const [index, group] of groups.entries()) {
        const first = items[group.members[0]];
        expect(sent[index].context).toBe(first.context);
        expect(sent[index].contextual_tuples).toBe(first.contextualTuples);
      }
    });
  }
});
