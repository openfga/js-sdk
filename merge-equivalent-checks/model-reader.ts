import type { AxiosInstance } from "axios";

import { OpenFgaApi, OpenFgaApiFp } from "../api";
import { AuthorizationModel, ErrorCode, NotFoundErrorCode } from "../apiModel";
import { DEFAULT_CONNECTION_TIMEOUT_IN_MS } from "../base";
import type { Credentials } from "../credentials";
import {
  FgaApiAuthenticationError,
  FgaApiError,
  FgaApiNotFoundError,
  FgaApiValidationError,
  FgaError,
} from "../errors";

// The model or store doesn't exist: BatchCheck would fail the same way.
const MISSING_MODEL_OR_STORE_CODES: ReadonlySet<string> = new Set<string>([
  ErrorCode.AuthorizationModelNotFound,
  NotFoundErrorCode.StoreIdNotFound,
]);

/**
 * The model read failed because the SDK couldn't get an access token for it. The call fails with `error`, as it
 * would with the option off.
 */
export class TokenRequestError extends Error {
  name = "TokenRequestError";

  // The message is never shown: the call fails with `error` itself.
  constructor(public readonly error: unknown) {
    super("Couldn't get an access token to read the authorization model");
  }
}

/**
 * Reads an authorization model for batchCheck's `mergeEquivalentChecks` option, through `api`'s credentials and
 * HTTP client, so it shares their access token with the checks.
 *
 * The read is sent once, without retries: a failed read either fails the call or sends the checks unmerged right
 * away (see {@link modelReadFailsCall}). The token request keeps its usual retries, since the checks need the token
 * too. If the SDK can't get a token, the error is a {@link TokenRequestError}. The read always has a timeout (see
 * {@link modelReadTimeout}).
 */
export async function readAuthorizationModel(
  api: OpenFgaApi,
  storeId: string,
  authorizationModelId: string,
  headers?: Record<string, string>,
): Promise<AuthorizationModel> {
  const request = await OpenFgaApiFp(api["configuration"], tagTokenRequestFailures(api["credentials"]))
    .readAuthorizationModel(storeId, authorizationModelId, {
      headers: { ...headers },
      retryParams: { maxRetry: 0 },
      timeout: modelReadTimeout(api["configuration"].baseOptions, api["axios"]),
    });
  const response = await request(api["axios"]);
  if (!response.authorization_model) {
    throw new FgaError("The authorization model response is empty");
  }
  return response.authorization_model;
}

/**
 * The timeout of a model read, in milliseconds: the one the client's other requests get (from `baseOptions`, else
 * the axios instance), or the SDK's default if they have none. Every call waiting for the model shares the read, so
 * it must end even when the caller's own axios instance has no timeout.
 */
export function modelReadTimeout(baseOptions: object | undefined, axios: AxiosInstance | undefined): number {
  // baseOptions is typed with only `headers`, but callers can set any axios option on it.
  const timeout = (baseOptions as { timeout?: unknown } | undefined)?.timeout ?? axios?.defaults.timeout;
  return typeof timeout === "number" && timeout > 0 ? timeout : DEFAULT_CONNECTION_TIMEOUT_IN_MS;
}

/**
 * Whether a model read error fails the batchCheck call instead of sending the checks unmerged: the SDK couldn't
 * get an access token, the credentials can't read the model (a 401 or 403), or the model or store doesn't exist.
 */
export function modelReadFailsCall(error: unknown): boolean {
  if (error instanceof TokenRequestError || error instanceof FgaApiAuthenticationError) {
    return true;
  }
  return (error instanceof FgaApiValidationError || error instanceof FgaApiNotFoundError)
    && MISSING_MODEL_OR_STORE_CODES.has(error.apiErrorCode);
}

// How long calls send unmerged without reading after a model read that falls back: the response's Retry-After,
// at most MAX_FAILURE_WINDOW_MS, else DEFAULT_FAILURE_WINDOW_MS.
export const DEFAULT_FAILURE_WINDOW_MS = 1_000;
export const MAX_FAILURE_WINDOW_MS = 60_000;

/**
 * How long, in milliseconds, the model cache keeps a failed read's error. 0 for an error that fails the call.
 */
export function modelReadFailureWindow(error: unknown): number {
  if (modelReadFailsCall(error)) {
    return 0;
  }
  const retryAfter = retryAfterMs(error);
  return retryAfter === undefined ? DEFAULT_FAILURE_WINDOW_MS : Math.min(Math.max(retryAfter, 0), MAX_FAILURE_WINDOW_MS);
}

// The response's Retry-After in milliseconds, in seconds or as an HTTP date, if it has a valid one.
function retryAfterMs(error: unknown): number | undefined {
  const headers = error instanceof FgaApiError ? error.responseHeader ?? {} : {};
  const name = Object.keys(headers).find((key) => key.toLowerCase() === "retry-after");
  const value = name === undefined ? "" : String(headers[name]).trim();
  if (/^\d+$/.test(value)) {
    return Number(value) * 1000;
  }
  // An HTTP date has letters. Date.parse would read "1.5" as a date too.
  const date = /[a-z]/i.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(date) ? undefined : date - Date.now();
}

/**
 * The error a failed model read fails the call with: the token request's own error if that's what failed.
 */
export function callError(error: unknown): unknown {
  return error instanceof TokenRequestError ? error.error : error;
}

/**
 * The HTTP status of a failed model read, if it got a response.
 */
export function statusOf(error: unknown): number | undefined {
  return error instanceof FgaApiError ? error.statusCode : undefined;
}

/**
 * Warns that a model read failed and the checks go out unmerged. Never logs tokens, users, objects or context.
 */
export function warnModelReadFailed(error: unknown, storeId: string, authorizationModelId: string): void {
  const status = statusOf(error);
  const reason = status !== undefined ? `status: ${status}` : `error: ${error instanceof Error ? error.message : String(error)}`;
  console.warn(
    `mergeEquivalentChecks: couldn't read authorization model ${authorizationModelId} in store ${storeId} (${reason}). ` +
    "Sending checks unmerged."
  );
}

/**
 * Returns credentials that get their token from `credentials`, so they share it, and throw a
 * {@link TokenRequestError} if they can't get one.
 */
function tagTokenRequestFailures(credentials: Credentials): Credentials {
  const tagged: Credentials = Object.create(credentials);
  tagged.getAccessTokenHeader = async () => {
    try {
      return await credentials.getAccessTokenHeader();
    } catch (error) {
      throw new TokenRequestError(error);
    }
  };
  return tagged;
}
