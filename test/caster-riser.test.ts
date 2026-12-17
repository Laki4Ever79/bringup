import { test } from "node:test"
import assert from "node:assert/strict"
import type { ContractSnapshot } from "../src/contract/types.ts"
import { defaultCheckCatalog, mechanicsChecksWith, mechanicsFiguresWith } from "../src/mechanics/checks.ts"
import { casterRiser, plateClearanceMm, riserStressMPa } from "../src/mechanics/riser.ts"
import { solveChassis } from "../src/mechanics/solve.ts"
import { chassisSpec } from "../src/tools/chassis.ts"
import { byMpn } from "../src/mechanics/catalog.ts"
import { ROVER_BOARD, ROVER_MECHANICS } from "../src/inference/scripts.ts"

// A stem caster on a printed riser (BRI-173, 9 Dec 2026): the user's 5 mm edge for the recorded rover-1 failed on every
// layout of the 38 mm plate caster (71 g); TENTE's 50 g Stylea, 35 mm tall, stands on a riser the chassis prints.
const cat = defaultCheckCatalog()!
const STYLEA = "TENTE 5920PJI040L51-10 Stylea swivel castor 40 mm"
const PLATE = "TENTE 1430POI038P60-46x38 swivel caster 38 mm"
const stylea = byMpn(cat.mech.casters, STYLEA)!
const rover = (mechanics = ROVER_MECHANICS): ContractSnapshot => ({ revision: 5, versions: {} as never, values: { ...JSON.parse(JSON.stringify(ROVER_BOARD)), mechanics: JSON.parse(JSON.stringify(mechanics)) } })
const pick = { motor: "POLOLU-2367", wheel: "POLOLU-1430", caster: STYLEA, pack: "ADAFRUIT-2011", sensor: "ADAFRUIT-3317", connector: "JT1" }

test("a stem caster's riser fills the gap from the plate to the caster's top; a plate caster has none", () => {
	assert.deepEqual(stylea.holesMm, [])
	assert.equal(stylea.socket?.boreMm, 10)
	const r = casterRiser(stylea, 47)!
	assert.equal(r.heightMm, 12)
	assert.equal(r.bossMm, 18)
	assert.equal(r.pegMm, 10)
	// Solid PLA: π/4 (18² · 12 + 10² · 10) mm³ at 1.24 g/cm³.
	assert.ok(Math.abs(r.massG - (Math.PI / 4) * (324 * 12 + 100 * 10) * 1.24e-3) < 0.06, String(r.massG))
	assert.equal(casterRiser(stylea, 30), null, "a caster taller than the plate gets no riser: the level check says so")
	assert.equal(casterRiser(byMpn(cat.mech.casters, PLATE)!, 50.5), null)
	// The plate sits where the motors' cradles allow (80 mm wheels, a 10 mm body, a 2 mm wall: 47 mm), the plate caster
	// where it holds it.
	assert.equal(plateClearanceMm(stylea, 47), 47)
	assert.equal(plateClearanceMm(stylea, 30.2), 35, "never under the caster")
	assert.equal(plateClearanceMm(byMpn(cat.mech.casters, PLATE)!, 45), 50.5)
})

test("the riser's bending stress: the edge's push at the floor, on the peg's root and the boss' root", () => {
	const r = casterRiser(stylea, 47)!
	// 1 N at 35 mm on a 10 mm peg: 35 · 32 / (π · 1000); the boss at 47 mm on 18 mm is lower.
	assert.ok(Math.abs(riserStressMPa(r, 35, 1) - (35 * 32) / (Math.PI * 1000)) < 1e-9)
	assert.ok(riserStressMPa(r, 35, 2) > riserStressMPa(r, 35, 1))
})

test("the reference rover on the Stylea crosses the brief's 5 mm edge; the 38 mm plate caster can't on any layout", () => {
	const c = rover()
	assert.equal(c.values.motion!.edgeMm, 5)
	assert.deepEqual(mechanicsChecksWith(c, cat).filter((v) => v.kind !== "mech-wiring"), [])
	const figs = mechanicsFiguresWith(c, cat)
	const climb = figs.find((f) => f.check === "Caster climb")!
	assert.ok(climb.ok && /climbs edges up to (5\.[5-9]|[6-9])/.test(climb.note ?? ""), climb.note)
	const riser = figs.find((f) => f.check === "Caster riser")!
	assert.ok(riser.ok, riser.value)
	assert.match(riser.note ?? "", /a 12 mm printed riser, ø18 mm, on a ø10 mm peg/)
	// The chassis prints it, and its mass rides with the caster's.
	const spec = chassisSpec(c)!
	assert.deepEqual(spec.caster?.riser, casterRiser(stylea, 47))
	assert.equal(spec.casterMassG, stylea.massG + casterRiser(stylea, 47)!.massG)
	const old = solveChassis(rover(), { ...pick, caster: PLATE }, cat)
	assert.deepEqual(old.remaining.map((v) => v.kind), ["mech-climb"], old.why)
	const now = solveChassis(rover(), pick, cat)
	assert.deepEqual(now.remaining, [], now.why)
	assert.equal(now.mechanics!.chassis.clearanceMm, 47)
	// The motors keep their printed cradles and clamps: at a 45 mm plate Pololu's bracket would fit, a part to buy.
	assert.ok(chassisSpec({ ...rover(), values: { ...rover().values, mechanics: now.mechanics! } })!.motors.every((m) => m.mount.kind === "clamp"))
})

test("a stem caster taller than the plate fails the level check; under it the riser makes it level", () => {
	const low = rover({ ...ROVER_MECHANICS!, chassis: { ...ROVER_MECHANICS!.chassis, clearanceMm: 30 } })
	assert.ok(mechanicsChecksWith(low, cat).some((v) => v.kind === "mech-fit" && /isn't level.*stem caster/.test(v.message)))
	const high = rover({ ...ROVER_MECHANICS!, chassis: { ...ROVER_MECHANICS!.chassis, clearanceMm: 50 } })
	assert.ok(!mechanicsChecksWith(high, cat).some((v) => /isn't level/.test(v.message)))
})
