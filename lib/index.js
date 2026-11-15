/**
 * Host half of dsh-plugin-session-tags.
 *
 * The browser half owns every bit of presentation; the only thing it cannot do
 * is keep state across reloads and windows. So this half owns one small file
 * (`<DSH_HOME>/state/session-tags.json`) and serves it on two routes:
 *
 *   GET  /session-tags                       → { tags, assignments, sources, auto }
 *   POST /session-tags { action: 'assign' }  → the same snapshot
 *   POST /session-tags { action: 'tags' }    → replace the tag definitions
 *   POST /session-tags { action: 'auto' }    → turn automatic tagging on or off
 *   GET  /session-tags/events                → that snapshot now, and after every mutation
 *
 * The event stream is what keeps windows and devices together: each accepted
 * mutation is pushed to every open stream, so a tag set on the phone lands on
 * the desktop without a reload.
 *
 * A Session's tag is keyed by its Session id; the tag list is what the picker
 * and the settings page display. Assignments whose tag disappeared are dropped
 * on read, so deleting a tag never leaves a dangling colour behind.
 *
 * Automatic tagging folds the durable Session events into one small record per
 * Session and asks `./auto.js` for a state at every turn boundary. The rules
 * are pure — no model call, no timers, no network — and an automatic decision
 * always wins over a manual one, because the next turn boundary decides again.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { emptyRecord, fold, decide } from "./auto.js";

const ROUTE = "/session-tags";
const EVENTS_ROUTE = "/session-tags/events";
/** Keeps middleboxes from closing an idle stream — the mobile gateway gives up at 30s. */
const HEARTBEAT_MS = 15_000;
const STATE_DIR = join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "state");
const STATE_FILE = join(STATE_DIR, "session-tags.json");
const MAX_BODY = 64 * 1024;
const COLORS = new Set(["green", "amber", "red", "blue", "purple", "gray"]);
/** A tag colour is either one of the palette names above or an explicit `#rrggbb`. */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** The tag set a fresh install starts with. */
const DEFAULT_TAGS = [
	{ id: "done", label: "已完成", color: "green" },
	{ id: "testing", label: "等待测试", color: "amber" },
	{ id: "progress", label: "进行中", color: "blue" },
	{ id: "blocked", label: "待修复", color: "red" },
	{ id: "later", label: "待处理", color: "purple" }
];

function readState() {
	try {
		const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8"));
		return parsed !== null && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function writeState(next) {
	try {
		mkdirSync(STATE_DIR, { recursive: true });
		writeFileSync(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`);
	} catch {
		// A read-only home only loses durability; the browser keeps its own copy.
	}
}

/** Coerce one persisted or submitted tag list into the shape this plugin serves. */
function normalizeTags(value) {
	if (!Array.isArray(value)) return undefined;
	const seen = new Set();
	const tags = [];
	for (const entry of value) {
		if (entry === null || typeof entry !== "object") continue;
		const id = typeof entry.id === "string" ? entry.id.trim() : "";
		const label = typeof entry.label === "string" ? entry.label.trim().slice(0, 40) : "";
		const rawColor = typeof entry.color === "string" ? entry.color.trim() : "";
		const color = COLORS.has(rawColor) ? rawColor : HEX_COLOR.test(rawColor) ? rawColor.toLowerCase() : "gray";
		if (id === "" || label === "" || seen.has(id)) continue;
		seen.add(id);
		tags.push({ id, label, color });
	}
	return tags.length === 0 ? undefined : tags;
}

/** The complete state the page works from. */
function snapshot() {
	const state = readState();
	const tags = normalizeTags(state.tags) ?? DEFAULT_TAGS;
	const known = new Set(tags.map((tag) => tag.id));
	const assignments = {};
	const stored =
		state.assignments !== null && typeof state.assignments === "object" ? state.assignments : {};
	for (const [sessionId, tagId] of Object.entries(stored)) {
		if (typeof tagId === "string" && known.has(tagId)) assignments[sessionId] = tagId;
	}
	// Where each assignment came from: "manual" for a pick, "auto" for a rule.
	const sources = {};
	const storedSources = state.sources !== null && typeof state.sources === "object" ? state.sources : {};
	for (const [sessionId, source] of Object.entries(storedSources)) {
		if (sessionId in assignments && (source === "auto" || source === "manual")) {
			sources[sessionId] = source;
		}
	}
	return { tags, assignments, sources, auto: state.auto !== false };
}

/** Apply one accepted mutation and answer with the resulting snapshot. */
function mutate(body) {
	const state = readState();
	const current = snapshot();
	if (body.action === "assign") {
		const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
		if (sessionId === "") return current;
		const assignments = { ...state.assignments, ...current.assignments };
		const sources = { ...state.sources, ...current.sources };
		const tagId = typeof body.tagId === "string" ? body.tagId : undefined;
		if (tagId === undefined || !current.tags.some((tag) => tag.id === tagId)) {
			delete assignments[sessionId];
			delete sources[sessionId];
		} else {
			assignments[sessionId] = tagId;
			sources[sessionId] = "manual";
		}
		writeState({ ...state, tags: current.tags, assignments, sources, auto: current.auto });
		return snapshot();
	}
	if (body.action === "createAndAssign") {
		const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
		const created = normalizeTags([body.tag])?.[0];
		if (sessionId === "" || created === undefined) return current;
		const tags = [...current.tags.filter((tag) => tag.id !== created.id), created];
		const assignments = { ...state.assignments, ...current.assignments, [sessionId]: created.id };
		const sources = { ...state.sources, ...current.sources, [sessionId]: "manual" };
		writeState({ ...state, tags, assignments, sources, auto: current.auto });
		return snapshot();
	}
	if (body.action === "tags") {
		const tags = normalizeTags(body.tags) ?? DEFAULT_TAGS;
		const known = new Set(tags.map((tag) => tag.id));
		const assignments = {};
		const sources = {};
		for (const [sessionId, tagId] of Object.entries({ ...state.assignments, ...current.assignments })) {
			if (typeof tagId !== "string" || !known.has(tagId)) continue;
			assignments[sessionId] = tagId;
			if (current.sources[sessionId] !== undefined) sources[sessionId] = current.sources[sessionId];
		}
		writeState({ ...state, tags, assignments, sources, auto: current.auto });
		return snapshot();
	}
	if (body.action === "auto") {
		const enabled = typeof body.enabled === "boolean" ? body.enabled : current.auto;
		writeState({
			...state,
			tags: current.tags,
			assignments: current.assignments,
			sources: current.sources,
			auto: enabled
		});
		return snapshot();
	}
	return current;
}

export function apply(ctx) {
	/** Open event streams; every accepted mutation is written to each of them. */
	const streams = new Set();
	const push = () => {
		const frame = `data: ${JSON.stringify(snapshot())}\n\n`;
		for (const res of streams) {
			try {
				res.write(frame);
			} catch {
				// A stream that cannot be written closes itself below.
				streams.delete(res);
			}
		}
	};

	/** One folded record per Session: the context the automatic rules read. */
	const records = new Map();

	/** Fold one durable Session event into its Session's record. */
	function foldEvent(sessionId, event) {
		const record = records.get(sessionId) ?? emptyRecord();
		records.set(sessionId, fold(record, event));
	}

	/**
	 * Decide one Session's state and store it as an automatic assignment.
	 *
	 * A rule that names a tag the user deleted has nowhere to go, so the
	 * Session keeps whatever it had; nothing is cleared by a rule.
	 */
	function applyAutomatic(sessionId) {
		const current = snapshot();
		if (!current.auto) return;
		const record = records.get(sessionId);
		if (record === undefined) return;
		const tagId = decide(record);
		if (!current.tags.some((tag) => tag.id === tagId)) return;
		if (current.assignments[sessionId] === tagId && current.sources[sessionId] === "auto") return;
		const state = readState();
		writeState({
			...state,
			tags: current.tags,
			assignments: { ...current.assignments, [sessionId]: tagId },
			sources: { ...current.sources, [sessionId]: "auto" },
			auto: current.auto
		});
		push();
	}

	/**
	 * Whether one Session is a child of another.
	 *
	 * Subagents and seeded forks never appear in the sidebar, so tagging them
	 * would only fill the state file with entries nobody can see.
	 */
	function isChildSession(session) {
		const header = session?.header;
		if (header === undefined || header === null) return false;
		if (header.origin === "subagent") return true;
		return header.origin === undefined && header.parentSession != null && header.isSeeded !== true;
	}

	// The turn boundary is where a Session's state changes and where it is
	// worth deciding again: one decision per turn, never one per token.
	ctx.on(
		"session/event",
		(session, event) => {
			if (isChildSession(session)) return;
			foldEvent(session.id, event);
			if (event.type === "turn/start" || event.type === "turn/end") applyAutomatic(session.id);
		},
		{ global: true }
	);

	// Seed the records of the Sessions that are already live, so the first turn
	// boundary after a restart decides from the whole history.
	try {
		const sessionStore = ctx.get("sessions");
		for (const session of sessionStore?.list() ?? []) {
			if (isChildSession(session)) continue;
			for (const event of session.snapshotEvents()) foldEvent(session.id, event);
		}
	} catch {
		// A session that cannot be read simply starts empty.
	}

	// Repair the automatic tags of the live Sessions. A restart is the moment
	// the rules may have changed, and a tag the rules wrote should never
	// outlive them; manual tags are left exactly as the user left them.
	try {
		const sessionStore = ctx.get("sessions");
		const current = snapshot();
		for (const session of sessionStore?.list() ?? []) {
			if (isChildSession(session)) continue;
			if (current.sources[session.id] !== "auto") continue;
			applyAutomatic(session.id);
		}
	} catch {
		// A session that cannot be read keeps the tag it had.
	}

	ctx.inject(["webServer"], (scoped) => {
		try {
			const disposeState = scoped.webServer.register({
				kind: "exact",
				path: ROUTE,
				handler: (req, res) => {
					res.setHeader("content-type", "application/json; charset=utf-8");
					res.setHeader("cache-control", "no-store");
					if (req.method !== "POST") {
						res.end(JSON.stringify(snapshot()));
						return;
					}
					let body = "";
					req.on("data", (chunk) => {
						body += chunk;
						if (body.length > MAX_BODY) req.destroy();
					});
					req.on("end", () => {
						try {
							const parsed = JSON.parse(body || "{}");
							res.end(JSON.stringify(mutate(parsed !== null && typeof parsed === "object" ? parsed : {})));
						} catch {
							res.statusCode = 400;
							res.end(JSON.stringify({ error: "invalid JSON body" }));
							return;
						}
						push();
					});
				}
			});
			const disposeEvents = scoped.webServer.register({
				kind: "exact",
				path: EVENTS_ROUTE,
				handler: (req, res) => {
					if (req.method !== "GET") {
						res.writeHead(405);
						res.end();
						return;
					}
					res.writeHead(200, {
						"content-type": "text/event-stream; charset=utf-8",
						"cache-control": "no-store, no-transform",
						"connection": "keep-alive"
					});
					res.write(": connected\n\n");
					res.write(`retry: 3000\ndata: ${JSON.stringify(snapshot())}\n\n`);
					streams.add(res);
					const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
					heartbeat.unref();
					res.on("close", () => {
						clearInterval(heartbeat);
						streams.delete(res);
					});
				}
			});
			scoped.effect(() => () => {
				disposeState();
				disposeEvents();
				for (const res of streams) res.destroy();
				streams.clear();
			}, "session-tags: routes and event stream");
		} catch {
			// Headless runs have no web server; the browser half then keeps its own copy.
		}
	});
}
