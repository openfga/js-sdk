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

/**
 * An in-memory cache of values worked out from authorization models, used by batchCheck's
 * `mergeEquivalentChecks` option.
 *
 * A model never changes once it's written, so a cached value never goes stale. Only successful reads are
 * cached, so after a failure the next lookup reads again. Overlapping lookups with the same Authorization header
 * share one read.
 */
export class ModelCache<T> {
  private readonly values = new Map<string, T>();
  private readonly reads = new Map<string, Promise<T>>();

  constructor(private readonly read: ModelReader<T>, private readonly maxModels: number = MAX_MODELS) {}

  /**
   * Returns the value for a model, reading the model if it isn't cached. A shared read is sent with the headers of
   * the lookup that started it.
   */
  async lookup(storeId: string, authorizationModelId: string, headers?: Record<string, string>): Promise<ModelLookup<T>> {
    const key = JSON.stringify([storeId, authorizationModelId]);
    if (this.values.has(key)) {
      return { value: this.touch(key), hit: true };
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
        this.store(key, value);
        return value;
      })
      .finally(() => this.reads.delete(readKey));
    this.reads.set(readKey, read);
    return read;
  }

  private touch(key: string): T {
    const value = this.values.get(key) as T;
    this.values.delete(key);
    this.values.set(key, value);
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
