/**
 * Reads the files in a ZIP archive, such as a GitHub Actions artifact. Supports stored and
 * deflated entries without ZIP64, which is all a small artifact needs. Archives from forks are
 * untrusted, so sizes are checked against `maxBytes` before and after inflating.
 */

export class ZipError extends Error {}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_LENGTH = 22;
/** The EOCD record ends with a comment of at most 65,535 bytes. */
const EOCD_SEARCH = EOCD_MIN_LENGTH + 0xffff;

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export async function readZip(archive: Uint8Array, maxBytes: number): Promise<ZipEntry[]> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const eocd = findEocd(view);
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: ZipEntry[] = [];
  let total = 0;

  for (let index = 0; index < count; index++) {
    need(view, offset, 46);
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) throw new ZipError("Bad central directory entry");
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    need(view, offset + 46, nameLength);
    const name = decoder.decode(archive.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;

    if (flags & 0x1) throw new ZipError(`${name} is encrypted`);
    if (name.endsWith("/")) continue;
    total += size;
    if (size > maxBytes || total > maxBytes) throw new ZipError(`The archive holds more than ${maxBytes} bytes`);

    need(view, localOffset, 30);
    if (view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) throw new ZipError(`Bad local header for ${name}`);
    const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    need(view, start, compressedSize);
    const compressed = archive.subarray(start, start + compressedSize);

    let data: Uint8Array;
    if (method === 0) data = compressed;
    else if (method === 8) data = await inflate(compressed, size);
    else throw new ZipError(`${name} uses unsupported compression method ${method}`);
    if (data.length !== size) throw new ZipError(`${name} inflated to ${data.length} bytes, not ${size}`);
    entries.push({ name, data });
  }
  return entries;
}

function findEocd(view: DataView): number {
  const last = view.byteLength - EOCD_MIN_LENGTH;
  for (let offset = last; offset >= 0 && offset >= view.byteLength - EOCD_SEARCH; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset;
  }
  throw new ZipError("Not a ZIP archive");
}

function need(view: DataView, offset: number, length: number): void {
  if (offset < 0 || offset + length > view.byteLength) throw new ZipError("The archive is truncated");
}

/** Inflates raw deflate data, stopping as soon as it exceeds the declared size. */
async function inflate(compressed: Uint8Array, size: number): Promise<Uint8Array> {
  const stream = new Blob([compressed as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const output = new Uint8Array(size);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > size) {
      await reader.cancel();
      throw new ZipError(`An entry inflates to more than its declared ${size} bytes`);
    }
    output.set(value, length);
    length += value.length;
  }
  return output.subarray(0, length);
}
