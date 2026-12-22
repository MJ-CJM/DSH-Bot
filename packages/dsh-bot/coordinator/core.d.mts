import type { DatabaseSync } from "node:sqlite";
import type { Repositories, Trigger } from "./core/index.js";

export * from "./core/index.js";

export class Store implements Repositories {
	constructor(path: string);
	readonly db: DatabaseSync;
	readonly triggers: Repositories["triggers"];
	readonly threads: Repositories["threads"];
	readonly tickets: Repositories["tickets"];
	readonly decisions: Repositories["decisions"];
	readonly read: {
		threadTriggers(threadKey: string, limit?: number, before?: { at: string; id: string }): Trigger[];
	};
	atomic<T>(work: () => T): T;
	close(): void;
}
