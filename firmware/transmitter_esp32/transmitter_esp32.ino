/*
  ELEC 290 Team 1 - laser link TRANSMITTER (unit A, laptop A)

  Type a message in the Serial Monitor and it is sent out through the laser.
  Serial Monitor: 115200 baud, line ending "Newline".

  Wiring (your schematic):  GPIO17 -> R1 pin 1 (laser driver).  GPIO22 is unused.
  D4 (GPIO4) -> indicator LED through a series resistor (220-1k). It is lit
  whenever the beam is emitting, so you can see the laser state without
  watching the Serial Monitor, and it blinks three times at power-on so you can
  check the wiring before the laser is ever armed. No LED fitted? Nothing
  breaks, the pin idles low.
  Normal UART polarity: idle = HIGH = laser steadily ON, so the laser is ON
  whenever the link is armed. Calibrate to 0.6-0.7 mW in that state.

  Use the SAME LINK_HZ in the receiver sketch.
*/
#include <Arduino.h>

#define LINK_HZ   1000            // laser on/off cycles per second (also changeable with /hz N)
#define PIN_TX    17              // R1 pin 1
#define PIN_RX    22              // unused here, leave unconnected
#define PIN_LED   2               // onboard LED, blinks while sending (-1 = none)
#define PIN_BEAM_LED 4            // D4 indicator LED, lit while the beam is emitting (-1 = none)
#define USB_BAUD  115200
#define MAX_PAY   64              // payload bytes per frame
#define MAX_MSG   512             // bytes per message

// Frame: 55 55 55 | A5 5A | SEQ | FLAGS | LEN | payload | CRC_HI | CRC_LO
// FLAGS bit0 = last frame of the message. CRC-16/CCITT over SEQ, FLAGS, LEN, payload.
static const uint8_t SYNC1 = 0xA5, SYNC2 = 0x5A, F_LAST = 0x01;

bool armed = false, squareOn = false;
bool blinkOn = false, blinkState = false;   // slow blink for a camera test
uint32_t blinkT = 0;
uint32_t optBaud = LINK_HZ * 2;   // one on/off cycle = 2 bits
uint8_t txSeq = 0;
uint32_t framesSent = 0, msgsSent = 0;
uint8_t msg[MAX_MSG];
String line;

void beamLed(bool on) {                                       // D4, always in step with the beam
  if (PIN_BEAM_LED >= 0) digitalWrite(PIN_BEAM_LED, on ? HIGH : LOW);
}

uint16_t crc16(const uint8_t *d, size_t n, uint16_t c = 0xFFFF) {
  while (n--) {
    c ^= (uint16_t)(*d++) << 8;
    for (int i = 0; i < 8; i++) c = (c & 0x8000) ? (uint16_t)((c << 1) ^ 0x1021) : (uint16_t)(c << 1);
  }
  return c;
}

int hexv(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

int parseHex(String s, uint8_t *out, int maxn) {            // -1 bad, -2 too long
  s.replace("0x", ""); s.replace("0X", ""); s.replace(" ", ""); s.replace(",", "");
  if (s.length() == 0 || (s.length() % 2)) return -1;
  int n = s.length() / 2;
  if (n > maxn) return -2;
  for (int i = 0; i < n; i++) {
    int a = hexv(s[2 * i]), b = hexv(s[2 * i + 1]);
    if (a < 0 || b < 0) return -1;
    out[i] = (uint8_t)((a << 4) | b);
  }
  return n;
}

int parseBin(const String &s, uint8_t *out, int maxn, int &bits) {   // 8 bits per byte, zero-padded
  bits = 0;
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == ' ' || c == '_') continue;
    if (c != '0' && c != '1') return -1;
    if (bits / 8 >= maxn) return -2;
    if (bits % 8 == 0) out[bits / 8] = 0;
    if (c == '1') out[bits / 8] |= (uint8_t)(1 << (7 - (bits % 8)));
    bits++;
  }
  return bits ? (bits + 7) / 8 : -1;
}

void laserOff() {
  if (armed) Serial2.end();
  pinMode(PIN_TX, OUTPUT);
  digitalWrite(PIN_TX, LOW);                                   // laser OFF
  beamLed(false);
  armed = false; squareOn = false; blinkOn = false;
}

void laserOn() {
  blinkOn = false; blinkState = false;                         // steady beam, not the 2 Hz test
  Serial2.begin(optBaud, SERIAL_8N1, PIN_RX, PIN_TX);          // TX idles HIGH = laser steady ON
  armed = true;
  beamLed(true);
}

void sendFrame(const uint8_t *p, uint8_t n, uint8_t flags) {
  uint8_t h[3] = { txSeq++, flags, n };
  uint16_t crc = crc16(h, 3);
  crc = crc16(p, n, crc);
  const uint8_t pre[5] = { 0x55, 0x55, 0x55, SYNC1, SYNC2 };
  const uint8_t tail[2] = { (uint8_t)(crc >> 8), (uint8_t)(crc & 0xFF) };
  Serial2.write(pre, 5);
  Serial2.write(h, 3);
  if (n) Serial2.write(p, n);
  Serial2.write(tail, 2);
  Serial2.flush();
  framesSent++;
}

void sendMessage(const uint8_t *d, size_t n) {
  if (!armed) { Serial.println("Laser is off. Type: /laser on"); return; }
  squareOn = false;
  size_t frames = (n + MAX_PAY - 1) / MAX_PAY;
  float secs = (frames * 13.0f + n) * 10.0f / optBaud;
  Serial.printf("Sending %u byte(s) in %u frame(s), about %.1f s at %lu Hz...\n",
                (unsigned)n, (unsigned)frames, secs, (unsigned long)(optBaud / 2));
  if (PIN_LED >= 0) digitalWrite(PIN_LED, HIGH);
  for (size_t off = 0; off < n; off += MAX_PAY) {
    size_t k = n - off; if (k > MAX_PAY) k = MAX_PAY;
    sendFrame(d + off, (uint8_t)k, (off + k >= n) ? F_LAST : 0);
    delay(3);
  }
  if (PIN_LED >= 0) digitalWrite(PIN_LED, LOW);
  msgsSent++;
  Serial.println("Sent.");
}

void setHz(long hz) {
  optBaud = (uint32_t)hz * 2;
  if (armed) { Serial2.end(); armed = false; laserOn(); }
  Serial.printf("Rate = %ld Hz (%lu baud, bit time %.0f us). Set the same Hz on the receiver.\n",
                hz, (unsigned long)optBaud, 1e6 / optBaud);
}

void help() {
  Serial.println(F(
    "Type text and press Enter to send it as a message.\n"
    "Commands start with a slash:\n"
    "  /laser on | off      laser on = steady ON when idle (calibrate power now). off = safe\n"
    "  /hz N                rate, laser on/off cycles per second, 150..115200 (same on receiver)\n"
    "  /bin 10110010 0101   send bits (8 per byte, last byte padded with zeros)\n"
    "  /hex DE AD BE EF     send bytes given in hex\n"
    "  /square on | off     blink the laser continuously at the current Hz (scope test)\n"
    "  /blink on | off      slow 2 Hz on/off blink you can see on a phone camera\n"
    "  (D4 LED is lit whenever the beam is on; it blinks 3x at power-on)\n"
    "  /dark N              laser held OFF for N seconds (1..60), then back on\n"
    "  /stat   /help"));
}

void handle(String l) {
  l.trim();
  if (!l.length()) return;
  if (l[0] != '/') {                                           // plain text = the message
    size_t n = l.length(); if (n > MAX_MSG) n = MAX_MSG;
    sendMessage((const uint8_t *)l.c_str(), n);
    return;
  }
  int sp = l.indexOf(' ');
  String cmd = (sp < 0) ? l : l.substring(0, sp);
  String arg = (sp < 0) ? "" : l.substring(sp + 1);
  cmd.toLowerCase(); arg.trim();
  if (cmd == "/help") help();
  else if (cmd == "/stat")
    Serial.printf("TRANSMITTER  laser %s  rate %lu Hz (%lu baud)  messages=%lu frames=%lu\n", armed ? "ON" : "OFF",
                  (unsigned long)(optBaud / 2), (unsigned long)optBaud, (unsigned long)msgsSent, (unsigned long)framesSent);
  else if (cmd == "/laser") {
    arg.toLowerCase();
    if (arg == "on") { if (!armed) laserOn(); Serial.println("Laser ON (steady when idle). Never look into the collimator. Aim for 0.6-0.7 mW at the aperture."); }
    else if (arg == "off") { laserOff(); Serial.println("Laser OFF"); }
    else Serial.println("usage: /laser on|off");
  }
  else if (cmd == "/hz") {
    long v = arg.toInt();
    if (v < 150 || v > 115200) Serial.println("usage: /hz 150..115200   (example: /hz 1000)");
    else setHz(v);
  }
  else if (cmd == "/square") {
    arg.toLowerCase();
    if (arg == "on") {
      if (!armed) Serial.println("Laser is off. Type: /laser on");
      else { squareOn = true; Serial.printf("Laser blinking at %lu Hz. Type: /square off\n", (unsigned long)(optBaud / 2)); }
    } else { squareOn = false; Serial.println("square off"); }
  }
  else if (cmd == "/blink") {
    arg.toLowerCase();
    if (arg == "on") {
      if (armed) { Serial2.end(); armed = false; }
      squareOn = false; pinMode(PIN_TX, OUTPUT); blinkOn = true;
      Serial.println("Blinking at 2 Hz for a camera test. Type /blink off to stop.");
    } else {
      blinkOn = false; pinMode(PIN_TX, OUTPUT); digitalWrite(PIN_TX, LOW);
      Serial.println("Blink off, laser OFF. Type /laser on to send messages.");
    }
  }
  else if (cmd == "/dark") {
    long v = arg.toInt();
    if (v < 1 || v > 60) Serial.println("usage: /dark 1..60   (seconds of laser OFF)");
    else if (!armed) Serial.println("Laser is off. Type: /laser on");
    else {
      Serial.printf("Laser OFF for %ld s...\n", v);
      squareOn = false; Serial2.end(); armed = false;
      pinMode(PIN_TX, OUTPUT); digitalWrite(PIN_TX, LOW);
      beamLed(false);                                          // D4 goes dark with the beam, not after
      delay((uint32_t)v * 1000UL);
      laserOn();
      Serial.println("Laser back ON (idle).");
    }
  }
  else if (cmd == "/hex") {
    int n = parseHex(arg, msg, MAX_MSG);
    if (n == -1) Serial.println("bad hex (pairs of digits, e.g. /hex DE AD BE EF)");
    else if (n == -2) Serial.printf("too long (max %d bytes)\n", MAX_MSG);
    else sendMessage(msg, n);
  }
  else if (cmd == "/bin") {
    int bits; int n = parseBin(arg, msg, MAX_MSG, bits);
    if (n == -1) Serial.println("bad bits (only 0 and 1, e.g. /bin 10110010)");
    else if (n == -2) Serial.printf("too long (max %d bytes)\n", MAX_MSG);
    else {
      if (bits % 8) Serial.printf("note: %d bits, padded with %d zero bit(s)\n", bits, 8 - bits % 8);
      sendMessage(msg, n);
    }
  }
  else Serial.println("unknown command, type /help");
}

void setup() {
  if (PIN_LED >= 0) { pinMode(PIN_LED, OUTPUT); digitalWrite(PIN_LED, LOW); }
  if (PIN_BEAM_LED >= 0) { pinMode(PIN_BEAM_LED, OUTPUT); digitalWrite(PIN_BEAM_LED, LOW); }
  pinMode(PIN_TX, OUTPUT); digitalWrite(PIN_TX, LOW);           // laser OFF until /laser on
  Serial.begin(USB_BAUD);
  delay(300);
  Serial.println("\nELEC 290 laser link TRANSMITTER. Laser is OFF.");
  help();
  if (PIN_BEAM_LED >= 0) {                                      // wiring check, laser stays OFF
    Serial.println("D4 self-test: 3 blinks. Nothing? Check the LED and its resistor.");
    for (int i = 0; i < 3; i++) {
      digitalWrite(PIN_BEAM_LED, HIGH); delay(120);
      digitalWrite(PIN_BEAM_LED, LOW);  delay(120);
    }
  }
}

void loop() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch == '\n') { handle(line); line = ""; }
    else if (line.length() < 1200) line += ch;
  }
  if (blinkOn && millis() - blinkT >= 250) { blinkT = millis(); blinkState = !blinkState; digitalWrite(PIN_TX, blinkState); }
  if (squareOn && armed) {                                      // 0x55 repeated = alternating bits = square wave
    int n = Serial2.availableForWrite();
    if (n > 0) { uint8_t b[64]; memset(b, 0x55, sizeof b); Serial2.write(b, n > 64 ? 64 : n); }
  }
  beamLed(armed || (blinkOn && blinkState));                    // D4 LED mirrors the beam
}