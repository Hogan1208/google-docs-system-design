'use strict';
/*
 * A small, dependency-free WebSocket server (RFC 6455) — enough to be real, small enough to read:
 *   • HTTP/1.1 Upgrade handshake: Sec-WebSocket-Accept = base64(sha1(key + GUID))
 *   • frame parser: FIN, opcodes (text / binary / close / ping / pong / continuation), 7/16/64-bit lengths,
 *     client→server frames MUST be masked (4-byte XOR key), fragmented messages are reassembled
 *   • server→client frames are unmasked; ping every `pingMs`, connection terminated if two pongs are missed
 *   • close handshake with status code + reason
 * Open DevTools → Network → WS on the editor page to see these frames.
 */
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP = { CONT: 0x0, TEXT: 0x1, BIN: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa };
const MAX_MESSAGE = 1 << 20; // 1 MiB

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode; // FIN + opcode, no mask (server → client)
  return Buffer.concat([header, payload]);
}

class WsConnection extends EventEmitter {
  constructor(socket, req, opts = {}) {
    super();
    this.socket = socket;
    this.req = req;
    this.url = new URL(req.url, 'http://x');
    this.buf = Buffer.alloc(0);
    this.frag = null; // {opcode, chunks[], size}
    this.open = true;
    this.closeSent = false;
    this.missedPongs = 0;
    this.stats = { framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0 };
    socket.setNoDelay(true);
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._finish(1006, 'socket closed'));
    socket.on('error', () => this._finish(1006, 'socket error'));
    const pingMs = opts.pingMs || 10000;
    this.pingTimer = setInterval(() => {
      if (this.missedPongs >= 2) return this.terminate();
      this.missedPongs++;
      this._write(OP.PING, Buffer.from('hb'));
    }, pingMs);
    this.pingTimer.unref();
  }

  _onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    this.stats.bytesIn += d.length;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) return this.close(1009, 'message too big');
        len = Number(big);
        off = 10;
      }
      if (!masked) return this.close(1002, 'client frames must be masked');
      if (len > MAX_MESSAGE) return this.close(1009, 'message too big');
      if (this.buf.length < off + 4 + len) return; // wait for the rest of the frame
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      this.stats.framesIn++;
      this._onFrame(fin, opcode, payload);
      if (!this.open) return;
    }
  }

  _onFrame(fin, opcode, payload) {
    switch (opcode) {
      case OP.PING:
        return this._write(OP.PONG, payload);
      case OP.PONG:
        this.missedPongs = 0;
        return;
      case OP.CLOSE: {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        if (!this.closeSent) this._sendClose(code === 1005 ? 1000 : code, '');
        this.socket.end();
        return this._finish(code, reason);
      }
      case OP.TEXT:
      case OP.BIN:
        if (this.frag) return this.close(1002, 'new message inside a fragmented one');
        if (fin) return this._message(opcode, payload);
        this.frag = { opcode, chunks: [payload], size: payload.length };
        return;
      case OP.CONT:
        if (!this.frag) return this.close(1002, 'unexpected continuation frame');
        this.frag.chunks.push(payload);
        this.frag.size += payload.length;
        if (this.frag.size > MAX_MESSAGE) return this.close(1009, 'message too big');
        if (fin) {
          const f = this.frag;
          this.frag = null;
          this._message(f.opcode, Buffer.concat(f.chunks));
        }
        return;
      default:
        return this.close(1002, 'unknown opcode');
    }
  }

  _message(opcode, payload) {
    if (opcode === OP.BIN) return this.close(1003, 'text frames only');
    this.emit('message', payload.toString('utf8'));
  }

  _write(opcode, payload) {
    if (!this.open || this.socket.destroyed) return false;
    const frame = encodeFrame(opcode, payload);
    this.stats.framesOut++;
    this.stats.bytesOut += frame.length;
    this.socket.write(frame);
    return true;
  }

  send(text) {
    return this._write(OP.TEXT, Buffer.from(typeof text === 'string' ? text : JSON.stringify(text), 'utf8'));
  }

  _sendClose(code, reason) {
    this.closeSent = true;
    const r = Buffer.from(String(reason || '').slice(0, 120), 'utf8');
    const p = Buffer.alloc(2 + r.length);
    p.writeUInt16BE(code, 0);
    r.copy(p, 2);
    this._write(OP.CLOSE, p);
  }

  /** Polite close: send a close frame, give the peer 1 s to answer, then drop the TCP connection. */
  close(code = 1000, reason = '') {
    if (!this.open) return;
    if (!this.closeSent) this._sendClose(code, reason);
    const t = setTimeout(() => this.socket.destroy(), 1000);
    t.unref();
    this._finish(code, reason);
  }

  terminate() {
    this.socket.destroy();
    this._finish(1006, 'terminated');
  }

  _finish(code, reason) {
    if (!this.open) return;
    this.open = false;
    clearInterval(this.pingTimer);
    this.emit('close', code, reason);
  }
}

/**
 * Attach a WebSocket endpoint to an http.Server.  onConnection(ws) is called for every accepted socket on `path`.
 */
function attachWebSocket(server, path, onConnection, opts = {}) {
  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://x');
    const key = req.headers['sec-websocket-key'];
    if (url.pathname !== path || (req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
    );
    onConnection(new WsConnection(socket, req, opts));
  });
}

module.exports = { attachWebSocket, WsConnection, acceptKey, encodeFrame, OP };
