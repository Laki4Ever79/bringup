// The firmware builds' path maps (audit P6): the home folder reads "~", PlatformIO's own folder "pio" (also a project's
// own, e.g. tools/pio-fluidnc), the project ".", most specific last; "debug" for a GCC older than -ffile-prefix-map.
import { test } from "node:test"
import assert from "node:assert/strict"
import { pioBuildEnv, prefixMapFlags } from "../src/tools/pio-env.ts"

test("home, PlatformIO's folder and the project are mapped, most specific last", () => {
	assert.equal(prefixMapFlags("/h/me/proj/fw", "/h/me"), "-ffile-prefix-map=/h/me=~ -ffile-prefix-map=/h/me/.platformio=pio -ffile-prefix-map=/h/me/proj/fw=.")
	assert.equal(prefixMapFlags("/h/me/proj/fw", "/h/me", "debug", "/h/me/proj/tools/pio-fluidnc"), "-fdebug-prefix-map=/h/me=~ -fdebug-prefix-map=/h/me/proj/tools/pio-fluidnc=pio -fdebug-prefix-map=/h/me/proj/fw=.")
	// A path with whitespace can't go in the flags variable unquoted: left out, the others stay.
	assert.equal(prefixMapFlags("/h/me/my proj", "/h/me"), "-ffile-prefix-map=/h/me=~ -ffile-prefix-map=/h/me/.platformio=pio")
})

test("pioBuildEnv takes PlatformIO's folder from PLATFORMIO_CORE_DIR, and keeps flags already set", () => {
	const env = pioBuildEnv("/h/me/fw", "-DX=1", { PLATFORMIO_CORE_DIR: "/h/me/tools/pio", PLATFORMIO_BUILD_FLAGS: "-DY=2" }, "/h/me")
	assert.equal(env.PLATFORMIO_BUILD_FLAGS, "-ffile-prefix-map=/h/me=~ -ffile-prefix-map=/h/me/tools/pio=pio -ffile-prefix-map=/h/me/fw=. -DY=2 -DX=1")
	assert.equal(env.PLATFORMIO_CORE_DIR, "/h/me/tools/pio")
})
