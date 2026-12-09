// ----- minimal ZIP (stored, no compression: audio is already compressed) -----
const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = ~0; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }
export function makeZip(files) {
    const enc = new TextEncoder(), parts = [], central = [];
    let off = 0, csz = 0;
    files.forEach((f) => {
        const nm = enc.encode(f.name), crc = crc32(f.data), sz = f.data.length;
        const h = new DataView(new ArrayBuffer(30));
        h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
        h.setUint16(12, 0x21, true); h.setUint32(14, crc, true); h.setUint32(18, sz, true); h.setUint32(22, sz, true); h.setUint16(26, nm.length, true);
        parts.push(h.buffer, nm, f.data);
        const c = new DataView(new ArrayBuffer(46));
        c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
        c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, sz, true); c.setUint32(24, sz, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
        central.push(c.buffer, nm);
        csz += 46 + nm.length;
        off += 30 + nm.length + sz;
    });
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csz, true); e.setUint32(16, off, true);
    return new Blob([...parts, ...central, e.buffer], { type: "application/zip" });
}
export async function readZip(blob) {
    const buf = await blob.arrayBuffer(), dv = new DataView(buf), u8 = new Uint8Array(buf);
    let e = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error("that isn’t a valid zip file");
    const n = dv.getUint16(e + 10, true), dec = new TextDecoder(), out = {};
    let p = dv.getUint32(e + 16, true);
    for (let i = 0; i < n; i++) {
        if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("the zip file is corrupt");
        const method = dv.getUint16(p + 10, true), csz = dv.getUint32(p + 20, true);
        const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
        const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
        const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
        let data = u8.subarray(start, start + csz);
        if (method === 8) data = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
        else if (method !== 0) throw new Error("unsupported zip compression");
        out[name] = data;
        p += 46 + nl + xl + cl;
    }
    return out;
}
