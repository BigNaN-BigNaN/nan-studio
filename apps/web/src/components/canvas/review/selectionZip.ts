// Store without compression. One browser download also works when multiple downloads are blocked.
const crcTable = Uint32Array.from({ length: 256 }, (_, v) => {
  for (let i = 0; i < 8; i++) v = (v >>> 1) ^ (v & 1 ? 0xedb88320 : 0);
  return v;
});
function record(size: number, signature: number) {
  const v = new DataView(new ArrayBuffer(size));
  const word = (at: number, n: number) => v.setUint16(at, n, true);
  const long = (at: number, n: number) => v.setUint32(at, n, true);
  long(0, signature);
  return { word, long, bytes: v.buffer };
}
export function selectionZip(items: readonly { name: string; bytes: Uint8Array }[]) {
  const data: BlobPart[] = [],
    directory: BlobPart[] = [];
  let offset = 0,
    length = 0;
  const names = new Set<string>();
  for (const item of items) {
    const base =
      item.name
        .split(/[\\/]/)
        .pop()
        ?.replace(/[<>:"|?*]/g, '_')
        .replace(/^\.+$/, '') || '附件';
    let unique = base;
    for (let i = 2; names.has(unique.toLowerCase()); i++) unique = i + '-' + base;
    names.add(unique.toLowerCase());
    const name = new TextEncoder().encode(unique);
    const bytes = Uint8Array.from(item.bytes);
    if (
      name.length > 65535 ||
      items.length > 65535 ||
      offset + bytes.length + length + 76 + 2 * name.length >= 0xffffffff
    )
      throw Error('文件过多或过大，请分批下载');
    let crc = -1;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
    const local = record(30, 0x04034b50),
      central = record(46, 0x02014b50);
    local.word(4, 20);
    local.word(6, 2048);
    local.word(12, 33);
    local.long(14, ~crc);
    local.long(18, bytes.length);
    local.long(22, bytes.length);
    local.word(26, name.length);
    central.word(4, 20);
    new Uint8Array(central.bytes).set(new Uint8Array(local.bytes, 4), 6);
    central.long(42, offset);
    data.push(local.bytes, name, bytes);
    directory.push(central.bytes, name);
    offset += 30 + name.length + bytes.length;
    length += 46 + name.length;
  }
  const end = record(22, 0x06054b50);
  end.word(8, items.length);
  end.word(10, items.length);
  end.long(12, length);
  end.long(16, offset);
  return new Blob([...data, ...directory, end.bytes], { type: 'application/zip' });
}
