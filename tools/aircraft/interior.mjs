// ═══════════════════════════════════════════════════════════════
// A cockpit for a model that has none under its canopy. Some airframes are an open shell with glass over the hole:
// you look in through the canopy and out through the (one-sided) belly, straight to the sky or the ground. This adds,
// to the model file itself, what should be there to see: a dark tub hung from the canopy's sill, an ejection seat and
// a pilot (helmet, shoulders) with his head at the type's eye point.
//
//   node tools/aircraft/interior.mjs rafale          (writes models/aircraft/rafale.glb in place; run once)
//
// The tub follows the glass: along the canopy's length, the glass's lowest edge on either side is the sill; the tub's
// walls drop from just inside it to a floor a little narrower, deep in the middle and shallow at both ends (it stays
// inside the fuselage). Three materials are added: Tub_Interior, Pilot_Seat, Pilot_Suit, Pilot_Helmet (the game's
// liveries leave pilot / seat / helmet alone). Running it again on a file that has them is refused.
// tests/airframes.test.mjs checks the result (a tub under the glass, the pilot's head at the eye, inside the skin).
// ═══════════════════════════════════════════════════════════════
import '../../tests/helpers/setup.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { readGlb, writeGlb } from './blended.mjs';

const THREE = await import('three');
const { mergeGeometries } = await import('three/addons/utils/BufferGeometryUtils.js');
const { MODEL_FILES } = await import('../../src/models.js');
const { AIRCRAFT } = await import('../../src/config.js');
const ROOT = new URL('../../models/', import.meta.url).pathname;

const id = process.argv[2];
if (!id || !MODEL_FILES[id]) { console.error('usage: node tools/aircraft/interior.mjs <type>'); process.exit(1); }
const info = MODEL_FILES[id], spec = AIRCRAFT[id];
if (info.rot && info.rot.some(v => v)) throw new Error('a rotated file: not handled');
const file = ROOT + info.file;
const glb = readGlb(readFileSync(file));
const { json } = glb;
if (json.materials.some(m => m.name === 'Tub_Interior')) { console.error(id + ' already has an interior'); process.exit(1); }
if (json.nodes.some(n => n.matrix || n.rotation || n.scale || n.translation)) throw new Error('nodes with transforms: not handled');

// ── the file's vertices ──
const vec3 = (acc) => {
    const a = json.accessors[acc], bv = json.bufferViews[a.bufferView], off = (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || 12;
    const out = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = glb.bin.readFloatLE(off + i * stride + c * 4);
    return out;
};
const indices = (acc) => {
    const a = json.accessors[acc], bv = json.bufferViews[a.bufferView], off = (bv.byteOffset || 0) + (a.byteOffset || 0);
    const out = new Uint32Array(a.count);
    for (let i = 0; i < a.count; i++) out[i] = a.componentType === 5125 ? glb.bin.readUInt32LE(off + i * 4) : a.componentType === 5123 ? glb.bin.readUInt16LE(off + i * 2) : glb.bin[off + i];
    return out;
};
const box = new THREE.Box3(), v = new THREE.Vector3();
const glassPts = [];
for (const mesh of json.meshes) for (const prim of mesh.primitives) {
    const P = vec3(prim.attributes.POSITION), mat = json.materials[prim.material] || {};
    const used = prim.indices != null ? new Set(indices(prim.indices)) : null;
    const alpha = mat.pbrMetallicRoughness && mat.pbrMetallicRoughness.baseColorFactor ? mat.pbrMetallicRoughness.baseColorFactor[3] : 1;
    const glass = mat.alphaMode === 'BLEND' && (alpha < 0.99 || /glass/i.test(mat.name || ''));
    for (let i = 0; i < P.length / 3; i++) {
        if (used && !used.has(i)) continue;
        v.set(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
        box.expandByPoint(v);
        if (glass) glassPts.push(v.clone());
    }
}
if (glassPts.length < 20) throw new Error('no canopy glass found');
// file → model space as models.js does it: centred on the bounding box, scaled to the real length (nose −z)
const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
const k = spec.length / size.z;                       // metres per file unit
const toModel = (p) => p.clone().sub(centre).multiplyScalar(k);
const G = glassPts.map(toModel);
const L = spec.length;
const eye = new THREE.Vector3(0, (info.cockpit?.[0] ?? 0.05) * L, (info.cockpit?.[1] ?? -0.27) * L);

// ── the sill: the glass's outermost points on either side, slice by slice along its length ──
const gb = new THREE.Box3().setFromPoints(G);
const N = 22, z0 = gb.min.z, z1 = gb.max.z, dz = (z1 - z0) / N;
const sill = [];
for (let i = 0; i <= N; i++) {
    const z = z0 + i * dz;
    const pts = G.filter(p => Math.abs(p.z - z) <= dz * 0.75);
    if (pts.length < 2) { sill.push(null); continue; }
    const xl = Math.min(...pts.map(p => p.x)), xr = Math.max(...pts.map(p => p.x));
    const w = Math.max(xr - xl, 0.05);
    // (the sill's height: the lowest glass near each side's edge)
    const yl = Math.min(...pts.filter(p => p.x < xl + 0.12 * w).map(p => p.y)), yr = Math.min(...pts.filter(p => p.x > xr - 0.12 * w).map(p => p.y));
    sill.push({ z, xl, xr, y: Math.min(yl, yr) });
}
// (frames between the panes: fill the gaps from their neighbours)
for (let i = 0; i <= N; i++) if (!sill[i]) {
    let a = i - 1, b = i + 1;
    while (a >= 0 && !sill[a]) a--; while (b <= N && !sill[b]) b++;
    const A = sill[a] || sill[b], B = sill[b] || sill[a], t = sill[a] && sill[b] ? (i - a) / (b - a) : 0;
    sill[i] = { z: z0 + i * dz, xl: A.xl + (B.xl - A.xl) * t, xr: A.xr + (B.xr - A.xr) * t, y: A.y + (B.y - A.y) * t };
}
// the tub: rim just inside and under the sill, floor narrower and deeper; full depth from the pilot's feet to the
// seat's back, a shallow shelf behind it, shallow at the ends
const DEPTH = 0.62, LINING = 0.16, seatBack = eye.z + 0.42;
const prof = sill.map((s, i) => {
    const t = i / N;
    let d = DEPTH * Math.min(1, 3.2 * Math.sin(Math.PI * t) + 0.12);
    if (s.z > seatBack) d = Math.min(d, 0.2 + 0.42 * Math.max(0, 1 - (s.z - seatBack) / 0.5));
    const half = (s.xr - s.xl) / 2, cx = (s.xl + s.xr) / 2;
    return { z: s.z, rimL: cx - half * 0.96, rimR: cx + half * 0.96, yRim: s.y - 0.03, flL: cx - half * 0.7, flR: cx + half * 0.7, yFl: s.y - 0.03 - d };
});
const tubPos = [];
const tri = (a, b, c) => tubPos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
// (wound so each face looks into the tub: up from the floor, inward from the walls)
const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
const P3 = (x, y, z) => new THREE.Vector3(x, y, z);
for (let i = 0; i < N; i++) {
    const a = prof[i], b = prof[i + 1];
    const aRL = P3(a.rimL, a.yRim, a.z), aFL = P3(a.flL, a.yFl, a.z), aFR = P3(a.flR, a.yFl, a.z), aRR = P3(a.rimR, a.yRim, a.z);
    const bRL = P3(b.rimL, b.yRim, b.z), bFL = P3(b.flL, b.yFl, b.z), bFR = P3(b.flR, b.yFl, b.z), bRR = P3(b.rimR, b.yRim, b.z);
    quad(aFL, bFL, bFR, aFR);   // floor (normal +y: a → b is +z, L → R is +x)
    quad(aRL, bRL, bFL, aFL);   // left wall (faces +x)
    quad(aFR, bFR, bRR, aRR);   // right wall (faces −x)
    // a lining from the rim up behind the canopy's rail (the rail is skin, seen from outside only: without this the
    // far rail is a strip of sky seen through the near glass). It faces inward, so from outside it is never seen.
    const up = (p, c) => P3(c + (p.x - c) * 0.9, p.y + LINING, p.z);
    const ca = (a.rimL + a.rimR) / 2, cb = (b.rimL + b.rimR) / 2;
    quad(up(aRL, ca), up(bRL, cb), bRL, aRL);
    quad(aRR, bRR, up(bRR, cb), up(aRR, ca));
}
{   // the ends
    const a = prof[0], b = prof[N];
    quad(P3(a.rimL, a.yRim, a.z), P3(a.flL, a.yFl, a.z), P3(a.flR, a.yFl, a.z), P3(a.rimR, a.yRim, a.z));
    quad(P3(b.rimR, b.yRim, b.z), P3(b.flR, b.yFl, b.z), P3(b.flL, b.yFl, b.z), P3(b.rimL, b.yRim, b.z));
}
{   // a bulkhead behind the seat's shelf, up under the glass where the canopy closes down onto the spine (through the
    // rear panes you looked into the spine's fairing from inside: sky again). An arch a little inside the glass's own
    // cross-section there, facing forward.
    const k0 = N - 2, s = prof[k0];
    const pts = G.filter(p => Math.abs(p.z - s.z) <= dz * 0.9);
    const cx = (s.rimL + s.rimR) / 2, BINS = 9, top = [];
    for (let b = 0; b <= BINS; b++) {
        const x = s.rimL + (s.rimR - s.rimL) * b / BINS, w = (s.rimR - s.rimL) / BINS;
        const near = pts.filter(p => Math.abs(p.x - x) <= w);
        const y = near.length ? Math.max(...near.map(p => p.y)) : s.yRim;
        top.push(P3(cx + (x - cx) * 0.93, s.yRim + Math.max(0, y - s.yRim) * 0.93, s.z));
    }
    const base = P3(cx, s.yFl, s.z);
    // (wound to face −z, toward the seat)
    for (let b = 0; b < BINS; b++) tri(base, top[b], top[b + 1]);
    tri(base, P3(s.flL, s.yFl, s.z), top[0]); tri(base, top[BINS], P3(s.flR, s.yFl, s.z));
}
const flat = (pos) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); return g; };
const tub = flat(tubPos);

// ── the seat and the pilot (metres, model space; the helmet's centre a little behind the eye) ──
const part = (geo, x, y, z, rx = 0) => { const g = geo.toNonIndexed(); if (rx) g.rotateX(rx); g.translate(x, y, z); g.deleteAttribute('uv'); return g; };
const head = eye.clone().add(P3(0, -0.02, 0.07));
const seatParts = [
    part(new THREE.BoxGeometry(0.46, 1.02, 0.1), 0, head.y - 0.36, head.z + 0.26, 0.24),          // the back, raked
    part(new THREE.BoxGeometry(0.3, 0.26, 0.14), 0, head.y + 0.1, head.z + 0.2, 0.24),             // head box
    part(new THREE.BoxGeometry(0.5, 0.1, 0.46), 0, head.y - 0.86, head.z - 0.02),                  // the pan
    part(new THREE.BoxGeometry(0.05, 0.3, 0.44), -0.25, head.y - 0.74, head.z - 0.02), part(new THREE.BoxGeometry(0.05, 0.3, 0.44), 0.25, head.y - 0.74, head.z - 0.02),
];
const suitParts = [
    part(new THREE.CapsuleGeometry(0.17, 0.3, 3, 10), 0, head.y - 0.47, head.z + 0.08, 0.2),       // torso
    part(new THREE.CapsuleGeometry(0.065, 0.3, 2, 8).rotateZ(Math.PI / 2), 0, head.y - 0.27, head.z + 0.09), // shoulders
    part(new THREE.CapsuleGeometry(0.055, 0.3, 2, 8), -0.2, head.y - 0.46, head.z + 0.0, -0.5), part(new THREE.CapsuleGeometry(0.055, 0.3, 2, 8), 0.2, head.y - 0.46, head.z + 0.0, -0.5), // upper arms
    part(new THREE.CapsuleGeometry(0.07, 0.34, 2, 8), -0.11, head.y - 0.8, head.z - 0.2, Math.PI / 2 - 0.25), part(new THREE.CapsuleGeometry(0.07, 0.34, 2, 8), 0.11, head.y - 0.8, head.z - 0.2, Math.PI / 2 - 0.25), // thighs
    part(new THREE.SphereGeometry(0.065, 8, 6), 0, head.y - 0.12, head.z - 0.1),                   // the mask
];
const helmetParts = [part(new THREE.SphereGeometry(0.135, 14, 10), 0, head.y, head.z)];
const seat = mergeGeometries(seatParts), suit = mergeGeometries(suitParts), helmet = mergeGeometries(helmetParts);
for (const g of [seat, suit, helmet]) g.computeVertexNormals();

// ── into the file (model space → file space) ──
const pad = () => { const p = (4 - (glb.bin.length % 4)) % 4; if (p) glb.bin = Buffer.concat([glb.bin, Buffer.alloc(p)]); };
const addView = (arr, target) => {
    pad();
    const byteOffset = glb.bin.length, b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    glb.bin = Buffer.concat([glb.bin, b]);
    return json.bufferViews.push({ buffer: 0, byteOffset, byteLength: b.length, target }) - 1;
};
const addPrim = (geo, material) => {
    const P = geo.attributes.position.array, Nn = geo.attributes.normal.array;
    const fp = new Float32Array(P.length), mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) {
        const f = P[i + c] / k + centre.getComponent(c);
        fp[i + c] = f; if (f < mn[c]) mn[c] = f; if (f > mx[c]) mx[c] = f;
    }
    const pa = json.accessors.push({ bufferView: addView(fp, 34962), componentType: 5126, count: fp.length / 3, type: 'VEC3', min: mn, max: mx }) - 1;
    const na = json.accessors.push({ bufferView: addView(new Float32Array(Nn), 34962), componentType: 5126, count: Nn.length / 3, type: 'VEC3' }) - 1;
    json.meshes[0].primitives.push({ attributes: { POSITION: pa, NORMAL: na }, material, mode: 4 });
    return fp.length / 9;
};
const mat = (name, rgb, rough, metal = 0) => json.materials.push({ name, pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor: metal, roughnessFactor: rough } }) - 1;
let tris = 0;
tris += addPrim(tub, mat('Tub_Interior', [0.035, 0.037, 0.04], 0.9));
tris += addPrim(seat, mat('Pilot_Seat', [0.06, 0.065, 0.06], 0.8));
tris += addPrim(suit, mat('Pilot_Suit', [0.2, 0.23, 0.14], 0.85));
tris += addPrim(helmet, mat('Pilot_Helmet', [0.62, 0.64, 0.66], 0.35));
writeFileSync(file, writeGlb(glb));
console.log(`${id}: tub ${(z1 - z0).toFixed(2)} m long under the glass (sill at y ${Math.min(...sill.map(s => s.y)).toFixed(2)}..${Math.max(...sill.map(s => s.y)).toFixed(2)} m, ${(Math.max(...sill.map(s => s.xr - s.xl))).toFixed(2)} m wide), eye ${eye.toArray().map(x => x.toFixed(2))}, ${tris} triangles added → ${info.file}`);
