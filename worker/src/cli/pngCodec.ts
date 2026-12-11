// Minimal zero-dependency PNG encoder & decoder using Node's built-in zlib.
// Supports 8-bit grayscale, RGB, and RGBA non-interlaced PNGs for headless CLI / agent tooling.

import * as zlib from 'zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Precomputed CRC32 table for PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    const crc = crc32(out.subarray(4, 8 + data.length));
    out.writeUInt32BE(crc, 8 + data.length);
    return out;
}

/** Encodes an RGBA Uint8ClampedArray into a valid PNG Buffer. */
export function encodePngRgba(width: number, height: number, rgba: Uint8ClampedArray): Buffer {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const dstRow = y * (stride + 1);
        raw[dstRow] = 0; // filter type None
        const srcRow = y * stride;
        for (let i = 0; i < stride; i++) {
            raw[dstRow + 1 + i] = rgba[srcRow + i];
        }
    }

    const compressed = zlib.deflateSync(raw, { level: 6 });
    return Buffer.concat([
        PNG_SIG,
        makeChunk('IHDR', ihdr),
        makeChunk('IDAT', compressed),
        makeChunk('IEND', Buffer.alloc(0)),
    ]);
}

function paeth(a: number, b: number, c: number): number {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

/** Decodes an 8-bit non-interlaced PNG Buffer (grayscale, grayscale+alpha, RGB, or RGBA) into RGBA ImageData. */
export function decodePngRgba(buf: Buffer): { width: number; height: number; data: Uint8ClampedArray } {
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
        throw new Error('Invalid PNG signature');
    }
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks: Buffer[] = [];
    let palette: Buffer | null = null;
    let trns: Buffer | null = null;

    let offset = 8;
    while (offset + 12 <= buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.toString('ascii', offset + 4, offset + 8);
        const data = buf.subarray(offset + 8, offset + 8 + len);
        offset += 12 + len;

        if (type === 'IHDR') {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            bitDepth = data[8];
            colorType = data[9];
            interlace = data[12];
        } else if (type === 'PLTE') {
            palette = data;
        } else if (type === 'tRNS') {
            trns = data;
        } else if (type === 'IDAT') {
            idatChunks.push(data);
        } else if (type === 'IEND') {
            break;
        }
    }

    if (bitDepth !== 8 || interlace !== 0) {
        throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, interlace=${interlace}); expected 8-bit non-interlaced PNG.`);
    }

    const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
    if (channels === 0) throw new Error(`Unsupported PNG colorType=${colorType}`);

    const raw = zlib.inflateSync(Buffer.concat(idatChunks));
    const bpp = channels;
    const stride = width * bpp;
    const recon = new Uint8Array(height * stride);

    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const srcOff = y * (stride + 1) + 1;
        const dstOff = y * stride;
        for (let i = 0; i < stride; i++) {
            const x = raw[srcOff + i];
            const a = i >= bpp ? recon[dstOff + i - bpp] : 0;
            const b = y > 0 ? recon[dstOff - stride + i] : 0;
            const c = y > 0 && i >= bpp ? recon[dstOff - stride + i - bpp] : 0;
            let v: number;
            switch (filter) {
                case 0: v = x; break;
                case 1: v = (x + a) & 0xff; break;
                case 2: v = (x + b) & 0xff; break;
                case 3: v = (x + ((a + b) >> 1)) & 0xff; break;
                case 4: v = (x + paeth(a, b, c)) & 0xff; break;
                default: throw new Error(`Unknown PNG filter ${filter}`);
            }
            recon[dstOff + i] = v;
        }
    }

    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        if (colorType === 6) {
            out[o] = recon[o];
            out[o + 1] = recon[o + 1];
            out[o + 2] = recon[o + 2];
            out[o + 3] = recon[o + 3];
        } else if (colorType === 2) {
            const s = i * 3;
            out[o] = recon[s];
            out[o + 1] = recon[s + 1];
            out[o + 2] = recon[s + 2];
            out[o + 3] = 255;
        } else if (colorType === 0) {
            const g = recon[i];
            out[o] = out[o + 1] = out[o + 2] = g;
            out[o + 3] = 255;
        } else if (colorType === 4) {
            const s = i * 2;
            const g = recon[s];
            out[o] = out[o + 1] = out[o + 2] = g;
            out[o + 3] = recon[s + 1];
        } else if (colorType === 3 && palette) {
            const idx = recon[i];
            out[o] = palette[idx * 3] ?? 0;
            out[o + 1] = palette[idx * 3 + 1] ?? 0;
            out[o + 2] = palette[idx * 3 + 2] ?? 0;
            out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
        }
    }

    return { width, height, data: out };
}
