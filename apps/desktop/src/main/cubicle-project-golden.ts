import { execFile } from "node:child_process";
import { openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { type Cubicle, CubicleApiError } from "@cubicle-hq/sdk";
import { prepareOpenCode } from "./cubicle-agent";
import { prepareDesktopViewer } from "./cubicle-desktop";
import { projectIdentity, WORKSPACE } from "./cubicle-project";
import { PROJECT_BASE_REF } from "./cubicle-workspace";

const exec = promisify(execFile);

// The source Box belongs exclusively to Ateam. A task only ever writes to its own fork.
export function projectGoldens() {
	const pending = new Map<string, Promise<{ id: string; head: string; prepared: boolean }>>();
	return async function prepare(
		client: Cubicle,
		root: string,
		baseImage: () => Promise<string | undefined>,
	) {
		const { key } = await projectIdentity(root);
		const name = `ateam-gold-${key}`;
		const git = async (...args: string[]) =>
			(await exec("git", ["-C", root, ...args])).stdout.trim();
		const ref = await git("show-ref", "--verify", "refs/heads/main").then(
			() => "refs/heads/main",
			() => "HEAD",
		);
		const run = async () => {
			const head = await git("rev-parse", ref);
			let info = await client.boxes.get(name).catch((error) => {
				if (error instanceof CubicleApiError && error.status === 404) return undefined;
				throw error;
			});
			if (info && info.labels["ateam-project"] !== key)
				throw new Error(`The Cubicle box name ${name} is already in use.`);
			if (
				info?.labels["ateam-head"] === head &&
				info.labels["ateam-desktop"] === "xfce" &&
				info.labels["ateam-opencode"] === "1.19.6" &&
				info.state === "paused"
			)
				return { id: info.id, head, prepared: info.labels["ateam-engine"] === "yes" };
			const directory = await mkdtemp(join(tmpdir(), "ateam-golden-"));
			let createdId: string | undefined;
			try {
				const bundle = join(directory, "source.bundle");
				await git("bundle", "create", bundle, ref);
				const [bundledHead] = (await git("bundle", "list-heads", bundle, ref)).split(" ");
				if (!bundledHead || !/^[a-f0-9]{40,64}$/.test(bundledHead))
					throw new Error("Missing Git bundle head.");
				if (!info) {
					const snapshotId = await baseImage();
					const box = await client.boxes.create(
						{
							name,
							snapshotId,
							labels: {
								"ateam-project": key,
								"ateam-engine": snapshotId ? "yes" : "no",
							},
						},
						{ wait: false },
					);
					createdId = box.id;
					info = await box.waitUntilReady({ timeoutMs: 900_000 });
				}
				const box = client.boxes.ref(info.id);
				if (info.labels["ateam-head"])
					await client.boxes.update(info.id, { labels: { "ateam-head": null } });
				if (info.state !== "running") await box.start();
				await box.files.write(`${WORKSPACE}/source.bundle`, await openAsBlob(bundle));
				const result = await box.exec(
					[
						"bash",
						"-ec",
						`${prepareDesktopViewer}
if command -v npm >/dev/null; then
${prepareOpenCode}
fi
cd "$HOME/${WORKSPACE}"
command -v git >/dev/null || (sudo -n apt-get update -qq && sudo -n apt-get install -y git)
git init -q repository
git -C repository fetch ../source.bundle "$1"
git -C repository checkout -B main FETCH_HEAD
git -C repository update-ref ${PROJECT_BASE_REF} FETCH_HEAD
rm source.bundle`,
						"ateam",
						ref,
					],
					{ timeoutSeconds: 900 },
				);
				if (result.exitCode !== 0)
					throw new Error(`Preparing the project checkout failed: ${result.stderr}`);
				await box.pause({ keepMemory: false });
				await client.boxes.update(info.id, {
					labels: {
						"ateam-head": bundledHead,
						"ateam-desktop": "xfce",
						"ateam-opencode": "1.19.6",
					},
				});
				return { id: info.id, head: bundledHead, prepared: info.labels["ateam-engine"] === "yes" };
			} catch (error) {
				if (createdId) await client.boxes.delete(createdId);
				throw error;
			} finally {
				await rm(directory, { recursive: true, force: true });
			}
		};
		const existing = pending.get(key);
		if (existing) return existing;
		const job = run().finally(() => pending.delete(key));
		pending.set(key, job);
		return job;
	};
}
