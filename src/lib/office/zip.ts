// A zip file written as it goes: each file's bytes are compressed and passed on as they come, so a
// large download never sits in memory whole. Deflate; a data descriptor after each file (its size
// and checksum are known only at its end); UTF-8 names. Each file and the whole archive stay under
// 4 GB (no zip64), which is far more than a league keeps.
import * as zlib from 'node:zlib';

export interface ZipFile {
  name: string;
  /** the file's contents, a piece at a time (text is written as UTF-8) */
  data: AsyncIterable<string | Uint8Array> | Iterable<string | Uint8Array>;
}

const LIMIT = 0xffffffff;
const FLAGS = 0x0808; // sizes in a data descriptor; UTF-8 names
const DEFLATE = 8;

let table: Uint32Array | null = null;
/** CRC-32, carried on from `prev`: Node's own where it has one (22.2+), this table otherwise. */
export function crc32(data: Uint8Array, prev = 0): number {
  const native = (zlib as { crc32?: (d: Uint8Array, v?: number) => number }).crc32;
  if (native) return native(data, prev) >>> 0;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = ~prev >>> 0;
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** A date and time as zip headers keep them (MS-DOS format, two-second steps), from UTC. */
function dosTime(d: Date): { time: number; date: number } {
  const y = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

const bytes = (chunk: string | Uint8Array): Buffer =>
  typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);

/**
 * The bytes of a zip holding these files, in order. Each piece of a file is deflated on its own
 * and ends with a sync flush, so the pieces join into one deflate stream that a final empty block
 * closes: memory stays at about one piece.
 */
export async function* zipStream(files: AsyncIterable<ZipFile> | Iterable<ZipFile>, when = new Date()): AsyncGenerator<Buffer> {
  const { time, date } = dosTime(when);
  const central: Buffer[] = [];
  let offset = 0;
  let count = 0;
  for await (const f of files) {
    const name = Buffer.from(f.name.replace(/^\/+/, ''), 'utf8');
    const start = offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(DEFLATE, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt16LE(name.length, 26);
    yield Buffer.concat([local, name]);
    offset += 30 + name.length;

    let crc = 0;
    let size = 0;
    let csize = 0;
    for await (const chunk of f.data) {
      const raw = bytes(chunk);
      if (!raw.length) continue;
      crc = crc32(raw, crc);
      size += raw.length;
      const out = zlib.deflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
      csize += out.length;
      offset += out.length;
      yield out;
    }
    const last = zlib.deflateRawSync(Buffer.alloc(0));
    csize += last.length;
    offset += last.length;
    if (size > LIMIT || offset > LIMIT) throw new Error('The archive is too large (over 4 GB).');
    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0);
    desc.writeUInt32LE(crc, 4);
    desc.writeUInt32LE(csize, 8);
    desc.writeUInt32LE(size, 12);
    yield Buffer.concat([last, desc]);
    offset += 16;

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(FLAGS, 8);
    c.writeUInt16LE(DEFLATE, 10);
    c.writeUInt16LE(time, 12);
    c.writeUInt16LE(date, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(csize, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(start, 42);
    central.push(c, name);
    if (++count > 0xffff) throw new Error('Too many files for one archive.');
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([cd, end]);
}

/** A stream for a Response: pulls the next piece only when the download wants it; a cancelled download stops the work. */
export function toReadableStream(it: AsyncGenerator<Uint8Array>, onError?: (err: unknown) => void): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await it.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        onError?.(err);
        controller.error(err);
      }
    },
    async cancel() {
      await it.return(undefined);
    },
  });
}
