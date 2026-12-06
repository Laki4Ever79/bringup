import type { ContractSnapshot, Rail } from "../contract/types.ts"

export interface PowerScenario {
	name: string
	vinV: number
}

// AP2112K-class LDO, worst case from the datasheet: 400 mV dropout at rated current (typ is 250 mV), 55 µA quiescent.
// Dropout is modelled as a resistance that reaches DROPOUT_MV at the rail's regulatorMaxMa.
export const DROPOUT_MV = 400
export const QUIESCENT_A = 55e-6

export function railId(rail: Rail): string {
	return rail.name.toLowerCase().replace(/[^a-z0-9]/g, "_")
}

// Text from the contract or the catalog in a deck comment, as one line (S41: a line break ended the "*" comment and the
// rest became deck lines, a .control section included): control characters and line separators become spaces, capped.
export function spiceComment(v: unknown): string {
	return String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").slice(0, 160)
}
const comment = (text: string) => `* ${spiceComment(text)}`
// A value written as deck syntax (a .param, an element's value): a finite number, else refused.
function num(v: unknown, what: string): number {
	if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`power simulation: ${spiceComment(what)} must be a finite number`)
	return v
}
// Node and element names are built from railId: letters, digits and _ only, checked again where they're written.
const NODE_ID = /^[a-z0-9_]{1,40}$/

// One LDO's behavioural parameters. dropoutAtMa null means "at the rail's rating", the AP2112K-class assumption.
export interface LdoModel {
	mpn: string
	iqUa: number
	dropoutMv: number
	dropoutAtMa: number | null
	source: "catalog" | "assumed"
}

export function dropoutOhms(rail: Rail, ldo?: LdoModel): number {
	return ldo?.dropoutAtMa ? ldo.dropoutMv / ldo.dropoutAtMa : DROPOUT_MV / rail.regulatorMaxMa
}

export function quiescentA(ldo?: LdoModel): number {
	return ldo ? ldo.iqUa * 1e-6 : QUIESCENT_A
}

// The rails an LDO makes from the input. VBUS/USB is the input and VBAT/BAT the cell itself (the same names power.ts
// treats as the source), so they are not modelled as regulators.
export function regulatedRails(rails: Rail[]): Rail[] {
	return rails.filter((r) => !/VBUS|USB|BAT/i.test(r.name))
}

// ngspice deck for one supply scenario: every rail's LDO fed from the same input, each into a resistive load
// that draws loadMa at the set voltage. A single-point .dc sweep lets .meas report the operating point.
export function powerDeck(s: ContractSnapshot, scenario: PowerScenario, ldo?: LdoModel): string {
	if (!s.values.rails?.length) throw new Error("power simulation needs rails in the contract")
	const rails = regulatedRails(s.values.rails)
	if (!rails.length) throw new Error("power simulation found no regulated rail (rails named VBUS/USB/BAT are the input and the cell)")
	const lines = [
		comment(`Bringup power path, scenario ${scenario.name}, contract revision ${s.revision}. Generated; do not edit.`),
		comment(`LDO: ${ldo ? `${ldo.mpn}, ${ldo.dropoutMv} mV dropout${ldo.dropoutAtMa ? ` at ${ldo.dropoutAtMa} mA` : " at the rail's rating"}, ${ldo.iqUa} uA quiescent (${ldo.source})` : `AP2112K-class worst case, ${DROPOUT_MV} mV at the rail's rating, ${QUIESCENT_A * 1e6} uA quiescent`}`),
		`.param vin=${num(scenario.vinV, "the input voltage")}`,
		"Vin in 0 DC {vin}",
	]
	for (const rail of rails) {
		const id = railId(rail)
		if (!NODE_ID.test(id)) throw new Error(`power simulation: rail ${spiceComment(rail.name)} gives no usable node name`)
		lines.push(
			"",
			comment(`rail ${rail.name}: ${rail.voltageV} V, ${rail.loadMa} mA load, regulator rated ${rail.regulatorMaxMa} mA`),
			`.param vset_${id}=${num(rail.voltageV, `rail ${rail.name}'s voltage`)}`,
			`.param iload_${id}=${num(rail.loadMa, `rail ${rail.name}'s load`) / 1000}`,
			`.param rdo_${id}=${num(dropoutOhms(rail, ldo), `rail ${rail.name}'s dropout resistance`)}`,
			// Output follows the set point until the input minus the dropout drop can no longer reach it.
			`Bpass_${id} out_${id} 0 V = min({vset_${id}}, V(in) - {rdo_${id}}*I(Vsense_${id}))`,
			`Vsense_${id} out_${id} load_${id} DC 0`,
			// A rail with no stated load gets an open load; vset/0 would be an infinite resistance ngspice rejects.
			rail.loadMa > 0 ? `Rload_${id} load_${id} 0 {vset_${id}/iload_${id}}` : `Rload_${id} load_${id} 0 1e9`,
			// The input supplies the load current plus quiescent current.
			`Bin_${id} in 0 I = I(Vsense_${id}) + ${num(+quiescentA(ldo).toPrecision(6), "the quiescent current")}`,
		)
	}
	lines.push("", ".dc Vin {vin} {vin} 1")
	for (const rail of rails) {
		const id = railId(rail)
		lines.push(`.meas dc vout_${id} MAX v(out_${id})`, `.meas dc iout_${id} MAX i(Vsense_${id})`)
	}
	lines.push(".end", "")
	return lines.join("\n")
}
