import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "../../../lib/errors.ts";
import { ARTIFACT_LOCK, type ArtifactDirectory } from "./artifacts.ts";

// Test helper: an artifact directory backed by plain filesystem calls in this process, without the pinned-cwd worker.
// Publish goes through a new exclusive file and rename, never opening the destination for writing, so the rename replaces a destination symlink rather than following it.
export function plainArtifactDirectory(dir: string): ArtifactDirectory {
	return {
		dir, lockPath: join(dir, ARTIFACT_LOCK),
		read: name => readFile(join(dir, name), { flag: constants.O_RDONLY | constants.O_NOFOLLOW }),
		publish: async (name, data) => {
			const temporary = join(dir, `.ui-capture-${randomUUID()}.tmp`);
			const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o666);
			try {
				await handle.writeFile(data);
				await handle.close();
				await rename(temporary, join(dir, name));
			} finally {
				await handle.close();
				await unlink(temporary).catch(error => { if (errorCode(error) !== "ENOENT") throw error; });
			}
		},
		close: async () => {},
	};
}
