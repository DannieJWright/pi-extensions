// Types for the plain-JavaScript supervisor so tests can import it under strict type checking.
export function proof(secret: string, message: string): string;
export function controlSession(secret: string, stop: () => Promise<void>): (message: { action?: string; nonce?: string; proof?: string }) => Promise<{ proof?: string; error?: string }>;
export function signalOwnGroup(
	self: { pid: number },
	readStat: (pid: number) => Promise<{ group: number; session: number } | undefined>,
	signal: (pid: number, name: string) => void,
): Promise<void>;
