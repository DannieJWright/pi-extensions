// Error text shown in capture results, and joining a failure with a cleanup failure. This is a leaf
// module: it imports nothing from the driver or the capture service, so diff logic can use it without
// depending upward on the orchestrator.
import { errorMessage } from "../../lib/errors.ts";
import { redactUrl } from "./shared/redact.ts";

export const errorText = (error: unknown) => redactUrl(errorMessage(error));

export function combineCleanupErrors(error: unknown, cleanupError: unknown): Error {
	return new AggregateError([error, cleanupError], `${errorText(error)}; cleanup failed: ${errorText(cleanupError)}`);
}
