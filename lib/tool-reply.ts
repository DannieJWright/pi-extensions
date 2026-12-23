// Shared tool result builders. Pure: no files, no pi imports.
import { errorMessage } from "./errors.ts";

/** A tool result that holds one text block. `isError` is set only on a failure. */
export type ToolReply = { content: [{ type: "text"; text: string }]; details: {}; isError?: boolean };

/** A successful tool result: the text, with optional details. */
export function toolReply(text: string, details: {} = {}): ToolReply {
	return { content: [{ type: "text", text }], details };
}

/** A failed tool result. The failure text is the tool name, then the message of the thrown value or the message string. */
export function toolError(toolName: string, error: unknown): ToolReply {
	return { content: [{ type: "text", text: `${toolName}: ${errorMessage(error)}` }], details: {}, isError: true };
}
