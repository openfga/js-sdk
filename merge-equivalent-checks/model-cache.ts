/**
 * How many models a client keeps. The least recently used one is dropped first.
 */
export const MAX_MODELS = 32;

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
 */
export type ModelLookup<T> = { value: T; hit: boolean } | { error: unknown; hit: false };

export interface ModelCacheOptions {
  /** How many models to keep. */
  maxModels?: number;
  /** How long to keep a failed read's error, in milliseconds. 0, the default, keeps nothing. */
  failureWindow?: (error: unknown) => number;
}

// A cached value, or a failed read's error kept until `until` (from performance.now).
type Entry<T> = { value: T } | { error: unknown; until: number };

/**
 * An in-memory cache of values worked out from authorization models, used by batchCheck's
 * `mergeEquivalentChecks` option.
 *
 * A model never changes once it's written, so a cached value never goes stale. A failed read's error is kept for
 * its failure window, if any. Overlapping lookups with the same Authorization header share one read.
 */
export class ModelCache<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly reads = new Map<string, Promise<T>>();
  private readonly maxModels: number;
  private readonly failureWindow: (error: unknown) => number;

  constructor(private readonly read: ModelReader<T>, options: ModelCacheOptions = {}) {
    this.maxModels = options.maxModels ?? MAX_MODELS;
    this.failureWindow = options.failureWindow ?? (() => 0);
  }

  /**
   * Returns the value for a model, reading the model if it isn't cached. In a failure window, returns the kept
   * error without reading. A shared read is sent with the headers of the lookup that started it.
   */
  async lookup(storeId: string, authorizationModelId: string, headers?: Record<string, string>): Promise<ModelLookup<T>> {
    const key = JSON.stringify([storeId, authorizationModelId]);
    const entry = this.entries.get(key);
    if (entry && "value" in entry) {
      this.store(key, entry);
      return { value: entry.value, hit: true };
    }
    if (entry && performance.now() < entry.until) {
      return { error: entry.error, hit: false };
    }

    // Calls with other credentials don't share the read, so a call never gets another call's 401 or 403.
    const readKey = JSON.stringify([storeId, authorizationModelId, authorizationOf(headers)]);
    const read = this.reads.get(readKey) ?? this.startRead(key, readKey, storeId, authorizationModelId, headers);
    try {
      return { value: await read, hit: false };
    } catch (error) {
      return { error, hit: false };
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
        this.store(key, { value });
        return value;
      }, (error) => {
        this.storeFailure(key, error);
        throw error;
      })
      .finally(() => this.reads.delete(readKey));
    this.reads.set(readKey, read);
    return read;
  }

  private storeFailure(key: string, error: unknown): void {
    const window = this.failureWindow(error);
    const cached = this.entries.get(key);
    // Never replaces a value another call's read cached meanwhile.
    if (window > 0 && !(cached && "value" in cached)) {
      this.store(key, { error, until: performance.now() + window });
    }
  }

  private store(key: string, entry: Entry<T>): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxModels) {
        break;
      }
      this.entries.delete(oldest);
    }
  }
}

// The values of the call's own Authorization headers, in any case. None when the call has none.
function authorizationOf(headers: Record<string, string> = {}): string[] {
  return Object.keys(headers).filter((name) => name.toLowerCase() === "authorization").map((name) => headers[name]);
}
