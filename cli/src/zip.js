// @ts-check
// A small zip writer: local file headers, a central directory, deflate (or
// store when deflate doesn't help), the UTF-8 name flag and Unix mode bits.
// No zip64, so an archive stays under 4 GB and 65535 entries; callers cap it
// lower than that anyway.

import { deflateRawSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} data */
export function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** @param {Date} d */
function dosTime(d) {
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  };
}

const UTF8 = 0x0800;
const MAX_ENTRIES = 0xffff;

export class ZipTooLarge extends Error {}

export class ZipWriter {
  /** @param {{maxBytes?: number}} [opts] */
  constructor(opts = {}) {
    this.maxBytes = opts.maxBytes ?? 0xffffffff - 1024 * 1024;
    /** @type {Buffer[]} */
    this.chunks = [];
    /** @type {Buffer[]} */
    this.central = [];
    this.offset = 0;
    this.count = 0;
  }

  /**
   * @param {string} name path inside the zip, forward slashes, no leading slash
   * @param {Buffer} data
   * @param {{mode?: number, mtime?: Date}} [opts] mode: permission bits (0o644 by default)
   */
  add(name, data, opts = {}) {
    if (this.count >= MAX_ENTRIES) throw new ZipTooLarge(`more than ${MAX_ENTRIES} files`);
    const nameBuf = Buffer.from(name, 'utf8');
    const deflated = deflateRawSync(data, { level: 6 });
    const store = deflated.length >= data.length;
    const body = store ? data : deflated;
    const method = store ? 0 : 8;
    const crc = crc32(data);
    const { date, time } = dosTime(opts.mtime ?? new Date());
    const mode = 0o100000 | ((opts.mode ?? 0o644) & 0o7777);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, zip 2.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(UTF8, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk
    cd.writeUInt16LE(0, 36); // internal attributes
    cd.writeUInt32LE((mode << 16) >>> 0, 38);
    cd.writeUInt32LE(this.offset, 42);

    const added = local.length + nameBuf.length + body.length;
    const centralSize = this.central.reduce((n, b) => n + b.length, 0) + cd.length + nameBuf.length;
    if (this.offset + added + centralSize + 22 > this.maxBytes) {
      throw new ZipTooLarge(`the zip would be larger than ${this.maxBytes} bytes`);
    }
    this.chunks.push(local, nameBuf, body);
    this.central.push(cd, nameBuf);
    this.offset += added;
    this.count++;
  }

  /** @returns {Buffer} the whole archive */
  finish() {
    const cd = Buffer.concat(this.central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(this.offset, 16);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([...this.chunks, cd, end]);
  }
}
