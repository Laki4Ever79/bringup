// The motor bench test (docs/bench-motor.md), env bench_motor: first both motors' directions (run_directions), then the
// left motor, wheel off the floor, steps its duty
// from 0.2 to 1.0 and back to 0, holding each for HOLD_MS. The board can't measure speed or current (no encoder; the
// DRV8833's sense pins go to ground), so it announces each step and you measure: "B <duty> <hold_ms>" when a step
// starts, "B end" when done. Send any character over USB to run it again.
#ifdef BENCH_MOTOR
#include <Arduino.h>
#include "hw.h"

static const uint32_t HOLD_MS = 10000;
static const uint32_t PAUSE_MS = 3000;

// The direction check first (BRI-173, lead-5, 8 Dec 2026: on the bench the motors' first turn was the first drive):
// each motor in turn, forward then back, half duty, DIR_MS each, both wheels off the floor. "D <side> fwd|rev" as each
// starts: you check that the left wheel turns when it says left, and that "fwd" turns each wheel the way that drives the
// rover forward. A wheel that turns backwards on "fwd" has its motor leads swapped.
static const uint32_t DIR_MS = 2000;
static void run_directions(void) {
	const char *names[2] = {"left", "right"};
	for (int side = 0; side < 2; side++) {
		for (int dir = 1; dir >= -1; dir -= 2) {
			Serial.printf("D %s %s\n", names[side], dir > 0 ? "fwd" : "rev");
			hw_motor(side, 0.5f * dir);
			delay(DIR_MS);
			hw_motor(side, 0);
			delay(1000);
		}
	}
	Serial.println("D end");
}

static void run_steps(void) {
	for (int i = 2; i <= 10; i++) {
		float duty = i / 10.0f;
		Serial.printf("B %.1f %lu\n", duty, (unsigned long)HOLD_MS);
		hw_motor(0, duty);
		delay(HOLD_MS);
		hw_motor(0, 0);
		delay(PAUSE_MS);
	}
	Serial.println("B end");
}

void setup() {
	Serial.begin(115200);
	hw_begin();
	hw_motor(0, 0);
	hw_motor(1, 0);
	delay(3000);  // time to open the serial monitor
	run_directions();
	run_steps();
}

void loop() {
	if (Serial.available()) {
		while (Serial.available()) Serial.read();
		run_directions();
		run_steps();
	}
	delay(50);
}
#endif
