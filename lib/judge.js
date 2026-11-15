/**
 * The model call that names a session's state.
 *
 * The rules in `./auto.js` read the log; this reads the agent's own words.
 * The host asks the model only at a turn boundary, with a short prompt (the
 * facts the log already states plus the last answer), and takes one of the
 * tag ids back. A failed call is not an error the user has to see: the host
 * falls back to the rules, so the tag still lands.
 */

/** What the plugin judges with unless the user picks something else. */
export const DEFAULT_PROVIDER = "deepseek-account";
export const DEFAULT_MODEL = "deepseek-flash";
export const DEFAULT_REASONING = "off";

/** How much of the last answer the model gets to read. */
const ANSWER_CHARS = 2000;
/** The verdict is one short JSON object. */
const MAX_TOKENS = 200;

/**
 * Build the prompt.
 *
 * @param {{ tags: {id: string, label: string}[], facts: string[], answer: string }} input
 * @returns {{ system: string, user: string }} the two prompt halves.
 */
export function buildPrompt({ tags, facts, answer }) {
	const vocabulary = tags.map((tag) => `- ${tag.id}: ${tag.label}`).join("\n");
	const system = [
		"你是一个会话状态判定器。读一段助手最后的回复,判断这个会话此刻的状态。",
		'只输出一个 JSON 对象,不要输出别的:{"state":"<状态 id>","reason":"<不超过 20 字的中文理由>"}',
		"可选 state 只能从下面这些标签 id 里选:",
		vocabulary,
		"各状态的含义:",
		"- done:活干完了。助手明说完成、修好了、验证通过、已推送,或者清单全部勾完。",
		"- testing:有东西等着你去测或者去验收,例如「新构建可测」「待测试」「挂了定时验收」。",
		"  即使这一轮的工作本身已经完成,只要回复里说还有东西要测、要验收,仍选 testing。",
		"- blocked:卡住了。助手明说自己搞不定、需要你处理,或者这一轮以报错结束。",
		"- later:还没完,等着继续,例如「剩下的明天做」「目标还没完成」。",
		"- progress:正在干活,或者看不出更多结论。",
		"标签说的是「接下来该做什么」,所以先问自己:读完这条回复,用户接下来要做什么?",
		"只依据给出的事实和回复判断,不要复述回复。"
	].join("\n");
	const user = ["事实:", ...facts.map((fact) => `- ${fact}`), "", "助手最后的回复:", answer.slice(-ANSWER_CHARS)].join(
		"\n"
	);
	return { system, user };
}

/**
 * Read one verdict out of the model's answer.
 *
 * @param {string} text - the raw model answer.
 * @param {readonly string[]} known - the tag ids the model may answer with.
 * @returns {{ state: string, reason: string } | undefined} the verdict, if it is usable.
 */
export function parseVerdict(text, known) {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start === -1 || end <= start) return undefined;
	let parsed;
	try {
		parsed = JSON.parse(text.slice(start, end + 1));
	} catch {
		return undefined;
	}
	if (parsed === null || typeof parsed !== "object") return undefined;
	const state = typeof parsed.state === "string" ? parsed.state : undefined;
	if (state === undefined || !known.includes(state)) return undefined;
	const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 60) : "";
	return { state, reason };
}

/**
 * Ask the model for one verdict.
 *
 * @param {object} llm - the host's llm service.
 * @param {{ provider: string, model: string, reasoning: string }} options - the route to use.
 * @param {{ tags: {id: string, label: string}[], facts: string[], answer: string }} input - the prompt input.
 * @param {AbortSignal} signal - caller cancellation.
 * @returns {Promise<{ state: string, reason: string } | undefined>} the verdict, if the model gave one.
 */
export async function judge(llm, options, { tags, facts, answer }, signal) {
	const { system, user } = buildPrompt({ tags, facts, answer });
	const prepared = await llm.prepareCall(
		{
			provider: options.provider,
			model: options.model,
			reasoningEffort: options.reasoning,
			maxTokens: MAX_TOKENS
		},
		signal
	);
	const request = {
		...prepared.config,
		system,
		messages: [{ role: "user", content: [{ type: "text", text: user }] }],
		signal
	};
	let text = "";
	let terminal;
	for await (const chunk of prepared.stream(request)) {
		if (chunk.type === "text-delta") text += chunk.text;
		else if (chunk.type === "finish") terminal = chunk.reason;
	}
	if (terminal === undefined || terminal.kind !== "stop") {
		throw new Error("the model did not finish normally");
	}
	return parseVerdict(text, tags.map((tag) => tag.id));
}
