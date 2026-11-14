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

/** "The work is written but nobody ran the tests yet." */
const TESTING_MARKERS = /待测试|未测试|还没测|需要测试|待验证|未验证|回归测试/;
/** "Something is still on the list." */
const LATER_MARKERS = /TODO|todo|待办|稍后再|回头再/;
/** Only the tail of the last answer is read; the rules look at what it says now. */
const TAIL_CHARS = 600;

/**
 * The record one Session folds into.
 *
 * `turnOpen` says whether the Session is working right now, `reason` is why
 * the last turn ended, `error` remembers a failed tool call inside that turn,
 * `text` is the last answer the model gave, and `goal` is the phase of the
 * Session's goal.
 */
export function emptyRecord() {
	return { turnOpen: false, reason: undefined, error: false, text: "", goal: undefined };
}

/**
 * Fold one durable Session event into a record.
 *
 * @param {object} record - the record so far.
 * @param {{ type: string, data?: any }} event - the durable Session event.
 * @returns {object} the next record; the same object when the event says nothing.
 */
export function fold(record, event) {
	if (event === null || typeof event !== "object") return record;
	switch (event.type) {
		case "turn/start":
			// A new turn clears the previous turn's verdict.
			return { ...record, turnOpen: true, reason: undefined, error: false };
		case "turn/end":
			return { ...record, turnOpen: false, reason: event.data.reason.kind };
		case "tool/result":
			return event.data.error === undefined ? record : { ...record, error: true };
		case "assistant/message":
			return { ...record, text: textOf(event.data.message) };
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
 * The order is the whole rule: the goal outranks the turn, a running turn
 * outranks the last turn's failure, and anything the log cannot answer falls
 * back to "in progress" — a guess in the direction of the work still going on.
 *
 * @param {object} record - the folded record.
 * @returns {string} one of the five canonical state ids.
 */
export function decide(record) {
	if (record.goal === "complete") return DONE;
	if (record.goal === "blocked") return BLOCKED;
	if (record.turnOpen) return PROGRESS;
	if (record.error || record.reason === "error" || record.reason === "blocked") return BLOCKED;
	if (record.goal === "active" || record.goal === "paused") return LATER;
	if (
		record.reason === "aborted" ||
		record.reason === "interrupted" ||
		record.reason === "max-tokens"
	) {
		return LATER;
	}
	const tail = record.text.slice(-TAIL_CHARS);
	if (TESTING_MARKERS.test(tail)) return TESTING;
	if (LATER_MARKERS.test(tail)) return LATER;
	return PROGRESS;
}

/** The visible text of one assistant message, tail only. */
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
	return text.slice(-TAIL_CHARS);
}
