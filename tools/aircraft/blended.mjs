// ═══════════════════════════════════════════════════════════════
// Airframes exported as "blended": a material with alphaMode BLEND at full opacity (its see-through parts, if it has
// any, are in the texture's alpha). three.js draws such a mesh in the transparent pass without writing depth, so the
// jet's own far side shows through its near side from some angles, and whatever is drawn after it by depth (clouds,
// haze, the sea's reflections) is drawn over it: a see-through aircraft. This tool finds them and repairs the file.
//
//   node tools/aircraft/blended.mjs                    report on every models/aircraft/*.glb, models/f16.glb, f2.glb
//   node tools/aircraft/blended.mjs --fix typhoon a10  rewrite those files (models/aircraft/<name>.glb) in place
//   node tools/aircraft/blended.mjs --fix mq9:opaque   the same, but never split: the whole material becomes OPAQUE
//                                                      (stores the game strips by material name must keep one name)
//   node tools/aircraft/blended.mjs --fix b737:solid=WingbodyLights1Mtl   make that see-through material solid (a
//                                                      lens or a window with nothing behind it: you saw the sky)
//
// For each such material the texture's alpha is read (PNG; a JPEG has none) at every triangle that uses it:
//   · no triangle see-through                  → the material becomes OPAQUE
//   · some see-through (a canopy painted into the skin's texture: the Typhoon) → those triangles move to a copy of
//     the material named <name>_Glass (BLEND, as before), the rest become OPAQUE
//   · only fully cut-out texels (alpha 0 / 1)  → MASK (alpha test), nothing blended
// Nothing else in the file changes (same vertices, same order of everything): the triangles are only shared out
// between two index lists. tests/airframes.test.mjs keeps the files this way.
// ═══════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const ROOT = new URL('../../models/', import.meta.url).pathname;

// ── a GLB as { json, bin } and back ──
export function readGlb(buf) {
    const jsonLen = buf.readUInt32LE(12);
    const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
    const binStart = 20 + jsonLen;
    const binLen = binStart < buf.length ? buf.readUInt32LE(binStart) : 0;
    return { json, bin: Buffer.from(buf.subarray(binStart + 8, binStart + 8 + binLen)) };
}
export function writeGlb({ json, bin }) {
    const pad4 = (b, fill) => { const p = (4 - (b.length % 4)) % 4; return p ? Buffer.concat([b, Buffer.alloc(p, fill)]) : b; };
    const b = pad4(bin, 0);
    json.buffers[0].byteLength = b.length;
    const js = pad4(Buffer.from(JSON.stringify(json)), 0x20);
    const out = Buffer.alloc(12 + 8 + js.length + 8 + b.length);
    out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
    out.writeUInt32LE(js.length, 12); out.writeUInt32LE(0x4e4f534a, 16); js.copy(out, 20);
    out.writeUInt32LE(b.length, 20 + js.length); out.writeUInt32LE(0x004e4942, 24 + js.length); b.copy(out, 28 + js.length);
    return out;
}

// ── a PNG's alpha channel: { w, h, a: Uint8Array } (null when it has none) ──
export function pngAlpha(buf) {
    if (buf.readUInt32BE(0) !== 0x89504e47) return null;
    let o = 8, w = 0, h = 0, depth = 8, type = 6, interlace = 0, trns = null;
    const idat = [];
    while (o < buf.length) {
        const len = buf.readUInt32BE(o), tag = buf.toString('latin1', o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
        if (tag === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; interlace = d[12]; }
        else if (tag === 'IDAT') idat.push(d);
        else if (tag === 'tRNS') trns = d;
        else if (tag === 'IEND') break;
        o += 12 + len;
    }
    if (interlace) throw new Error('interlaced PNG');
    if (type === 2 || type === 0) return null; // (RGB / grey without alpha; a tRNS colour key is not used by these files)
    if (type === 3 && !trns) return null;
    const ch = type === 6 ? 4 : type === 4 ? 2 : 1, bpc = depth / 8;
    if (depth < 8) throw new Error('PNG depth ' + depth);
    const bpp = ch * bpc, stride = w * bpp;
    const raw = inflateSync(Buffer.concat(idat));
    const cur = Buffer.alloc(stride), prev = Buffer.alloc(stride);
    const a = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        for (let i = 0; i < stride; i++) {
            const left = i >= bpp ? cur[i - bpp] : 0, up = prev[i], ul = i >= bpp ? prev[i - bpp] : 0;
            let p = 0;
            if (f === 1) p = left; else if (f === 2) p = up; else if (f === 3) p = (left + up) >> 1;
            else if (f === 4) { const pa = Math.abs(up - ul), pb = Math.abs(left - ul), pc = Math.abs(left + up - 2 * ul); p = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul; }
            cur[i] = (line[i] + p) & 255;
        }
        for (let x = 0; x < w; x++) a[y * w + x] = type === 3 ? (cur[x] < trns.length ? trns[cur[x]] : 255) : cur[x * bpp + (ch - 1) * bpc];
        cur.copy(prev);
    }
    return { w, h, a };
}

// ── accessors ──
const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const NUM = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function accessor({ json, bin }, i) {
    const acc = json.accessors[i], bv = json.bufferViews[acc.bufferView], [T, size] = COMP[acc.componentType], n = NUM[acc.type];
    const off = (bv.byteOffset || 0) + (acc.byteOffset || 0), stride = bv.byteStride || size * n;
    const out = new (acc.componentType === 5126 ? Float32Array : Uint32Array)(acc.count * n);
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const get = { 5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }[acc.componentType];
    for (let k = 0; k < acc.count; k++) for (let c = 0; c < n; c++) {
        let v = dv[get](off + k * stride + c * size, true);
        if (acc.normalized) v = v / (acc.componentType === 5121 ? 255 : 65535);
        out[k * n + c] = v;
    }
    return out;
}

// a material's base texture alpha (null: none), and how see-through each triangle of a primitive is with it
function textureAlpha(glb, mat) {
    const t = mat.pbrMetallicRoughness && mat.pbrMetallicRoughness.baseColorTexture;
    if (!t) return null;
    const img = glb.json.images[glb.json.textures[t.index].source];
    if (img.mimeType !== 'image/png' || img.bufferView == null) return null;
    const bv = glb.json.bufferViews[img.bufferView];
    return pngAlpha(glb.bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength));
}
// per triangle: the lowest and mean alpha over seven points of it
function triangleAlpha(glb, prim, tex, texCoord = 0) {
    const idx = accessor(glb, prim.indices), uv = accessor(glb, prim.attributes['TEXCOORD_' + texCoord]);
    const at = (u, v) => {
        const x = Math.min(tex.w - 1, Math.max(0, Math.floor((u - Math.floor(u)) * tex.w))), y = Math.min(tex.h - 1, Math.max(0, Math.floor((v - Math.floor(v)) * tex.h)));
        return tex.a[y * tex.w + x];
    };
    const W = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]];
    const n = idx.length / 3, min = new Uint8Array(n), mean = new Uint8Array(n);
    for (let t = 0; t < n; t++) {
        const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
        let lo = 255, sum = 0;
        for (const [wa, wb, wc] of W) {
            const v = at(uv[a * 2] * wa + uv[b * 2] * wb + uv[c * 2] * wc, uv[a * 2 + 1] * wa + uv[b * 2 + 1] * wb + uv[c * 2 + 1] * wc);
            if (v < lo) lo = v; sum += v;
        }
        min[t] = lo; mean[t] = sum / W.length;
    }
    return { idx, min, mean };
}

// Blended-at-full-opacity materials of a file: [{ index, name, tris, glass (triangles), cut, tex }] and, with fix, the
// repair. Returns the report rows.
export function blendedSolids(glb, fix = false, noSplit = false) {
    const { json } = glb;
    const rows = [];
    const nMat = json.materials.length;
    for (let mi = 0; mi < nMat; mi++) {
        const mat = json.materials[mi];
        const alpha = mat.pbrMetallicRoughness && mat.pbrMetallicRoughness.baseColorFactor ? mat.pbrMetallicRoughness.baseColorFactor[3] : 1;
        if (mat.alphaMode !== 'BLEND' || alpha < 0.99 || /_Glass$/.test(mat.name || '')) continue;
        const tex = textureAlpha(glb, mat);
        const tc = (mat.pbrMetallicRoughness.baseColorTexture && mat.pbrMetallicRoughness.baseColorTexture.texCoord) || 0;
        const row = { index: mi, name: mat.name, tris: 0, glass: 0, cut: 0, hasAlpha: !!tex, action: '' };
        const split = [];
        for (const mesh of json.meshes) for (const prim of mesh.primitives) {
            if (prim.material !== mi) continue;
            const n = json.accessors[prim.indices].count / 3;
            row.tris += n;
            if (!tex) continue;
            const ta = triangleAlpha(glb, prim, tex, tc);
            // see-through: most of the triangle well under opaque (a soft edge texel or two doesn't count)
            const glass = [], solid = [];
            for (let t = 0; t < n; t++) {
                if (ta.mean[t] < 232) { glass.push(t); if (ta.mean[t] < 8) row.cut++; } else solid.push(t);
            }
            row.glass += glass.length;
            split.push({ mesh, prim, ta, glass, solid });
        }
        row.action = !row.glass || noSplit ? 'OPAQUE' : row.cut === row.glass ? 'MASK' : 'OPAQUE + ' + (mat.name || 'material') + '_Glass';
        rows.push(row);
        if (!fix) continue;
        if (!row.glass || noSplit) { delete mat.alphaMode; continue; }
        if (row.cut === row.glass) { mat.alphaMode = 'MASK'; mat.alphaCutoff = 0.5; continue; }
        // the see-through triangles to a copy of the material, the rest opaque
        const glassMat = JSON.parse(JSON.stringify(mat));
        glassMat.name = (mat.name || 'material') + '_Glass';
        delete mat.alphaMode;
        const gi = json.materials.push(glassMat) - 1;
        for (const { mesh, prim, ta, glass, solid } of split) {
            if (!glass.length) continue;
            const addIndices = (tris) => {
                const max = json.accessors[prim.attributes.POSITION].count;
                const T = max > 65535 ? Uint32Array : Uint16Array, arr = new T(tris.length * 3);
                tris.forEach((t, k) => { arr[k * 3] = ta.idx[t * 3]; arr[k * 3 + 1] = ta.idx[t * 3 + 1]; arr[k * 3 + 2] = ta.idx[t * 3 + 2]; });
                const pad = (4 - (glb.bin.length % 4)) % 4;
                const byteOffset = glb.bin.length + pad;
                glb.bin = Buffer.concat([glb.bin, Buffer.alloc(pad), Buffer.from(arr.buffer)]);
                const bv = json.bufferViews.push({ buffer: 0, byteOffset, byteLength: arr.byteLength, target: 34963 }) - 1;
                return json.accessors.push({ bufferView: bv, componentType: max > 65535 ? 5125 : 5123, count: arr.length, type: 'SCALAR' }) - 1;
            };
            const glassPrim = { ...prim, attributes: { ...prim.attributes }, indices: addIndices(glass), material: gi };
            if (solid.length) { prim.indices = addIndices(solid); mesh.primitives.push(glassPrim); }
            else { prim.indices = glassPrim.indices; prim.material = gi; }
        }
    }
    return rows;
}

export function aircraftFiles() {
    return ['f16.glb', 'f2.glb', ...readdirSync(ROOT + 'aircraft').filter(f => f.endsWith('.glb')).sort().map(f => 'aircraft/' + f)];
}

function fileOfName(n) { return (n === 'f16' || n === 'f2' ? n : 'aircraft/' + n) + '.glb'; }

if (import.meta.url === `file://${process.argv[1]}`) {
    const args = process.argv.slice(2), fix = args[0] === '--fix';
    const names = fix ? args.slice(1) : [];
    const whole = new Set(names.filter(n => n.endsWith(':opaque')).map(n => n.split(':')[0]));
    const solid = new Map(names.filter(n => n.includes(':solid=')).map(n => [fileOfName(n.split(':')[0]), n.split('=')[1]]));
    const fileOf = fileOfName;
    const files = fix ? names.map(n => fileOf(n.split(':')[0])) : aircraftFiles();
    let found = 0;
    for (const f of files) {
        const glb = readGlb(readFileSync(ROOT + f));
        const rows = blendedSolids(glb, fix, [...whole].some(n => fileOf(n) === f));
        if (solid.has(f)) {
            const m = glb.json.materials.find(x => x.name === solid.get(f));
            if (!m) throw new Error(`${f}: no material ${solid.get(f)}`);
            delete m.alphaMode;
            if (m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorFactor) m.pbrMetallicRoughness.baseColorFactor[3] = 1;
            rows.push({ name: m.name, tris: '', hasAlpha: false, action: 'OPAQUE (was see-through)' });
        }
        for (const r of rows) {
            found++;
            console.log(`${f.padEnd(24)} ${String(r.name).padEnd(22)} ${String(r.tris).padStart(6)} triangles, ${r.hasAlpha ? `${r.glass} see-through (${r.cut} cut out)` : 'no alpha in its texture'} → ${r.action}${fix ? '  (written)' : ''}`);
        }
        if (fix && rows.length) writeFileSync(ROOT + f, writeGlb(glb));
    }
    if (!found) console.log('no blended-at-full-opacity materials');
}
