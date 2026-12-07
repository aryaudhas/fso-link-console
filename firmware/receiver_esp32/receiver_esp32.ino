/*
  ELEC 290 Team 1 - laser link RECEIVER (unit B, laptop B)

  Listens to the LM311 output and prints each message on the Serial Monitor
  (text, hex and binary). Serial Monitor: 115200 baud, line ending "Newline".

  Wiring (your schematic):  LM311 pin 7 (with R9 pull-up to 3.3 V) -> GPIO16.
  GPIO23 is given to the UART as its unused TX pin: leave it unconnected, so this
  unit never drives its own laser driver.

  Use the SAME LINK_HZ as the transmitter sketch.

  A silent receiver can no longer be mistaken for a working one:
    - the banner waits for the USB port, so a USB-CDC board cannot swallow it,
    - a status line prints every 5 s until the first good frame arrives,
    - until it has locked onto a frame it tries both RX polarities every 2 s,
      so a comparator that idles the other way round still decodes.
*/
#include <Arduino.h>
#include "driver/uart.h"       // for uart_set_line_inverse()

#define LINK_HZ     1000          // laser on/off cycles per second (also changeable with /hz N)
#define PIN_RX      16            // LM311 output
#define PIN_TXU     23            // unused TX pin, leave unconnected
#define RX_INVERT   1             // 1 = the LM311 output is LOW while the laser is ON (your circuit)
#define AUTO_INVERT 1             // 1 = sweep both polarities until the first good frame
#define FLIP_MS     2000          // time each polarity gets while sweeping
#define STATUS_MS   5000          // status line period until the first good frame
#define PIN_LED     2             // onboard LED: on for 3 s after each good frame (-1 = none)
#define USB_BAUD    115200
#define MAX_PAY     64
#define MAX_MSG     512

static const uint8_t SYNC1 = 0xA5, SYNC2 = 0x5A, F_LAST = 0x01;

enum RxState { S_HUNT, S_SYNC2, S_SEQ, S_FLAGS, S_LEN, S_PAY, S_CH, S_CL };
RxState st = S_HUNT;
uint8_t rSeq, rFlags, rLen, rIdx, rCH, lastSeq = 0;
uint8_t rBuf[MAX_PAY];
uint8_t asmBuf[MAX_MSG];
size_t asmLen = 0;
bool haveSeq = false, damaged = false;
uint32_t optBaud = LINK_HZ * 2;
uint32_t lastByteMs = 0, lastGoodMs = 0;
uint32_t cMsgs = 0, cFrames = 0, cCrc = 0, cLost = 0, cTimeout = 0, cBytes = 0;
bool haveGood = false;
bool rxInv = RX_INVERT;
bool autoInv = AUTO_INVERT;
uint32_t lastFlipMs = 0, lastStatusMs = 0;
bool plainOn = false;          // /plain on: print only the received text, nothing else
bool rawOn = false;            // /raw on: print every received byte in hex (debugging)
uint8_t rawCol = 0;
String line;

uint16_t crc16(const uint8_t *d, size_t n, uint16_t c = 0xFFFF) {
  while (n--) {
    c ^= (uint16_t)(*d++) << 8;
    for (int i = 0; i < 8; i++) c = (c & 0x8000) ? (uint16_t)((c << 1) ^ 0x1021) : (uint16_t)(c << 1);
  }
  return c;
}

void printMessage() {
  cMsgs++;
  if (plainOn && !damaged) {                       // only the exact message text, on its own line
    for (size_t i = 0; i < asmLen; i++) Serial.print((char)asmBuf[i]);
    Serial.println();
    asmLen = 0; return;
  }
  Serial.printf("\n=== message received: %u byte(s)%s ===\n", (unsigned)asmLen, damaged ? "  (DAMAGED: frames were lost)" : "");
  Serial.print("text: ");
  for (size_t i = 0; i < asmLen; i++) Serial.print((asmBuf[i] >= 32 && asmBuf[i] < 127) ? (char)asmBuf[i] : '.');
  Serial.print("\nhex:  ");
  for (size_t i = 0; i < asmLen; i++) Serial.printf("%02X ", asmBuf[i]);
  if (asmLen <= 32) {
    Serial.print("\nbin:  ");
    for (size_t i = 0; i < asmLen; i++) { for (int b = 7; b >= 0; b--) Serial.print((asmBuf[i] >> b) & 1); Serial.print(' '); }
  } else Serial.print("\n(binary not shown for messages over 32 bytes)");
  Serial.println("\n==============================");
  asmLen = 0; damaged = false;
}

void applyInvert() {                              // flip RX polarity inside the ESP32, live
  uart_set_line_inverse(UART_NUM_2, rxInv ? UART_SIGNAL_RXD_INV : UART_SIGNAL_INV_DISABLE);
  st = S_HUNT;
  haveSeq = false;                                // a polarity change loses whatever was in flight
}

// Start listening: baud rate comes from optBaud, polarity from rxInv.
void startUart() {
  Serial2.begin(optBaud, SERIAL_8N1, PIN_RX, PIN_TXU);
  applyInvert();
}

void frameOk() {
  if (autoInv) {                                  // first good frame tells us the comparator's polarity
    autoInv = false;
    Serial.printf("\n[polarity locked: RX invert %s]\n", rxInv ? "ON" : "OFF");
  }
  cFrames++;
  haveGood = true; lastGoodMs = millis();
  if (haveSeq && rSeq != (uint8_t)(lastSeq + 1)) {
    uint8_t lost = (uint8_t)(rSeq - lastSeq - 1);
    cLost += lost; damaged = true;
    Serial.printf("[warning: %u frame(s) lost before seq %u]\n", lost, rSeq);
  }
  lastSeq = rSeq; haveSeq = true;
  if (asmLen + rLen > MAX_MSG) { Serial.println("[message too long, dropped]"); asmLen = 0; damaged = false; return; }
  memcpy(asmBuf + asmLen, rBuf, rLen); asmLen += rLen;
  if (rFlags & F_LAST) printMessage();
}

void rxByte(uint8_t b) {
  cBytes++;
  switch (st) {
    case S_HUNT:  if (b == SYNC1) st = S_SYNC2; break;
    case S_SYNC2: st = (b == SYNC2) ? S_SEQ : (b == SYNC1 ? S_SYNC2 : S_HUNT); break;
    case S_SEQ:   rSeq = b; st = S_FLAGS; break;
    case S_FLAGS: rFlags = b; st = S_LEN; break;
    case S_LEN:
      if (b > MAX_PAY) st = S_HUNT;
      else { rLen = b; rIdx = 0; st = b ? S_PAY : S_CH; }
      break;
    case S_PAY:   rBuf[rIdx++] = b; if (rIdx == rLen) st = S_CH; break;
    case S_CH:    rCH = b; st = S_CL; break;
    case S_CL: {
      uint16_t got = ((uint16_t)rCH << 8) | b;
      uint8_t h[3] = { rSeq, rFlags, rLen };
      uint16_t c = crc16(h, 3);
      c = crc16(rBuf, rLen, c);
      st = S_HUNT;
      if (c == got) frameOk(); else { cCrc++; }
      break;
    }
  }
}

void setHz(long hz) {
  optBaud = (uint32_t)hz * 2;
  Serial2.end(); startUart();
  Serial.printf("Rate = %ld Hz (%lu baud, bit time %.0f us). Must equal the transmitter.\n", hz, (unsigned long)optBaud, 1e6 / optBaud);
}

void handle(String l) {
  l.trim();
  if (!l.length()) return;
  int sp = l.indexOf(' ');
  String cmd = (sp < 0) ? l : l.substring(0, sp);
  String arg = (sp < 0) ? "" : l.substring(sp + 1);
  cmd.toLowerCase(); arg.trim();
  if (cmd == "/hz") {
    long v = arg.toInt();
    if (v < 150 || v > 115200) Serial.println("usage: /hz 150..115200   (example: /hz 1000)");
    else setHz(v);
  } else if (cmd == "/plain") {
    arg.toLowerCase();
    plainOn = (arg == "on");
    Serial.println(plainOn ? "Plain mode ON: only the message text prints (damaged messages still show details)." : "Plain mode OFF");
  } else if (cmd == "/raw") {
    arg.toLowerCase();
    rawOn = (arg == "on"); rawCol = 0;
    Serial.println(rawOn ? "Raw bytes ON: every received byte prints in hex. A good frame starts 55 55 55 A5 5A." : "Raw bytes OFF");
  } else if (cmd == "/invert") {
    arg.toLowerCase();
    autoInv = false;                              // an explicit choice overrides the sweep
    rxInv = (arg == "on");
    applyInvert();
    Serial.printf("RX inversion %s (auto-detect off)\n", rxInv ? "ON (comparator low = laser on)" : "OFF (comparator high = laser on)");
  } else if (cmd == "/stat") {
    Serial.printf("RECEIVER  rate %lu Hz (%lu baud)  RX invert %s%s\n", (unsigned long)(optBaud / 2), (unsigned long)optBaud,
                  rxInv ? "ON" : "OFF", autoInv ? " (auto)" : "");
    Serial.printf("messages=%lu frames_ok=%lu crc_err=%lu lost=%lu timeout=%lu bytes_in=%lu\n",
                  (unsigned long)cMsgs, (unsigned long)cFrames, (unsigned long)cCrc, (unsigned long)cLost,
                  (unsigned long)cTimeout, (unsigned long)cBytes);
  } else Serial.println("commands: /hz N   /invert on|off   /plain on|off   /raw on|off   /stat");
}

void setup() {
  if (PIN_LED >= 0) { pinMode(PIN_LED, OUTPUT); digitalWrite(PIN_LED, LOW); }
  Serial.begin(USB_BAUD);
  uint32_t t0 = millis();
  while (!Serial && millis() - t0 < 2000) delay(10);   // USB-CDC boards: give the monitor time to attach
  delay(200);
  startUart();
  Serial.printf("\nELEC 290 laser link RECEIVER, listening at %lu Hz (%lu baud).\n", (unsigned long)(optBaud / 2), (unsigned long)optBaud);
  Serial.println("Commands: /hz N   /invert on|off   /plain on|off   /raw on|off   /stat");
  if (autoInv) Serial.println("RX polarity: auto (both tried every 2 s until the first good frame).");
  Serial.println("Waiting for the first frame; a status line prints every 5 s until then.");
}

void loop() {
  while (Serial2.available()) {
    uint8_t b = (uint8_t)Serial2.read();
    if (rawOn) { Serial.printf("%02X ", b); if (++rawCol >= 16) { Serial.println(); rawCol = 0; } }
    rxByte(b); lastByteMs = millis();
  }
  uint32_t tmo = 200000UL / optBaud; if (tmo < 100) tmo = 100;      // 20 byte-times, at least 100 ms
  if (st != S_HUNT && millis() - lastByteMs > tmo) { st = S_HUNT; cTimeout++; }

  if (autoInv && !haveGood && millis() - lastFlipMs >= FLIP_MS) {   // sweep the polarity until it decodes
    lastFlipMs = millis();
    rxInv = !rxInv;
    applyInvert();
  }

  if (!haveGood && millis() - lastStatusMs >= STATUS_MS) {           // never leave us guessing
    lastStatusMs = millis();
    Serial.printf("[waiting] %lu Hz  inv=%s  bytes=%lu  frames=%lu  crc_err=%lu  lost=%lu  timeouts=%lu\n",
                  (unsigned long)(optBaud / 2), rxInv ? "ON" : "OFF", (unsigned long)cBytes, (unsigned long)cFrames,
                  (unsigned long)cCrc, (unsigned long)cLost, (unsigned long)cTimeout);
    if (cBytes == 0)
      Serial.println("          no bytes on GPIO16 at all: laser armed and aimed? LM311 powered, R9 pull-up fitted?");
    else
      Serial.println("          bytes arrive but none frame up: same /hz on both ends? /raw on to watch the bits.");
  }

  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch == '\n') { handle(line); line = ""; }
    else if (line.length() < 200) line += ch;
  }
  if (PIN_LED >= 0) digitalWrite(PIN_LED, (haveGood && millis() - lastGoodMs < 3000) ? HIGH : LOW);
}
