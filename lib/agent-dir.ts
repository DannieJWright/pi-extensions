// The Pi agent directory, `<home>/.pi/agent`. One owner for the path so extensions do not rebuild it.
// Pure: it reads no files. A caller that must not touch the real home passes its own `home`.

import { homedir } from "node:os";
import { join } from "node:path";

/** The Pi agent directory under `home`; `home` defaults to the current user's home directory. */
export function agentDirectory(home: string = homedir()): string {
	return join(home, ".pi", "agent");
}
