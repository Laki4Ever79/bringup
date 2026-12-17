// Speed checks that hold on a busy machine (lead-2, 9 Dec 2026: a fixed millisecond budget failed at 269 ms against 200
// while the suite ran in parallel). A test asks how the cost grows with the input, never for a millisecond bound; the
// scan tests compare against a plain input instead (scan-timing.ts relativeCost).
// How the cost grows: the best (least) ms of `runs` interleaved runs at size n and at 2n, and their ratio. A linear job
// gives about 2, a quadratic one about 4, whatever the machine's load (both sizes run under the same load). The inputs are
// built before the clock starts (at(n) returns the run). For hostile-input checks: "fast" without a millisecond bound.
export function growth(at: (n: number) => () => unknown, n: number, runs = 3): { ms: number; ms2: number; ratio: number } {
	const one = at(n), two = at(2 * n)
	let ms = Infinity, ms2 = Infinity
	for (let i = 0; i < runs; i++) {
		let t = performance.now()
		one()
		ms = Math.min(ms, performance.now() - t)
		t = performance.now()
		two()
		ms2 = Math.min(ms2, performance.now() - t)
	}
	return { ms, ms2, ratio: ms2 / Math.max(ms, 0.1) }
}
// The bound a linear job's growth stays under: 2 plus room for the timer and the garbage collector, well below the 4 of
// a quadratic one.
export const LINEAR = 3
