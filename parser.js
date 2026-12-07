/*
  Parsers for the two sketches' serial output. Pure functions, no DOM, so the
  same file runs in the browser and under node for checking.

  The sketches are not modified by this app: everything here reads the exact
  text they already print.
*/
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LaserParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Splits a serial byte stream into lines on \n, tolerating \r\n and chunk boundaries.
  function splitter(onLine) {
    var buf = '';
    return {
      push: function (chunk) {
        buf += chunk;
        var i;
        while ((i = buf.indexOf('\n')) >= 0) {
          var line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line.charAt(line.length - 1) === '\r') line = line.slice(0, -1);
          onLine(line);
        }
        if (buf.length > 8192) buf = buf.slice(-512);   // runaway line: do not grow forever
      },
      flush: function () {
        if (buf) { var l = buf; buf = ''; onLine(l); }
      }
    };
  }

  // Receiver sketch output -> events.
  function rx(onEvent) {
    var block = null;

    function closeBlock() {
      if (!block) return;
      var b = block;
      block = null;
      onEvent({ type: 'message', text: b.text, hex: b.hex, bin: b.bin, bytes: b.bytes, damaged: b.damaged });
    }

    return function (line) {
      var t = line.trim();

      // === message received: 5 byte(s) ===   ...   text: / hex: / bin: / ====
      var head = /^=+\s*message received:\s*(\d+)\s*byte\(s\)(.*)$/.exec(t);
      if (head) {
        closeBlock();
        block = { text: '', hex: '', bin: '', bytes: parseInt(head[1], 10), damaged: /DAMAGED/.test(head[2]) };
        return;
      }
      if (block) {
        if (t === '') return;
        if (/^text:/.test(t)) { block.text = t.slice(5).replace(/^\s/, ''); return; }
        if (/^hex:/.test(t)) { block.hex = t.slice(4).trim(); return; }
        if (/^bin:/.test(t)) { block.bin = t.slice(4).trim(); return; }
        if (/^\(binary not shown/.test(t)) return;
        if (/^=+$/.test(t)) { closeBlock(); return; }
        closeBlock();                       // unexpected line: end the block, then classify it
      }

      // [waiting] 1000 Hz  inv=ON  bytes=0  frames=0  crc_err=0  lost=0  timeouts=0
      var w = /^\[waiting\]\s*(\d+)\s*Hz\s*inv=(\w+)\s*bytes=(\d+)\s*frames=(\d+)\s*crc_err=(\d+)\s*lost=(\d+)\s*timeouts=(\d+)/.exec(t);
      if (w) {
        onEvent({
          type: 'stats', source: 'waiting', hz: +w[1], invert: w[2], bytes: +w[3],
          frames: +w[4], crc: +w[5], lost: +w[6], timeouts: +w[7], messages: undefined
        });
        return;
      }
      if (/^no bytes on GPIO16/.test(t) || /^bytes arrive but none frame up/.test(t)) {
        onEvent({ type: 'hint', text: t });
        return;
      }

      var p = /^\[polarity locked: RX invert (\w+)\]/.exec(t);
      if (p) { onEvent({ type: 'polarity', invert: p[1] }); return; }

      var l = /^\[warning: (\d+) frame\(s\) lost before seq (\d+)\]/.exec(t);
      if (l) { onEvent({ type: 'warning', lost: +l[1], seq: +l[2], text: t }); return; }

      if (t === '[message too long, dropped]') { onEvent({ type: 'error', text: t }); return; }

      // Aiming aid receiver:  LASER ON   87%   /   LASER OFF   0%
      var aim = /^LASER\s+(ON|OFF)\s+(\d+)%$/.exec(t);
      if (aim) { onEvent({ type: 'aim', on: aim[1] === 'ON', pct: +aim[2], text: line }); return; }

      // RECEIVER  rate 1000 Hz (2000 baud)  RX invert ON (auto)
      var rs = /^RECEIVER\s+rate (\d+) Hz \((\d+) baud\)\s+RX invert (\w+)(.*)$/.exec(t);
      if (rs) { onEvent({ type: 'rxstat', hz: +rs[1], baud: +rs[2], invert: rs[3], auto: /auto/.test(rs[4]) }); return; }

      // messages=0 frames_ok=0 crc_err=0 lost=0 timeout=0 bytes_in=0
      var c = /^messages=(\d+)\s+frames_ok=(\d+)\s+crc_err=(\d+)\s+lost=(\d+)\s+timeout=(\d+)\s+bytes_in=(\d+)/.exec(t);
      if (c) {
        onEvent({
          type: 'stats', source: 'stat', messages: +c[1], frames: +c[2], crc: +c[3],
          lost: +c[4], timeouts: +c[5], bytes: +c[6]
        });
        return;
      }

      if (t === '') { onEvent({ type: 'blank' }); return; }
      onEvent({ type: 'info', text: line });
    };
  }

  // Transmitter sketch output -> events.
  function tx(onEvent) {
    return function (line) {
      var t = line.trim();
      if (!t) { onEvent({ type: 'blank' }); return; }

      var s = /^Sending (\d+) byte\(s\) in (\d+) frame\(s\), about ([\d.]+) s/.exec(t);
      if (s) { onEvent({ type: 'sending', bytes: +s[1], frames: +s[2], secs: parseFloat(s[3]) }); return; }
      if (t === 'Sent.') { onEvent({ type: 'sent' }); return; }

      if (/^Laser is off\./.test(t)) { onEvent({ type: 'armed', on: false, text: t }); return; }
      if (/^Laser ON/.test(t)) { onEvent({ type: 'armed', on: true, text: t }); return; }
      if (/^Laser OFF$/.test(t) || /^Laser OFF for/.test(t)) { onEvent({ type: 'armed', on: false, text: t }); return; }
      if (/^Laser back ON/.test(t)) { onEvent({ type: 'armed', on: true, text: t }); return; }

      var st = /^TRANSMITTER\s+laser (ON|OFF)\s+rate (\d+) Hz.*messages=(\d+)\s+frames=(\d+)/.exec(t);
      if (st) { onEvent({ type: 'txstat', armed: st[1] === 'ON', hz: +st[2], messages: +st[3], frames: +st[4] }); return; }

      // Aiming aid transmitter:  AIM TX: steady ON  pulses=12
      //                        AIM TX  beacon 5 Hz  pulses=3  uptime=20 s
      var at = /^AIM TX:?\s+(.+?)\s{2,}pulses=(\d+)/.exec(t);
      if (at) { onEvent({ type: 'aimtx', mode: at[1].replace(/\s+/g, ' ').trim(), pulses: +at[2], text: line }); return; }

      onEvent({ type: 'info', text: line });
    };
  }

  return { splitter: splitter, rx: rx, tx: tx };
});
