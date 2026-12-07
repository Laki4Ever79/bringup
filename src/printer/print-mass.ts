// A printed part's plastic, grams and print time from its solid's volume and surface (ESTIMATES: a slicer's numbers
// differ by ±15 %). The walls (WALL_MM thick over the surface) print solid, the inside at INFILL; FLOW_MM3_S is a
// desktop printer's typical volumetric rate. Shared by the cost (BRI-144) and the build guide (printEstimate).
export const WALL_MM = 1.2
export const INFILL = 0.3
export const FLOW_MM3_S = 3
export const DENSITY: Record<string, number> = { PLA: 1.24, PETG: 1.27, ABS: 1.04, ASA: 1.07, TPU: 1.21 }

export function plasticMm3(volumeMm3: number, areaMm2: number): number {
	const walls = Math.min(volumeMm3, areaMm2 * WALL_MM)
	return walls + INFILL * (volumeMm3 - walls)
}
export const gramsOf = (plastic: number, material: string) => (plastic / 1000) * (DENSITY[material.toUpperCase()] ?? DENSITY.PLA)
export const hoursOf = (plastic: number) => plastic / FLOW_MM3_S / 3600
