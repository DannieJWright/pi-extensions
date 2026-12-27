import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { errorCode, errorMessage } from "../../lib/errors.ts";
import { redactUrl } from "./shared/redact.ts";
import { inspectDom } from "./dom.ts";
import { publishArtifact, type ArtifactDirectory } from "./artifacts/artifacts.ts";
import { DEFAULT_READY_TIMEOUT_SECONDS, MILLISECONDS_PER_SECOND, parseViewport, readySpec, safeComponent, type CaptureSpec, type ServerSpec, type Step, type StepVerb } from "./shared/spec.ts";
import type { Box, CaptureDriver, ElementSnapshot } from "./steps.ts";
import type { ShotEvidence } from "./diff.ts";
import { combineCleanupErrors, errorText } from "./errors.ts";
import { runGit } from "./git.ts";

// The parts of Playwright this driver calls, declared here so the code is checked without the playwright types installed.
type PlaywrightLocator = {
	count(): Promise<number>; boundingBox(): Promise<Box | null>; waitFor(options: { state: "visible"; timeout?: number }): Promise<unknown>;
	fill(value: string): Promise<unknown>; hover(): Promise<unknown>; click(): Promise<unknown>; focus(): Promise<unknown>; scrollIntoViewIfNeeded(): Promise<unknown>;
};
type PlaywrightPage = {
	on(event: "console", handler: (message: { type(): string; text(): string }) => void): unknown;
	goto(url: string, options: { waitUntil: "load"; timeout?: number }): Promise<unknown>;
	url(): string;
	locator(selector: string): PlaywrightLocator;
	evaluate<Result>(pageFunction: string | ((...args: never[]) => Result), argument?: unknown): Promise<Result>;
	waitForFunction(pageFunction: (text: string) => boolean, argument: string, options: { timeout: number }): Promise<unknown>;
	waitForTimeout(ms: number): Promise<unknown>;
	screenshot(options: { type: "png"; clip?: Box; fullPage?: boolean }): Promise<Buffer>;
	keyboard: { press(key: string): Promise<unknown> };
	clock: { install(options: { time: Date }): Promise<unknown> };
};
type InitScriptInput = { storage: Record<string, string>; theme: string | undefined; themeKey: string | undefined };
type PlaywrightContext = { addInitScript(script: (input: InitScriptInput) => void, input: InitScriptInput): Promise<unknown>; newPage(): Promise<PlaywrightPage>; close(): Promise<unknown> };
type PlaywrightBrowser = { newContext(options: Record<string, unknown>): Promise<PlaywrightContext>; close(): Promise<unknown> };
type PlaywrightModule = { chromium: { launch(options: { chromiumSandbox: boolean; args?: string[] }): Promise<PlaywrightBrowser> } };
// A CommonJS package imported as an ES module exposes its exports under `default`.
export type PlaywrightExports = PlaywrightModule | { default: PlaywrightModule };

export function gitRoot(sessionDirectory: string): Promise<string> {
	return runGit(sessionDirectory, ["rev-parse", "--show-toplevel"]);
}

// A package directory is an anchor, not a path to the Playwright module itself.
export async function resolvePlaywright(root: string, server: ServerSpec, packageDirectory?: string): Promise<PlaywrightExports> {
	const anchor = resolve(root, packageDirectory ?? (typeof server.cwd === "string" ? server.cwd : "."));
	const require = createRequire(join(anchor, "package.json"));
	for (const name of ["playwright", "@playwright/test"]) {
		let path: string;
		try { path = require.resolve(name); }
		catch (error) {
			if (errorCode(error) === "MODULE_NOT_FOUND") continue;
			throw new Error(`Could not resolve ${name} from ${anchor}: ${errorMessage(error)}`, { cause: error });
		}
		try { return await import(pathToFileURL(path).href); }
		catch (error) { throw new Error(`Resolved ${name} at ${path}, but failed to load: ${errorMessage(error)}`, { cause: error }); }
	}
	throw new Error(`Playwright not found from ${anchor}; install the playwright or @playwright/test dev dependency`);
}

function object(value: unknown, name: string): Record<string, unknown> {
	if (value === undefined) return {};
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} must be a mapping`);
	return value as Record<string, unknown>;
}
function navigationError(error: unknown): boolean { return /execution context was destroyed|navigation|cannot find context/i.test(String(error)); }
function sandboxRestricted(error: unknown): boolean {
	if (error === null || typeof error !== "object") return false;
	if ((error as { code?: unknown }).code === "EPERM") return true;
	return /\bEPERM\b|no usable sandbox|sandboxing failed|operation not permitted/i.test(String(error));
}
async function launchBrowser(playwright: PlaywrightModule): Promise<PlaywrightBrowser> {
	try { return await playwright.chromium.launch({ chromiumSandbox: true }); }
	catch (error) {
		if (!sandboxRestricted(error)) throw error;
		try { return await playwright.chromium.launch({ chromiumSandbox: false, args: ["--no-sandbox"] }); }
		catch (fallbackError) { throw new AggregateError([error, fallbackError], `${errorText(error)}; sandbox fallback failed: ${errorText(fallbackError)}`); }
	}
}
async function closeResources(context: PlaywrightContext | undefined, closeBrowser: () => Promise<unknown>): Promise<void> {
	try { if (context) await context.close(); }
	catch (error) {
		try { await closeBrowser(); } catch (cleanupError) { throw combineCleanupErrors(error, cleanupError); }
		throw error;
	}
	await closeBrowser();
}
function wholeBox(box: Box): Box {
	const x = Math.floor(box.x), y = Math.floor(box.y);
	return { x, y, width: Math.ceil(box.x + box.width) - x, height: Math.ceil(box.y + box.height) - y };
}

export class PlaywrightDriver implements CaptureDriver {
	readonly consoleErrors: string[] = [];
	readonly shots: ShotEvidence[] = [];
	readonly browser: PlaywrightBrowser; readonly context: PlaywrightContext; readonly page: PlaywrightPage; readonly spec: CaptureSpec; readonly baseUrl: string; readonly outputDir: ArtifactDirectory; readonly phase: "before" | "after";
	constructor(browser: PlaywrightBrowser, context: PlaywrightContext, page: PlaywrightPage, spec: CaptureSpec, baseUrl: string, outputDir: ArtifactDirectory, phase: "before" | "after") {
		this.browser = browser; this.context = context; this.page = page; this.spec = spec; this.baseUrl = baseUrl; this.outputDir = outputDir; this.phase = phase;
		page.on("console", message => { if (message.type() === "error") this.consoleErrors.push(redactUrl(message.text())); });
	}
	async open(): Promise<void> {
		const entry = (this.spec.conditions.entry ?? "/") as string;
		const ready = readySpec(this.spec.server);
		const timeout = (typeof ready.timeout === "number" && ready.timeout > 0 ? ready.timeout : DEFAULT_READY_TIMEOUT_SECONDS) * MILLISECONDS_PER_SECOND;
		const navigate = async () => {
			await this.page.goto(new URL(entry, this.baseUrl).href, { waitUntil: "load", timeout });
			if (ready.selector !== undefined) {
				if (typeof ready.selector !== "string" || !ready.selector) throw new Error("server.ready.selector must be a string");
				await this.page.locator(ready.selector).waitFor({ state: "visible", timeout });
			}
			if (ready.not_text !== undefined) {
				if (typeof ready.not_text !== "string") throw new Error("server.ready.not_text must be a string");
				await this.page.waitForFunction((text: string) => !document.body?.innerText.includes(text), ready.not_text, { timeout });
			}
		};
		try { await navigate(); } catch (error) { if (!navigationError(error)) throw error; await navigate(); }
	}
	async inspect(selector: string, fields: string[]): Promise<ElementSnapshot[]> { return this.page.evaluate(inspectDom, { selector, fields }); }
	async wait(ms: number): Promise<void> { await this.page.waitForTimeout(ms); }
	now(): number { return Date.now(); }
	async perform(verb: Exclude<StepVerb, "assert" | "read" | "measure">, target: unknown, options: Step): Promise<unknown> {
		if (verb === "screenshot") return this.screenshot(target);
		if (verb === "eval") {
			if (typeof target !== "string") throw new Error("eval requires an expression");
			return this.page.evaluate(target);
		}
		if (typeof target !== "string" || !target) throw new Error(`${verb} requires a string target`);
		if (verb === "goto") { await this.page.goto(new URL(target, this.baseUrl).href, { waitUntil: "load" }); return { url: redactUrl(this.page.url()) }; }
		if (verb === "press") return this.page.keyboard.press(target);
		const locator = this.page.locator(target);
		switch (verb) {
			case "fill": if (typeof options.value !== "string") throw new Error("fill requires a string value"); return locator.fill(options.value);
			case "hover": return locator.hover();
			case "click": return locator.click();
			case "focus": return locator.focus();
			case "scroll_to": return locator.scrollIntoViewIfNeeded();
			case "wait_for": return locator.waitFor({ state: "visible" });
			default: throw new Error(`unknown step verb: ${String(verb)}`);
		}
	}
	// Bounds are integer CSS pixels relative to the screenshot's top-left. Device scale is fixed to 1.
	async screenshot(value: unknown = {}): Promise<ShotEvidence> {
		const shot = object(value, "screenshot");
		const name = shot.name === undefined ? undefined : safeComponent(shot.name, "screenshot name");
		const path = `${this.phase}${name ? `-${name}` : ""}.png`;
		const geometry = await this.page.evaluate(() => ({ scrollX: window.scrollX, scrollY: window.scrollY, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }));
		let origin = { x: geometry.scrollX, y: geometry.scrollY };
		let clip: Box | undefined;
		if (shot.target !== undefined) {
			if (typeof shot.target !== "string" || !shot.target) throw new Error("screenshot target must be a selector");
			if (shot.full_page === true) throw new Error("screenshot cannot combine target and full_page");
			const locator = this.page.locator(shot.target);
			if (await locator.count() !== 1) throw new Error(`screenshot target must match exactly one element: ${shot.target}`);
			const b = await locator.boundingBox(); if (!b) throw new Error(`missing screenshot target: ${shot.target}`);
			const padding = shot.padding ?? 0;
			if (typeof padding !== "number" || !Number.isFinite(padding) || padding < 0) throw new Error("screenshot padding must be non-negative");
			clip = wholeBox({ x: b.x + geometry.scrollX - padding, y: b.y + geometry.scrollY - padding, width: b.width + 2 * padding, height: b.height + 2 * padding });
			if (clip.x < 0 || clip.y < 0 || clip.width <= 0 || clip.height <= 0 || clip.x + clip.width > geometry.width || clip.y + clip.height > geometry.height) throw new Error("padded screenshot target is out of page bounds");
			origin = { x: clip.x, y: clip.y };
		} else if (shot.full_page === true) origin = { x: 0, y: 0 };
		const regions = object(this.spec.diff?.regions, "diff.regions");
		const bounds: Record<string, Box | null> = {};
		for (const [region, definition] of Object.entries(regions)) {
			if (Array.isArray(definition)) continue; // Fixed coordinates already use the selected image space.
			const target = object(definition, `diff region ${region}`).target;
			if (typeof target !== "string" || !target) throw new Error(`diff region ${region} requires a selector or coordinates`);
			const locator = this.page.locator(target);
			if (await locator.count() !== 1) { bounds[region] = null; continue; }
			const b = await locator.boundingBox();
			bounds[region] = b ? wholeBox({ x: b.x + geometry.scrollX - origin.x, y: b.y + geometry.scrollY - origin.y, width: b.width, height: b.height }) : null;
		}
		const png = await this.page.screenshot({ type: "png", ...(clip ? { clip } : { fullPage: shot.full_page === true }) });
		await publishArtifact(this.outputDir, path, png);
		const evidence = { name, path, bounds }; this.shots.push(evidence); return evidence;
	}
	async close(): Promise<void> { await closeResources(this.context, () => this.browser.close()); }
}

export async function createDriver(options: { root: string; spec: CaptureSpec; baseUrl: string; outputDir: ArtifactDirectory; phase: "before" | "after"; packageDirectory?: string; playwright?: PlaywrightExports; signal?: AbortSignal }): Promise<PlaywrightDriver> {
	const { spec } = options;
	const root = await gitRoot(options.root);
	const module = options.playwright ?? await resolvePlaywright(root, spec.server, options.packageDirectory);
	const browser = await launchBrowser("chromium" in module ? module : module.default);
	let context: PlaywrightContext | undefined, closing: Promise<unknown> | undefined;
	const closeBrowser = () => closing ??= browser.close();
	const abort = () => { void closeBrowser().catch(() => {}); };
	options.signal?.addEventListener("abort", abort, { once: true });
	try {
		if (options.signal?.aborted) throw new Error("capture cancelled");
		const conditions = spec.conditions, view = parseViewport(conditions.viewport);
		const storage = (conditions.storage ?? {}) as Record<string, string>;
		const themeStorage = (conditions.theme_storage ?? {}) as Record<string, unknown>;
		context = await browser.newContext({ deviceScaleFactor: 1, ...(view ? { viewport: view } : {}), ...(conditions.locale ? { locale: conditions.locale } : {}), ...(conditions.theme ? { colorScheme: conditions.theme } : {}), ...(conditions.permissions ? { permissions: conditions.permissions } : {}) });
		const theme = typeof conditions.theme === "string" ? conditions.theme : undefined, themeKey = typeof themeStorage.key === "string" ? themeStorage.key : undefined;
		await context.addInitScript(({ storage, theme, themeKey }) => {
			for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
			if (themeKey && theme) localStorage.setItem(themeKey, theme);
			if (theme) { const apply = () => { if (document.documentElement) document.documentElement.style.colorScheme = theme; }; apply(); document.addEventListener("DOMContentLoaded", apply, { once: true }); }
		}, { storage, theme, themeKey });
		const page = await context.newPage();
		if (conditions.clock !== undefined) {
			await page.clock.install({ time: new Date(conditions.clock as string) });
		}
		const driver = new PlaywrightDriver(browser, context, page, spec, options.baseUrl, options.outputDir, options.phase);
		await driver.open();
		if (options.signal?.aborted) throw new Error("capture cancelled");
		return driver;
	} catch (error) {
		try { await closeResources(context, closeBrowser); } catch (cleanupError) { throw combineCleanupErrors(error, cleanupError); }
		throw error;
	} finally { options.signal?.removeEventListener("abort", abort); }
}
