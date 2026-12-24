/**
 * How many models a client keeps. The least recently used one is dropped first.
 */
export const MAX_MODELS = 32;

/**
 * How many failed reads a client keeps at most. When full, a new one is kept only if an expired one can go.
 */
export const MAX_FAILURES = 1_000;

/**
 * Reads a model and works out the value to cache for it.
 */
export type ModelReader<T> = (
  storeId: string,
  authorizationModelId: string,
  headers?: Record<string, string>,
) => Promise<T>;

/**
 * The result of a lookup: the cached value, or the error from reading the model.
 * `hit` is true only when the value was already cached. Waiting for another lookup's read is a miss.
 * `started` is true only when this lookup started the read that failed, so the error came from its own headers.
 */
export type ModelLookup<T> = { value: T; hit: boolean } | { error: unknown; hit: false; started: boolean };

export interface ModelCacheOptions {
  /** How many models to keep. */
  maxModels?: number;
  /** How many failed reads to keep at most. */
  maxFailures?: number;
  /** How long to keep a failed read's error, in milliseconds. 0, the default, keeps nothing. */
  failureWindow?: (error: unknown) => number;
}

// A failed read's error for the model `model`, kept until `until` (from performance.now).
type Failure = { model: string; error: unknown; until: number };

/**
 * An in-memory cache of values worked out from authorization models, used by batchCheck's
 * `mergeEquivalentChecks` option.
 *
 * A model never changes once it's written, so a cached value never goes stale. A failed read's error is kept for
 * its failure window, if any. Reads and kept failures are per Authorization header; cached values aren't.
 * A read is never cancelled: other lookups may be waiting for it.
 */
export class ModelCache<T> {
  private readonly values = new Map<string, T>();
  // Kept apart from the values, so they never take a cached model's place.
  private readonly failures = new Map<string, Failure>();
  private readonly reads = new Map<string, Promise<T>>();
  private readonly maxModels: number;
  private readonly maxFailures: number;
  private readonly failureWindow: (error: unknown) => number;

  constructor(private readonly read: ModelReader<T>, options: ModelCacheOptions = {}) {
    this.maxModels = options.maxModels ?? MAX_MODELS;
    this.maxFailures = options.maxFailures ?? MAX_FAILURES;
    this.failureWindow = options.failureWindow ?? (() => 0);
  }

  /**
   * Returns the value for a model, reading the model if it isn't cached. In a failure window, returns the kept
   * error without reading. A shared read is sent with the headers of the lookup that started it.
   */
  async lookup(storeId: string, authorizationModelId: string, headers?: Record<string, string>): Promise<ModelLookup<T>> {
    const key = JSON.stringify([storeId, authorizationModelId]);
    if (this.values.has(key)) {
      return { value: this.touch(key), hit: true };
    }

    // Keyed by the Authorization header: calls with another one share neither a read nor a kept failure. Calls with
    // the same one share both, even if other headers carry other credentials.
    const readKey = JSON.stringify([storeId, authorizationModelId, authorizationOf(headers)]);
    const failure = this.failures.get(readKey);
    if (failure && performance.now() < failure.until) {
      return { error: failure.error, hit: false, started: false };
    }
    this.failures.delete(readKey);

    const shared = this.reads.get(readKey);
    const read = shared ?? this.startRead(key, readKey, storeId, authorizationModelId, headers);
    try {
      return { value: await read, hit: false };
    } catch (error) {
      return { error, hit: false, started: !shared };
    }
  }

  private startRead(
    key: string,
    readKey: string,
    storeId: string,
    authorizationModelId: string,
    headers?: Record<string, string>,
  ): Promise<T> {
    // The read starts on a later tick, so it's always registered before it can finish and remove itself.
    const read = Promise.resolve()
      .then(() => this.read(storeId, authorizationModelId, headers))
      .then((value) => {
        this.store(key, value);
        this.forgetFailures(key);
        return value;
      }, (error) => {
        this.keepFailure(key, readKey, error);
        throw error;
      })
      .finally(() => this.reads.delete(readKey));
    this.reads.set(readKey, read);
    return read;
  }

  // Drops the model's kept failures, whatever their headers: the model is cached now.
  private forgetFailures(key: string): void {
    for (const [readKey, failure] of this.failures) {
      if (failure.model === key) {
        this.failures.delete(readKey);
      }
    }
  }

  // Keeps the error for its window. When full, drops the expired ones first, and keeps nothing if none expired.
  private keepFailure(key: string, readKey: string, error: unknown): void {
    const window = this.failureWindow(error);
    if (window <= 0) {
      return;
    }
    const now = performance.now();
    if (this.failures.size >= this.maxFailures) {
      for (const [other, failure] of this.failures) {
        if (failure.until <= now) {
          this.failures.delete(other);
        }
      }
    }
    if (this.failures.size < this.maxFailures) {
      this.failures.set(readKey, { model: key, error, until: now + window });
    }
  }

  private touch(key: string): T {
    const value = this.values.get(key) as T;
    this.store(key, value);
    return value;
  }

  private store(key: string, value: T): void {
    this.values.delete(key);
    this.values.set(key, value);
    for (const oldest of this.values.keys()) {
      if (this.values.size <= this.maxModels) {
        break;
      }
      this.values.delete(oldest);
    }
  }
}

// The values of the call's own Authorization headers, in any case. None when the call has none.
function authorizationOf(headers: Record<string, string> = {}): string[] {
  return Object.keys(headers).filter((name) => name.toLowerCase() === "authorization").map((name) => headers[name]);
}
