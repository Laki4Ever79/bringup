// Aosong AHT20 temperature/humidity sensor, one driver for every firmware that reads one (the product firmware and the
// rover's payload). Plain Arduino Wire; the host tests (host/drivertest.cpp) run this same file against a simulated chip.
//
//   AHT20 datasheet (Aosong, Jul 2024): I2C 0x38 (write byte 0x70, §5.1). At least 5 ms after power-up, write 0xAC 0x33
//   0x00 to measure, wait 80 ms, read 7 bytes (§5.2, Figure 18): status, SRH[19:0], ST[19:0], CRC. Status (Table 9):
//   bit 7 busy, bit 3 calibration enabled (0: the data are raw ADC counts). CRC-8 over the first 6 bytes, polynomial
//   0x31 (x^8+x^5+x^4+1), init 0xFF (§5.2 step 3). RH = SRH / 2^20 · 100 %, T = ST / 2^20 · 200 − 50 °C (§5.2 step 4;
//   its example: ST 0x2FFAB → −12.5 °C). After a measurement the sensor sleeps until the next command.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <stdint.h>

static const uint8_t AHT20_ADDR = 0x38;
static const uint8_t AHT20_MEASURE[3] = {0xAC, 0x33, 0x00};
static const uint32_t AHT20_POWERUP_MS = 5;
static const uint32_t AHT20_MEASURE_MS = 80;
static const uint8_t AHT20_BUSY = 0x80, AHT20_CALIBRATED = 0x08;

static inline uint8_t aht20Crc8(const uint8_t *data, int len) {
	uint8_t crc = 0xFF;
	for (int i = 0; i < len; i++) {
		crc ^= data[i];
		for (int b = 0; b < 8; b++) crc = (crc & 0x80) ? (crc << 1) ^ 0x31 : crc << 1;
	}
	return crc;
}

// Raw 20-bit humidity and temperature from the 7 bytes, or false when busy, uncalibrated or the CRC is wrong.
static inline bool aht20Decode(const uint8_t *buf, uint32_t *srh, uint32_t *st) {
	if (buf[0] & AHT20_BUSY) return false;
	if (!(buf[0] & AHT20_CALIBRATED)) return false;
	if (aht20Crc8(buf, 6) != buf[6]) return false;
	*srh = ((uint32_t)buf[1] << 12) | ((uint32_t)buf[2] << 4) | (buf[3] >> 4);
	*st = ((uint32_t)(buf[3] & 0x0F) << 16) | ((uint32_t)buf[4] << 8) | buf[5];
	return true;
}

static inline bool aht20Read(float *tempC, float *rh) {
	static bool powered = false;
	if (!powered) {
		delay(AHT20_POWERUP_MS);
		powered = true;
	}
	Wire.beginTransmission(AHT20_ADDR);
	for (int i = 0; i < 3; i++) Wire.write(AHT20_MEASURE[i]);
	if (Wire.endTransmission() != 0) return false;
	delay(AHT20_MEASURE_MS);
	uint8_t buf[7];
	if (Wire.requestFrom(AHT20_ADDR, (uint8_t)7) != 7) return false;
	for (int i = 0; i < 7; i++) buf[i] = Wire.read();
	uint32_t srh, st;
	if (!aht20Decode(buf, &srh, &st)) return false;
	*rh = srh * 100.0f / 1048576.0f;
	*tempC = st * 200.0f / 1048576.0f - 50;
	return true;
}
