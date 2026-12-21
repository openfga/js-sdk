import { FgaValidationError } from "../errors";
import { generateRandomIdWithNonUniqueFallback } from "./generate-random-id";

/**
 * Gives each batchCheck check without a correlation ID a generated one, set on the check, and throws if two checks
 * have the same ID. Returns the checks by correlation ID.
 *
 * It's one pass, so when it throws, only the checks before the repeated ID have been given one.
 */
export function assignCorrelationIds<T extends { correlationId?: string }>(checks: T[]): Map<string, T> {
  const correlationIdToCheck = new Map<string, T>();

  for (const check of checks) {
    // Generate a correlation ID if not provided
    if (!check.correlationId) {
      check.correlationId = generateRandomIdWithNonUniqueFallback();
    }

    // Ensure that correlation IDs are unique
    if (correlationIdToCheck.has(check.correlationId)) {
      throw new FgaValidationError("correlationId", "When calling batchCheck, correlation IDs must be unique");
    }
    correlationIdToCheck.set(check.correlationId, check);
  }

  return correlationIdToCheck;
}
