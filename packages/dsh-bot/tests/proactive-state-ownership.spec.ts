import { execFileSync } from "node:child_process";
import { access, chmod, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ownState } from "../coordinator/ownership.js";

let parent: string;
beforeEach(async () => {
	const fixtures = fileURLToPath(new URL("../../../.dsh-dev/", import.meta.url));
	await mkdir(fixtures, { recursive: true });
	parent = await realpath(await mkdtemp(join(fixtures, "ownership-")));
});
afterEach(async () => {
	await rm(parent, { recursive: true, force: true });
});

function grantWindowsPublicRead(directory: string) {
	const systemRoot = process.env.SystemRoot;
	if (!systemRoot) throw new Error("SystemRoot missing");
	execFileSync(join(systemRoot, "System32", "icacls.exe"), [
		directory, "/grant", "*S-1-1-0:(OI)(CI)(R)",
	]);
}

it("creates and reopens a private coordinator directory", () => {
	// The new store must not inherit read access even if the test profile did.
	if (process.platform === "win32") grantWindowsPublicRead(parent);
	const root = join(parent, "跟进 ' [$] workspace");
	ownState(root).close();
	ownState(root).close();
}, 20_000);

it("rejects a directory accessible to other users before creating a database", async () => {
	const root = join(parent, "shared");
	await mkdir(root);
	if (process.platform === "win32") grantWindowsPublicRead(root);
	else await chmod(root, 0o755);
	expect(() => ownState(root)).toThrow(/state directory/);
	await expect(access(join(root, "ownership.sqlite"))).rejects.toMatchObject({ code: "ENOENT" });
}, 10_000);

it("rejects a directory junction or symlink without opening the target", async () => {
	const target = join(parent, "target");
	const alias = join(parent, "alias");
	await mkdir(target, { mode: 0o700 });
	await symlink(target, alias, process.platform === "win32" ? "junction" : "dir");
	expect(() => ownState(alias)).toThrow(/state directory/);
	await expect(access(join(target, "ownership.sqlite"))).rejects.toMatchObject({ code: "ENOENT" });
}, 10_000);
