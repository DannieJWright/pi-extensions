import { pathToFileURL } from "node:url";

// True when the module with this `import.meta.url` was started directly (`node file.ts`), not imported.
// Every command line entry point uses this one guard. Exit codes: 0 success, 1 the checked input has
// problems or drifted, 2 a usage error or an unexpected failure.
export function isMainModule(moduleUrl: string, argv1: string | undefined = process.argv[1]): boolean {
	return argv1 !== undefined && pathToFileURL(argv1).href === moduleUrl;
}
