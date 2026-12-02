// --max-cost <usd>: one run's own spend cap (the user, 26 Nov 2026: "We do as much as possible to not waste user's
// money on useless iterations"). The run's model calls are priced as they are recorded (usage.ts appendUsage); before
// each next call, a call that would pass the cap is refused and the run stops as "needs you" (agents/consistency.ts),
// with the reason. The machine-wide ledger cap (spend.ts) is separate and still applies.
//
// The gate (review I2): before a call, its estimated cost is reserved, and the call goes only if
//   spent + reserved (the calls still in flight) + this call's estimate <= cap.
// The estimate is the dearest of the last RECENT priced calls; the first call (nothing priced yet) is estimated from
// its model's price at FIRST_CALL_TOKENS, so it is gated too. A call with no price counts as the dearest, never free
// (as spend.ts does). The reservation is released when the call ends, after its real cost is recorded.
// What it can still overshoot by: only what calls cost above their estimate. With k calls in flight, at most the sum,
// over those k, of (its real cost - its estimate): a call dearer than every one of the last RECENT, or a first call
// bigger than FIRST_CALL_TOKENS. A model with no known price can't be capped: its calls record no cost; the first gate
// for it says so once (review R-M1), and the cap holds only what priced calls spend.
import { costUsd, type UsageRecord } from "./usage.ts"

export class RunCostCapReached extends Error {}

export const capReason = (usd: number, cap: number) => `spend cap reached at $${usd.toFixed(2)} of $${cap.toFixed(2)}`

// How many recent calls the estimate looks at, and the first call's assumed size (the real rovers' agent calls: at most
// 17k input and 2k output tokens, $0.053, per call; this is about twice that).
export const RECENT = 20
export const FIRST_CALL_TOKENS = { input: 32_000, output: 4_000 }

export class RunCostCap {
	private usd = 0
	private dearest = 0
	private unknown = 0
	private readonly recent: number[] = []
	private reserved = 0
	private reached: string | null = null
	private readonly unpriced = new Set<string>()

	constructor(
		readonly capUsd: number,
		private readonly onReached: (reason: string) => void,
		// What the run spent before this process (a resumed run's usage.jsonl): priced, and calls with no price.
		before: { usd: number; unknownCalls?: number } = { usd: 0 },
		private readonly warn: (message: string) => void = (m) => console.warn(m),
	) {
		this.usd = before.usd
		this.unknown = before.unknownCalls ?? 0
	}

	record(r: Pick<UsageRecord, "usd">): void {
		if (typeof r.usd === "number") {
			this.usd += r.usd
			this.dearest = Math.max(this.dearest, r.usd)
			this.recent.push(r.usd)
			if (this.recent.length > RECENT) this.recent.shift()
		} else this.unknown++
	}

	spent(): number {
		return this.usd + this.unknown * this.dearest
	}

	// The next call's estimated cost.
	estimate(model: string): number {
		if (this.recent.length) return Math.max(...this.recent)
		return costUsd(model, FIRST_CALL_TOKENS.input, 0, FIRST_CALL_TOKENS.output) ?? 0
	}

	// Before a model call: throws (and stops the run, once) when the call would pass the cap; otherwise reserves its
	// estimate and returns the release to call when it ends.
	gate(model: string): () => void {
		if (this.reached) throw new RunCostCapReached(this.reached)
		if (costUsd(model, 1, 0, 1) === null && !this.unpriced.has(model)) {
			this.unpriced.add(model)
			this.warn(`[bringup] --max-cost: ${model} has no known price, so its calls cost nothing against the cap; only priced calls are capped`)
		}
		const est = this.estimate(model)
		const spent = this.spent()
		if (spent < this.capUsd && spent + this.reserved + est <= this.capUsd) {
			this.reserved += est
			let released = false
			return () => {
				if (released) return
				released = true
				this.reserved -= est
			}
		}
		this.reached = capReason(spent, this.capUsd)
		this.onReached(this.reached)
		throw new RunCostCapReached(this.reached)
	}
}
