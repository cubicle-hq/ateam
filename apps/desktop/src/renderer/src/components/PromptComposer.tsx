import type { HostStatus } from "../../../shared/host";
import {
	type AgentDTO,
	boxSupports,
	type BoxWake,
	type Effort,
	type EngineMember,
} from "@ateam/protocol";
import { ArrowUp, Paperclip, Plus, X, Zap } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
	CUBICLE_ENVIRONMENT,
	type CubicleProjectStatus,
	NEW_CUBICLE_SANDBOX,
} from "../../../shared/host";
import { titleFromPrompt } from "../titleFromPrompt";
import { AgentPicker } from "./AgentPicker";
import { EffortPicker } from "./EffortPicker";
import { EnvironmentPicker, type EnvOption } from "./EnvironmentPicker";

/** localStorage keys of the coding agent and Auto mode last picked for a new task. */
const AGENT_KEY = "ateam.agent";
const AUTO_KEY = "ateam.auto";

/** Last path segment, for a compact chip label. */
function baseName(p: string): string {
	return p.split(/[/\\]/).pop() || p;
}

/** A file's bytes as base64, for writeImageBytes. */
function toBase64(f: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const r = new FileReader();
		r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
		r.onerror = () => reject(r.error);
		r.readAsDataURL(f);
	});
}

/**
 * Prompt-first agent launch, in two variants over the same form.
 *
 *   "task"    creates a branch + worktree and launches there: name is optional
 *             (the branch is its slug, shown in the open task) and you choose
 *             which machine runs it.
 *   "session" opens another agent session inside a task that already exists —
 *             same prompt, agent, attachments and YOLO, but no name and no
 *             branch (it reuses the worktree), and no environment to pick
 *             because the task already lives on one.
 *
 * Either way the prompt is handed to the chosen agent as its first instruction,
 * and YOLO launches it in the agent's automatic mode.
 *
 * A task is created in the background by default (⌘⏎), so the view you were on
 * stays put, or created and opened (⇧⌘⏎, or ⇧-click).
 */
export function PromptComposer({
	agents,
	variant = "task",
	sessionAlias,
	defaultAgentId,
	initialYolo,
	initialEffort,
	initialName = "",
	initialPrompt = "",
	initialFiles = [],
	initialAlias,
	header,
	project,
	environments = [],
	sandboxProjectId,
	envAgents,
	effortMembers,
	onAdd,
	onInstall,
	onForget,
	onInstallAgent,
	onClose,
	onCreate,
}: {
	agents: AgentDTO[];
	/** "task" creates a branch + worktree; "session" launches into one that exists. */
	variant?: "task" | "session";
	/** Session variant: the engine the task already runs on — not a choice here. */
	sessionAlias?: string | null;
	/** Preselect this agent (a task's existing agent) instead of the first available. */
	defaultAgentId?: string;
	/** Start Auto mode on or off instead of as last picked, e.g. off for an
	 *  agent's proposal, which may only suggest it. */
	initialYolo?: boolean;
	initialEffort?: Effort;
	effortMembers?: EngineMember[];
	initialName?: string;
	initialPrompt?: string;
	/** Paths to start attached, e.g. files dropped on a project in the sidebar. */
	initialFiles?: string[];
	/** Start on this environment, when it can run the task, instead of the last
	 *  one picked; picking another is remembered as usual. */
	initialAlias?: string | null;
	/** Shown above the form, e.g. who proposed this task and why. */
	header?: ReactNode;
	/** The Project pill, first in the foot. Picking one changes `environments`. */
	project?: ReactNode;
	/** Where the selected project can run. `alias` null = Local.
	 *  A box is disabled when the repo can't run there.
	 *  Unused by the session variant, which has no environment to choose. */
	environments?: EnvOption[];
	/** The selected project on this Mac, whose Cubicle project image a sandbox starts from. */
	sandboxProjectId?: string;
	/** Agent ids each connected engine actually has, keyed by alias ("local" for this
	 *  Mac). Lets the agent picker offer only what the chosen environment can run. */
	envAgents: Record<string, string[]>;
	/** Install a coding agent's CLI on the selected environment; returns the login step. */
	onAdd?: (endpoint: string, wake: BoxWake | null, code?: string) => Promise<void>;
	/** Set up a fresh box over SSH (install engine + connect) from the picker. */
	onInstall?: (dest: string, onLog: (chunk: string) => void) => Promise<HostStatus>;
	/** Remove a box from the picker's list (disconnecting it first if connected). */
	onForget?: (alias: string) => Promise<void>;
	onInstallAgent?: (alias: string | null, agentId: string) => Promise<{ loginCommand?: string }>;
	onClose: () => void;
	onCreate: (input: {
		name: string;
		/** Nobody typed the name: it is the prompt's first words, so the model's
		 *  title may replace it once, shortly after launch. */
		nameAuto: boolean;
		prompt: string;
		agentId: string;
		effort?: Effort;
		yolo: boolean;
		files: string[];
		alias: string | null;
		/** false: create it in the background and leave the view as it is (⌘⏎,
		 *  the default); true: open it (⇧⌘⏎). A session always opens, being a tab
		 *  of the task already on screen. */
		open: boolean;
	}) => void;
}) {
	const [name, setName] = useState(initialName);
	const [prompt, setPrompt] = useState(initialPrompt);
	const session = variant === "session";
	// The agent last picked for a new task is remembered across tasks (and app
	// restarts), like Run on below. A session starts on its task's own agent.
	const [pickedAgent, setPickedAgent] = useState(() => {
		if (defaultAgentId) return defaultAgentId;
		const saved = session ? null : localStorage.getItem(AGENT_KEY);
		if (saved && agents.some((a) => a.id === saved)) return saved;
		return agents.find((a) => a.available)?.id ?? "claude";
	});
	const [sandboxAgent, setSandboxAgent] = useState("opencode");
	const pickAgent = (id: string) => {
		setPickedAgent(id);
		if (!session) localStorage.setItem(AGENT_KEY, id);
	};
	// Auto mode is remembered for new tasks the same way.
	const [yolo, setYoloState] = useState(
		() => initialYolo ?? (!session && localStorage.getItem(AUTO_KEY) === "1"),
	);
	const setYolo = (on: boolean) => {
		setYoloState(on);
		if (!session) localStorage.setItem(AUTO_KEY, on ? "1" : "0");
	};
	const [files, setFiles] = useState<string[]>(initialFiles);
	const [dragging, setDragging] = useState(false);
	// Files still being saved from their bytes, and a line about a drop that can't attach.
	const [pending, setPending] = useState(0);
	const [note, setNote] = useState<string | null>(null);
	// A new task stays in the background unless ⇧ is held together with ⌘ (or
	// with the pointer on the go button), which means "create and open it", and
	// the button's icon says so before you commit. ⇧ alone is only a capital
	// letter being typed, so it leaves the button alone.
	const [mods, setMods] = useState({ shift: false, cmd: false });
	const [overGo, setOverGo] = useState(false);
	useEffect(() => {
		if (session) return;
		const track = (e: KeyboardEvent) => {
			const next = { shift: e.shiftKey, cmd: e.metaKey || e.ctrlKey };
			setMods((cur) => (cur.shift === next.shift && cur.cmd === next.cmd ? cur : next));
		};
		const reset = () => setMods({ shift: false, cmd: false });
		window.addEventListener("keydown", track);
		window.addEventListener("keyup", track);
		window.addEventListener("blur", reset);
		return () => {
			window.removeEventListener("keydown", track);
			window.removeEventListener("keyup", track);
			window.removeEventListener("blur", reset);
		};
	}, [session]);
	const staying = !session && !(mods.shift && (mods.cmd || overGo));
	// Each new local task starts in its own sandbox. Remote-only projects remember their destination.
	const [pickedAlias, setAliasState] = useState<string | null>(() => {
		// A session runs where its task already is; only a new task gets a choice.
		if (session) return sessionAlias ?? null;
		if (
			initialAlias !== undefined &&
			environments.some((e) => e.alias === initialAlias && !e.disabled)
		)
			return initialAlias;
		if (environments.some((e) => e.alias === NEW_CUBICLE_SANDBOX && !e.disabled))
			return NEW_CUBICLE_SANDBOX;
		const saved = localStorage.getItem("ateam.runOn");
		const savedAlias = saved === "__local__" ? null : saved;
		const usable =
			saved !== null && environments.some((e) => e.alias === savedAlias && !e.disabled);
		return usable ? savedAlias : (environments.find((e) => !e.disabled)?.alias ?? null);
	});
	const setAlias = (a: string | null) => {
		setAliasState(a);
		localStorage.setItem("ateam.runOn", a === null ? "__local__" : a);
	};

	// Resolve the destination against the current project before rendering or submitting.
	const destination =
		environments.find((env) => env.alias === pickedAlias && !env.disabled) ??
		environments.find((env) => !env.disabled);
	const alias = session ? (sessionAlias ?? null) : (destination?.alias ?? null);

	// Which agents the chosen environment actually has installed. Known only for a
	// connected engine; when unknown, fall back to the catalog's own `available` flag.
	const availOnEnv = envAgents[alias ?? "local"];
	const isAvail = (id: string) => {
		const a = agents.find((x) => x.id === id);
		return availOnEnv ? availOnEnv.includes(id) : (a?.available ?? false);
	};

	// An environment without the picked agent runs the first one it has instead,
	// without forgetting the pick: an environment that has it gets it back.
	// New Cubicle images include OpenCode; keep the saved local choice for other environments.
	const chosenAgent = alias === NEW_CUBICLE_SANDBOX ? sandboxAgent : pickedAgent;
	const agentId =
		availOnEnv && !availOnEnv.includes(chosenAgent)
			? (agents.find((a) => availOnEnv.includes(a.id))?.id ?? chosenAgent)
			: chosenAgent;
	const [effort, setEffort] = useState<Effort | null>(initialEffort ?? null);
	const engineSkew = environments.find((environment) => environment.alias === alias)?.skew;
	const effortProjectId =
		engineSkew !== undefined && !boxSupports("agentEffort", engineSkew)
			? undefined
			: effortMembers?.find((member) => member.alias === alias)?.projectId;

	// A session has no name to fall back on — it needs something to say.
	// A file still being saved isn't in `files` yet: a quick ⌘⏎ would start the agent without it.
	const canSubmit =
		pending === 0 &&
		(session || destination !== undefined) &&
		Boolean(session ? prompt.trim() || files.length : name.trim() || prompt.trim() || files.length);

	// De-duped append, preserving order — the picker and drops both feed here.
	const addFiles = (paths: string[]) =>
		setFiles((cur) => [...cur, ...paths.filter((p) => p && !cur.includes(p))]);
	const removeFile = (path: string) => setFiles((cur) => cur.filter((p) => p !== path));
	// Chip labels for files saved from bytes: their temp path is a random name.
	const [labels, setLabels] = useState<Record<string, string>>({});

	const pickFiles = async () => {
		addFiles(await window.ateam.utils.pickFiles());
	};

	/** Files from a drop or a paste. Those on disk attach by their path; the rest
	 *  (a pasted screenshot, an image dragged out of a page) have no path, so their
	 *  bytes are saved to a temp file on this Mac and that path is attached. */
	const attach = async (list: File[]) => {
		setNote(null);
		const paths = list.map((f) => window.ateam.utils.pathForFile(f));
		addFiles(paths);
		const unsaved = list.filter((_, i) => !paths[i]);
		setPending((n) => n + unsaved.length);
		for (const f of unsaved) {
			try {
				const ext = /\.([a-z0-9]+)$/i.exec(f.name)?.[1] ?? f.type.split("/")[1] ?? "";
				const path = await window.ateam.utils.writeImageBytes(await toBase64(f), ext);
				setLabels((cur) => ({ ...cur, [path]: f.name || baseName(path) }));
				addFiles([path]);
			} catch (err) {
				console.warn("composer: could not attach", f.name, err);
			} finally {
				setPending((n) => n - 1);
			}
		}
	};

	// The whole backdrop takes the drop, not just the dialog: a file let go
	// anywhere in the window while the composer is open attaches.
	const dropProps = {
		onDragOver: (e: React.DragEvent) => {
			if (!e.dataTransfer.types.includes("Files")) return;
			e.preventDefault();
			e.dataTransfer.dropEffect = "copy";
			setDragging(true);
		},
		onDragLeave: (e: React.DragEvent) => {
			// Crossing onto a child is not leaving; leaving the window is (null).
			if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
		},
		onDrop: (e: React.DragEvent) => {
			setDragging(false);
			if (!e.dataTransfer.files.length) {
				// An image dragged out of a browser or Slack arrives as a link to it, never
				// the file: this Electron's Chromium (132) hands a page no image data from
				// another app's drag. Say what does work instead of doing nothing.
				if (/<img\b/i.test(e.dataTransfer.getData("text/html")))
					setNote("This app sent a link, not the image. Copy the image, then press ⌘V.");
				return;
			}
			e.preventDefault();
			void attach(Array.from(e.dataTransfer.files));
		},
	};

	// A copied screenshot or Finder file arrives as files with no text; text
	// pastes as text.
	const onPaste = (e: React.ClipboardEvent) => {
		const dt = e.clipboardData;
		if (dt.getData("text/plain") || dt.files.length === 0) return;
		e.preventDefault();
		void attach(Array.from(dt.files));
	};

	const submit = (open: boolean) => {
		if (!canSubmit) return;
		const finalName =
			name.trim() || titleFromPrompt(prompt) || `task ${new Date().toISOString().slice(0, 10)}`;
		onCreate({
			name: finalName,
			nameAuto: !name.trim(),
			prompt: prompt.trim(),
			agentId,
			...(!session && effort ? { effort } : {}),
			yolo,
			files,
			alias,
			open: session || open,
		});
	};

	// The project's environment Box: an agent prepares it in a chat, and its saved disk
	// is the image every sandbox of this project starts from. What is typed here goes to
	// that agent as extra instructions.
	const openEnvironment = () => {
		if (pending !== 0) return;
		onCreate({
			name: "",
			nameAuto: false,
			prompt: prompt.trim(),
			agentId,
			yolo,
			files,
			alias: CUBICLE_ENVIRONMENT,
			open: true,
		});
	};

	const onKeys = (e: React.KeyboardEvent) => {
		if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
			e.preventDefault();
			// A held ⌘↩ repeats. Only a fresh press creates: the repeat must not
			// land in whatever dialog opens in this one's place.
			if (!e.repeat) submit(e.shiftKey);
		}
		if (e.key === "Escape") onClose();
	};

	return (
		<div className="overlay" onMouseDown={onClose} {...dropProps}>
			<div
				className={`dialog composer ${dragging ? "dropping" : ""}`}
				onMouseDown={(e) => e.stopPropagation()}
				onKeyDown={onKeys}
				onPaste={onPaste}
			>
				{header}
				{!session && (
					<div className="comp-head">
						<input
							className="comp-name"
							placeholder="Task name (optional)"
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</div>
				)}
				{/* biome-ignore lint/a11y/noAutofocus: composer should focus its prompt */}
				<textarea
					autoFocus
					className="comp-prompt"
					placeholder="What do you want to do?"
					value={prompt}
					onChange={(e) => setPrompt(e.target.value)}
				/>
				{!session && alias === NEW_CUBICLE_SANDBOX && sandboxProjectId && (
					<CubicleProjectLine projectId={sandboxProjectId} onEnvironment={openEnvironment} />
				)}
				{files.length > 0 && (
					<div className="comp-files">
						{files.map((f) => (
							<span key={f} className="file-chip" title={f}>
								<span className="fc-name">{labels[f] ?? baseName(f)}</span>
								<button
									type="button"
									className="fc-x"
									aria-label={`Remove ${labels[f] ?? baseName(f)}`}
									onClick={() => removeFile(f)}
								>
									<X size={12} strokeWidth={2.25} />
								</button>
							</span>
						))}
					</div>
				)}
				{note && <output className="comp-note muted">{note}</output>}
				<div className="comp-foot">
					<button
						type="button"
						className="iconbtn comp-attach"
						title="Attach files — their paths are handed to the agent"
						aria-label="Attach files"
						onClick={pickFiles}
					>
						<Paperclip size={16} strokeWidth={1.75} />
					</button>
					{!session && project}
					<AgentPicker
						agents={agents}
						value={agentId}
						onChange={alias === NEW_CUBICLE_SANDBOX ? setSandboxAgent : pickAgent}
						isAvailable={isAvail}
						alias={alias}
						onInstallAgent={onInstallAgent}
					/>
					{!session && (
						<EffortPicker
							projectId={isAvail(agentId) ? effortProjectId : undefined}
							agentId={agentId}
							value={effort}
							onChange={setEffort}
						/>
					)}
					{!session && (
						<EnvironmentPicker
							environments={environments}
							value={alias}
							onChange={setAlias}
							onAdd={onAdd}
							onInstall={onInstall}
							onForget={onForget}
						/>
					)}
					<button
						type="button"
						className={`iconbtn comp-yolo ${yolo ? "active" : ""}`}
						title="Auto mode"
						aria-label="Auto mode"
						onClick={() => setYolo(!yolo)}
					>
						<Zap size={16} strokeWidth={1.75} />
					</button>
					<span className="spacer" />
					<span className="muted" style={{ fontSize: 11 }}>
						{session ? "⌘⏎" : "⌘⏎ stay · ⇧⌘⏎ open"}
					</span>
					<button
						type="button"
						className="comp-go"
						disabled={!canSubmit}
						title={
							session
								? "Launch another agent session in this task (⌘⏎)"
								: staying
									? "Create task in the background and stay here (⌘⏎). Hold ⇧ to open it."
									: "Create task and open it (⇧⌘⏎)"
						}
						aria-label={
							session
								? "Launch session"
								: staying
									? "Create task and stay here"
									: "Create task and open it"
						}
						onMouseEnter={() => setOverGo(true)}
						onMouseLeave={() => setOverGo(false)}
						onClick={(e) => submit(e.shiftKey)}
					>
						{staying ? (
							<Plus size={15} strokeWidth={2.25} />
						) : (
							<ArrowUp size={15} strokeWidth={2.25} />
						)}
					</button>
				</div>
			</div>
		</div>
	);
}

/** "3 days ago", for when the project image was saved. */
function ago(iso: string): string {
	const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
	if (minutes < 60) return minutes <= 1 ? "just now" : `${minutes} minutes ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
	return `${Math.round(hours / 24)} days ago`;
}

/**
 * Where the project stands in the Cubicle lifecycle, under the prompt of a new
 * sandbox task: which image the sandbox starts from, and the way into the project's
 * environment, where that image is made.
 */
function CubicleProjectLine({
	projectId,
	onEnvironment,
}: {
	projectId: string;
	onEnvironment: () => void;
}) {
	const [status, setStatus] = useState<CubicleProjectStatus | null>(null);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let live = true;
		setStatus(null);
		setFailed(false);
		window.ateamHost.cubicleProjectStatus(projectId).then(
			(next) => {
				if (live) setStatus(next);
			},
			() => {
				if (live) setFailed(true);
			},
		);
		return () => {
			live = false;
		};
	}, [projectId]);

	let text: string;
	let action: string | null = null;
	if (failed) text = "Could not read this project's Cubicle image.";
	else if (!status) text = "Checking the project image…";
	else if (!status.available) text = "Connect Cubicle in Settings → Boxes to run sandboxes.";
	else if (status.activity)
		text =
			status.activity.kind === "saving"
				? `Saving the project image: ${status.activity.detail}`
				: `The project environment is being prepared: ${status.activity.detail}`;
	else if (status.image) {
		text = `Starts from the project image saved ${ago(status.image.createdAt)} at ${status.image.head.slice(0, 7)}.`;
		action = "Update environment";
	} else if (status.environment) {
		text =
			"Tasks use the project’s golden sandbox until you save this environment.";
		action = "Open environment";
	} else {
		text = "Each new task forks this project’s golden sandbox.";
		action = "Set up project environment";
	}
	return (
		<div className="comp-cubicle-project" aria-live="polite">
			<span>
				{text}
				{status?.error && !status.activity ? ` Last attempt: ${status.error}` : ""}
			</span>
			{action && (
				<button
					type="button"
					className="comp-cubicle-action"
					title="An agent prepares the project in its own Box. Its saved disk is the image every new sandbox starts from. What you typed above is added to its instructions."
					onClick={onEnvironment}
				>
					{action}
				</button>
			)}
		</div>
	);
}
