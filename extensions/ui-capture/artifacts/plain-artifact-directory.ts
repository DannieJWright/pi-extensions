import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "../../../lib/errors.ts";
import { ARTIFACT_LOCK, type ArtifactDirectory } from "./artifacts.ts";

// Publish goes through a new exclusive file and rename, never opening the destination for writing, so the rename replaces a destination symlink rather than following it.
async function publishPlain(dir: string, name: string, data: string | Buffer): Promise<void> {
	const temporary = join(dir, `.ui-capture-${randomUUID()}.tmp`);
	const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o666);
	try {
		await handle.writeFile(data);
		await handle.close();
		await rename(temporary, join(dir, name));
	} finally {
		await handle.close();
		await unlink(temporary).catch(ignoreMissingFile);
	}
}
function ignoreMissingFile(error: unknown): void {
	if (errorCode(error) !== "ENOENT") throw error;
}

// Test helper: an artifact directory backed by plain filesystem calls in this process, without the pinned-cwd worker.
export function plainArtifactDirectory(dir: string): ArtifactDirectory {
	return {
		dir, lockPath: join(dir, ARTIFACT_LOCK),
		read: name => readFile(join(dir, name), { flag: constants.O_RDONLY | constants.O_NOFOLLOW }),
		publish: (name, data) => publishPlain(dir, name, data),
		close: async () => {},
	};
}
