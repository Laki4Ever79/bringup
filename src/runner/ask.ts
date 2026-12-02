import "dotenv/config"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { modelFor } from "../inference/models.ts"
import { baseURL, providerProblem, resolveProvider } from "../inference/providers.ts"
import type { AgentRole } from "../contract/types.ts"
import { changeLog } from "../timeline/changelog.js"
import { anthropicUsage, usageRecord, type UsageRecord } from "../inference/usage.ts"

// "Ask about the changes": one model call that answers from the run's own record (contract.changed with its
// reason, before/after and cause, the engineer's requests, and the contract at the two revisions asked about),
// citing revisions. The hub calls it; the key stays on this machine. Scripted runs never get here.

const MAX_WRITES = 40
const MAX_REQUESTS = 20
const MAX_SNAPSHOT_CHARS = 6000

export interface AskPrompt {
	system: string
	user: string
}

type Ev = { type: string; payload?: any }
type Snapshot = { revision: number; values: Record<string, unknown> } | null

export const SYSTEM = `You answer an engineer's questions about one run of Bringup, where agents design a small hardware product against a shared, versioned design contract. Answer only from the record below: the contract writes (who changed which field, the change, the writer's own reason, and what caused it), the engineer's requests, and the contract at two revisions. Cite revisions for every claim, like "rev 20: the architect set the outline to 40 × 30 mm because …". When a reason or cause says "not recorded (older run)", say that the run did not record it; never guess a motive. Be brief: a few sentences or a short list, in plain text (no Markdown headings or tables).`

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… (cut)` : s)

// The revisions whose snapshots give an older trace's writes their change (each write's revision and the one before).
export function revisionsToLoad(events: Ev[]): number[] {
	const writes = events.filter((e) => e.type === "contract.changed" && !("after" in e.payload)).slice(-MAX_WRITES)
	return [...new Set(writes.flatMap((e) => [e.payload.revision - 1, e.payload.revision]))].filter((r) => r > 0).sort((a, b) => a - b)
}

export function askPrompt(o: { question: string; events: Ev[]; from: Snapshot; to: Snapshot; brief: string; snapshots?: Map<number, unknown> }): AskPrompt {
	const requests = o.events.filter((e) => e.type === "change.requested").slice(-MAX_REQUESTS)
	const all = changeLog(o.events as never, 0, Infinity, (o.snapshots ?? new Map()) as never)
	const writes = all.slice(-MAX_WRITES)
	const lines = [
		`Design: ${o.brief}`,
		"",
		requests.length ? "Engineer requests:" : "Engineer requests: none",
		...requests.map((e) => `- ${e.payload.id}: ${e.payload.text}`),
		"",
		`Contract writes (oldest first; ${writes.length === all.length ? `all ${all.length}` : `the latest ${writes.length} of ${all.length}`}):`,
		...writes.flatMap((w) => [
			`- rev ${w.revision} · ${w.field} v${w.version - 1} → v${w.version} · by ${w.by}`,
			`  change: ${w.diff.length ? w.diff.slice(0, 8).join("; ") : "not recorded (older run)"}`,
			`  reason: ${w.reason ?? "not recorded (older run)"}`,
			`  cause: ${w.cause.text}`,
		]),
		"",
		...[o.from, o.to].filter((s): s is NonNullable<Snapshot> => Boolean(s)).flatMap((s) => [`Contract at rev ${s.revision}:`, clip(JSON.stringify(s.values), MAX_SNAPSHOT_CHARS), ""]),
		`Question: ${o.question}`,
	]
	return { system: SYSTEM, user: lines.join("\n") }
}

export class NoModelKey extends Error {
	readonly code = "NO_KEY"
	constructor(detail?: string) {
		super(detail ?? providerProblem() ?? "no AI is configured on this machine: set BRINGUP_AI and that provider's key in .env")
	}
}

// One call to the provider the runs use (src/inference/models.ts), with the reviewer's (strong) model.
// `opts`: the role picks the model (the Ask box: the reviewer's strong one); `json` asks OpenAI for a JSON object;
// `source` labels the usage record.
export async function callModel(
	p: AskPrompt,
	env: Record<string, string | undefined> = process.env,
	fetchImpl: typeof fetch = fetch,
	onUsage?: (r: UsageRecord) => void,
	opts: { role?: AgentRole; maxTokens?: number; json?: boolean; source?: string } = {},
): Promise<string> {
	const provider = resolveProvider(env)
	const problem = providerProblem(env)
	if (!provider || problem) throw new NoModelKey(problem ?? undefined)
	const model = modelFor(opts.role ?? "reviewer", false, env)
	const source = opts.source ?? "ask"
	if (provider.protocol === "claude-code") throw new NoModelKey("one-off questions (the Ask box, the system architect) need an API provider: set BRINGUP_AI to one with a key, or a local model")
	const anthropic = provider.protocol === "anthropic"
	const key = provider.keyVar ? env[provider.keyVar]!.trim() : "local"
	const signal = AbortSignal.timeout(90_000)
	if (anthropic) {
		const base = (baseURL(provider, env) ?? "https://api.anthropic.com").replace(/\/$/, "")
		const res = await fetchImpl(`${base}/v1/messages`, {
			method: "POST",
			signal,
			headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
			body: JSON.stringify({ model, max_tokens: opts.maxTokens ?? 800, system: p.system, messages: [{ role: "user", content: p.user }] }),
		})
		const body = (await res.json()) as { content?: { text?: string }[]; error?: { message?: string }; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } }
		if (!res.ok) throw new Error(`${model}: ${body.error?.message ?? res.statusText}`)
		const a = anthropicUsage(body.usage)
		onUsage?.(a ? usageRecord(model, source, a.input, a.cached, a.output, a.cacheWrite) : usageRecord(model, source, null, null, null))
		return (body.content ?? []).map((c) => c.text ?? "").join("").trim()
	}
	// Every other provider speaks OpenAI's chat completions: OpenAI itself, Gemini's OpenAI-compatible endpoint, and the
	// OpenAI-compatible ones (OpenRouter, Mistral, Ollama, LM Studio, any server, Bringup AI).
	const chatBase = provider.protocol === "openai-responses" ? "https://api.openai.com/v1" : provider.protocol === "gemini" ? "https://generativelanguage.googleapis.com/v1beta/openai" : baseURL(provider, env)!
	const res = await fetchImpl(`${chatBase.replace(/\/$/, "")}/chat/completions`, {
		method: "POST",
		signal,
		headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
		body: JSON.stringify({ model, messages: [{ role: "system", content: p.system }, { role: "user", content: p.user }], ...(opts.json ? { response_format: { type: "json_object" } } : {}) }),
	})
	const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; error?: { message?: string }; usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } } }
	if (!res.ok) throw new Error(`${model}: ${body.error?.message ?? res.statusText}`)
	onUsage?.(usageRecord(model, source, body.usage?.prompt_tokens, body.usage?.prompt_tokens_details?.cached_tokens, body.usage?.completion_tokens))
	return (body.choices?.[0]?.message?.content ?? "").trim()
}

// The full prompt for a question about a run folder, as the hub and an owner's own machine build it: the trace, the
// brief, the requests and the two revisions asked about (`from`/`to`; the newest and the one before by default).
export async function askPromptFor(dir: string, question: string, range: { from?: number; to?: number } = {}): Promise<{ prompt: AskPrompt; events: Ev[]; from: number; to: number }> {
	const events: Ev[] = (await readFile(join(dir, "trace.jsonl"), "utf8").catch(() => "")).split("\n").flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : [] } catch { return [] } })
	const revs = events.filter((e) => e.type === "contract.changed").map((e) => e.payload.revision as number)
	const to = typeof range.to === "number" ? range.to : Math.max(0, ...revs)
	const from = typeof range.from === "number" ? range.from : to - 1
	const snap = async (rev: number) => (rev > 0 ? readFile(join(dir, "contracts", `rev-${rev}.json`), "utf8").then((t) => JSON.parse(t), () => null) : null)
	const brief = ((await readFile(join(dir, "brief.md"), "utf8").catch(() => "")).split("\n").find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").replace(/^Brief:\s*/i, "")
	// An older trace has no values in its writes: the revision snapshots give each one its change.
	const snapshots = new Map((await Promise.all(revisionsToLoad(events).map(async (rev) => [rev, await snap(rev)] as const))).filter(([, v]) => v))
	return { prompt: askPrompt({ question, events, from: await snap(from), to: await snap(to), brief, snapshots }), events, from, to }
}

export const PUBLIC_SYSTEM = `You answer a reader's questions about one published Bringup hardware design. Answer only from the public facts below: the design contract, the report's design sections, the parts list and the list of revisions. If the facts do not say, say that they do not; never guess. Be brief, in plain text (no Markdown headings or tables).`

// The prompt for a reader's question: public facts only (the files a reader may open). Never brief.md, requests.jsonl,
// trace.jsonl or anything else private. `readerReport` is cloud/reader.ts's filter, so the report's private sections
// (brief review, change requests, spend, the owner's machine) never enter the prompt.
// `readerContract`: the contract as a reader gets it (cloud/reader.ts: the parts' reasons without their brief quotes).
// `readerPartsMd`: parts.md as a reader gets it (cloud/reader.ts: its known lines, each cell checked, a board part's row
// only for a part in the contract beside it). All three filters are required: none defaults to the raw file.
export function publicAskPrompt(dir: string, question: string, readerReport: (md: string) => string, readerContract: (text: string) => string, readerPartsMd: (md: string, contract: string | null) => string): AskPrompt {
	const read = (f: string) => { try { return existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "" } catch { return "" } }
	const revs = (() => { try { return readdirSync(join(dir, "contracts")).flatMap((f) => { const m = /^rev-(\d+)\.json$/.exec(f); return m ? [Number(m[1])] : [] }).sort((a, b) => a - b) } catch { return [] } })()
	const contract = (() => { const raw = read("contract.json").trim(); try { return raw ? readerContract(raw).trim() : "" } catch { return "" } })()
	const lines = [
		"Contract (the design's current values):",
		contract ? clip(contract, 20_000) : "(none)",
		"",
		"Report (design sections):",
		clip(readerReport(read("report.md")).trim() || "(none)", 20_000),
		"",
		"Parts:",
		clip((() => { try { return readerPartsMd(read("parts.md"), read("contract.json") || null).trim() } catch { return "" } })() || "(none)", 10_000),
		"",
		`Revisions: ${revs.length ? revs.join(", ") : "none recorded"}`,
		"",
		`Question: ${question}`,
	]
	return { system: PUBLIC_SYSTEM, user: lines.join("\n") }
}

// The only system prompts a machine uses for Studio's Ask (src/connector/machine.ts): the owner's, then a reader's.
export const ASK_SYSTEMS = [SYSTEM, PUBLIC_SYSTEM] as const
