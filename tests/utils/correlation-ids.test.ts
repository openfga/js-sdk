import { describe, it } from "node:test";

import { ClientBatchCheckItem, FgaValidationError } from "../../index";
import { assignCorrelationIds } from "../../utils";
import { expect } from "../helpers/expect";

const UNIQUE = new FgaValidationError("correlationId", "When calling batchCheck, correlation IDs must be unique");

function check(object: string, correlationId?: string): ClientBatchCheckItem {
  return { user: "user:anne", relation: "viewer", object, correlationId };
}

describe("assignCorrelationIds", () => {
  it("keeps the IDs passed in, generates missing ones on the checks, and returns the checks by ID", () => {
    const items = [check("document:1", "a"), check("document:2"), check("document:3", "")];

    const byId = assignCorrelationIds(items);

    expect(items[0].correlationId).toBe("a");
    expect(items[1].correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(items[2].correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(items[1].correlationId === items[2].correlationId).toBe(false);
    expect([...byId.keys()]).toEqual(items.map((item) => item.correlationId!));
    expect([...byId.values()][1]).toBe(items[1]);
  });

  it("rejects a repeated ID", () => {
    expect(() => assignCorrelationIds([check("document:1", "a"), check("document:2", "a")])).toThrow(UNIQUE);
  });

  it("rejects the same check without an ID passed twice", () => {
    const item = check("document:1");

    expect(() => assignCorrelationIds([item, check("document:2", "b"), item])).toThrow(UNIQUE);
  });

  it("stops at a repeated ID, so only the checks before it get an ID", () => {
    const items = [check("document:1"), check("document:2", "a"), check("document:3", "a"), check("document:4")];

    expect(() => assignCorrelationIds(items)).toThrow(UNIQUE);
    expect(items[0].correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(items[3].correlationId).toBeUndefined();
  });
});
