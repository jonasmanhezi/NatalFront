import zlib from "node:zlib";

/** Gera um .zip em pedaços, um arquivo por vez. entries: [{ path, updated }], read(path) => Buffer */
export async function* zipStream(entries, read) {
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const data = await read(e.path);
    const body = zlib.deflateRawSync(data);
    const name = Buffer.from(e.path);
    const d = new Date(e.updated);
    const h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0);
    h.writeUInt16LE(0x0800, 2); // nomes em UTF-8
    h.writeUInt16LE(8, 4);
    h.writeUInt16LE((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), 6);
    h.writeUInt16LE(((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(), 8);
    h.writeUInt32LE(zlib.crc32(data), 10);
    h.writeUInt32LE(body.length, 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("504b0304", "hex"), h, name]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from("504b01021400", "hex"), h, tail, name]));
    offset += local.length + body.length;
    yield local;
    yield body;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  yield dir;
  yield end;
}
