/**
 * The rules behind automatic session tags.
 *
 * Everything here is a pure fold over the durable Session events the host
 * already sees. One small record per Session is kept; `fold` folds an event
 * into it and `decide` reads the record and answers with one of the five
 * canonical states. No model call, no timers, no network — the whole engine is
 * a function of the log, so it costs nothing and cannot be wrong about a fact
 * the log does not contain.
 *
 * The states are the ids of the five built-in tags, so the host maps a state
 * straight to a tag. A tag the user created with another id is never picked
 * automatically; that keeps the vocabulary of the rules stable no matter how
 * the labels are renamed.
 */

/** The five canonical states; each one is the id of a built-in tag. */
export const DONE = "done";
export const TESTING = "testing";
export const PROGRESS = "progress";
export const BLOCKED = "blocked";
export const LATER = "later";

/**
 * "The work is written but nobody ran the tests yet."
 *
 * Both directions count: the test is still owed ("待测试", "没跑测试") and the
 * test is ready but not taken ("新构建可测"). The second form is how a build
 * handoff usually reads, and missing it hid a finished report behind the
 * default state.
 */
const TESTING_MARKERS = /待测|未测|没测|还没测|需要测|可测|没跑|未跑|还没跑|待验证|未验证|尚未验证|还没验证|需要验证/;
/** "Something is still on the list." */
const LATER_MARKERS = /TODO|todo|待办|稍后再|回头再|还剩|还差|未完成|没做完/;
/**
 * "It is finished", in the agent's own words.
 *
 * Both the claim ("已完成") and the evidence ("验证通过", "测试通过") count:
 * a session that ends on a passing check is as finished as one that says so.
 */
const DONE_MARKERS = /已完成|全部完成|完成了|搞定了|搞定|收工|已发布|已部署|已交付|已验证|已修复|已修好|修好了|修完|做完了|验证通过|通过验证|验证完毕|验证完成|测试通过|跑通|已推送|推送了|已提交|提交了|已合并|合并了/;
/** "It could not be finished", in the agent's own words. */
const BLOCKED_MARKERS = /修不了|解决不了|无法完成|做不了|搞不定|需要你处理|需要你介入|需要人工|卡住|走不通/;
/**
 * A scheduled task whose title says it checks something.
 *
 * Such a task is a verification that has not run yet: the session handed the
 * answer to a later run, so the result is still pending.
 */
const VERIFICATION_WORDS = /验收|验证|校验|测试|检查|复现|复核|确认|结果/;
/** Words that turn a completion phrase into its opposite. */
const NOT_DONE_MARKERS = /未|没|不/;
/** Words that say the work continues after the completion phrase. */
const CONTINUES_MARKERS = /接下来|下一步|现在开始|继续|还要|还需|剩|后续|还没|尚未|待办|还有/;
/** Only the tail of the last answer is read for "what is left"; the rules look at what it says now. */
const TAIL_CHARS = 600;

/**
 * The record one Session folds into.
 *
 * `turnOpen` says whether the Session is working right now, `reason` is why
 * the last turn ended, `toolError` says whether the last tool call of that
 * turn failed, `text` is the last answer the model gave, `goal` is the phase
 * of the Session's goal, `todos` is the agent's own checklist with the moment
 * it was written, and `scheduled` is a follow-up the agent handed to a timer.
 */
export function emptyRecord() {
	return {
		turnOpen: false,
		reason: undefined,
		toolError: false,
		text: "",
		goal: undefined,
		todos: undefined,
		scheduled: undefined,
		turnStartedAt: 0
	};
}

/**
 * Fold one durable Session event into a record.
 *
 * @param {object} record - the record so far.
 * @param {{ type: string, data?: any, time?: number }} event - the durable Session event.
 * @returns {object} the next record; the same object when the event says nothing.
 */
export function fold(record, event) {
	if (event === null || typeof event !== "object") return record;
	switch (event.type) {
		case "turn/start":
			// A new turn clears the previous turn's verdict.
			return {
				...record,
				turnOpen: true,
				reason: undefined,
				toolError: false,
				turnStartedAt: event.time ?? 0
			};
		case "turn/end":
			return { ...record, turnOpen: false, reason: event.data.reason.kind };
		case "tool/result":
			// Only the last call of the turn matters: a failure the agent worked
			// around says nothing about how the session ended.
			return { ...record, toolError: event.data.error !== undefined };
		case "assistant/message":
			return { ...record, text: textOf(event.data.message) };
		case "todo/write": {
			const todos = Array.isArray(event.data?.todos) ? event.data.todos : [];
			if (todos.length === 0) return record;
			const done = todos.filter((item) => item?.status === "completed").length;
			return { ...record, todos: { total: todos.length, done, at: event.time ?? 0 } };
		}
		case "tool/call": {
			if (event.data?.name !== "schedule_create") return record;
			let title = "";
			try {
				const args = JSON.parse(event.data.arguments ?? "{}");
				title = typeof args.title === "string" ? args.title : "";
			} catch {
				return record;
			}
			return {
				...record,
				scheduled: { verification: VERIFICATION_WORDS.test(title), at: event.time ?? 0 }
			};
		}
		case "goal/change":
			return {
				...record,
				goal: event.data.operation === "clear" ? undefined : event.data.goal.phase
			};
		default:
			return record;
	}
}

/**
 * Read a record and answer with the state it deserves.
 *
 * The order is the whole rule. The goal outranks the turn, a running turn
 * outranks the last turn's failure, and a pending test outranks everything the
 * agent wrote afterwards. The agent's own checklist outranks its closing
 * words: a list it ticked off is a fact, a sentence is a guess. Anything the
 * log cannot answer falls back to "in progress" — a guess in the direction of
 * the work still going on.
 *
 * @param {object} record - the folded record.
 * @returns {string} one of the five canonical state ids.
 */
export function decide(record) {
	if (record.goal === "complete") return DONE;
	if (record.goal === "blocked") return BLOCKED;
	if (record.turnOpen) return PROGRESS;
	if (record.toolError || record.reason === "error" || record.reason === "blocked") return BLOCKED;
	if (record.goal === "active" || record.goal === "paused") return LATER;
	// A cancelled or truncated turn is waiting for the user, whoever said what.
	if (
		record.reason === "aborted" ||
		record.reason === "interrupted" ||
		record.reason === "max-tokens"
	) {
		return LATER;
	}
	const tail = record.text.slice(-TAIL_CHARS);
	// A verification this turn handed to a scheduled run is still pending: the
	// answer comes later, in another session.
	if (
		record.scheduled !== undefined &&
		record.scheduled.verification &&
		record.scheduled.at >= record.turnStartedAt
	) {
		return TESTING;
	}
	// "The code is written, the tests are not run yet" outranks a ticked
	// checklist: it says the work is not over in the one way that matters.
	if (TESTING_MARKERS.test(tail)) return TESTING;
	// A checklist the agent wrote during this turn says whether the work is
	// over; a checklist from an earlier turn says nothing about this one.
	if (record.todos !== undefined && record.todos.at >= record.turnStartedAt) {
		return record.todos.done === record.todos.total ? DONE : LATER;
	}
	// "I could not finish it" is the agent's own word on where the work stands.
	if (BLOCKED_MARKERS.test(tail)) return BLOCKED;
	if (saysDone(record.text)) return DONE;
	if (LATER_MARKERS.test(tail)) return LATER;
	return PROGRESS;
}

/**
 * Describe one record in plain lines, for the model to read.
 *
 * These are the facts the log already states — no guessing — so the model
 * spends its attention on the one thing it is better at: reading the answer.
 *
 * @param {object} record - the folded record.
 * @returns {string[]} the facts.
 */
export function describe(record) {
	const facts = [`回合结果:${record.reason ?? "未知"}`];
	if (record.goal !== undefined) facts.push(`目标状态:${record.goal}`);
	facts.push(record.toolError ? "最后一个工具调用:失败" : "最后一个工具调用:成功");
	if (record.todos !== undefined) facts.push(`清单:${record.todos.done}/${record.todos.total} 已完成`);
	if (record.scheduled !== undefined) {
		facts.push(record.scheduled.verification ? "这一轮挂了定时验收检查" : "这一轮挂了定时任务");
	}
	facts.push(record.turnOpen ? "会话仍在运行" : "会话已经停下");
	return facts;
}

/**
 * Whether the last answer says the work is over.
 *
 * The whole answer counts, because an agent often puts the conclusion first
 * ("装好并验证通过。") and the details after it. The first completion phrase
 * decides, and it only counts when nothing in front of it denies it and
 * nothing after it promises more work — anywhere after it, since the details
 * that follow may sit far away from the conclusion.
 */
function saysDone(text) {
	const match = new RegExp(DONE_MARKERS).exec(text);
	if (match === null) return false;
	const at = match.index;
	const before = text.slice(Math.max(0, at - 3), at);
	if (NOT_DONE_MARKERS.test(before)) return false;
	const after = text.slice(at + match[0].length);
	return !CONTINUES_MARKERS.test(after);
}

/** The visible text of one assistant message. */
function textOf(message) {
	if (message === null || typeof message !== "object" || !Array.isArray(message.content)) return "";
	let text = "";
	for (const block of message.content) {
		if (
			block !== null &&
			typeof block === "object" &&
			block.type === "text" &&
			typeof block.text === "string"
		) {
			text += block.text;
		}
	}
	return text;
}
