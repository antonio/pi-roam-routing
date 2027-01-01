import { before, after } from "node:test";
import { mkdtemp, rm, cp, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
export const folder = await mkdtemp(join(tmpdir(), "routing-test-"));
before(async () => {
	for (const file of [
		"plugin.json",
		"plugin.ts",
		"contract.ts",
		"policy.ts",
		"server.ts",
		"store.ts",
		"jobs.ts",
		"updates.ts",
		"placement.ts",
		"access.ts",
		"web.tsx",
		"worker.ts",
	])
		await cp(file, join(folder, file));
	await symlink(join(process.cwd(), "node_modules"), join(folder, "node_modules"), "junction");
});
after(() => rm(folder, { recursive: true, force: true }));
