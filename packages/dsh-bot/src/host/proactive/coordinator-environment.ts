/** The DSH subprocess service merges overrides into its parent environment. */
export function coordinatorEnvironment(
	channel: string,
	platform = process.platform,
	parent = process.env,
): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const key of Object.keys(parent)) {
		// Windows Node needs SystemRoot during crypto initialization, before main.mjs runs.
		env[key] = platform === "win32" && key.toUpperCase() === "SYSTEMROOT"
			? parent[key]
			: undefined;
	}
	env.LANG = "C";
	env.DSH_BOT_IPC_KEY = channel;
	return env;
}
