import { spawn } from "node:child_process";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupPlugins } from "../../scripts/setup-plugins.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const commands = [];
setupPlugins(root, {
	run(args, cwd) {
		const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
		commands.push({ args, cwd, manifest });
	},
});

function run({ args, cwd, manifest }) {
	return new Promise((resolve, reject) => {
		const child = spawn("npm", args, { cwd, stdio: "inherit" });
		child.once("error", reject);
		child.once("close", (status, signal) => {
			if (status === 0) resolve();
			else reject(new Error(`${manifest.name}: npm ${args.join(" ")} failed (${signal ?? status})`));
		});
	});
}

const sdkCommands = commands.filter(command => command.args[0] === "run");
// A custom SDK command may depend on the setup order of other packages.
if (sdkCommands.some(({ manifest }) => manifest.scripts.sdk !== "node ../../scripts/build-plugin-types.mjs .sdk")) {
	for (const command of commands) await run(command);
} else {
	// All standard SDKs have identical contents and plugin installs each use their own copy.
	const [first, ...copies] = sdkCommands;
	if (first) {
		await run(first);
		for (const { cwd } of copies) cpSync(join(first.cwd, ".sdk"), join(cwd, ".sdk"), { recursive: true });
	}
	// The shared SDK follows the source, so it is always rebuilt. Installed packages link to it.
	const cached = process.env.PLUGIN_PACKAGES_CACHED === "true";
	const results = await Promise.allSettled(commands.filter(command => !cached && command.args[0] === "ci").map(run));
	const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
	if (failures.length) throw new AggregateError(failures, "Plugin dependency installation failed");
}
