import { errorMessage } from "./errors.ts";
// Minimal YAML subset shared by the feature-ledger extension and the capture skill.
// Supports: nested mappings, folded block scalars (>), lists of scalars and objects,
// flow arrays ([a, b]), flow maps ({a: b}), comments, plain and quoted scalars.
// Runs under plain node through native type stripping (Node >= 23; .mise.toml pins node 24).

const KEY = /^((?:[A-Za-z_][\w.-]*)|(?:'(?:[^']|'')*')|(?:"(?:[^"\\]|\\.)*")):\s*(.*)$/;

type Entry = { indent: number; text: string; lineNo: number };
type Value = unknown;

// Limitation: a mapping key is always a string. The parser stores keys as JavaScript object keys and does not record
// whether a key was quoted, so `5:` and `"5":` produce the same key and cannot be told apart by a caller.
// The top level must be a mapping: a document that starts with a list item throws `top level must be a mapping, found a list on line N`.
export function parseYaml(text: string): Record<string, Value> {
	const rawLines = text.split("\n");
	const entries: Entry[] = [];
	for (let i = 0; i < rawLines.length; i++) {
		const line = rawLines[i];
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		entries.push({ indent: line.length - trimmed.length, text: trimmed, lineNo: i });
	}
	if (entries.length === 0) return {};
	if (entries[0].text.startsWith("- ")) throw new Error(`top level must be a mapping, found a list on line ${entries[0].lineNo + 1}`);
	const [map, next] = parseMap(entries, rawLines, 0, entries[0].indent);
	if (next < entries.length) throw new Error(`bad line ${entries[next].lineNo + 1}: ${entries[next].text}`);
	return map;
}

function parseNode(entries: Entry[], rawLines: string[], i: number, indent: number): [Value, number] {
	if (entries[i].text.startsWith("- ")) return parseList(entries, rawLines, i, indent);
	return parseMap(entries, rawLines, i, indent);
}

function parseMap(entries: Entry[], rawLines: string[], i: number, indent: number): [Record<string, Value>, number] {
	const map: Record<string, Value> = {};
	while (i < entries.length && entries[i].indent === indent && !entries[i].text.startsWith("- ")) {
		const match = KEY.exec(entries[i].text);
		if (!match) throw new Error(`bad line ${entries[i].lineNo + 1}: ${entries[i].text}`);
		const key = String(valueOnLine(match[1], entries[i].lineNo));
		if (key === "__proto__") throw new Error(`forbidden key at line ${entries[i].lineNo + 1}: __proto__`);
		if (Object.hasOwn(map, key)) throw new Error(`duplicate key ${key} on line ${entries[i].lineNo + 1}`);
		const rest = match[2];
		if (rest === ">" || rest === ">-") {
			const [value, next] = readFoldedBlock(entries, rawLines, i, indent);
			map[key] = value;
			i = next;
			continue;
		}
		if (rest === "") {
			if (i + 1 < entries.length && entries[i + 1].indent > indent) {
				const [value, next] = parseNode(entries, rawLines, i + 1, entries[i + 1].indent);
				map[key] = value;
				i = next;
			} else if (i + 1 < entries.length && entries[i + 1].indent === indent && entries[i + 1].text.startsWith("- ")) {
				// A block sequence at the same indent as its key belongs to the key.
				const [value, next] = parseList(entries, rawLines, i + 1, indent);
				map[key] = value;
				i = next;
			} else {
				map[key] = null;
				i += 1;
			}
			continue;
		}
		map[key] = valueOnLine(rest, entries[i].lineNo);
		i += 1;
	}
	return [map, i];
}

function parseList(entries: Entry[], rawLines: string[], i: number, indent: number): [Value[], number] {
	const list: Value[] = [];
	while (i < entries.length && entries[i].indent === indent && entries[i].text.startsWith("- ")) {
		const content = entries[i].text.slice(2).trim();
		if (content === "") {
			const [value, next] = parseNode(entries, rawLines, i + 1, entries[i + 1].indent);
			list.push(value);
			i = next;
			continue;
		}
		const match = KEY.exec(content);
		if (match) {
			const synthetic = { ...entries[i], indent: indent + 2, text: content };
			const local = [...entries.slice(0, i), synthetic, ...entries.slice(i + 1)];
			const [item, next] = parseMap(local, rawLines, i, indent + 2);
			list.push(item);
			i = next;
			continue;
		}
		let value = valueOnLine(content, entries[i].lineNo);
		i += 1;
		// A wrapped list item continues on deeper-indented lines; join them back.
		while (i < entries.length && entries[i].indent > indent && !KEY.test(entries[i].text)) {
			if (typeof value === "string") value = `${value} ${entries[i].text}`;
			i += 1;
		}
		list.push(value);
	}
	return [list, i];
}

function readFoldedBlock(entries: Entry[], rawLines: string[], entryIndex: number, parentIndent: number): [string, number] {
	const lineNo = entries[entryIndex].lineNo;
	const lines: string[] = [];
	let j = lineNo + 1;
	while (j < rawLines.length) {
		const line = rawLines[j];
		const trimmed = line.trim();
		if (trimmed === "") { lines.push(""); j += 1; continue; }
		if (line.length - trimmed.length <= parentIndent) break;
		lines.push(trimmed);
		j += 1;
	}
	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	let folded = "";
	for (const line of lines) {
		if (line === "") { folded += "\n"; continue; }
		folded = folded === "" ? line : `${folded} ${line}`;
	}
	let next = entryIndex + 1;
	while (next < entries.length && entries[next].lineNo < j) next += 1;
	return [folded, next];
}

// Every parse failure names the line it happened on, so a caller can report the file and its position.
// Value checks report field paths instead, so this is the only place a line number comes from.
// An error that already names its line is a LocatedError and passes through; any other error gets the line added here.
class LocatedError extends Error {}

function valueOnLine(text: string, lineNo: number): Value {
	try {
		return scalar(text, lineNo);
	} catch (error) {
		if (error instanceof LocatedError) throw error;
		const detail = errorMessage(error);
		throw new Error(`bad line ${lineNo + 1}: ${detail}`);
	}
}

// A quote opens a quoted scalar only at a node's start, not inside a plain scalar.
// flowRoot is true when scanning the contents of a flow collection without its outer brackets.
function scanYaml(text: string, flowRoot: boolean, visit: (c: string, i: number, depth: number) => boolean | void): { quote: string; depth: number } {
	let quote = "", depth = 0, atStart = true, quotedNode = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (quote === "'" && c === "'" && text[i + 1] === "'") { i++; continue; }
			if (quote === '"' && c === "\\") { i++; continue; }
			if (c === quote) { quote = ""; quotedNode = true; }
			continue;
		}
		if (visit(c, i, depth) === false) break;
		if (atStart && (c === "'" || c === '"')) { quote = c; atStart = false; }
		else if (atStart && (c === "[" || c === "{")) { depth++; atStart = true; quotedNode = false; }
		else if ((flowRoot || depth > 0) && (c === "]" || c === "}")) { depth--; atStart = false; quotedNode = false; }
		else if ((flowRoot || depth > 0) && c === ",") { atStart = true; quotedNode = false; }
		else if ((flowRoot || depth > 0) && c === ":" && (quotedNode || !text[i + 1] || /[\s\[\]{},]/.test(text[i + 1]))) { atStart = true; quotedNode = false; }
		else if (!/\s/.test(c)) { atStart = false; quotedNode = false; }
	}
	return { quote, depth };
}

// Delimiters in quotes or nested collections are not separators.
function splitFlow(text: string, separator: string): string[] {
	const parts: string[] = [];
	let start = 0;
	const { quote, depth } = scanYaml(text, true, (c, i, depth) => {
		if (c === separator && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
	});
	if (quote || depth !== 0) throw new Error(`bad flow collection: ${text}`);
	parts.push(text.slice(start));
	return parts;
}

// lineNo is the source line the value came from. A flow collection lives on one line, so every nested
// value shares it, which is what lets a duplicate key inside one name its position like a block mapping does.
function scalar(text: string, lineNo: number): Value {
	text = text.trim();
	scanYaml(text, false, (c, i, depth) => {
		if (c === "#" && depth === 0 && (i === 0 || /\s/.test(text[i - 1]))) { text = text.slice(0, i).trim(); return false; }
	});
	if (text.startsWith("[") && text.endsWith("]")) {
		const inner = text.slice(1, -1).trim();
		return inner ? splitFlow(inner, ",").map((part) => scalar(part, lineNo)) : [];
	}
	if (text.startsWith("{") && text.endsWith("}")) {
		const inner = text.slice(1, -1).trim();
		const map: Record<string, Value> = {};
		if (inner) for (const part of splitFlow(inner, ",")) {
			const pieces = splitFlow(part, ":");
			if (pieces.length < 2) throw new Error(`bad flow map entry: ${part}`);
			const flowKey = String(scalar(pieces.shift()!, lineNo));
			if (flowKey === "__proto__") throw new Error("forbidden key: __proto__");
			if (Object.hasOwn(map, flowKey)) throw new LocatedError(`duplicate key ${flowKey} on line ${lineNo + 1}`);
			map[flowKey] = scalar(pieces.join(":"), lineNo);
		}
		return map;
	}
	if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'");
	if (text.startsWith('"') && text.endsWith('"')) {
		try {
			return JSON.parse(text);
		} catch {
			throw new Error(`bad quoted scalar: ${text}`);
		}
	}
	if (text === "true") return true;
	if (text === "false") return false;
	if (text === "null" || text === "~") return null;
	// A value with a leading zero is not read as a number: a commit hash such as 0092502 must keep its zeros.
	if (/^-?0$/.test(text) || /^-?[1-9]\d*$/.test(text) || /^-?(?:0|[1-9]\d*)\.\d+$/.test(text)) return Number(text);
	return text;
}

export function serializeYaml(data: Record<string, Value> | Value[]): string {
	const out: string[] = [];
	emitValue(out, data, 0);
	return `${out.join("\n")}\n`;
}

function emitValue(out: string[], value: Value, indent: number): void {
	if (Array.isArray(value)) {
		for (const item of value) {
			if (item && typeof item === "object" && !Array.isArray(item)) {
				const record = item as Record<string, Value>;
				const keys = Object.keys(record);
				const first = keys[0];
				if (first === undefined) { out.push(`${" ".repeat(indent)}- {}`); continue; }
				const value = record[first];
				const key = formatKey(first);
				if (value !== null && typeof value === "object" && Object.keys(value).length > 0) {
					out.push(`${" ".repeat(indent)}- ${key}:`);
					emitValue(out, value as Record<string, Value> | Value[], indent + 4);
				} else {
					out.push(`${" ".repeat(indent)}- ${key}: ${formatScalar(value)}`);
				}
				const rest: Record<string, Value> = {};
				for (const key of keys.slice(1)) rest[key] = record[key];
				emitValue(out, rest, indent + 2);
			} else {
				out.push(`${" ".repeat(indent)}- ${formatScalar(item)}`);
			}
		}
		return;
	}
	for (const [rawKey, item] of Object.entries(value as Record<string, Value>)) {
		const key = formatKey(rawKey);
		if (item === null || item === undefined) continue;
		if (typeof item === "string") {
			out.push(`${" ".repeat(indent)}${key}: ${formatScalar(item)}`);
		} else if (Array.isArray(item) || typeof item === "object") {
			if (Array.isArray(item) && item.length === 0) { out.push(`${" ".repeat(indent)}${key}: []`); continue; }
			if (!Array.isArray(item) && Object.keys(item).length === 0) { out.push(`${" ".repeat(indent)}${key}: {}`); continue; }
			out.push(`${" ".repeat(indent)}${key}:`);
			emitValue(out, item, indent + 2);
		} else {
			out.push(`${" ".repeat(indent)}${key}: ${formatScalar(item)}`);
		}
	}
}

function formatKey(key: string): string {
	return /^[A-Za-z_][\w.-]*$/.test(key) ? key : `'${key.replace(/'/g, "''")}'`;
}

function formatScalar(value: Value): string {
	if (value === null) return "null";
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (typeof value === "object") return JSON.stringify(value);
	const text = String(value);
	if (["true", "false", "null", "~"].includes(text) || /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text) || /^-?\d+$/.test(text)) return JSON.stringify(text);
	if (text !== "" && text.trim() === text && /^[A-Za-z0-9_./\- ]+$/.test(text) && !text.startsWith("- ")) return text;
	return JSON.stringify(text);
}
