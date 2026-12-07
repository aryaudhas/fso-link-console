/*
  Image payloads for the laser link.

  Pure functions: the caller draws the picture at the target size and hands
  over RGBA pixels. This module dithers to 1-bit, packs the bits, slices the
  result into 512-byte messages with a small header, and reverses all of it on
  the receiving side. No DOM, so it runs in the browser and under node.
*/
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LaserImage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAGIC = [0x4C, 0x4C, 0x49, 0x31];   // "LLI1"
  var HEADER = 16;
  var MAX_CHUNK = 512;
  var PAYLOAD = MAX_CHUNK - HEADER;
  var FORMAT_MONO = 1;
  var FORMAT_COLOR = 8;                    // RGB332, one byte per pixel
  var FORMAT_JPEG = 9;                     // JPEG file bytes, total = payload length

  // RGBA -> 1-bit bitmap, Floyd-Steinberg. 1 = black.
  function packRGBA(rgba, w, h) {
    var n = w * h;
    var gray = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var o = i * 4;
      gray[i] = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
    }

    var out = new Uint8Array(Math.ceil(n / 8));
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var idx = y * w + x;
        var old = gray[idx];
        var bit = old < 128 ? 1 : 0;
        if (bit) out[idx >> 3] |= 0x80 >> (idx & 7);
        var err = old - (bit ? 0 : 255);
        if (x + 1 < w) gray[idx + 1] += err * 7 / 16;
        if (y + 1 < h) {
          if (x > 0) gray[idx + w - 1] += err * 3 / 16;
          gray[idx + w] += err * 5 / 16;
          if (x + 1 < w) gray[idx + w + 1] += err / 16;
        }
      }
    }
    return out;
  }

  function unpack(bytes, count) {
    var bits = new Uint8Array(count);
    for (var i = 0; i < count; i++) bits[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
    return bits;
  }

  // RGBA -> RGB332, one byte per pixel. 3 red bits, 3 green bits, 2 blue bits.
  function packRGB332(rgba, w, h) {
    var n = w * h;
    var out = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      var o = i * 4;
      out[i] = (rgba[o] & 0xE0) | ((rgba[o + 1] & 0xE0) >> 3) | ((rgba[o + 2] & 0xC0) >> 6);
    }
    return out;
  }

  // RGB332 -> RGBA, ready for putImageData.
  function decodeRGB332(bytes, count) {
    var out = new Uint8ClampedArray(count * 4);
    for (var i = 0; i < count; i++) {
      var v = bytes[i];
      var r = (v >> 5) & 7;
      var g = (v >> 2) & 7;
      var b = v & 3;
      r = (r << 5) | (r << 2) | (r >> 1);
      g = (g << 5) | (g << 2) | (g >> 1);
      b = (b << 6) | (b << 4) | (b << 2) | b;
      var o = i * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
    return out;
  }

  // Slice a packed bitmap into messages. Every chunk carries the whole image
  // description so the receiver can start from any chunk it hears.
  function chunks(bytes, w, h, id, format) {
    if (format !== FORMAT_COLOR && format !== FORMAT_JPEG) format = FORMAT_MONO;
    if (bytes.length > 0xFFFF) return [];          // total is a 16-bit header field
    var count = Math.max(1, Math.ceil(bytes.length / PAYLOAD));
    var out = [];
    for (var i = 0; i < count; i++) {
      var part = bytes.subarray(i * PAYLOAD, Math.min(bytes.length, (i + 1) * PAYLOAD));
      var c = new Uint8Array(HEADER + part.length);
      c[0] = MAGIC[0]; c[1] = MAGIC[1]; c[2] = MAGIC[2]; c[3] = MAGIC[3];
      c[4] = id & 0xFF;
      c[5] = i;
      c[6] = count;
      c[7] = format;
      c[8] = (w >> 8) & 0xFF; c[9] = w & 0xFF;
      c[10] = (h >> 8) & 0xFF; c[11] = h & 0xFF;
      c[12] = (bytes.length >> 8) & 0xFF; c[13] = bytes.length & 0xFF;
      c[14] = 0; c[15] = 0;
      c.set(part, HEADER);
      out.push(c);
    }
    return out;
  }

  function parseChunk(bytes) {
    if (!bytes || bytes.length < HEADER) return null;
    for (var m = 0; m < 4; m++) if (bytes[m] !== MAGIC[m]) return null;

    var id = bytes[4], index = bytes[5], count = bytes[6], format = bytes[7];
    var w = (bytes[8] << 8) | bytes[9];
    var h = (bytes[10] << 8) | bytes[11];
    var total = (bytes[12] << 8) | bytes[13];
    if ((format !== FORMAT_MONO && format !== FORMAT_COLOR && format !== FORMAT_JPEG) || !count || index >= count || !w || !h) return null;
    if (!total) return null;
    if (format !== FORMAT_JPEG) {                 // JPEG's total is its byte count
      var expectedTotal = format === FORMAT_MONO ? Math.ceil(w * h / 8) : w * h;
      if (total !== expectedTotal) return null;
    }

    var expect = index === count - 1 ? total - PAYLOAD * (count - 1) : PAYLOAD;
    var payload = bytes.subarray(HEADER);
    if (expect < 0 || payload.length !== expect) return null;

    return {
      id: id, index: index, count: count, width: w, height: h,
      total: total, format: format, payload: payload
    };
  }

  function fromHex(text) {
    var clean = String(text || '').replace(/[^0-9a-f]/gi, '');
    if (!clean.length || clean.length % 2) return null;
    var out = new Uint8Array(clean.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  function toHex(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16).toUpperCase();
    return out;
  }

  // Airtime for one message, matching the sketches: 13 bytes of framing per
  // 64-byte frame plus the payload, at two bits per laser cycle.
  function estimate(bytesLen, hz) {
    var frames = Math.max(1, Math.ceil(bytesLen / 64));
    return (frames * 13 + bytesLen) * 10 / (Math.max(150, hz) * 2);
  }

  // How long the receiver needs to print one message's text and hex at the USB
  // baud, plus a small margin. The sender must not start the next chunk before
  // that is over: the receiver's 256-byte UART ring cannot hold a whole chunk.
  function drain(bytesLen, baud) {
    var rate = Math.max(9600, baud || 115200);
    return ((bytesLen * 3 + 600) * 10 / rate) * 1.05 + 0.02;
  }

  return {
    packRGBA: packRGBA,
    packRGB332: packRGB332,
    decodeRGB332: decodeRGB332,
    unpack: unpack,
    chunks: chunks,
    parseChunk: parseChunk,
    fromHex: fromHex,
    toHex: toHex,
    estimate: estimate,
    drain: drain,
    MAGIC: MAGIC,
    HEADER: HEADER,
    MAX_CHUNK: MAX_CHUNK,
    PAYLOAD: PAYLOAD,
    FORMAT_MONO: FORMAT_MONO,
    FORMAT_COLOR: FORMAT_COLOR,
    FORMAT_JPEG: FORMAT_JPEG
  };
});
