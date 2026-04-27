// AT-command session over a SerialPort. Ports the meaningful pieces of
// RFDLib.IO.ATCommand.TClient and RFD.RFD900.TSession.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class ATSession {
  constructor(port) {
    this.port = port;
    this.echoes = true;
    this.terminator = "\r\n";
    this.timeout = 1000;
    this.mode = "INIT"; // INIT, TRANSPARENT, AT_COMMAND, BOOTLOADER, BOOTLOADER_X, UNKNOWN
    this.mainBaud = port.baudRate;
  }

  async _waitForToken(token, maxWaitMs) {
    const deadline = Date.now() + maxWaitMs;
    let acc = "";
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const b = await this.port.readByte(Math.min(remaining, 200));
      if (b === -1) continue;
      acc += String.fromCharCode(b);
      if (acc.includes(token)) return { ok: true, acc };
    }
    return { ok: false, acc };
  }

  async _readUntilTerminator(maxWaitMs) {
    return this._waitForToken(this.terminator, maxWaitMs);
  }

  async _eliminateEcho(complete) {
    if (!this.echoes) return true;
    const deadline = Date.now() + this.timeout;
    for (let i = 0; i < complete.length; i++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const b = await this.port.readByte(Math.min(remaining, 200));
      if (b === -1) return false;
      if (String.fromCharCode(b) !== complete[i]) {
        // Sometimes the modem doesn't echo cleanly; bail and treat the byte as part of response.
        return false;
      }
    }
    return true;
  }

  async doQuery(command, waitForTerminator = true) {
    const complete = command + this.terminator;
    this.port.discardInBuffer();
    await this.port.write(complete);
    const echoed = await this._eliminateEcho(complete);
    if (!echoed) return "";
    if (waitForTerminator) {
      const r = await this._readUntilTerminator(this.timeout);
      return r.acc.split(this.terminator)[0];
    }
    const r = await this._waitForToken("___never___", this.timeout);
    return r.acc;
  }

  async doCommand(command) {
    const r = await this.doQuery(command, true);
    return r.includes("OK");
  }

  async doQueryMultiline(command, totalTimeoutMs = 1500) {
    const complete = command + this.terminator;
    this.port.discardInBuffer();
    await this.port.write(complete);
    const echoed = await this._eliminateEcho(complete);
    if (!echoed) return "";
    let out = "";
    const overall = Date.now() + totalTimeoutMs;
    let lineDeadline = Date.now() + this.timeout;
    let line = "";
    while (Date.now() < overall) {
      const remaining = Math.min(lineDeadline - Date.now(), overall - Date.now());
      if (remaining <= 0) break;
      const b = await this.port.readByte(Math.min(remaining, 200));
      if (b === -1) {
        if (line.length === 0) break;
        out += line; line = "";
        lineDeadline = Date.now() + 500;
        continue;
      }
      line += String.fromCharCode(b);
      if (line.endsWith(this.terminator)) {
        out += line; line = "";
        lineDeadline = Date.now() + 500;
      }
    }
    if (line) out += line;
    return out;
  }

  // ---- mode handling ----

  async _isInBootloaderXMode() {
    const prevBaud = this.port.baudRate;
    await this.port.setBaudRate(57600);
    await sleep(150);
    await this.port.write("U");
    await sleep(150);
    await this.port.write("\r\n");
    await sleep(150);
    this.port.discardInBuffer();
    await this.port.write("CHIPID\r\n");
    const r = await this._waitForToken("RFD", 250);
    if (r.ok) return true;
    await this.port.setBaudRate(prevBaud);
    return false;
  }

  async _tryEscapeFromTransparent() {
    await sleep(1500);
    this.port.discardInBuffer();
    await this.port.write("+++");
    const r = await this._waitForToken("OK\r\n", 1800);
    return r.ok;
  }

  async determineMode() {
    this.port.discardInBuffer();
    await this.port.write("\r\n");
    await sleep(80);
    await this.port.write("ATI\r\n");
    let r = await this._waitForToken("RFD", 500);
    if (r.ok) return "AT_COMMAND";
    if (await this._tryEscapeFromTransparent()) return "AT_COMMAND";
    if (await this._tryEscapeFromTransparent()) return "AT_COMMAND";
    if (await this._isInBootloaderXMode()) return "BOOTLOADER_X";
    return "UNKNOWN";
  }

  async getMode() {
    if (this.mode === "INIT") this.mode = await this.determineMode();
    return this.mode;
  }

  async putIntoATCommandMode() {
    const m = await this.getMode();
    if (m === "AT_COMMAND") return m;
    if (m === "TRANSPARENT") return this.putIntoATCommandModeAssumingTransparent();
    if (m === "BOOTLOADER_X") {
      await sleep(80);
      await this.port.write("\r\n");
      await sleep(80);
      await this.port.write("RESET\r\n");
      await sleep(80);
      await this.port.setBaudRate(this.mainBaud);
      this.mode = "INIT";
      return this.getMode();
    }
    return m;
  }

  async putIntoATCommandModeAssumingTransparent() {
    await sleep(1500);
    this.port.discardInBuffer();
    await this.port.write("+++");
    const r = await this._waitForToken("OK\r\n", 3000);
    if (r.ok) { this.mode = "AT_COMMAND"; return "AT_COMMAND"; }
    this.mode = "INIT";
    return this.putIntoATCommandMode();
  }

  async putIntoTransparentMode() {
    if ((await this.getMode()) === "TRANSPARENT") return "TRANSPARENT";
    if ((await this.putIntoATCommandMode()) === "AT_COMMAND") {
      await this.port.write("\r\nATO\r\n");
      await sleep(120);
      this.mode = "TRANSPARENT";
      return "TRANSPARENT";
    }
    return "UNKNOWN";
  }

  assumeMode(mode) { this.mode = mode; }

  // ---- high-level helpers ----

  async getATI5QueryViaATI10(remote = false) {
    const prefix = (remote ? "RTI10:" : "ATI10:");
    let out = "";
    for (let i = 0; i < 200; i++) {
      const line = await this.doQuery(prefix + i, true);
      const lower = line.toLowerCase();
      if (lower.includes("error") || line.length === 0) return null;
      if (lower.includes("eof") || !line.includes("=")) break;
      out += line + "\r\n";
    }
    return out;
  }
}

export const _sleep = sleep;
