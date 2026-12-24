import { afterEach, describe, it, mock } from "node:test";

import { MAX_FAILURES, MAX_MODELS, ModelCache, ModelLookup } from "../../merge-equivalent-checks/model-cache";
import { expect } from "../helpers/expect";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function valueOf<T>(lookup: ModelLookup<T>): T | undefined {
  return "value" in lookup ? lookup.value : undefined;
}

function errorOf<T>(lookup: ModelLookup<T>): unknown {
  return "error" in lookup ? lookup.error : undefined;
}

// Freezes performance.now, which times the failure window, and returns a function that moves it on.
function mockClock(): (ms: number) => void {
  const start = performance.now();
  let elapsed = 0;
  mock.method(performance, "now", () => start + elapsed);
  return (ms) => {
    elapsed += ms;
  };
}

describe("ModelCache", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it("shares one read between parallel lookups, and later lookups hit", async () => {
    const release = deferred<string>();
    let reads = 0;
    const cache = new ModelCache(() => {
      reads++;
      return release.promise;
    });

    const lookups = [cache.lookup("store", "model"), cache.lookup("store", "model"), cache.lookup("store", "model")];
    release.resolve("aliases");
    const results = await Promise.all(lookups);

    expect(reads).toBe(1);
    expect(results).toEqual([
      { value: "aliases", hit: false },
      { value: "aliases", hit: false },
      { value: "aliases", hit: false },
    ]);
    expect(await cache.lookup("store", "model")).toEqual({ value: "aliases", hit: true });
    expect(reads).toBe(1);
  });

  it("gives every waiting lookup the read's error, and doesn't keep it", async () => {
    const error = new Error("rate limited");
    let reads = 0;
    const cache = new ModelCache<string>(async () => {
      reads++;
      throw error;
    });

    const [first, second] = await Promise.all([cache.lookup("store", "model"), cache.lookup("store", "model")]);
    const third = await cache.lookup("store", "model");

    expect(errorOf(first)).toBe(error);
    expect(errorOf(second)).toBe(error);
    expect(errorOf(third)).toBe(error);
    expect(third.hit).toBe(false);
    expect(reads).toBe(2);
  });

  it("reads again after a reader that throws before returning a promise", async () => {
    let reads = 0;
    const cache = new ModelCache<string>(() => {
      reads++;
      if (reads === 1) {
        throw new Error("forbidden");
      }
      return Promise.resolve("aliases");
    });

    const first = await cache.lookup("store", "model");
    const second = await cache.lookup("store", "model");

    expect(errorOf(first)).toBeInstanceOf(Error);
    expect(valueOf(second)).toBe("aliases");
    expect(reads).toBe(2);
  });

  it("sends the shared read with the headers of the lookup that started it", async () => {
    const headers: (Record<string, string> | undefined)[] = [];
    const cache = new ModelCache(async (_store, _model, requestHeaders) => {
      headers.push(requestHeaders);
      return "aliases";
    });

    await Promise.all([
      cache.lookup("store", "model", { "X-Call": "first" }),
      cache.lookup("store", "model", { "X-Call": "second" }),
    ]);

    expect(headers).toEqual([{ "X-Call": "first" }]);
  });

  it("drops the least recently used model", async () => {
    const cache = new ModelCache(async (store, model) => `${store}/${model}`, { maxModels: 2 });

    await cache.lookup("a", "1");
    await cache.lookup("b", "1");
    expect((await cache.lookup("a", "1")).hit).toBe(true);
    await cache.lookup("c", "1");

    expect((await cache.lookup("a", "1")).hit).toBe(true);
    expect((await cache.lookup("c", "1")).hit).toBe(true);
    expect((await cache.lookup("b", "1")).hit).toBe(false);
  });

  it(`keeps ${MAX_MODELS} models by default`, async () => {
    const cache = new ModelCache(async (store, model) => `${store}/${model}`);

    for (let index = 0; index <= MAX_MODELS; index++) {
      await cache.lookup("store", `${index}`);
    }

    expect((await cache.lookup("store", "1")).hit).toBe(true);
    expect((await cache.lookup("store", `${MAX_MODELS}`)).hit).toBe(true);
    expect((await cache.lookup("store", "0")).hit).toBe(false);
  });

  it("keys on both the store and the model", async () => {
    const reads: string[][] = [];
    const failing = new Set(["c/1"]);
    const cache = new ModelCache(async (store, model) => {
      reads.push([store, model]);
      if (failing.has(`${store}/${model}`)) {
        throw new Error("rate limited");
      }
      return `${store}/${model}`;
    });

    expect(valueOf(await cache.lookup("a", "1"))).toBe("a/1");
    expect(valueOf(await cache.lookup("b", "1"))).toBe("b/1");
    expect(valueOf(await cache.lookup("a", "2"))).toBe("a/2");
    expect((await cache.lookup("a", "1")).hit).toBe(true);
    expect((await cache.lookup("b", "1")).hit).toBe(true);
    expect((await cache.lookup("a", "2")).hit).toBe(true);
    expect(reads).toEqual([["a", "1"], ["b", "1"], ["a", "2"]]);

    expect(errorOf(await cache.lookup("c", "1"))).toBeInstanceOf(Error);
    expect(valueOf(await cache.lookup("d", "1"))).toBe("d/1");
    expect(valueOf(await cache.lookup("c", "2"))).toBe("c/2");
    expect(reads.slice(3)).toEqual([["c", "1"], ["d", "1"], ["c", "2"]]);
  });

  it("shares a read only between lookups with the same Authorization header, in any case", async () => {
    const forbidden = new Error("forbidden");
    const reads: (Record<string, string> | undefined)[] = [];
    const cache = new ModelCache(async (_store, _model, headers) => {
      reads.push(headers);
      if (headers?.Authorization === "Bearer bad") {
        throw forbidden;
      }
      return "aliases";
    });

    const lookups = await Promise.all([
      cache.lookup("store", "model", { Authorization: "Bearer bad" }),
      cache.lookup("store", "model", { authorization: "Bearer good" }),
      cache.lookup("store", "model", { AUTHORIZATION: "Bearer bad" }),
      cache.lookup("store", "model"),
      cache.lookup("store", "model", { "X-Other": "1" }),
    ]);

    expect(reads).toEqual([{ Authorization: "Bearer bad" }, { authorization: "Bearer good" }, undefined]);
    expect(lookups.map(errorOf)).toEqual([forbidden, undefined, forbidden, undefined, undefined]);
    expect(lookups.map(valueOf)).toEqual([undefined, "aliases", undefined, "aliases", "aliases"]);
  });

  it("keeps a failed read's error for its failure window, for the same Authorization header, then reads again", async () => {
    const advance = mockClock();
    const error = new Error("rate limited");
    const reads: (string | undefined)[] = [];
    const cache = new ModelCache(async (store, _model, headers) => {
      reads.push(headers?.Authorization);
      if (store === "store" && headers?.Authorization === "Bearer a") {
        throw error;
      }
      return "aliases";
    }, { failureWindow: (failure) => (failure === error ? 1_000 : 0) });

    const first = await cache.lookup("store", "model", { Authorization: "Bearer a" });
    advance(999);
    const inWindow = await cache.lookup("store", "model", { authorization: "Bearer a" });
    expect(reads).toEqual(["Bearer a"]);
    advance(1);
    const after = await cache.lookup("store", "model", { Authorization: "Bearer a" });

    expect([errorOf(first), errorOf(inWindow), errorOf(after)]).toEqual([error, error, error]);
    expect(inWindow.hit).toBe(false);
    expect(reads).toEqual(["Bearer a", "Bearer a"]);
  });

  it("doesn't give a kept failure to a lookup with another Authorization header", async () => {
    mockClock();
    const error = new Error("rate limited");
    const cache = new ModelCache(async (_store, _model, headers) => {
      if (headers?.Authorization === "Bearer a") {
        throw error;
      }
      return "aliases";
    }, { failureWindow: () => 1_000 });

    expect(errorOf(await cache.lookup("store", "model", { Authorization: "Bearer a" }))).toBe(error);
    expect(await cache.lookup("store", "model", { Authorization: "Bearer b" })).toEqual({ value: "aliases", hit: false });
    expect(await cache.lookup("store", "model", { Authorization: "Bearer a" })).toEqual({ value: "aliases", hit: true });
  });

  it("checks a cached model before any kept failure", async () => {
    const good = deferred<string>();
    const bad = deferred<string>();
    const cache = new ModelCache(
      (_store, _model, headers) => (headers?.Authorization === "good" ? good.promise : bad.promise),
      { failureWindow: () => 1_000 },
    );

    const goodLookup = cache.lookup("store", "model", { Authorization: "good" });
    const badLookup = cache.lookup("store", "model", { Authorization: "bad" });
    good.resolve("aliases");
    await goodLookup;
    bad.reject(new Error("rate limited"));

    expect(errorOf(await badLookup)).toBeInstanceOf(Error);
    expect(await cache.lookup("store", "model", { Authorization: "bad" })).toEqual({ value: "aliases", hit: true });
  });

  it("never drops a cached model for a kept failure", async () => {
    mockClock();
    const cache = new ModelCache(async (store) => {
      if (store !== "a") {
        throw new Error("rate limited");
      }
      return "aliases";
    }, { maxModels: 1, failureWindow: () => 1_000 });

    await cache.lookup("a", "model");
    await cache.lookup("b", "model");
    await cache.lookup("c", "model");

    expect((await cache.lookup("a", "model")).hit).toBe(true);
  });

  it("says whether the lookup started the read that failed", async () => {
    mockClock();
    const error = new Error("rate limited");
    const cache = new ModelCache<string>(async () => {
      throw error;
    }, { failureWindow: () => 1_000 });

    const [first, joined] = await Promise.all([cache.lookup("store", "model"), cache.lookup("store", "model")]);
    const kept = await cache.lookup("store", "model");

    expect([first, joined, kept]).toEqual([
      { error, hit: false, started: true },
      { error, hit: false, started: false },
      { error, hit: false, started: false },
    ]);
  });

  it("drops an expired kept failure when a lookup finds it", async () => {
    const advance = mockClock();
    const rateLimited = new Error("rate limited");
    let reads = 0;
    const cache = new ModelCache<string>(async () => {
      reads++;
      throw reads === 1 ? rateLimited : new Error("forbidden");
    }, { failureWindow: (error) => (error === rateLimited ? 1_000 : 0) });

    await cache.lookup("store", "model");
    expect(cache["failures"].size).toBe(1);
    advance(1_000);
    await cache.lookup("store", "model");

    expect(reads).toBe(2);
    expect(cache["failures"].size).toBe(0);
  });

  it("drops the model's kept failures, whatever their headers, when a read of it succeeds", async () => {
    mockClock();
    const cache = new ModelCache(async (_store, _model, headers) => {
      if (headers?.Authorization !== "Bearer good") {
        throw new Error("forbidden");
      }
      return "aliases";
    }, { failureWindow: () => 1_000 });
    const kept = () => [...cache["failures"].keys()].map((key) => JSON.parse(key));

    await cache.lookup("store", "model", { Authorization: "Bearer a" });
    await cache.lookup("store", "model", { Authorization: "Bearer b" });
    await cache.lookup("store", "other", { Authorization: "Bearer a" });
    expect(kept()).toHaveLength(3);

    expect(valueOf(await cache.lookup("store", "model", { Authorization: "Bearer good" }))).toBe("aliases");

    expect(kept()).toEqual([["store", "other", ["Bearer a"]]]);
  });

  for (const [maxFailures, kept] of [[2, ["b", "c"]], [3, ["a", "b", "c"]]] as const) {
    it(`drops expired failures only when full, with room for ${maxFailures}`, async () => {
      const advance = mockClock();
      const cache = new ModelCache<string>(async () => {
        throw new Error("rate limited");
      }, { maxFailures, failureWindow: () => 1_000 });

      await cache.lookup("a", "model");
      advance(500);
      await cache.lookup("b", "model");
      advance(500);
      await cache.lookup("c", "model");

      expect([...cache["failures"].keys()].map((key) => JSON.parse(key)[0])).toEqual(kept);
    });
  }

  it(`keeps at most ${MAX_FAILURES} failures, and no new one while none has expired`, async () => {
    const advance = mockClock();
    const cache = new ModelCache<string>(async () => {
      throw new Error("rate limited");
    }, { failureWindow: () => 1_000 });
    const keyOf = (model: string) => JSON.stringify(["store", model, []]);

    for (let index = 0; index < MAX_FAILURES; index++) {
      await cache.lookup("store", `${index}`);
    }
    advance(999);
    await cache.lookup("store", "late");

    expect(cache["failures"].size).toBe(MAX_FAILURES);
    expect(cache["failures"].has(keyOf("late"))).toBe(false);

    advance(1);
    await cache.lookup("store", "new");

    expect([...cache["failures"].keys()]).toEqual([keyOf("new")]);
  });
});
