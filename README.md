# Laser Link Console

A GUI for the ELEC 290 laser link: type a message on one side, watch it arrive on the other. It is a
port of the two Serial Monitors into one window, nothing more — **the app never edits a sketch, and
nothing needs reflashing to use it**. (The one exception is the optional LED on D4: the transmitter
sketch drives it, so a board carrying that LED is flashed once.)

```
[ message box ] --115200--> TX board --light--> RX board --115200--> [ message feed ]
```

## Run it

1. Plug in both boards. Close the Arduino IDE Serial Monitor (a port has one owner).
2. Double-click **start-app.bat** — or run `node serve.js` and open <http://localhost:8765/>.
3. Pick the **Transmission Module** or **Receiver Module** tab in the header — that is the end this window is working on.
4. **Connect** on the Transmitter card, pick the transmitter's port.
5. **Connect** on the Receiver card, pick the receiver's port.
6. Press **Laser: unknown** once to arm (`/laser on`). It turns green.
7. Type, press **Send** (or Ctrl/⌘+Enter).

The **Link rate** field is a request: press **Apply** (or Enter) to write `/hz N` to the ports connected on that end. Each end remembers the value and re-applies it: automatically when a port connects, and again before the first chunk of an image send. That way the boards can never sit silently on a rate other than the one on screen — which is exactly what a page reload used to cause, because a board always boots at its own `LINK_HZ`. Both boards must use the same value; the working pair defaults to 1000 Hz.

Both boards can be on one laptop, which is the nicest way to demo: type on the left, watch the
message appear on the right a second later.

## What it shows

| Area | Meaning |
|---|---|
| Feed | Each decoded message: time, byte count, CRC verdict, text, and the hex the sketch printed |
| `link up` | A frame decoded in the last 8 seconds |
| `no light on GPIO16` | The receiver is alive but no bytes reach the detector |
| `bytes but no frames` | Light arrives but nothing frames up — check `/hz` on both ends |
| `polarity inv …` | Which RX polarity the receiver locked onto |
| `msgs · crc · lost` | The receiver's own counters, refreshed with `/stat` every 3 s |

## Aiming the real link

Aiming uses the separate aim sketches, so the working pair is untouched. Flash `aim_tx_esp32.ino` to the transmitter board and `aim_rx_esp32.ino` to the receiver board, then:

1. **Transmission Module** tab: connect the aim transmitter board on the **Transmitter** card.
2. **Receiver Module** tab: connect the aim receiver board on the **Receiver** card.
3. Press **Aim mode** in the header.
4. On End A choose **Steady beam**, **Beacon 5 Hz** or **Beacon 10 Hz**. On End B watch the percentage: `LASER ON 100%` is a solid beam. The aim receiver now reports ten times a second and on every beam edge, so the bar follows your hand instead of a one-second average.
5. If End B reads 0% with the beam on the detector, use **Flip**, **Probe** or **Scan**; the serial log shows the pin table.
6. No reflash is needed for the beam controls. The console adapts to whichever sketch is on the transmitter: with `transmitter_esp32.ino` it sends `/laser on` plus `/square on` for **Steady beam** (a 1 kHz carrier the receiver can count), its 2 Hz `/blink on` for the beacon buttons, and **Beam off** stops both.
7. With the working receiver the aim screen shows **light activity**: the console asks `/stat` three times a second and reports the share of the last two seconds in which bytes were arriving (0% dark, 100% on the detector). It is a light/no-light meter, not optical power, and it needs the carrier from **Steady beam**. For a true percentage and the 5/10 Hz beacons, flash `aim_rx_esp32.ino`; the console detects it and switches to the real reading automatically. A receiver left in `/quiet` is woken with `/loud` on connect.
The transmitter sketch also lights an optional LED on **D4** whenever the beam is emitting — solid while armed or sending the `/square` carrier, blinking with the 2 Hz `/blink`, dark otherwise. That is the firmware that has to be flashed once; the app's **Laser: ON/OFF** button follows the same flag and now also picks the state up from `/stat`, so it agrees with the LED after a reconnect. The LED blinks three times at power-on with the laser still OFF, which is the wiring check, and it goes dark at the same instant as the beam during `/dark N` rather than when the countdown ends.

7. Press **Aim mode** again, reflash the working pair, and carry on.

In aim mode each tab shows only its half of the job: End A the beam controls, End B the live reading and aim commands. If no reading arrives for 2.5 s the percentage dims and the hint names the likely cause rather than freezing on an old number.

## Sending an image

Copy an image or a screenshot, open the **Image** panel from the Transmitter card, and paste it with Ctrl+V (or drop a file on the box). Pick a quality and a size, press **Send image**, and the receiver builds the picture as the chunks arrive.

- **Black & white** is a 1-bit dithered thumbnail: 64×60 (one message, about 3 s), 96×72 (two messages, about 6 s) or 128×96 (four messages, about 10 s) at 1000 Hz.
- **Colour** is 8-bit RGB332, 256 colours: the same sizes cost eight times the bytes — 64×60 (8 chunks, about 25 s), 96×72 (14 chunks, about 44 s) or 128×96 (25 chunks, about 79 s) at 1000 Hz. At 115200 Hz the optical airtime drops below a second; with the serial upload and the receiver's hex print of each chunk, expect about eight seconds for 128×96 rather than one. The two larger sizes exist mainly for Photo: in colour, 192×144 is 56 chunks (about 3 minutes at 1000 Hz) and 256×192 is 100 chunks (about 5 minutes), so use Photo for those.
- **Photo** is JPEG. The browser encodes the picture at the chosen quality (30–95, default 70) and sends those bytes unchanged — the firmware never looks inside an image. A typical 128×96 photo is 2–4 kB, so five to eight messages instead of twenty-five: about 2 s at 110 kHz and about 20 s at 1000 Hz. The larger sizes are the point of this mode: 192×144 is typically 5–8 kB (about 4–6 s at 110 kHz) and 256×192 is 9–14 kB (about 6–9 s), still far cheaper than colour at the same resolution. Busy pictures make bigger files, and the dialog shows the exact byte count before you send. Use **Colour** when you need the palette values themselves, and **Black & white** for text.
- It travels through the normal message path as `/hex` chunks, so neither sketch is changed or reflashed.
- Above about 12 kHz a chunk costs more time on the wires than in the air: the thousand-character `/hex` line uploads at 115200 baud (about 90 ms) and the receiver prints that message's text and hex (about 2 kB, about 180 ms). The sender therefore waits between chunks for as long as that print takes, scaled to the chunk's size — there is no gain in sending faster, because the receiver's 256-byte UART ring cannot hold a whole chunk. That is why 12 kHz, 20 kHz and 110 kHz all land near 8 s for a 500-byte-chunk colour image, while a 2 kB JPEG takes about 2 s at any of them. Text messages skip all of that and follow the rate the whole way.
- One lost frame damages that chunk. The receiver marks the image incomplete and names the missing chunks; press **Send again** on the sender.
- The receiver shows the finished picture in the message feed, not as hex.

## Two laptops, one URL

The page is static and nothing passes over the network: each laptop opens the deployment and talks to
**its own** USB ports through Web Serial.

| Laptop | Transmitter card | Receiver card |
|---|---|---|
| Transmission Module | the big transmitter board | the small receiver module at that end |
| Receiver Module | the small transmitter module at that end | the big receiver board |

Each laptop picks its own tab — **Transmission Module** on one, **Receiver Module** on the other — and the page remembers the
last one used in that browser. The tab shows a dot when its ports are live and the label underneath
says `tx + rx live`, so you can see at a glance which end is connected.

The two tabs are fully independent: separate ports, state, counters and message feed. Both can be
connected at the same time in one window, which is useful on the bench when a single laptop drives
both ends. `Export log` downloads the messages of whichever tab is in front, stamped with its end.

### Deploy to Vercel

```bash
cd laser_link_app
npx vercel --prod
```

No build step and no server code: Vercel serves the files, and `vercel.json` only adds the
`Permissions-Policy: serial=(self)` header. Web Serial needs a secure context, and `https://` is one,
so the deployed page behaves exactly like `http://localhost:8765/`. Chrome still asks which port to use
on the first **Connect** for each origin, then remembers it.

`serve.js` is for local use only and is never needed on Vercel.

## The fine print

- **Chrome or Edge only** — the app talks to the serial ports with the Web Serial API. It is served
  from `localhost` because that counts as a secure context; opening `index.html` directly will not work.
- **Leave `/plain` off.** In plain mode the receiver prints only the text and the console loses the
  byte count, hex and damage flag. The toggle is there if you want the raw behaviour.
- **No delivery guarantee.** The optical link is one-way, so the transmitter's "Sent." means it left
  the pin, not that the receiver heard it. The feed on the right is the proof.
- Messages over 512 bytes are refused; newlines in the box become spaces.
- A message starting with `/` is sent as `/hex …` so the sketch does not read it as a command.
- `Export log` downloads everything received as JSON.

## Firmware

The two ESP32 sketches this console talks to:

| Sketch | End |
|---|---|
| `firmware/transmitter_esp32/transmitter_esp32.ino` | A — GPIO17 keys the laser driver, D4 mirrors the beam |
| `firmware/receiver_esp32/receiver_esp32.ino` | B — LM311 output on GPIO16, decodes and prints |

Open either in the Arduino IDE (board **ESP32 Dev Module**, Serial Monitor 115200 baud, line ending
"Newline"). The IDE needs each sketch in a folder of the same name, so leave them where they are, and
give both boards the same `LINK_HZ`. The aim sketches the console also drives are
`aim_tx_esp32.ino` and `aim_rx_esp32.ino`; the working pair above is not modified by them.

## Files

| File | Job |
|---|---|
| `index.html` | Layout |
| `style.css` | Styling |
| `app.js` | Serial links, UI, state |
| `parser.js` | Turns the sketches' printed text into events (also runs under node) |
| `image.js` | Packs a pasted picture into 1-bit, 8-bit colour or JPEG chunks and rebuilds it (also runs under node) |
| `serve.js` | Loopback static server, opens Chrome |
| `start-app.bat` | Double-click launcher |
