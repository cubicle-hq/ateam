import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const CUBICLE_MODEL = "fireworks-ai/accounts/fireworks/routers/glm-5p3-fast";

// 1.18.35 can exhaust memory opening a linked Git worktree on the small Box.
export const prepareOpenCode = `set -eu
if ! test "$(opencode --version 2>/dev/null || true)" = "1.19.6"; then
  sudo -n env PATH="$PATH" npm install --prefix /opt/ateam-opencode --no-audit --no-fund --ignore-scripts opencode-ai@1.19.6
  (cd /opt/ateam-opencode/node_modules/opencode-ai && sudo -n env PATH="$PATH" node postinstall.mjs)
  sudo -n ln -sfn /opt/ateam-opencode/node_modules/.bin/opencode /usr/local/bin/opencode
fi
test "$(opencode --version)" = "1.19.6"
config_dir="\${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
if ! node -e 'process.exit(require(process.argv[1]).version === "1.19.6" ? 0 : 1)' "$config_dir/node_modules/@opencode-ai/plugin/package.json" 2>/dev/null; then
  mkdir -p "$config_dir"
  npm install --prefix "$config_dir" --save-exact --no-audit --no-fund @opencode-ai/plugin@1.19.6
fi`;

/** Only transfer the provider needed for GLM, never the user's other logins. */
export async function loadCubicleAgentAuth(apiKey?: string): Promise<string | undefined> {
	if (apiKey) return selectCubicleAgentAuth({ "fireworks-ai": { type: "api", key: apiKey } });
	const file = join(
		process.env.XDG_DATA_HOME || join(homedir(), ".local/share"),
		"opencode/auth.json",
	);
	const auth = JSON.parse(await readFile(file, "utf8").catch(() => "{}"));
	return auth["fireworks-ai"]?.type === "api" && auth["fireworks-ai"].key
		? selectCubicleAgentAuth(auth)
		: undefined;
}

export function selectCubicleAgentAuth(auth: Record<string, unknown>): string {
	const credential = auth["fireworks-ai"] as { type?: string; key?: string } | undefined;
	if (credential?.type !== "api" || typeof credential.key !== "string" || !credential.key)
		throw new Error(
			"Connect Fireworks AI in OpenCode on this Mac first (opencode auth login) to preauthenticate GLM sandboxes.",
		);
	return JSON.stringify({ "fireworks-ai": credential });
}

/**
 * OpenCode on a Box never asks: the Box is the sandbox, and it is disposable. That
 * includes paths outside the task's worktree, since project setup happens in the main
 * checkout and system-wide.
 */
export function cubicleOpencodeConfig() {
	return {
		$schema: "https://opencode.ai/config.json",
		model: CUBICLE_MODEL,
		small_model: CUBICLE_MODEL,
		provider: {
			"fireworks-ai": {
				models: { "accounts/fireworks/routers/glm-5p3-fast": { name: "GLM 5.3 Fast" } },
			},
		},
		permission: { "*": "allow", external_directory: "allow", doom_loop: "allow" },
	};
}

/** Runs after cloning, so revocable provider credentials never enter the gold snapshot. */
export async function configureCubicleAgent(
	alias: string,
	auth: string,
	environment = false,
): Promise<void> {
	if (!/^cb-[a-z0-9-]+$/.test(alias)) throw new Error("Invalid Cubicle SSH alias.");
	const options = [
		"-o",
		"BatchMode=yes",
		"-o",
		"ConnectTimeout=20",
		"-o",
		"ServerAliveInterval=15",
		"-o",
		"ServerAliveCountMax=3",
	];
	await exec(
		"ssh",
		[
			...options,
			alias,
			'umask 077; mkdir -p "$HOME/.local/share/opencode" "$HOME/.config/opencode"',
		],
		{ timeout: 60_000 },
	);
	// An environment can become a disk image. Its OpenCode login lives in tmpfs.
	const authDestination = environment ? "/run/ateam-opencode-$USER" : "$HOME/.local/share/opencode";
	if (environment) {
		await exec("ssh", [
			...options,
			alias,
			'umask 077; sudo -n install -d -m 700 -o "$USER" "/run/ateam-opencode-$USER" && ln -sfn "/run/ateam-opencode-$USER/auth.json" "$HOME/.local/share/opencode/auth.json"',
		]);
	}
	for (const [file, destination] of [
		["auth.json", authDestination],
		["opencode.json", "$HOME/.config/opencode"],
	] as const) {
		const bytes = file === "auth.json" ? auth : JSON.stringify(cubicleOpencodeConfig());
		const child = execFile(
			"ssh",
			[
				...options,
				alias,
				`set -eu; umask 077; tmp=$(mktemp "${destination}/.ateam-XXXXXX"); trap 'rm -f -- "$tmp"' EXIT; cat > "$tmp"; mv -fT -- "$tmp" "${destination}/${file}"`,
			],
			{ timeout: 60_000 },
		);
		await new Promise<void>((resolve, reject) => {
			child.on("error", reject);
			child.on("close", (code) =>
				code === 0 ? resolve() : reject(new Error("Could not configure OpenCode on the Box.")),
			);
			child.stdin?.on("error", reject);
			child.stdin?.end(bytes);
		});
	}
}
