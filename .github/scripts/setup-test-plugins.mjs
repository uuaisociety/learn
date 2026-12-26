import { spawnSync } from "node:child_process";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setupPlugins } from "../../scripts/setup-plugins.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

let sharedSdk;
setupPlugins(root, {
	run(args, cwd) {
		const manifest = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
		const sdk = args[0] === "run" && args[1] === "sdk" &&
			manifest.scripts?.sdk === "node ../../scripts/build-plugin-types.mjs .sdk";
		const output = join(cwd, ".sdk");
		// The standard SDK builder emits the same type-only tree for every plugin.
		if (sdk && sharedSdk) {
			cpSync(sharedSdk, output, { recursive: true });
			return;
		}
		const result = spawnSync("npm", args, { cwd, stdio: "inherit" });
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(`${manifest.name}: npm ${args.join(" ")} failed (${result.signal ?? result.status})`);
		if (sdk) sharedSdk = output;
	},
});
