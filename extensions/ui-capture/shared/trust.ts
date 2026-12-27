import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentDirectory } from "../../../lib/agent-dir.ts";
import { errorCode } from "../../../lib/errors.ts";
import { parseJsonc } from "../../../lib/jsonc.ts";

export type TrustedCommand = { command: string; argv: string[]; shell: boolean };

// The state of one parseCommand scan: the words finished so far, the word being read, and the quoting mode.
type CommandScan = { argv: string[]; word: string; started: boolean; quote: string; escaped: boolean; shell: boolean };
const SHELL_METACHARACTERS = /[;&|<>$`()*?\[\]{}~#]/;

function appendToWord(scan: CommandScan, ch: string): void {
	scan.word += ch;
	scan.started = true;
}
function scanQuoted(scan: CommandScan, ch: string): void {
	if (ch === scan.quote) { scan.quote = ""; return; }
	if (scan.quote === '"' && /[$`]/.test(ch)) scan.shell = true;
	appendToWord(scan, ch);
}
function scanUnquoted(scan: CommandScan, ch: string): void {
	if (ch === "'" || ch === '"') { scan.quote = ch; scan.started = true; return; }
	if (/\s/.test(ch)) {
		if (scan.started) { scan.argv.push(scan.word); scan.word = ""; scan.started = false; }
		return;
	}
	if (SHELL_METACHARACTERS.test(ch)) scan.shell = true;
	appendToWord(scan, ch);
}
function scanCharacter(scan: CommandScan, ch: string): void {
	if (scan.escaped) { appendToWord(scan, ch); scan.escaped = false; }
	else if (ch === "\\" && scan.quote !== "'") { scan.escaped = true; scan.started = true; }
	else if (scan.quote) scanQuoted(scan, ch);
	else scanUnquoted(scan, ch);
}

// Parse quotes even for allowlisted shell commands, so malformed input never runs.
export function parseCommand(command: string): TrustedCommand {
	if (!command.trim() || /[\0\r\n]/.test(command)) throw new Error("malformed command");
	const scan: CommandScan = { argv: [], word: "", started: false, quote: "", escaped: false, shell: false };
	for (const ch of command) scanCharacter(scan, ch);
	if (scan.quote || scan.escaped) throw new Error("malformed command: unclosed quote or escape");
	if (scan.started) scan.argv.push(scan.word);
	if (!scan.argv.length || !scan.argv[0]) throw new Error("malformed command: missing executable");
	return { command, argv: scan.argv, shell: scan.shell };
}

function matches(pattern: string, value: string): boolean {
	const regex = pattern.split("*").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
	return new RegExp(`^${regex}$`, "s").test(value);
}

export function trustCommand(command: string, allowedCommands: string[]): TrustedCommand {
	const parsed = parseCommand(command);
	if ((!parsed.shell && parsed.argv[0] === "just") || allowedCommands.some(pattern => matches(pattern, command))) return parsed;
	throw new Error(`Untrusted command: ${command}\nAdd to ~/.pi/agent/ui-capture.jsonc allowedCommands: ${JSON.stringify(command)}`);
}

export async function readAllowedCommands(path = join(agentDirectory(), "ui-capture.jsonc")): Promise<string[]> {
	let text: string;
	try { text = await readFile(path, "utf8"); }
	catch (error) { if (errorCode(error) === "ENOENT") return []; throw error; }
	const config = parseJsonc(text, path);
	if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error(`${path}: expected an object`);
	const allowed = (config as Record<string, unknown>).allowedCommands;
	if (allowed === undefined) return [];
	if (!Array.isArray(allowed) || !allowed.every(value => typeof value === "string")) throw new Error(`${path}: allowedCommands must be an array of strings`);
	return allowed;
}
