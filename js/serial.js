// WebSerial wrapper providing a buffered byte-stream API similar to ICommsSerial.
//
// Notes:
// - WebSerial requires a secure context (HTTPS or localhost).
// - Baud rate changes require closing and re-opening the underlying stream.

const HAS_WEBSERIAL = "serial" in navigator;

export class SerialPort {
  constructor() {
    this.port = null;
    this._reader = null;
    this._writer = null;
    this._readLoopPromise = null;
    this._closed = true;

    this._buf = []; // queue of Uint8Arrays
    this._bufLen = 0;
    this._waiters = []; // resolvers for awaitBytes

    this._baudRate = 57600;
    this._listeners = { data: [], close: [] };
  }

  static get supported() { return HAS_WEBSERIAL; }

  on(evt, cb) { this._listeners[evt]?.push(cb); }
  _emit(evt, ...args) { for (const cb of this._listeners[evt] || []) cb(...args); }

  get isOpen() { return !this._closed; }
  get baudRate() { return this._baudRate; }

  async requestPort() {
    if (!HAS_WEBSERIAL) throw new Error("WebSerial not supported in this browser. Use Chrome/Edge.");
    this.port = await navigator.serial.requestPort({});
    return this.port;
  }

  async open(baudRate) {
    if (!this.port) throw new Error("No port selected");
    this._baudRate = baudRate;
    await this.port.open({ baudRate, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none" });
    this._writer = this.port.writable.getWriter();
    this._reader = this.port.readable.getReader();
    this._closed = false;
    this._readLoopPromise = this._readLoop();
  }

  async close() {
    if (this._closed) return;
    this._closed = true;
    try { this._reader?.cancel(); } catch {}
    try { this._writer?.releaseLock(); } catch {}
    try { await this._readLoopPromise; } catch {}
    try { this._reader?.releaseLock(); } catch {}
    try { await this.port?.close(); } catch {}
    // Wake any waiters with empty.
    for (const w of this._waiters.splice(0)) w.resolve();
    this._emit("close");
  }

  async setBaudRate(baudRate) {
    // Re-open with new rate; same selected port.
    if (!this.port) return;
    const wasOpen = !this._closed;
    if (wasOpen) await this.close();
    this._baudRate = baudRate;
    if (wasOpen) await this.open(baudRate);
  }

  async _readLoop() {
    try {
      while (!this._closed) {
        const { value, done } = await this._reader.read();
        if (done) break;
        if (value && value.byteLength) {
          this._buf.push(value);
          this._bufLen += value.byteLength;
          this._emit("data", value);
          // Wake one waiter if it can be satisfied.
          while (this._waiters.length) {
            const w = this._waiters[0];
            if (this._bufLen >= w.minBytes || w.deadline && Date.now() > w.deadline) {
              this._waiters.shift();
              w.resolve();
            } else break;
          }
        }
      }
    } catch (e) {
      // Stream errored / cancelled; quietly stop.
    }
  }

  // Block until at least 1 byte is available or timeout (ms) elapses.
  _awaitBytes(timeoutMs, minBytes = 1) {
    if (this._bufLen >= minBytes) return Promise.resolve();
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      const w = { resolve, deadline, minBytes };
      this._waiters.push(w);
      setTimeout(() => {
        const i = this._waiters.indexOf(w);
        if (i >= 0) {
          this._waiters.splice(i, 1);
          resolve();
        }
      }, timeoutMs);
    });
  }

  bytesAvailable() { return this._bufLen; }

  discardInBuffer() { this._buf = []; this._bufLen = 0; }

  // Pop up to n bytes from internal buffer (non-blocking).
  _popBytes(n) {
    const out = [];
    let remaining = n;
    while (remaining > 0 && this._buf.length) {
      const head = this._buf[0];
      if (head.byteLength <= remaining) {
        for (const b of head) out.push(b);
        remaining -= head.byteLength;
        this._bufLen -= head.byteLength;
        this._buf.shift();
      } else {
        for (let i = 0; i < remaining; i++) out.push(head[i]);
        this._buf[0] = head.subarray(remaining);
        this._bufLen -= remaining;
        remaining = 0;
      }
    }
    return Uint8Array.from(out);
  }

  // Read a single byte; returns -1 on timeout. Mirrors port.ReadByte behavior.
  async readByte(timeoutMs = 1000) {
    if (this._bufLen === 0) await this._awaitBytes(timeoutMs);
    if (this._bufLen === 0) return -1;
    return this._popBytes(1)[0];
  }

  async readExisting() {
    if (this._bufLen === 0) return "";
    const bytes = this._popBytes(this._bufLen);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }

  async writeBytes(bytes) {
    if (this._closed) return;
    await this._writer.write(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
  }

  async write(str) {
    await this.writeBytes(new TextEncoder().encode(str));
  }
}
