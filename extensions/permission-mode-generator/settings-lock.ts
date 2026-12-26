// Locks compatible with Pi's proper-lockfile and pi-subagents' physical settings lease.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { errorCode } from "../../lib/errors.ts";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const STALE_MS = 10_000;
/** Orders strings by UTF-16 code unit, the order a bare .sort() uses, so lock acquisition order stays unchanged. */
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function processStart(pid: number): string | undefined {
	if (process.platform !== "linux") return undefined;
	try {
		const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
		return stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/)[19];
	} catch { return undefined; }
}
interface Owner { token: string; pid: number; hostname: string; processStart?: string }
function readOwner(lock: string): Owner | undefined {
	try {
		const owner = JSON.parse(fs.readFileSync(path.join(lock, "owner.json"), "utf8")) as Owner;
		if (typeof owner.token !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(owner.token) || typeof owner.hostname !== "string" || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) return undefined;
		return owner;
	} catch { return undefined; }
}
function dead(owner: Owner): boolean {
	if (owner.hostname !== os.hostname()) return false;
	try { process.kill(owner.pid, 0); } catch (error) { return errorCode(error) === "ESRCH"; }
	const current = processStart(owner.pid);
	return owner.processStart !== undefined && current !== undefined && owner.processStart !== current;
}
interface HeldLock { assert(): void; release(): void }

export function syncDirectory(directory: string): void {
	const fd = fs.openSync(directory, "r");
	try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

const mkdirIntent = "pi-permission-generator:mkdir-v1";
const mkdirIntentName = /^\.generator-mkdir-[a-f0-9]{64}$/i;

function rejectMkdirIntentName(name: string, file: string): void {
	if (mkdirIntentName.test(name)) throw new Error(`Path uses reserved directory creation intent name: ${file}`);
}

function hasMkdirIntent(marker: string): boolean {
	try {
		if (fs.readlinkSync(marker) !== mkdirIntent) throw new Error(`Directory creation intent conflicts with existing path: ${marker}`);
		return true;
	} catch (error) {
		if (errorCode(error) === "ENOENT") return false;
		if (errorCode(error) === "EINVAL") throw new Error(`Directory creation intent conflicts with existing path: ${marker}`);
		throw error;
	}
}

function pathExists(file: string): boolean {
	try { fs.statSync(file); return true; }
	catch (error) { if (errorCode(error) !== "ENOENT") throw error; return false; }
}

function unlinkIfPresent(file: string): void {
	try { fs.unlinkSync(file); }
	catch (error) { if (errorCode(error) !== "ENOENT") throw error; }
}

/** Make the intent visible before mkdir, including to a competing creator. */
function announceMkdirIntent(marker: string): void {
	for (;;) {
		try { fs.symlinkSync(mkdirIntent, marker); return; }
		catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
			if (hasMkdirIntent(marker)) return;
		}
	}
}

function createDirectory(directory: string): void {
	try { fs.mkdirSync(directory); }
	catch (error) { if (errorCode(error) !== "EEXIST") throw error; }
}

/** Persist each created entry, retaining recoverable intent until its parent is synced. */
export function mkdirDurably(directory: string): void {
	const target = path.resolve(directory), root = path.parse(target).root;
	let parent = root;
	const names = path.relative(root, target).split(path.sep).filter(Boolean);
	for (const name of names) rejectMkdirIntentName(name, target);
	for (const name of names) {
		const child = path.join(parent, name);
		const marker = path.join(parent, `.generator-mkdir-${createHash("sha256").update(name).digest("hex")}`);
		if (!pathExists(child)) {
			announceMkdirIntent(marker);
			syncDirectory(parent);
			createDirectory(child);
		} else if (!hasMkdirIntent(marker)) {
			parent = child;
			continue;
		}
		syncDirectory(child);
		syncDirectory(parent);
		unlinkIfPresent(marker);
		parent = child;
	}
}

/** Create the lock directory and its owner file; an owner-file failure removes the directory only while it is still the one created here. */
function createLease(lock: string, owner: Owner): HeldLock {
	fs.mkdirSync(lock, { mode: 0o700 });
	const created = fs.statSync(lock);
	try { fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify(owner), { flag: "wx", mode: 0o600 }); }
	catch (error) {
		try {
			const current = fs.statSync(lock);
			if (current.dev === created.dev && current.ino === created.ino && !fs.existsSync(path.join(lock, "owner.json"))) fs.rmdirSync(lock);
		} catch { /* best effort; never remove a replacement */ }
		throw error;
	}
	return {
		assert() { if (readOwner(lock)?.token !== owner.token) throw new Error(`Lock compromised: ${lock}`); },
		release() { if (readOwner(lock)?.token === owner.token) fs.rmSync(lock, { recursive: true }); },
	};
}

/** Move a dead owner's lock aside so the caller can retry; a competing recovery that already moved it is fine. */
function retireDeadOwner(lock: string, previous: Owner): void {
	const retired = `${lock}.retired-${previous.token}`;
	try { fs.renameSync(lock, retired); }
	catch (renameError) {
		if (errorCode(renameError) !== "ENOENT" && readOwner(retired)?.token !== previous.token) throw renameError;
		return;
	}
	if (readOwner(retired)?.token !== previous.token) throw new Error(`Retired lock owner changed during recovery: ${lock}`);
}

async function lease(lock: string): Promise<HeldLock> {
	const owner: Owner = { token: randomUUID(), pid: process.pid, hostname: os.hostname(), processStart: processStart(process.pid) };
	const deadline = Date.now() + 10_000;
	for (;;) {
		try { return createLease(lock, owner); }
		catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
			const previous = readOwner(lock);
			if (previous && dead(previous)) { retireDeadOwner(lock, previous); continue; }
			if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock: ${lock}`);
			await sleep(10);
		}
	}
}

/** Remove a lock directory whose mtime is older than STALE_MS; true when it was removed. */
function removeStaleLock(lock: string): boolean {
	try {
		if (fs.statSync(lock).mtimeMs >= Date.now() - STALE_MS) return false;
		fs.rmdirSync(lock);
		return true;
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw error;
		return false;
	}
}

async function createLockDirectory(lock: string): Promise<void> {
	const deadline = Date.now() + 20_000;
	for (;;) {
		try { fs.mkdirSync(lock); return; }
		catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
			if (removeStaleLock(lock)) continue;
			if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock: ${lock}`);
			await sleep(20);
		}
	}
}

/** Keep the lock directory's mtime fresh and notice when it is replaced or touched by someone else. */
function holdLockDirectory(lock: string): HeldLock {
	let initial: fs.Stats;
	try { initial = fs.statSync(lock); } catch (error) { try { fs.rmdirSync(lock); } catch {} throw error; }
	let expectedMtime = initial.mtimeMs;
	let compromised = false;
	const same = () => {
		try { const stat = fs.statSync(lock); return stat.ino === initial.ino && stat.dev === initial.dev && stat.mtimeMs === expectedMtime; }
		catch { return false; }
	};
	const timer = setInterval(() => {
		try {
			if (!same()) { compromised = true; return; }
			const now = new Date();
			fs.utimesSync(lock, now, now);
			expectedMtime = fs.statSync(lock).mtimeMs;
		} catch { compromised = true; }
	}, STALE_MS / 2);
	timer.unref();
	return {
		assert() { if (compromised || !same()) throw new Error(`Lock compromised: ${lock}`); },
		release() { clearInterval(timer); if (!compromised && same()) fs.rmdirSync(lock); },
	};
}

async function properLock(lock: string): Promise<HeldLock> {
	await createLockDirectory(lock);
	return holdLockDirectory(lock);
}

const MAX_SYMLINK_FOLLOWS = 40;
interface ComponentInspection { link?: string; missing?: boolean }

/** What one path component is: a symlink (with its target text), missing, or an ordinary entry. A non-directory with components still to come is ENOTDIR. */
function inspectComponent(candidate: string, hasMoreComponents: boolean): ComponentInspection {
	try {
		const stat = fs.lstatSync(candidate);
		if (stat.isSymbolicLink()) return { link: fs.readlinkSync(candidate) };
		if (hasMoreComponents && !stat.isDirectory()) {
			const error = new Error(`Not a directory: ${candidate}`) as NodeJS.ErrnoException;
			error.code = "ENOTDIR";
			throw error;
		}
		return {};
	} catch (error) {
		if (errorCode(error) !== "ENOENT") throw error;
		return { missing: true };
	}
}

/** Position after following a symlink: an absolute target restarts at its root, a relative one continues from `current`. */
function followLink(target: string, current: string, components: string[]): { current: string; components: string[] } {
	const absolute = path.isAbsolute(target);
	const base = absolute ? path.parse(target).root : current;
	return { current: base, components: (absolute ? target.slice(base.length) : target).split(path.sep).concat(components) };
}

/** Resolve links component by component, including missing targets, without traversing reserved names. */
export function physicalPath(file: string): string {
	const absolute = path.isAbsolute(file) ? file : `${process.cwd()}${path.sep}${file}`;
	let current = path.parse(absolute).root;
	let components = absolute.slice(current.length).split(path.sep);
	let missing = false, links = 0;
	while (components.length) {
		const name = components.shift()!;
		if (!name || name === ".") continue;
		if (name === "..") {
			if (missing) throw new Error(`Cannot resolve path through a missing directory and ..: ${file}`);
			current = path.dirname(current);
			continue;
		}
		rejectMkdirIntentName(name, file);
		const candidate = path.join(current, name);
		const inspected: ComponentInspection = missing ? {} : inspectComponent(candidate, components.length > 0);
		if (inspected.link !== undefined) {
			if (++links > MAX_SYMLINK_FOLLOWS) throw new Error(`Symlink cycle or too many links: ${file}`);
			({ current, components } = followLink(inspected.link, current, components));
			continue;
		}
		missing ||= inspected.missing === true;
		current = candidate;
	}
	return current;
}

/** Coordinate all generator output/baseline paths, then Pi's requested lock and the physical lease. */
export async function withOutputLocks<T>(files: string[], settingsPath: string | undefined, action: (assertOwned: () => void) => Promise<T> | T): Promise<T> {
	const locks: HeldLock[] = [];
	try {
		for (const file of [...new Set(files.map(physicalPath))].sort(compareStrings)) {
			mkdirDurably(path.dirname(file));
			locks.push(await lease(`${file}.generator-lock`));
		}
		if (settingsPath) {
			const requested = path.resolve(settingsPath);
			mkdirDurably(path.dirname(requested));
			locks.push(await properLock(`${requested}.lock`));
			const target = physicalPath(requested);
			mkdirDurably(path.dirname(target));
			locks.push(await lease(`${target}.write-lock`));
		}
		const assertOwned = () => { for (const lock of locks) lock.assert(); };
		assertOwned();
		const result = await action(assertOwned);
		assertOwned();
		return result;
	} finally {
		for (const lock of locks.reverse()) lock.release();
	}
}
