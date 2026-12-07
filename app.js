'use strict';

(() => {
  const P = window.LaserParser;
  const BAUD = 115200;
  const MAX_MSG = 512;
  const READY = 'serial' in navigator && window.isSecureContext;
  const ACTIVE_KEY = 'laserLink.activeEnd';
  const AIM_KEY = 'laserLink.aim';
  const RATE_KEY = 'laserLink.hz';
  const END_NAMES = { A: 'Transmission Module', B: 'Receiver Module' };
  const IMG = window.LaserImage || null;
  const IMAGE_SIZES = { small: [64, 60], medium: [96, 72], large: [128, 96], hd: [192, 144], full: [256, 192] };
  const IMAGE_FORMATS = { mono: 1, color: 8, photo: 9 };

  const $ = (id) => document.getElementById(id);

  const shell = {
    panels: $('panels'),
    tabs: Array.from(document.querySelectorAll('.tab')),
    chip: $('browserChip'),
    exportBtn: $('exportBtn'),
    aimBtn: $('aimBtn'),
    poll: $('poll'),
    toast: $('toast')
  };

  const ends = {};
  let active = 'A';

  const clock = () => new Date().toLocaleTimeString([], { hour12: false });

  let toastTimer = 0;
  function toast(text) {
    shell.toast.textContent = text;
    shell.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { shell.toast.hidden = true; }, 3200);
  }

  // ---------------------------------------------------------------- aim + rate

  let aim = false;
  try { aim = localStorage.getItem(AIM_KEY) === '1'; } catch (_) {}

  let linkRate = 1000;
  try {
    const savedRate = parseInt(localStorage.getItem(RATE_KEY), 10);
    if (savedRate >= 150 && savedRate <= 115200) linkRate = savedRate;
  } catch (_) {}

  function setAim(on, announce) {
    aim = on;
    document.body.classList.toggle('aim', on);
    shell.aimBtn.classList.toggle('on', on);
    shell.aimBtn.setAttribute('aria-pressed', String(on));
    shell.aimBtn.textContent = on ? 'Aim mode: on' : 'Aim mode';
    try {
      if (on) localStorage.setItem(AIM_KEY, '1');
      else localStorage.removeItem(AIM_KEY);
    } catch (_) {}
    if (announce) {
      toast(on ? 'Aim mode on — End A transmits, End B reads the beam.' : 'Back to the working console.');
    }
  }

  setAim(aim, false);
  shell.aimBtn.addEventListener('click', () => setAim(!aim, true));

  // ---------------------------------------------------------------- serial

  class Link {
    constructor(onLine, onError) {
      this.splitter = P.splitter(onLine);
      this.onError = onError;
      this.open = false;
    }

    async connect() {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: BAUD, bufferSize: 8192 });
      this.port = port;
      this.writer = port.writable.getWriter();
      this.reader = port.readable.getReader();
      this.decoder = new TextDecoder();
      this.open = true;
      this.pump = this._pump();
      return port;
    }

    async _pump() {
      try {
        while (this.open) {
          const { value, done } = await this.reader.read();
          if (done) break;
          this.splitter.push(this.decoder.decode(value, { stream: true }));
        }
      } catch (err) {
        if (this.open) this.onError(err && err.message ? err.message : String(err));
      }
    }

    async write(text) {
      if (!this.writer) return;
      await this.writer.write(new TextEncoder().encode(text));
    }

    async close() {
      this.open = false;
      try { await this.reader.cancel(); } catch (_) {}
      try { await this.pump; } catch (_) {}
      try { this.reader.releaseLock(); } catch (_) {}
      try { await this.writer.close(); } catch (_) {}
      try { this.writer.releaseLock(); } catch (_) {}
      try { await this.port.close(); } catch (_) {}
      this.port = this.writer = this.reader = null;
    }
  }

  function portLabel(port) {
    try {
      const i = port.getInfo();
      if (i.usbVendorId === 0x10c4 && i.usbProductId === 0xea60) return 'CP210x';
      if (i.usbVendorId) {
        const h = (n) => n.toString(16).toUpperCase().padStart(4, '0');
        return `USB ${h(i.usbVendorId)}:${h(i.usbProductId)}`;
      }
    } catch (_) {}
    return 'serial port';
  }

  // ---------------------------------------------------------------- one end
  // Each end owns its own two ports, its own parser state and its own message
  // log, so A and B can be connected at the same time in one window.

  function createEnd(name) {
    const title = END_NAMES[name] || `End ${name}`;
    const root = $('endTemplate').content.firstElementChild.cloneNode(true);
    root.id = `panel-${name}`;
    root.dataset.end = name;
    shell.panels.appendChild(root);

    const q = (key) => root.querySelector(`[data-ui="${key}"]`);
    const ui = {
      txDot: q('txDot'), txPort: q('txPort'), txConnect: q('txConnect'), armBtn: q('armBtn'),
      txHint: q('txHint'), msg: q('msg'), count: q('count'), sendBtn: q('sendBtn'), bar: q('bar'),
      txLog: q('txLog'), rxDot: q('rxDot'), rxPort: q('rxPort'), rxConnect: q('rxConnect'),
      rxLog: q('rxLog'), feed: q('feed'), feedEmpty: q('feedEmpty'), linkBadge: q('linkBadge'),
      polBadge: q('polBadge'), statBadge: q('statBadge'),
      rateInput: q('rateInput'), rateSet: q('rateSet'),
      aimPanel: q('aimPanel'), aimPct: q('aimPct'), aimVerdict: q('aimVerdict'),
      aimFill: q('aimFill'), aimRxHint: q('aimRxHint'), aimModeNow: q('aimModeNow'),
      imageBtn: q('imageBtn'), imageDialog: q('imageDialog'), imageDrop: q('imageDrop'),
      imagePreview: q('imagePreview'), imagePlaceholder: q('imagePlaceholder'),
      imageSize: q('imageSize'), imageFormat: q('imageFormat'), imageQuality: q('imageQuality'),
      qualityRow: q('qualityRow'), imageMeta: q('imageMeta'), imageClear: q('imageClear'),
      imageSend: q('imageSend'), imageProgress: q('imageProgress'), imageBar: q('imageBar'),
      imageStatus: q('imageStatus'), imageClose: q('imageClose')
    };

    const tab = document.querySelector(`.tab[data-end="${name}"]`);
    const tabSub = tab.querySelector('.tab-sub');
    const tabDot = tab.querySelector('.tab-dot');
    tab.id = `tab-${name}`;
    root.setAttribute('aria-labelledby', tab.id);

    const S = {
      tx: { link: null, connected: false, armed: null, sending: false, timer: 0, fw: null, fwNoted: false },
      rx: {
        link: null, connected: false, lastFrame: 0, lastWaiting: 0, inBlock: false, invert: null, auto: true,
        lastAim: 0, aimTimer: 0, fw: null, aimBytes: null, aimAt: 0, aimRing: [],
        stats: { messages: 0, frames: 0, crc: 0, lost: 0, bytes: 0 }
      },
      messages: [],
      images: new Map(),
      img: {
        bitmap: null, size: 'large', format: 'photo', packed: null, chunks: null, id: 0,
        quality: 0.7, encoding: false, seq: 0,
        busy: false, abort: false, sent: 0, done: false, waiter: null, timer: 0
      }
    };

    // -------------------------------------------------------------- logging

    function log(side, text, cls) {
      const box = side === 'tx' ? ui.txLog : ui.rxLog;
      const row = document.createElement('div');
      row.className = 'line' + (cls ? ' ' + cls : '');
      row.textContent = text;
      box.appendChild(row);
      while (box.childElementCount > 300) box.removeChild(box.firstChild);
      box.scrollTop = box.scrollHeight;
    }

    function setDot(side, on) {
      const dot = side === 'tx' ? ui.txDot : ui.rxDot;
      dot.classList.toggle('on', on);
    }

    function paintRate() {
      ui.rateSet.disabled = !(S.tx.connected || S.rx.connected);
    }

    async function setRate() {
      const hz = parseInt(ui.rateInput.value, 10);
      if (!(hz >= 150 && hz <= 115200)) {
        toast('Link rate must be between 150 and 115200 Hz.');
        ui.rateInput.focus();
        ui.rateInput.select();
        return;
      }

      const sides = [];
      if (S.tx.connected) sides.push('tx');
      if (S.rx.connected) sides.push('rx');
      if (!sides.length) {
        toast(`Connect a port on the ${title} first.`);
        return;
      }

      for (const side of sides) await sendCmd(side, `/hz ${hz}`);
      linkRate = hz;
      try { localStorage.setItem(RATE_KEY, String(hz)); } catch (_) {}
      Object.values(ends).forEach((end) => { end.ui.rateInput.value = String(hz); });
      paintImagePanel();
      toast(`Link rate ${hz} Hz set on ${sides.length === 2 ? 'both ports' : 'the connected port'}.`);
    }

    // The field is a request; linkRate is what this end's boards were last
    // told. An image send must not run with the field showing one rate and the
    // boards sitting on another, so apply any pending value before chunk 1.
    async function applyPendingRate() {
      const hz = parseInt(ui.rateInput.value, 10);
      if (hz >= 150 && hz <= 115200 && hz !== linkRate) {
        try { await setRate(); } catch (_) {}
      }
      return linkRate;
    }

    function paintAimMode(mode, pulses) {
      const key = /^steady/i.test(mode) ? 'steady'
        : /^beacon\s*5/i.test(mode) ? 'beacon'
        : /^beacon\s*10/i.test(mode) ? 'fast'
        : /^off/i.test(mode) ? 'off'
        : '';
      root.querySelectorAll('[data-aim-mode]').forEach((b) => {
        b.classList.toggle('on', b.dataset.aimMode === key);
      });
      ui.aimModeNow.textContent = mode
        ? mode + (pulses == null ? '' : ` · ${pulses} pulses`)
        : 'beam state unknown';
    }

    function setAimCmds(enable) {
      root.querySelectorAll('[data-aim-cmd]').forEach((b) => { b.disabled = !enable; });
    }

    function resetWorkingAim() {
      S.rx.aimBytes = null;
      S.rx.aimAt = 0;
      S.rx.aimRing = [];
      ui.aimPct.textContent = '—';
      ui.aimVerdict.textContent = 'measuring light';
      ui.aimFill.style.width = '0%';
      ui.aimPanel.classList.remove('on', 'off');
      ui.aimRxHint.textContent = 'Working receiver — light activity, not optical power. On End A pick Steady beam to switch the carrier on.';
    }

    function paintWorkingAim(pct) {
      ui.aimPanel.classList.remove('stale');
      ui.aimPanel.classList.toggle('on', pct >= 50);
      ui.aimPanel.classList.toggle('off', pct < 50);
      ui.aimPct.textContent = String(pct);
      ui.aimFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      ui.aimVerdict.textContent = pct >= 50 ? 'light seen' : 'no light';
      ui.aimRxHint.textContent = `Working receiver: light activity ${pct}% over the last 2 s — aim for a steady 100%, not a power reading.`;
    }

    function noteAimActivity(bytes) {
      if (typeof bytes !== 'number') return;
      const now = Date.now();
      const prev = S.rx.aimBytes;
      const at = S.rx.aimAt;
      S.rx.aimBytes = bytes;
      S.rx.aimAt = now;
      if (prev == null || bytes < prev || now - at < 60) return;
      S.rx.aimRing.push(bytes > prev ? 1 : 0);
      while (S.rx.aimRing.length > 8) S.rx.aimRing.shift();
      if (S.rx.aimRing.length < 3) return;
      const seen = S.rx.aimRing.reduce((a, b) => a + b, 0);
      paintWorkingAim(Math.round((seen * 100) / S.rx.aimRing.length));
    }

    function paintAim(on, pct) {
      const has = typeof pct === 'number';
      ui.aimPanel.classList.remove('stale');
      clearTimeout(S.rx.aimTimer);
      if (S.rx.fw === 'working' && aim) {
        // receiver_esp32.ino cannot measure optical power, but its byte counter
        // does show light arriving while the transmitter sends its carrier.
        resetWorkingAim();
        return;
      }
      if (has) {
        // The aim receiver prints ten times a second. Silence means a quiet or
        // unflashed board, and the panel should say so instead of freezing.
        S.rx.aimTimer = setTimeout(() => {
          if (!S.rx.connected) return;
          ui.aimPanel.classList.add('stale');
          ui.aimRxHint.textContent = 'No reading for 2.5 s — is the aim receiver flashed, and not quiet? Send /loud.';
        }, 2500);
      }
      ui.aimPct.textContent = has ? String(pct) : '--';
      ui.aimFill.style.width = has ? `${Math.max(0, Math.min(100, pct))}%` : '0%';
      ui.aimPanel.classList.toggle('on', has && on);
      ui.aimPanel.classList.toggle('off', has && !on);
      ui.aimVerdict.textContent = has ? (on ? 'laser on' : 'laser off') : 'waiting';
      ui.aimRxHint.textContent = has
        ? (on ? 'Solid reading. Aim for a steady number close to 100%.' : 'No light on the detector. Try a beacon mode and sweep again.')
        : 'Waiting for a LASER line from the aiming aid receiver.';
    }

    // -------------------------------------------------------------- images

    function imageDims() {
      return IMAGE_SIZES[S.img.size] || IMAGE_SIZES.large;
    }

    function imageEstimate(chunks, hz) {
      if (!IMG) return 0;
      let secs = 0;
      for (const chunk of chunks) {
        secs += IMG.estimate(chunk.length, hz);
        secs += ((chunk.length * 2 + 8) * 10) / BAUD;   // /hex line upload
      }
      if (hz > 12000) {
        for (let i = 0; i < chunks.length - 1; i++) secs += IMG.drain(chunks[i].length, BAUD);
      }
      return secs;
    }

    function paintImagePanel() {
      const has = !!S.img.bitmap && !!S.img.packed;
      const [w, h] = imageDims();
      const hz = Math.max(150, parseInt(ui.rateInput.value, 10) || 1000);
      const format = IMAGE_FORMATS[S.img.format] || IMAGE_FORMATS.color;

      ui.imageFormat.value = S.img.format;
      ui.imageClear.disabled = !has || S.img.busy;
      ui.imageSize.disabled = S.img.busy;
      ui.imageFormat.disabled = S.img.busy;
      ui.imageClose.disabled = S.img.busy;
      ui.imageBtn.disabled = S.img.busy;
      ui.imageSend.disabled = !has || S.img.busy || S.tx.sending ||
        !S.tx.connected || S.tx.armed !== true;
      ui.imageSend.textContent = S.img.busy ? 'Sending…' : (S.img.done ? 'Send again' : 'Send image');

      ui.qualityRow.hidden = S.img.format !== 'photo';
      ui.imageQuality.disabled = S.img.busy;

      if (has) {
        const chunks = S.img.chunks || IMG.chunks(S.img.packed, w, h, 1, format);
        const count = chunks.length;
        const secs = imageEstimate(chunks, hz);
        const look = S.img.format === 'photo' ? `photo · JPEG q${Math.round(S.img.quality * 100)}`
          : S.img.format === 'color' ? 'colour' : 'mono';
        let meta = `${look} · ${w}×${h} · ${S.img.packed.length} B · ${count} chunk${count === 1 ? '' : 's'} · ≈ ${Math.max(1, Math.round(secs))} s at ${hz} Hz`;
        if (S.img.busy) meta = `Sending ${S.img.sent} of ${count} chunks…`;
        else if (S.img.done) meta = `Sent ${count} of ${count} chunks. Send again if the receiver is missing any.`;
        else if (!S.tx.connected) meta += ' Connect the transmitter first.';
        else if (S.tx.armed !== true) meta += ' Arm the laser first.';
        ui.imageMeta.textContent = meta;
      } else if (S.img.encoding) {
        ui.imageMeta.textContent = `Encoding JPEG q${Math.round(S.img.quality * 100)}…`;
      } else {
        ui.imageMeta.textContent = 'No image yet.';
      }

      ui.imageProgress.hidden = !S.img.busy && !S.img.done;
      if (S.img.busy || S.img.done) {
        const count = S.img.chunks ? S.img.chunks.length : 0;
        const pct = count ? Math.round((S.img.sent / count) * 100) : 0;
        ui.imageBar.style.width = pct + '%';
        ui.imageStatus.textContent = S.img.busy
          ? `Chunk ${Math.min(S.img.sent + 1, count)} of ${count}`
          : `${count} chunks sent`;
      }

      ui.armBtn.disabled = !S.tx.connected || S.img.busy;
      root.querySelectorAll('[data-quick="tx"] button').forEach((b) => { b.disabled = S.img.busy; });
    }

    function renderImagePreview() {
      if (!IMG) return;
      const [w, h] = imageDims();
      const photo = S.img.format === 'photo';
      const colour = S.img.format === 'color';
      const canvas = ui.imagePreview;
      canvas.width = 256;
      canvas.height = Math.round(256 * h / w);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      S.img.seq += 1;
      S.img.encoding = false;
      S.img.packed = null;
      S.img.chunks = null;
      S.img.sent = 0;
      S.img.done = false;

      if (!S.img.bitmap) {
        ui.imagePlaceholder.hidden = false;
        canvas.hidden = true;
        paintImagePanel();
        return;
      }

      ui.imagePlaceholder.hidden = true;
      canvas.hidden = false;

      const off = document.createElement('canvas');
      off.width = w;
      off.height = h;
      const octx = off.getContext('2d');
      octx.fillStyle = '#fff';
      octx.fillRect(0, 0, w, h);
      const bmp = S.img.bitmap;
      const scale = Math.min(w / bmp.width, h / bmp.height);
      const dw = Math.max(1, Math.round(bmp.width * scale));
      const dh = Math.max(1, Math.round(bmp.height * scale));
      octx.drawImage(bmp, Math.floor((w - dw) / 2), Math.floor((h - dh) / 2), dw, dh);

      if (photo) {
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(off, 0, 0, canvas.width, canvas.height);
        encodePhoto(off);
        paintImagePanel();
        return;
      }

      const rgba = octx.getImageData(0, 0, w, h).data;
      S.img.packed = colour ? IMG.packRGB332(rgba, w, h) : IMG.packRGBA(rgba, w, h);

      const pixels = octx.createImageData(w, h);
      if (colour) {
        pixels.data.set(IMG.decodeRGB332(S.img.packed, w * h));
      } else {
        const bits = IMG.unpack(S.img.packed, w * h);
        for (let i = 0; i < w * h; i++) {
          const v = bits[i] ? 0 : 255;
          pixels.data[i * 4] = v;
          pixels.data[i * 4 + 1] = v;
          pixels.data[i * 4 + 2] = v;
          pixels.data[i * 4 + 3] = 255;
        }
      }
      octx.putImageData(pixels, 0, 0);
      ctx.drawImage(off, 0, 0, canvas.width, canvas.height);
      paintImagePanel();
    }

    // The firmware never looks inside an image, so a JPEG is just bytes to it.
    function encodePhoto(source) {
      const seq = S.img.seq;
      S.img.encoding = true;
      S.img.packed = null;
      S.img.chunks = null;
      source.toBlob((blob) => {
        if (seq !== S.img.seq) return;
        if (!blob) {
          S.img.encoding = false;
          paintImagePanel();
          toast('Could not encode that image as JPEG.');
          return;
        }
        blob.arrayBuffer().then((buf) => {
          if (seq !== S.img.seq) return;
          S.img.packed = new Uint8Array(buf);
          S.img.encoding = false;
          S.img.chunks = null;
          S.img.sent = 0;
          S.img.done = false;
          paintImagePanel();
        }).catch(() => {
          if (seq !== S.img.seq) return;
          S.img.encoding = false;
          paintImagePanel();
          toast('Could not encode that image as JPEG.');
        });
      }, 'image/jpeg', S.img.quality);
    }

    async function loadImageFile(file) {
      if (!IMG || !file || !/^image\//.test(file.type)) {
        toast('That is not an image.');
        return;
      }
      try {
        const bmp = await createImageBitmap(file);
        if (S.img.bitmap && S.img.bitmap.close) S.img.bitmap.close();
        S.img.bitmap = bmp;
        renderImagePreview();
      } catch (_) {
        toast('Could not read that image.');
      }
    }

    function readPastedImage(e) {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return false;
      for (let i = 0; i < items.length; i++) {
        if (items[i].kind === 'file' && /^image\//.test(items[i].type)) {
          const file = items[i].getAsFile();
          if (file) { e.preventDefault(); loadImageFile(file); return true; }
        }
      }
      return false;
    }

    function openImage() {
      if (!IMG) { toast('Image support did not load.'); return; }
      if (S.img.busy) return;
      const size = IMAGE_SIZES[ui.imageSize.value] ? ui.imageSize.value : 'large';
      const format = IMAGE_FORMATS[ui.imageFormat.value] ? ui.imageFormat.value : 'color';
      const changed = size !== S.img.size || format !== S.img.format;
      S.img.size = size;
      S.img.format = format;
      if (changed) renderImagePreview();
      else paintImagePanel();
      if (!ui.imageDialog.open) ui.imageDialog.showModal();
      ui.imageDrop.focus();
    }

    function closeImage() {
      if (S.img.busy) return;
      if (ui.imageDialog.open) ui.imageDialog.close();
    }

    function waitForSent(ms) {
      return new Promise((resolve) => {
        clearTimeout(S.img.timer);
        S.img.waiter = () => {
          clearTimeout(S.img.timer);
          S.img.waiter = null;
          resolve(true);
        };
        S.img.timer = setTimeout(() => {
          S.img.waiter = null;
          resolve(false);
        }, ms);
      });
    }

    async function sendImage() {
      if (!IMG || S.img.busy || !S.img.packed) return;
      if (S.tx.sending) { toast('Wait for the current message to finish.'); return; }
      if (!S.tx.connected) { toast(`Connect the ${title} transmitter first.`); return; }
      if (S.tx.armed !== true) { toast('Laser is off — press the Laser button to arm it.'); return; }

      const [w, h] = imageDims();
      if (!S.img.chunks) {
        S.img.id = Math.floor(Math.random() * 254) + 1;
        S.img.chunks = IMG.chunks(S.img.packed, w, h, S.img.id, IMAGE_FORMATS[S.img.format] || IMAGE_FORMATS.color);
      }

      const chunks = S.img.chunks;
      S.img.busy = true;
      S.img.abort = false;
      S.img.sent = 0;
      S.img.done = false;
      paintImagePanel();
      updateSendState();

      const hz = await applyPendingRate();

      for (let i = 0; i < chunks.length; i++) {
        if (S.img.abort || !S.tx.connected) break;
        const line = '/hex ' + IMG.toHex(chunks[i]);
        try {
          await S.tx.link.write(line + '\n');
        } catch (_) {
          toast('Image send stopped: the serial port closed.');
          break;
        }
        log('tx', `» image chunk ${i + 1}/${chunks.length} · ${chunks[i].length} B`, 'echo');
        const ok = await waitForSent(IMG.estimate(chunks[i].length, hz) * 1000 + 8000);
        if (!ok || S.img.abort || !S.tx.connected) {
          if (!S.img.abort) toast('The transmitter stopped answering; image send aborted.');
          break;
        }
        S.img.sent = i + 1;
        paintImagePanel();
        // Above about 12 kHz the next chunk can arrive while the receiver is
        // still printing the previous one's hex; give its UART time to drain.
        if (hz > 12000 && i + 1 < chunks.length) {
          await new Promise((resolve) => setTimeout(resolve, Math.max(60, IMG.drain(chunks[i].length, BAUD) * 1000)));
        }
      }

      S.img.busy = false;
      S.img.done = S.img.sent === chunks.length;
      paintImagePanel();
      updateSendState();
      if (S.img.done) toast(`Image sent: ${chunks.length} chunk${chunks.length === 1 ? '' : 's'}.`);
    }

    // -------------------------------------------------------------- image receive

    function imageCard(img) {
      if (img.el) return img.el;
      if (ui.feedEmpty && ui.feedEmpty.parentNode === ui.feed) ui.feedEmpty.remove();
      const art = document.createElement('article');
      art.className = 'msg imgcard';
      art.innerHTML = '<div class="msg-head"><span class="time" data-img-time></span><span class="tag" data-img-dims></span><span class="tag ok">image</span></div><div class="img-slot" data-img-slot></div><div class="hint img-status" data-img-status></div>';
      art.querySelector('[data-img-time]').textContent = clock();
      const nearBottom = ui.feed.scrollHeight - ui.feed.scrollTop - ui.feed.clientHeight < 80;
      ui.feed.appendChild(art);
      if (nearBottom) ui.feed.scrollTop = ui.feed.scrollHeight;
      img.el = art;
      return art;
    }

    function paintImageCard(img) {
      const el = imageCard(img);
      el.querySelector('[data-img-dims]').textContent = `${img.width}×${img.height}`;
      const slot = el.querySelector('[data-img-slot]');
      const status = el.querySelector('[data-img-status]');
      const have = img.parts.size;

      if (img.done) return;

      if (have === img.count) {
        const all = new Uint8Array(img.total);
        let off = 0;
        let ok = true;
        for (let i = 0; i < img.count; i++) {
          const part = img.parts.get(i);
          if (!part || off + part.length > all.length) { ok = false; break; }
          all.set(part, off);
          off += part.length;
        }

        if (ok && off === img.total) {
          if (img.format === IMG.FORMAT_JPEG) {
            const url = URL.createObjectURL(new Blob([all], { type: 'image/jpeg' }));
            const picture = document.createElement('img');
            picture.alt = 'Received image';
            picture.onload = () => URL.revokeObjectURL(url);
            picture.src = url;
            slot.replaceChildren(picture);
            status.textContent = `photo · JPEG · ${img.total} B · ${img.count} chunk${img.count === 1 ? '' : 's'}`;
            img.done = true;
            S.messages.push({ at: new Date().toISOString(), type: 'image', format: 'photo', width: img.width, height: img.height, bytes: img.total, chunks: img.count });
            if (ui.feed.scrollHeight - ui.feed.scrollTop - ui.feed.clientHeight < 80) ui.feed.scrollTop = ui.feed.scrollHeight;
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          const pixels = ctx.createImageData(img.width, img.height);
          if (img.format === IMG.FORMAT_COLOR) {
            pixels.data.set(IMG.decodeRGB332(all, img.width * img.height));
          } else {
            const bits = IMG.unpack(all, img.width * img.height);
            for (let i = 0; i < img.width * img.height; i++) {
              const v = bits[i] ? 0 : 255;
              pixels.data[i * 4] = v;
              pixels.data[i * 4 + 1] = v;
              pixels.data[i * 4 + 2] = v;
              pixels.data[i * 4 + 3] = 255;
            }
          }
          ctx.putImageData(pixels, 0, 0);

          const picture = document.createElement('img');
          picture.alt = 'Received image';
          picture.src = canvas.toDataURL('image/png');
          slot.replaceChildren(picture);
          const look = img.format === IMG.FORMAT_COLOR ? 'colour · ' : '';
          status.textContent = `${look}${img.total} B · ${img.count} chunk${img.count === 1 ? '' : 's'}`;
          img.done = true;
          S.messages.push({ at: new Date().toISOString(), type: 'image', format: img.format === IMG.FORMAT_COLOR ? 'colour' : 'mono', width: img.width, height: img.height, bytes: img.total, chunks: img.count });
          if (ui.feed.scrollHeight - ui.feed.scrollTop - ui.feed.clientHeight < 80) ui.feed.scrollTop = ui.feed.scrollHeight;
          return;
        }

        slot.replaceChildren();
        status.textContent = 'Image chunks did not line up — send again.';
        return;
      }

      const pct = img.count ? Math.round((have / img.count) * 100) : 0;
      const wait = document.createElement('div');
      wait.className = 'img-wait';
      wait.innerHTML = `<div class="progress"><div style="width:${pct}%"></div></div><span class="hint">${have} of ${img.count} chunk${img.count === 1 ? '' : 's'}${img.bad.size ? ' · damaged: ' + Array.from(img.bad).map((n) => n + 1).join(', ') : ''}</span>`;
      slot.replaceChildren(wait);
      status.textContent = 'Receiving image…';
    }

    function handleImageChunk(ev) {
      if (!IMG) return false;
      const bytes = IMG.fromHex(ev.hex);
      if (!bytes) return false;
      const chunk = IMG.parseChunk(bytes);
      if (!chunk) return false;

      let img = S.images.get(chunk.id);
      if (!img) {
        img = {
          id: chunk.id, width: chunk.width, height: chunk.height, count: chunk.count,
          total: chunk.total, format: chunk.format, parts: new Map(), bad: new Set(), el: null, done: false
        };
        S.images.set(chunk.id, img);
      } else if (chunk.index === 0) {
        img.width = chunk.width;
        img.height = chunk.height;
        img.count = chunk.count;
        img.total = chunk.total;
        img.format = chunk.format;
        img.parts.clear();
        img.bad.clear();
        img.done = false;
        if (img.el) {
          const slot = img.el.querySelector('[data-img-slot]');
          if (slot) slot.replaceChildren();
        }
      }

      if (ev.damaged) {
        img.bad.add(chunk.index);
        img.parts.delete(chunk.index);
      } else {
        img.bad.delete(chunk.index);
        img.parts.set(chunk.index, chunk.payload.slice());
      }
      paintImageCard(img);
      return true;
    }

    // -------------------------------------------------------------- tab

    function paintTab() {
      const tx = S.tx.connected;
      const rx = S.rx.connected;
      tabDot.className = 'tab-dot' + (tx && rx ? ' live' : (tx || rx ? ' half' : ''));
      tabSub.textContent = tx && rx ? 'tx + rx live'
        : tx ? 'transmitter live'
        : rx ? 'receiver live'
        : 'not connected';
    }

    // -------------------------------------------------------------- transmitter

    function onTxEvent(ev) {
      if (ev.type === 'aimtx') {
        S.tx.fw = 'aim';
        paintAimMode(ev.mode, ev.pulses);
        return;
      }
      if (ev.type === 'txstat') {
        // transmitter_esp32.ino: no /aim, but it has /laser and /blink.
        S.tx.fw = 'working';
        // /stat reports the laser state, so a board that is already armed shows
        // as ON after a reconnect instead of sitting at "Laser: unknown".
        if (typeof ev.armed === 'boolean' && ev.armed !== S.tx.armed) {
          S.tx.armed = ev.armed;
          paintArm();
          paintImagePanel();
        }
        if (aim && !S.tx.fwNoted) {
          S.tx.fwNoted = true;
          toast('Working transmitter — aim buttons use /laser on and its 2 Hz blink.');
        }
        return;
      }
      if (ev.type === 'armed') {
        S.tx.armed = ev.on;
        paintArm();
        paintImagePanel();
        if (ev.on === false && /Type: \/laser on/.test(ev.text || '')) {
          ui.armBtn.classList.add('nudge');
          setTimeout(() => ui.armBtn.classList.remove('nudge'), 1000);
        }
      } else if (ev.type === 'sending') {
        S.tx.sending = true;
        ui.sendBtn.disabled = true;
        ui.sendBtn.textContent = 'Sending…';
        const secs = Math.max(0.2, ev.secs || 0);
        ui.bar.style.transition = 'none';
        ui.bar.style.width = '0%';
        void ui.bar.offsetWidth;
        ui.bar.style.transition = `width ${secs}s linear`;
        ui.bar.style.width = '100%';
        clearTimeout(S.tx.timer);
        S.tx.timer = setTimeout(finishSending, secs * 1000 + 4000);
        paintImagePanel();
      } else if (ev.type === 'sent') {
        finishSending();
        if (S.img.waiter) S.img.waiter();
        paintImagePanel();
      }
    }

    function finishSending() {
      S.tx.sending = false;
      clearTimeout(S.tx.timer);
      ui.sendBtn.textContent = 'Send\u00a0\u00a0⌘⏎';
      ui.sendBtn.disabled = !canSend();
      ui.bar.style.transition = 'none';
      ui.bar.style.width = '0%';
    }

    function txLine(line) {
      const t = line.trim();
      txParse(line);
      if (t === '') return;
      const cls = /^Sent\./.test(t) ? 'ok'
        : /^Sending/.test(t) ? 'stat'
        : /^Laser/.test(t) ? 'warn'
        : /^TRANSMITTER/.test(t) ? 'stat'
        : 'info';
      log('tx', line, cls);
    }

    async function connectTx() {
      if (S.tx.connected) { await disconnect('tx'); return; }
      try {
        const onError = (m) => { log('tx', 'serial error: ' + m, 'err'); toast(`${title} transmitter: ` + m); };
        const link = new Link(txLine, onError);
        const port = await link.connect();
        S.tx.link = link;
        S.tx.fw = null;
        S.tx.fwNoted = false;
        S.tx.connected = true;
        setDot('tx', true);
        ui.txPort.textContent = portLabel(port);
        ui.txConnect.textContent = 'Disconnect';
        ui.txConnect.classList.replace('primary', 'ghost');
        ui.armBtn.disabled = false;
        paintArm();
        paintRate();
        paintImagePanel();
        log('tx', `connected at ${BAUD} baud`, 'ok');
        if (aim) sendCmd('tx', '/stat', true);
        if (!aim) {
          // A board boots at its LINK_HZ, not the rate remembered in the field.
          setTimeout(() => {
            if (!S.tx.connected) return;
            sendCmd('tx', `/hz ${linkRate}`, true).catch(() => {});
            // The board may still be armed from before this window connected,
            // so ask for its state instead of leaving the button at "unknown".
            sendCmd('tx', '/stat', true).catch(() => {});
          }, 700);
        }
        if (active === name) ui.msg.focus();
      } catch (err) {
        if (err && err.name !== 'NotFoundError') {
          toast(`${title}: could not open the transmitter port`);
          log('tx', String(err.message || err), 'err');
        }
      }
      updateSendState();
      paintTab();
    }

    function paintArm() {
      const a = S.tx.armed;
      ui.armBtn.textContent = a === true ? 'Laser: ON' : a === false ? 'Laser: OFF' : 'Laser: unknown';
      ui.armBtn.classList.toggle('on', a === true);
      ui.armBtn.classList.toggle('off', a === false);
      ui.txHint.textContent = a === true
        ? 'Armed — text goes out through the laser.'
        : a === false
          ? 'Laser off — the receiver sees nothing.'
          : 'Arm the laser, then type.';
    }

    async function toggleArm() {
      if (!S.tx.connected) return;
      const want = S.tx.armed !== true;
      await S.tx.link.write(`/laser ${want ? 'on' : 'off'}\n`);
      log('tx', `» /laser ${want ? 'on' : 'off'}`, 'echo');
    }

    function canSend() {
      return S.tx.connected && !S.tx.sending && !S.img.busy && ui.msg.value.trim().length > 0;
    }

    function updateSendState() {
      ui.sendBtn.disabled = !canSend();
      const n = ui.msg.value.length;
      ui.count.textContent = `${n} / ${MAX_MSG}`;
      ui.count.classList.toggle('warn', n > MAX_MSG - 60);
    }

    async function sendMessage() {
      if (S.img.busy) return;
      const text = ui.msg.value.replace(/\s*\n\s*/g, ' ').trim();
      if (!text) return;
      if (!S.tx.connected) { toast(`Connect the ${title} transmitter port first.`); return; }
      if (text.length > MAX_MSG) { toast('Too long for one message (512 max).'); return; }
      if (S.tx.armed === false) {
        toast('Laser is off — press the Laser button to arm it.');
        ui.armBtn.classList.add('nudge');
        setTimeout(() => ui.armBtn.classList.remove('nudge'), 1000);
        return;
      }

      // A message that starts with "/" would be read as a command; send it as bytes instead.
      const line = text.startsWith('/')
        ? '/hex ' + Array.from(new TextEncoder().encode(text), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')
        : text;

      await S.tx.link.write(line + '\n');
      log('tx', '» ' + line, 'echo');
      ui.msg.value = '';
      updateSendState();
    }

    // -------------------------------------------------------------- receiver

    function onRxEvent(ev) {
      const s = S.rx.stats;
      switch (ev.type) {
        case 'aim':
          S.rx.fw = 'aim';
          setAimCmds(true);
          paintAim(ev.on, ev.pct);
          break;
        case 'message':
          S.rx.lastFrame = Date.now();
          if (ev.bytes !== undefined) { s.messages += 1; s.frames += 1; }
          if (!handleImageChunk(ev)) addMessage(ev);
          paintBadges();
          break;
        case 'polarity':
          S.rx.invert = ev.invert;
          paintBadges();
          break;
        case 'warning':
          s.lost = Math.max(s.lost, ev.lost || 0);
          paintBadges();
          break;
        case 'stats':
          S.rx.lastWaiting = Date.now();
          if (aim && S.rx.fw === 'working') noteAimActivity(ev.bytes);
          if (ev.messages !== undefined) s.messages = ev.messages;
          if (ev.frames !== undefined) s.frames = ev.frames;
          if (ev.crc !== undefined) s.crc = ev.crc;
          if (ev.lost !== undefined) s.lost = ev.lost;
          if (ev.bytes !== undefined) s.bytes = ev.bytes;
          if (ev.invert) S.rx.invert = ev.invert;
          paintBadges();
          break;
        case 'rxstat':
          S.rx.invert = ev.invert;
          S.rx.auto = ev.auto;
          if (aim && S.rx.fw !== 'working') resetWorkingAim();
          S.rx.fw = 'working';
          setAimCmds(false);
          paintBadges();
          break;
        case 'error':
          toast(`${title} receiver: ` + ev.text);
          break;
        default:
          break;
      }
    }

    function rxLine(line) {
      const t = line.trim();
      let show = true;
      if (/^=+\s*message received:/.test(t)) {
        S.rx.inBlock = true;
        show = false;
      } else if (S.rx.inBlock) {
        show = false;
        if (/^=+$/.test(t)) S.rx.inBlock = false;
      }

      rxParse(line);

      // The aim screen polls /stat three times a second; keep the log readable.
      if (aim && S.rx.fw === 'working' && /^(RECEIVER\s|messages=)/.test(t)) show = false;

      if (!show || t === '') return;
      const cls = /^LASER (ON|OFF)/.test(t) ? 'aim'
        : /^\[waiting\]/.test(t) ? 'dim'
        : /^\[warning/.test(t) ? 'warn'
        : /^\[polarity/.test(t) ? 'ok'
        : /^RECEIVER|^messages=/.test(t) ? 'stat'
        : /^[0-9A-F]{2}( [0-9A-F]{2})+$/.test(t) ? 'raw'
        : 'info';
      log('rx', line, cls);
    }

    function addMessage(m) {
      if (ui.feedEmpty && ui.feedEmpty.parentNode === ui.feed) ui.feedEmpty.remove();

      const art = document.createElement('article');
      art.className = 'msg' + (m.damaged ? ' bad' : '');

      const head = document.createElement('div');
      head.className = 'msg-head';
      const time = document.createElement('span');
      time.className = 'time';
      time.textContent = clock();
      const bytes = document.createElement('span');
      bytes.className = 'tag';
      bytes.textContent = `${m.bytes} B`;
      const crc = document.createElement('span');
      crc.className = 'tag ' + (m.damaged ? 'bad' : 'ok');
      crc.textContent = m.damaged ? 'DAMAGED' : 'CRC ok';
      head.append(time, bytes, crc);

      const text = document.createElement('div');
      text.className = 'msg-text';
      text.textContent = m.text && m.text.length ? m.text : '(empty message)';

      art.append(head, text);

      if (m.hex) {
        const hex = document.createElement('div');
        hex.className = 'msg-hex';
        hex.textContent = m.hex;
        art.append(hex);
      }

      const nearBottom = ui.feed.scrollHeight - ui.feed.scrollTop - ui.feed.clientHeight < 80;
      ui.feed.appendChild(art);
      if (nearBottom) ui.feed.scrollTop = ui.feed.scrollHeight;

      S.messages.push({ at: new Date().toISOString(), bytes: m.bytes, damaged: !!m.damaged, text: m.text, hex: m.hex });
    }

    function paintBadges() {
      const s = S.rx.stats;
      ui.statBadge.textContent = `msgs ${s.messages || 0} · crc ${s.crc || 0} · lost ${s.lost || 0} · bytes ${s.bytes || 0}`;
      ui.polBadge.textContent = S.rx.invert ? `polarity inv ${S.rx.invert}${S.rx.auto ? ' auto' : ''}` : 'polarity ?';

      let text = 'waiting for link';
      let cls = 'warn';
      if (!S.rx.connected) { text = 'receiver offline'; cls = 'muted'; }
      else if (Date.now() - S.rx.lastFrame < 8000) { text = 'link up'; cls = 'ok'; }
      else if (s.bytes > 0) { text = 'bytes but no frames'; cls = 'warn'; }
      else if (S.rx.lastWaiting) { text = 'no light on GPIO16'; cls = 'bad'; }
      ui.linkBadge.textContent = text;
      ui.linkBadge.className = 'badge ' + cls;
    }

    async function connectRx() {
      if (S.rx.connected) { await disconnect('rx'); return; }
      try {
        const onError = (m) => { log('rx', 'serial error: ' + m, 'err'); toast(`${title} receiver: ` + m); };
        const link = new Link(rxLine, onError);
        const port = await link.connect();
        S.rx.link = link;
        S.rx.fw = null;
        S.rx.connected = true;
        setDot('rx', true);
        ui.rxPort.textContent = portLabel(port);
        ui.rxConnect.textContent = 'Disconnect';
        ui.rxConnect.classList.replace('primary', 'ghost');
        log('rx', `connected at ${BAUD} baud`, 'ok');
        paintRate();
        paintBadges();
        if (!aim) {
          setTimeout(() => {
            if (S.rx.connected) sendCmd('rx', `/hz ${linkRate}`, true).catch(() => {});
          }, 700);
        } else {
          // A receiver left in /quiet would look dead; wake it and ask for state.
          setTimeout(() => {
            if (!S.rx.connected) return;
            sendCmd('rx', '/loud', true).catch(() => {});
            sendCmd('rx', '/stat', true).catch(() => {});
          }, 700);
        }
      } catch (err) {
        if (err && err.name !== 'NotFoundError') {
          toast(`${title}: could not open the receiver port`);
          log('rx', String(err.message || err), 'err');
        }
      }
      paintTab();
    }

    async function disconnect(side) {
      const s = S[side];
      const btn = side === 'tx' ? ui.txConnect : ui.rxConnect;
      const portEl = side === 'tx' ? ui.txPort : ui.rxPort;
      const link = s.link;
      s.link = null;
      s.connected = false;
      if (link) await link.close();
      setDot(side, false);
      portEl.textContent = 'no port';
      btn.textContent = 'Connect';
      btn.classList.replace('ghost', 'primary');
      if (side === 'tx') {
        S.tx.armed = null;
        S.tx.fw = null;
        S.tx.fwNoted = false;
        ui.armBtn.disabled = true;
        paintArm();
        updateSendState();
      } else {
        S.images.clear();
        S.rx.fw = null;
        setAimCmds(true);
        paintBadges();
      }
      if (side === 'tx' && S.img.busy) {
        S.img.abort = true;
        if (S.img.waiter) S.img.waiter();
      }
      paintRate();
      paintImagePanel();
      log(side, 'disconnected', 'dim');
      paintTab();
    }

    async function sendCmd(side, cmd, quiet) {
      const s = S[side];
      if (!s.connected || !s.link) {
        toast(`Connect the ${title} ${side === 'tx' ? 'transmitter' : 'receiver'} first.`);
        return;
      }
      await s.link.write(cmd + '\n');
      if (!quiet) log(side, '» ' + cmd, 'echo');
    }

    // -------------------------------------------------------------- parsers + wiring

    const txParse = P.tx(onTxEvent);
    const rxParse = P.rx(onRxEvent);

    ui.txConnect.addEventListener('click', connectTx);
    ui.rxConnect.addEventListener('click', connectRx);
    ui.armBtn.addEventListener('click', toggleArm);

    ui.sendBtn.addEventListener('click', sendMessage);

    ui.rateSet.addEventListener('click', setRate);
    ui.rateInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); setRate(); }
    });
    ui.rateInput.addEventListener('input', paintImagePanel);

    ui.imageBtn.addEventListener('click', openImage);
    ui.imageClose.addEventListener('click', closeImage);
    ui.imageDialog.addEventListener('cancel', (e) => { if (S.img.busy) e.preventDefault(); });
    ui.imageDialog.addEventListener('paste', readPastedImage);
    ui.imageDrop.addEventListener('click', () => ui.imageDrop.focus());
    ui.imageDrop.addEventListener('dragover', (e) => { e.preventDefault(); ui.imageDrop.classList.add('over'); });
    ui.imageDrop.addEventListener('dragleave', () => ui.imageDrop.classList.remove('over'));
    ui.imageDrop.addEventListener('drop', (e) => {
      e.preventDefault();
      ui.imageDrop.classList.remove('over');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) loadImageFile(file);
    });
    ui.imageSize.addEventListener('change', () => {
      S.img.size = ui.imageSize.value;
      renderImagePreview();
    });
    ui.imageFormat.addEventListener('change', () => {
      S.img.format = ui.imageFormat.value;
      renderImagePreview();
    });
    let qualityTimer = 0;
    ui.imageQuality.addEventListener('input', () => {
      const q = parseInt(ui.imageQuality.value, 10);
      S.img.quality = Math.min(0.95, Math.max(0.3, (q || 70) / 100));
      clearTimeout(qualityTimer);
      qualityTimer = setTimeout(renderImagePreview, 180);
    });
    ui.imageClear.addEventListener('click', () => {
      if (S.img.bitmap && S.img.bitmap.close) S.img.bitmap.close();
      S.img.bitmap = null;
      S.img.packed = null;
      S.img.chunks = null;
      S.img.sent = 0;
      S.img.done = false;
      renderImagePreview();
    });
    ui.imageSend.addEventListener('click', sendImage);

    root.querySelectorAll('[data-aim-mode]').forEach((b) => {
      b.addEventListener('click', async () => {
        const mode = b.dataset.aimMode;
        if (S.tx.fw === 'working') {
          // The working sketch holds a steady beam with /laser on and has one
          // blink rate. /blink off first, or its 2 Hz loop would keep toggling.
          if (mode === 'steady') {
            await sendCmd('tx', '/blink off').catch(() => {});
            await sendCmd('tx', '/laser on').catch(() => {});
            // 0x55 bytes = a 1 kHz square the receiver can count as bytes, so
            // the aim screen gets a light/no-light reading without a reflash.
            await sendCmd('tx', '/square on').catch(() => {});
            paintAimMode('steady + carrier · working sketch', null);
          } else if (mode === 'off') {
            await sendCmd('tx', '/square off').catch(() => {});
            await sendCmd('tx', '/blink off').catch(() => {});
            await sendCmd('tx', '/laser off').catch(() => {});
            paintAimMode('OFF', null);
          } else {
            await sendCmd('tx', '/square off').catch(() => {});
            await sendCmd('tx', '/blink on').catch(() => {});
            paintAimMode('blink 2 Hz · working sketch', null);
          }
          return;
        }
        sendCmd('tx', '/aim ' + mode);
        paintAimMode(mode === 'steady' ? 'steady ON'
          : mode === 'beacon' ? 'beacon 5 Hz'
            : mode === 'fast' ? 'beacon 10 Hz'
              : 'OFF', null);
      });
    });

    root.querySelectorAll('[data-aim-cmd]').forEach((b) => {
      b.addEventListener('click', () => sendCmd('rx', b.dataset.aimCmd));
    });

    ui.msg.addEventListener('input', updateSendState);
    ui.msg.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendMessage(); }
    });

    root.querySelectorAll('[data-quick] [data-cmd]').forEach((b) => {
      b.addEventListener('click', () => {
        const side = b.closest('[data-quick]').dataset.quick;
        sendCmd(side, b.dataset.cmd);
      });
    });

    ui.rateInput.value = String(linkRate);
    ui.imageSize.value = S.img.size;
    ui.imageFormat.value = S.img.format;
    ui.imageQuality.value = String(Math.round(S.img.quality * 100));
    paintArm();
    paintBadges();
    paintAimMode('', null);
    paintAim(false, undefined);
    updateSendState();
    paintRate();
    paintImagePanel();
    paintTab();

    return {
      name,
      title,
      root,
      ui,
      tab,
      state: S,
      paintTab,
      pollStat: () => {
        if (S.rx.connected && shell.poll.checked) sendCmd('rx', '/stat', true);
        if (aim && S.tx.connected && shell.poll.checked) sendCmd('tx', '/stat', true);
      },
      pollAim: () => {
        if (!shell.poll.checked || !S.rx.connected) return;
        if (S.rx.fw === 'working' || S.rx.fw === null) sendCmd('rx', '/stat', true);
      },
      exportData: () => ({ end: name, exported: new Date().toISOString(), messages: S.messages }),
      handleUnplug: (port) => {
        if (S.tx.link && S.tx.link.port === port) { toast(`${title}: transmitter unplugged`); disconnect('tx'); }
        if (S.rx.link && S.rx.link.port === port) { toast(`${title}: receiver unplugged`); disconnect('rx'); }
      },
      disable: () => { ui.txConnect.disabled = true; ui.rxConnect.disabled = true; }
    };
  }

  // ---------------------------------------------------------------- tabs

  ends.A = createEnd('A');
  ends.B = createEnd('B');

  function setActive(name) {
    if (!ends[name]) return;
    active = name;
    Object.values(ends).forEach((end) => {
      const on = end.name === name;
      end.root.classList.toggle('active', on);
      end.tab.classList.toggle('active', on);
      end.tab.setAttribute('aria-selected', String(on));
      end.tab.tabIndex = on ? 0 : -1;
    });
    document.title = `Laser Link Console — ${ends[name].title}`;
    try { localStorage.setItem(ACTIVE_KEY, name); } catch (_) {}
  }

  shell.tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => setActive(tab.dataset.end));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      const next = shell.tabs[(i + dir + shell.tabs.length) % shell.tabs.length];
      setActive(next.dataset.end);
      next.focus();
    });
  });

  // ---------------------------------------------------------------- shell

  shell.exportBtn.addEventListener('click', () => {
    const data = ends[active].exportData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `laser-link-end${active}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  setInterval(() => {
    Object.values(ends).forEach((end) => end.pollStat());
  }, 3000);

  // Aiming needs a live number; three samples a second is enough for a hand.
  setInterval(() => {
    if (!aim) return;
    Object.values(ends).forEach((end) => end.pollAim());
  }, 300);

  if (READY) {
    navigator.serial.addEventListener('disconnect', (e) => {
      Object.values(ends).forEach((end) => end.handleUnplug(e.target));
    });
    shell.chip.textContent = 'Web Serial ready';
    shell.chip.className = 'chip ok';
  } else {
    const why = !window.isSecureContext
      ? 'Web Serial needs a secure context — use the https:// address'
      : 'Web Serial unavailable — use Chrome or Edge';
    shell.chip.textContent = why;
    shell.chip.className = 'chip bad';
    Object.values(ends).forEach((end) => end.disable());
  }

  let saved = null;
  try { saved = localStorage.getItem(ACTIVE_KEY); } catch (_) {}
  setActive(saved === 'B' ? 'B' : 'A');

})();
