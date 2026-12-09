// ═══════════════════════════════════════════════════════════════
// Damage & destruction:
//  • segmentModel(): cuts any aircraft model (GLB or procedural) into
//    detachable sections by triangle position: nose, outer wings, tail, centre.
//  • Wreckage: detached sections tumble, burn and explode on impact;
//    ejection seats fire, separate and float down under parachutes.
// ═══════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { Character } from './character.js';
import { rand, clamp } from './util.js';
import { Floater } from './float.js';
import { hasEjectionSeat } from './config.js';

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();
const MAX_WRECKS = 30; // sections of crashed airframes left lying on the ground (the oldest go first)

export const REGIONS = ['center', 'nose', 'wingL', 'wingR', 'tail'];

function regionOf(cx, cz, L, W, hs) {
    const wingEdge = Math.max(W * 1.7, hs * 0.42);
    if (Math.abs(cx) > wingEdge && cz > -0.3 * L && cz < 0.3 * L) return cx < 0 ? 'wingL' : 'wingR';
    if (cz < -0.24 * L) return 'nose';
    if (cz > 0.28 * L) return 'tail';
    return 'center';
}
// the region segmentModel() puts a point (model space) in, for a model of this length and half span
export function regionAt(x, z, length, halfSpan) {
    return regionOf(x, z, length, Math.max(0.085 * length, 1.0), halfSpan);
}

// Split every mesh in `holder` into region groups. Returns a new Group. (Two passes over typed arrays: count
// each bucket's triangles, then copy them straight into its arrays; the output is non-indexed, as surfaces.js
// cuts it, and models.js welds it once the surfaces are cut.)
export function segmentModel(holder, length) {
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(holder);
    const hs = Math.max(-box.min.x, box.max.x);
    const L = length;
    const W = Math.max(0.085 * L, 1.0);
    const buckets = {}; // key -> { region, material, names, sizes, tris, data, fill, shadow }
    const order = []; // bucket keys in first-seen order (the draw order stays as before)
    const out = new THREE.Group();
    const jobs = [];

    // pass 1: every mesh's triangles, their region and bucket
    holder.traverse((mesh) => {
        if (!mesh.isMesh || mesh.isSprite || !mesh.geometry || !mesh.geometry.attributes.position) return;
        if (mesh.geometry.morphAttributes && Object.keys(mesh.geometry.morphAttributes).length) return;
        const geo = mesh.geometry.clone();
        geo.applyMatrix4(mesh.matrixWorld);
        const flip = mesh.matrixWorld.determinant() < 0;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const idx = geo.index ? geo.index.array : null;
        const nv = idx ? geo.index.count : geo.attributes.position.count;
        const groups = geo.groups && geo.groups.length && Array.isArray(mesh.material)
            ? geo.groups : [{ start: 0, count: nv, materialIndex: 0 }];
        const names = Object.keys(geo.attributes);
        const sig = names.map(n => n + geo.attributes[n].itemSize).join(',');
        // each attribute as plain floats (normalized bytes / quantized uvs / interleaved read once per vertex)
        const arrs = names.map((n) => {
            const a = geo.attributes[n];
            if (!a.isInterleavedBufferAttribute && !a.normalized && a.array instanceof Float32Array) return a.array;
            const f = new Float32Array(a.count * a.itemSize);
            for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) f[i * a.itemSize + c] = a.getComponent(i, c);
            return f;
        });
        const P = arrs[names.indexOf('position')];
        const vi = idx ? (k) => idx[k] : (k) => k;
        const tris = [];
        for (const grp of groups) {
            const mat = mats[grp.materialIndex] || mats[0];
            const end = Math.min(grp.start + grp.count, nv);
            for (let t = grp.start; t + 2 < end; t += 3) {
                const a = vi(t) * 3, b = vi(t + 1) * 3, c = vi(t + 2) * 3;
                const cx = (P[a] + P[b] + P[c]) / 3;
                const cz = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
                const r = regionOf(cx, cz, L, W, hs);
                const key = r + '|' + mat.uuid + '|' + sig;
                let bk = buckets[key];
                if (!bk) {
                    bk = buckets[key] = { region: r, material: mat, names, sizes: names.map(n => geo.attributes[n].itemSize), tris: 0, data: null, fill: 0, shadow: mesh.castShadow };
                    order.push(key);
                }
                bk.tris++;
                tris.push(t, bk);
            }
        }
        jobs.push({ arrs, vi, flip, tris, names });
    });
    // pass 2: copy the triangles into their buckets
    for (const key of order) {
        const bk = buckets[key];
        bk.data = bk.sizes.map(sz => new Float32Array(bk.tris * 3 * sz));
    }
    const ord = [0, 1, 2], ordF = [0, 2, 1];
    for (const { arrs, vi, flip, tris } of jobs) {
        const o3 = flip ? ordF : ord;
        for (let i = 0; i < tris.length; i += 2) {
            const t = tris[i], bk = tris[i + 1];
            for (let k = 0; k < 3; k++) {
                const v = vi(t + o3[k]), dst = bk.fill++;
                for (let n = 0; n < arrs.length; n++) {
                    const sz = bk.sizes[n], src = arrs[n], d = bk.data[n], so = v * sz, doff = dst * sz;
                    for (let c = 0; c < sz; c++) d[doff + c] = src[so + c];
                }
            }
        }
    }
    for (const key of order) { const bk = buckets[key]; bk.data = Object.fromEntries(bk.names.map((n, k) => [n, bk.data[k]])); }

    // Build region groups pivoted at their own centroid
    const regionGroups = {};
    for (const r of REGIONS) {
        const g = new THREE.Group();
        g.userData.region = r;
        regionGroups[r] = g;
    }
    const centroids = {};
    for (const b of Object.values(buckets)) {
        const p = b.data.position;
        const c = centroids[b.region] || (centroids[b.region] = { x: 0, y: 0, z: 0, n: 0 });
        for (let i = 0; i < p.length; i += 3) { c.x += p[i]; c.y += p[i + 1]; c.z += p[i + 2]; c.n++; }
    }
    for (const r of REGIONS) {
        const c = centroids[r];
        if (c && c.n) regionGroups[r].position.set(c.x / c.n, c.y / c.n, c.z / c.n);
    }
    for (const key of order) {
        const b = buckets[key];
        const geo = new THREE.BufferGeometry();
        b.names.forEach((n, k) => geo.setAttribute(n, new THREE.BufferAttribute(b.data[n], b.sizes[k])));
        const pivot = regionGroups[b.region].position;
        geo.translate(-pivot.x, -pivot.y, -pivot.z);
        if (!geo.attributes.normal) geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const m = new THREE.Mesh(geo, b.material);
        m.castShadow = true; m.receiveShadow = true;
        regionGroups[b.region].add(m);
    }
    for (const r of REGIONS) if (regionGroups[r].children.length) out.add(regionGroups[r]);
    return out;
}

// ── Caps: the torn ends of a broken airframe ──
// segmentModel shares the skin's triangles out between the sections, so where two sections meet both end in an open
// edge: with a wing or the tail gone you would look into a hollow shell (and, where the skin is one-sided, straight
// through it). The caps close those edges. For each section, the edges it shares with triangles of other sections
// are gathered into rings (the airframe's cross-section there, stair-stepped along the triangles: round a wing root,
// or round a tail that borders the centre and both wings; edges that share a vertex or lie within a few centimetres
// belong together, so a skin with cracks in it still gives whole rings), and each ring is filled with a fan of dark,
// charred metal from its middle. A whole airframe carries no caps at all (inside it they would only cost a draw
// each): the rings are worked out once per type (prepareCaps, while the menu is up; or at a type's first loss), a
// jet gets its cap meshes when it first loses a section (Wreckage.detach), and showCaps turns on the ones that have
// come into the open.
let _capMat = null;
function capMaterial() {
    if (!_capMat) {
        _capMat = new THREE.MeshStandardMaterial({ color: 0x17171a, roughness: 0.92, metalness: 0.15, side: THREE.DoubleSide });
        _capMat.name = 'torn_end';
        _capMat.userData.noPaint = true; // (liveries leave it alone)
    }
    return _capMat;
}
const Q = 500; // welding grid for the edges: 2 mm
// The caps of a segmented model (its sections all in place): [{ region, facing: [sections], geometry }], each
// geometry in its section's own space, closing that section's rings toward the sections in `facing`. Rings smaller
// than minSize m across are left (a seam, a rivet: nothing to see into).
export function capGeometries(root, minSize = 0.25) {
    const out = [];
    const groups = root.children.filter(c => c.userData.region);
    if (groups.length < 2) return out;
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), m = new THREE.Matrix4(), v = new THREE.Vector3();
    const ids = new Map(), P = [];               // welded vertices (root space): key → id; positions
    const first = new Map();                     // edge → the section of the first triangle on it (+1)
    const edges = [];                            // edges between two sections: a, b, section 1, section 2, and the
    const E = 7;                                 // unit normal of the skin there (the second triangle's)
    let zmin = Infinity, zmax = -Infinity;
    const vid = () => {
        const key = (Math.round(v.x * Q) + 65536) * 17179869184 + (Math.round(v.y * Q) + 65536) * 131072 + (Math.round(v.z * Q) + 65536);
        let id = ids.get(key);
        if (id === undefined) { id = P.length / 3; ids.set(key, id); P.push(v.x, v.y, v.z); if (v.z < zmin) zmin = v.z; if (v.z > zmax) zmax = v.z; }
        return id;
    };
    const tv = [0, 0, 0];
    groups.forEach((grp, gi) => {
        grp.traverse((o) => {
            if (!o.isMesh || o.userData.cap || !o.geometry.attributes.position) return;
            const mat = Array.isArray(o.material) ? o.material[0] : o.material;
            if (!mat || mat.transparent) return; // (glass has no thickness to close)
            m.multiplyMatrices(inv, o.matrixWorld);
            const pos = o.geometry.attributes.position, idx = o.geometry.index, n = idx ? idx.count : pos.count;
            for (let t = 0; t + 2 < n; t += 3) {
                for (let k = 0; k < 3; k++) { v.fromBufferAttribute(pos, idx ? idx.getX(t + k) : t + k).applyMatrix4(m); tv[k] = vid(); }
                for (let k = 0; k < 3; k++) {
                    const a = tv[k], b = tv[(k + 1) % 3];
                    if (a === b) continue;
                    const key = a < b ? a * 2097152 + b : b * 2097152 + a;
                    const f = first.get(key);
                    if (f === undefined) first.set(key, gi + 1);
                    else if (f > 0 && f !== gi + 1) {
                        const p0 = tv[0] * 3, p1 = tv[1] * 3, p2 = tv[2] * 3;
                        const ux = P[p1] - P[p0], uy = P[p1 + 1] - P[p0 + 1], uz = P[p1 + 2] - P[p0 + 2], wx = P[p2] - P[p0], wy = P[p2 + 1] - P[p0 + 1], wz = P[p2 + 2] - P[p0 + 2];
                        const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, nl = Math.hypot(nx, ny, nz) || 1;
                        edges.push(a, b, f - 1, gi, nx / nl, ny / nl, nz / nl);
                        first.set(key, -1);
                    }
                }
            }
        });
    });
    // every section's own share of those edges (an edge between two sections is on both their rings)
    const mine = groups.map(() => []);
    for (let e = 0; e < edges.length; e += E) { mine[edges[e + 2]].push(e); mine[edges[e + 3]].push(e); }
    // edges closer than this are one ring (a crack in the skin, a panel modelled apart from its neighbour)
    const join = Math.min(0.3, Math.max(0.06, 0.008 * (zmax - zmin)));
    const d2 = (a, b) => (P[a] - P[b]) ** 2 + (P[a + 1] - P[b + 1]) ** 2 + (P[a + 2] - P[b + 2]) ** 2;
    groups.forEach((grp, gi) => {
        const list = mine[gi];
        if (!list.length) return;
        // its vertices, joined into rings (union-find): through their edges, and across cracks
        const local = new Map(), verts = [], par = [], ea = [], eb = [];
        const li = (q) => { let i = local.get(q); if (i === undefined) { i = verts.length; local.set(q, i); verts.push(q * 3); par.push(i); } return i; };
        const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
        for (const e of list) { ea.push(li(edges[e])); eb.push(li(edges[e + 1])); }
        for (let k = 0; k < ea.length; k++) par[find(ea[k])] = find(eb[k]);
        const cells = new Map();
        for (let i = 0; i < verts.length; i++) {
            const q = verts[i], cx = Math.floor(P[q] / join), cy = Math.floor(P[q + 1] / join), cz = Math.floor(P[q + 2] / join);
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
                const arr = cells.get((cx + dx) * 4194304 + (cy + dy) * 2048 + (cz + dz));
                if (arr) for (const j of arr) if (d2(q, verts[j]) < join * join) par[find(i)] = find(j);
            }
            const key = cx * 4194304 + cy * 2048 + cz;
            let arr = cells.get(key);
            if (!arr) cells.set(key, arr = []);
            arr.push(i);
        }
        const rings = new Map(); // ring → what its edges add up to
        for (let k = 0; k < ea.length; k++) {
            const r = find(ea[k]), a = verts[ea[k]], b = verts[eb[k]], e = list[k], len = Math.sqrt(d2(a, b));
            let c = rings.get(r);
            if (!c) rings.set(r, c = { x: 0, y: 0, z: 0, w: 0, nx: 0, ny: 0, nz: 0, lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity], edges: [], facing: 0 });
            c.x += (P[a] + P[b]) / 2 * len; c.y += (P[a + 1] + P[b + 1]) / 2 * len; c.z += (P[a + 2] + P[b + 2]) / 2 * len; c.w += len;
            c.nx += edges[e + 4] * len; c.ny += edges[e + 5] * len; c.nz += edges[e + 6] * len;
            for (let i = 0; i < 3; i++) { c.lo[i] = Math.min(c.lo[i], P[a + i], P[b + i]); c.hi[i] = Math.max(c.hi[i], P[a + i], P[b + i]); }
            c.edges.push(a, b);
            c.facing |= 1 << (edges[e + 2] === gi ? edges[e + 3] : edges[e + 2]);
        }
        // the rings by the sections they face (a ring round a tail faces the centre and both wings)
        const fans = new Map();
        for (const c of rings.values()) {
            if (c.edges.length < 6 || !(c.w > 0)) continue;
            if (Math.hypot(c.hi[0] - c.lo[0], c.hi[1] - c.lo[1], c.hi[2] - c.lo[2]) < minSize) continue;
            // a sheet with no inside (a fin modelled as one surface) is cut in a line, not a ring: the skin along it
            // all faces one way, and there is nothing to close. Round a ring the faces look every way.
            if (Math.hypot(c.nx, c.ny, c.nz) > 0.8 * c.w) continue;
            let fan = fans.get(c.facing);
            if (!fan) fans.set(c.facing, fan = []);
            const cx = c.x / c.w, cy = c.y / c.w, cz = c.z / c.w;
            for (let i = 0; i < c.edges.length; i += 2) {
                const a = c.edges[i], b = c.edges[i + 1];
                fan.push(cx, cy, cz, P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2]);
            }
        }
        // (into the section's own space: its meshes sit about its pivot)
        grp.updateMatrix();
        m.copy(grp.matrix).invert();
        for (const [bits, fan] of fans) {
            const arr = new Float32Array(fan);
            for (let i = 0; i < arr.length; i += 3) { v.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(m); arr[i] = v.x; arr[i + 1] = v.y; arr[i + 2] = v.z; }
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
            geo.computeVertexNormals();
            geo.computeBoundingSphere();
            out.push({ region: grp.userData.region, facing: groups.filter((_, i) => bits & (1 << i)).map(g => g.userData.region), geometry: geo });
        }
    });
    return out;
}

// Hang a model's caps on its sections (hidden): `list` from capGeometries of a model of the same type, or worked
// out here. sections: the model (its section groups are its children) or { name: group }. Returns how many.
export function addCaps(sections, list = null) {
    const regions = sections.isObject3D ? Object.fromEntries(sections.children.filter(c => c.userData.region).map(c => [c.userData.region, c])) : sections;
    if (!list) list = sections.isObject3D ? capGeometries(sections) : [];
    let n = 0;
    for (const c of list) {
        const g = regions[c.region];
        if (!g) continue;
        const cap = new THREE.Mesh(c.geometry, capMaterial());
        cap.name = 'cap';
        cap.userData.cap = c.facing;
        cap.castShadow = true; cap.receiveShadow = true;
        cap.visible = false;
        g.add(cap);
        n++;
    }
    return n;
}

// a type's caps, kept for every jet of it (models.js works them out ahead of time on the type's own model)
const capCache = new Map();
export function prepareCaps(type, root) {
    if (!capCache.has(type)) capCache.set(type, capGeometries(root));
    return capCache.get(type);
}

// Show the caps that are in the open: all of a section that has left, and on the others the ones that faced it.
// regions: { name: group } (aircraft.regions), lost: Set of the sections that have left
export function showCaps(regions, lost) {
    for (const r in regions) {
        const g = regions[r];
        if (!g) continue;
        for (const c of g.children) {
            const f = c.userData.cap;
            if (f) c.visible = lost.has(r) || f.some(o => lost.has(o));
        }
    }
}

// ── Parachute ──
// Striped gores with a seam down each suspension line and a darker band at the skirt
function chuteTexture() {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    const ctx = c.getContext('2d');
    for (let i = 0; i < 2; i++) {
        ctx.fillStyle = i % 2 ? '#f2f2ee' : '#e8631f';
        ctx.fillRect(i * 128, 0, 128, 128);
    }
    // fabric panels (horizontal seams) and the radial seam tapes
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    for (let y = 16; y < 128; y += 22) ctx.fillRect(0, y, 256, 2);
    ctx.fillStyle = 'rgba(60,40,20,0.35)';
    ctx.fillRect(0, 0, 3, 128); ctx.fillRect(126, 0, 4, 128); ctx.fillRect(253, 0, 3, 128);
    ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(0, 118, 256, 10);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    return t;
}

// A gored round canopy: each gore bulges out between the suspension lines, the skirt scallops,
// and there's a vent at the apex. Returns the geometry and the skirt points the lines attach to.
const GORES = 16;
function chuteGeometry(R = 4.3, top = 6.9) {
    const perGore = 4, around = GORES * perGore, rings = 8;
    const phi0 = 0.12, phi1 = Math.PI * 0.43;
    const pos = [], uv = [], idx = [];
    for (let j = 0; j <= rings; j++) {
        const f = j / rings, phi = phi0 + (phi1 - phi0) * f;
        for (let i = 0; i <= around; i++) {
            const th = (i / around) * Math.PI * 2;
            const g = (i % perGore) / perGore;                 // 0 at a line, 0.5 mid-gore
            const bulge = Math.sin(g * Math.PI);
            const r = R * Math.sin(phi) * (1 + 0.07 * bulge);
            const y = top + R * Math.cos(phi) * 0.62 + (j === rings ? 0.35 * bulge : 0) + 0.12 * bulge * f;
            pos.push(Math.cos(th) * r, y, Math.sin(th) * r);
            uv.push((i / perGore) * 0.5, 1 - f);
        }
    }
    const W = around + 1;
    for (let j = 0; j < rings; j++) for (let i = 0; i < around; i++) {
        const a = j * W + i, b = a + 1, c = a + W, d = c + 1;
        idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const skirt = [];
    for (let k = 0; k < GORES; k++) {
        const i = k * perGore, o = (rings * W + i) * 3;
        skirt.push(new THREE.Vector3(pos[o], pos[o + 1], pos[o + 2]));
    }
    return { geo, skirt };
}

export class Wreckage {
    constructor(game) {
        this.game = game;
        this.parts = [];
        this.seats = [];
        this.floaters = []; // wreckage afloat on the waves (float.js), until it sinks
        // smoke and dust drift with the game's wind (the vector is updated in place when the weather changes)
        if (game.effects && game.wind) game.effects.wind = game.wind;
        const chuteTex = chuteTexture();
        this.chuteMat = new THREE.MeshStandardMaterial({ map: chuteTex, side: THREE.DoubleSide, roughness: 0.9 });
        this.seatMat = new THREE.MeshStandardMaterial({ color: 0x3b4430, roughness: 0.8 });
        this.suitMat = new THREE.MeshStandardMaterial({ color: 0x5b6b4a, roughness: 0.9 });
        this.helmetMat = new THREE.MeshStandardMaterial({ color: 0xe8e8e0, roughness: 0.4 });
        this.lineMat = new THREE.LineBasicMaterial({ color: 0xdddddd, transparent: true, opacity: 0.7 });
        // seat / canopy / rigging geometry, shared by every ejection
        this.seatGeo = new THREE.BoxGeometry(0.7, 0.9, 0.6);
        this.seatBackGeo = new THREE.BoxGeometry(0.7, 0.8, 0.15);
        const cg = chuteGeometry();
        this.canopyGeo = cg.geo;
        // suspension lines from the skirt down to the two risers at the pilot's shoulders
        const lp = [];
        for (const k of cg.skirt) {
            const rx = k.x < 0 ? -0.18 : 0.18;
            lp.push(rx, 1.55, 0, k.x, k.y, k.z);
        }
        lp.push(-0.18, 1.55, 0, -0.18, 1.25, 0, 0.18, 1.55, 0, 0.18, 1.25, 0); // risers
        this.lineGeo = new THREE.BufferGeometry();
        this.lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    }

    // take a falling section / seat out of the scene, freeing any animated character riding on it
    removeObj(obj) {
        if (obj.parent) obj.parent.remove(obj);
        const chars = [];
        obj.traverse(o => { if (o.userData.character) chars.push(o.userData.character); });
        chars.forEach(c => c.dispose()); // (dispose detaches, so not while traversing)
    }

    removeSeat(s) {
        this.removeObj(s.root);
        if (s.character) s.character.dispose();
        // a landed canopy the pilot walked away from was re-parented onto the scene
        if (s.chute && s.chute.parent === this.game.scene) this.game.scene.remove(s.chute);
    }

    // Detach a region from a live aircraft and send it tumbling
    detach(ac, region, strength = 1) {
        const g = ac.regions && ac.regions[region];
        if (!g || !g.parent) return null;
        // its torn end, and the one it leaves on the airframe (the jet's caps are made at its first loss, while its
        // sections are still together)
        if (!ac.capsMade && ac.model) {
            ac.capsMade = true;
            try { addCaps(ac.regions, ac.type ? (ac.lostRegions.size ? capCache.get(ac.type) : prepareCaps(ac.type, ac.model)) : capGeometries(ac.model)); } catch (e) { console.warn('[damage] no caps for', ac.type, e); }
        }
        this.game.scene.attach(g); // keeps world transform
        ac.lostRegions.add(region);
        showCaps(ac.regions, ac.lostRegions);
        const outward = _v.copy(g.position).sub(ac.pos);
        if (outward.lengthSq() < 0.01) outward.set(rand(-1, 1), rand(-1, 1), rand(-1, 1));
        outward.normalize();
        const vel = ac.vel.clone().multiplyScalar(0.85).addScaledVector(outward, rand(12, 30) * strength).add(_v2.set(rand(-6, 6), rand(0, 10), rand(-6, 6)));
        const part = {
            obj: g, vel, spin: new THREE.Vector3(rand(-3, 3), rand(-3, 3), rand(-3, 3)).multiplyScalar(strength),
            life: rand(9, 14), smokeT: 0, burning: Math.random() < 0.8 || region === 'center', heavy: region === 'center',
            radius: region === 'center' ? ac.spec.length * 0.3 : ac.spec.length * 0.15,
        };
        this.parts.push(part);
        return part;
    }

    // Blow the whole airframe apart
    breakup(ac, strength = 1) {
        if (!ac.regions) return;
        for (const r of REGIONS) {
            if (ac.lostRegions.has(r)) continue;
            this.detach(ac, r, strength * (r === 'center' ? 0.5 : 1.2));
        }
    }

    // Into the ground: the airframe comes apart and its sections are thrown on along its path, bounce, tumble and slide
    // to a stop strung out over a hundred metres or more, and stay there burning, then smoking (a debris field)
    scatter(ac) {
        if (!ac.regions) return;
        const v = ac.vel, vh = Math.hypot(v.x, v.z);
        for (const r of REGIONS) {
            if (ac.lostRegions.has(r)) continue;
            const p = this.detach(ac, r, 0);
            if (!p) continue;
            // on along the path at a share of the speed (the heavy centre keeps more), bounced up off the ground
            const keep = r === 'center' ? rand(0.45, 0.6) : rand(0.25, 0.55), side = vh * 0.12;
            p.vel.set(v.x * keep + rand(-side, side), rand(4, 14), v.z * keep + rand(-side, side));
            p.spin.set(rand(-4, 4), rand(-2, 2), rand(-4, 4));
            p.ground = true; p.bounces = 0; p.life = 1e9;
            p.burning = r === 'center' || Math.random() < 0.75;
            p.obj.position.y += 1.5;
        }
    }

    // a section of a crashed airframe on the ground (scatter): bounces off it, slides to a stop, then burns and smokes
    // where it lies. True when it has gone (cleared away to make room)
    groundPart(p, dt, gh, fx) {
        const o = p.obj, rest = p.radius * 0.3;
        if (p.resting) return false; // (its fire and smoke are an effects column: see below)
        if (o.position.y >= gh + rest) return false;
        o.position.y = gh + rest;
        const vy = -p.vel.y, vh = Math.hypot(p.vel.x, p.vel.z);
        if (vy > 4 && p.bounces < 3) {
            // bounces off it, shedding speed, throwing up dirt and sparks
            p.bounces++;
            p.vel.y = vy * 0.3; p.vel.x *= 0.7; p.vel.z *= 0.7; p.spin.multiplyScalar(0.7);
            fx.groundImpact(o.position);
            for (let i = 0; i < 6; i++) fx.sparks.emit(o.position, _v.set(p.vel.x * 0.6 + rand(-8, 8), rand(2, 9), p.vel.z * 0.6 + rand(-8, 8)), rand(0.3, 0.8), 0.6, 0.2, [2.4, 1.6, 0.6], [1.3, 0.4, 0.06], 1, 0, 1, -9.8, 0, 0.5, 1, 0.04);
            if (p.heavy && p.bounces === 1) {
                const su = this.game.surfaceAt(o.position.x, o.position.z, o.position.y + 3);
                if (!su.ship && !su.bridge && !su.runway) this.game.weapons.addCrater(_v.set(o.position.x, gh, o.position.z), 'part', null);
            }
        } else if (vh > 1) {
            // sliding and rolling over to a stop: ground friction, and less and less tumbling
            p.vel.y = 0;
            const f = Math.max(0, 1 - 9 * dt / vh);
            p.vel.x *= f; p.vel.z *= f;
            p.spin.multiplyScalar(Math.exp(-3 * dt));
            p.slideT = (p.slideT || 0) - dt;
            if (p.slideT <= 0) {
                p.slideT = 0.06;
                fx.smoke.emit(o.position, _v.set(rand(-1, 1), rand(0.5, 2), rand(-1, 1)), rand(2, 3.5), 1.5, 6 + vh * 0.05, [0.36, 0.32, 0.27], [0.44, 0.41, 0.36], 0.6, 0, 1.2, 0.3, 0, 0.5, 0.6);
                if (vh > 8) fx.sparks.emit(o.position, _v.set(p.vel.x * 0.5 + rand(-4, 4), rand(1, 5), p.vel.z * 0.5 + rand(-4, 4)), rand(0.2, 0.5), 0.5, 0.2, [2.4, 1.6, 0.6], [1.3, 0.4, 0.06], 1, 0, 1, -9.8, 0, 0.5, 1, 0.04);
            }
        } else {
            // at rest, dug in a little: it burns for a minute or so and smokes for a while after
            p.vel.set(0, 0, 0); p.spin.set(0, 0, 0);
            o.position.y = gh + rest * 0.5;
            p.resting = true; p.t = 0;
            // burning where it lies under a column of black smoke (the fire dies down after the first half or so)
            if (p.burning) fx.smokeColumn(o.position, p.heavy ? 0.85 : 0.5, rand(70, 140));
            // (a war leaves a lot of wrecks: the oldest go once there are too many)
            const resting = this.parts.filter(q => q.resting && q.life > 0);
            if (resting.length > MAX_WRECKS) resting[0].life = -1; // (parts are kept in the order they were thrown: the first is the oldest)
        }
        return false;
    }

    eject(ac) {
        if (ac.ejected || !hasEjectionSeat(ac.spec)) return;
        ac.ejected = true;
        const up = ac.getUp(new THREE.Vector3());
        const start = ac.rig.cockpit.clone().applyMatrix4(ac.model.matrixWorld).addScaledVector(up, 1.5);
        const root = new THREE.Group();
        const seat = new THREE.Group();
        const s1 = new THREE.Mesh(this.seatGeo, this.seatMat); s1.position.y = 0.2;
        const s2 = new THREE.Mesh(this.seatBackGeo, this.seatMat); s2.position.set(0, 0.8, 0.3);
        seat.add(s1, s2);
        // the pilot: an animated character (the root is scaled up 1.6× so it reads from the chase camera)
        const character = new Character();
        character.setPose('seated');
        const pilot = character.root;
        pilot.scale.setScalar(1 / 1.6 * 1.15);
        pilot.position.y = -0.1;
        root.add(seat, pilot);
        root.traverse(o => { if (o.isMesh) o.castShadow = true; });
        root.position.copy(start);
        root.quaternion.copy(ac.quat);
        root.scale.setScalar(1.6); // a touch oversized so it reads from the chase camera
        this.game.scene.add(root);
        // canopy (hidden until deployment)
        const chute = new THREE.Group();
        const canopy = new THREE.Mesh(this.canopyGeo, this.chuteMat);
        canopy.castShadow = true;
        chute.add(canopy);
        chute.add(new THREE.LineSegments(this.lineGeo, this.lineMat));
        chute.visible = false;
        chute.scale.setScalar(0.01);
        root.add(chute);
        const vel = ac.vel.clone().multiplyScalar(0.8).addScaledVector(up, 55);
        const seatObj = { root, seat, pilot, character, chute, vel, t: 0, deployed: false, landed: false, landT: 0, owner: ac };
        this.seats.push(seatObj);
        ac.ejectSeat = seatObj;
        this.game.events.emit('eject', ac, { seat: seatObj });
        return seatObj;
    }

    // Climbing out of a jet that's stopped on the ground: a "seat" already on the ground, no canopy
    groundSeat(ac) {
        const right = ac.getRight(new THREE.Vector3());
        const at = ac.rig.cockpit.clone().applyMatrix4(ac.model.matrixWorld).addScaledVector(right, -(ac.spec.span * 0.25 + 2.5));
        const su = this.game.surfaceAt(at.x, at.z, at.y + 3);
        at.y = su.h + 0.3;
        const root = new THREE.Group();
        root.position.copy(at);
        const seat = new THREE.Group(), pilot = new THREE.Group(), chute = new THREE.Group();
        root.add(seat, pilot, chute);
        this.game.scene.add(root);
        const s = { root, seat, pilot, chute, vel: new THREE.Vector3(), t: 10, deployed: true, landed: true, landT: 0, owner: ac, walkedOut: true };
        this.seats.push(s);
        return s;
    }

    update(dt) {
        const g = this.game, fx = g.effects;
        // ── falling sections ──
        for (let i = this.parts.length - 1; i >= 0; i--) {
            const p = this.parts[i];
            if (p.resting) {
                if (p.life <= 0) { this.removeObj(p.obj); this.parts.splice(i, 1); }
                else this.groundPart(p, dt, 0, fx);
                continue;
            }
            p.life -= dt;
            p.vel.y -= 9.81 * dt;
            const drag = p.heavy ? 0.12 : 0.35;
            p.vel.multiplyScalar(Math.exp(-drag * dt));
            p.obj.position.addScaledVector(p.vel, dt);
            _q.setFromEuler(new THREE.Euler(p.spin.x * dt, p.spin.y * dt, p.spin.z * dt));
            p.obj.quaternion.multiply(_q);
            p.smokeT -= dt;
            if (p.smokeT <= 0) {
                p.smokeT = p.heavy ? 0.03 : 0.05;
                _v.set(rand(-2, 2), 4, rand(-2, 2));
                fx.puffSmoke(p.obj.position, _v, p.heavy ? 5 : 3, 0.07, p.heavy ? 4.5 : 3, 0.75);
                if (p.burning) fx.puffFire(p.obj.position, _v.copy(p.vel).multiplyScalar(0.2), p.heavy ? 7 : 4, 0.35);
            }
            const surf = g.surfaceAt(p.obj.position.x, p.obj.position.z, p.obj.position.y + 3);
            // (a crashed airframe's sections on land: bounce, slide, then lie burning; cleared with the sortie)
            if (p.ground && !surf.water) { this.groundPart(p, dt, surf.h, fx); continue; }
            const h = surf.water ? -1 : surf.h;
            const gh = surf.h;
            if (p.obj.position.y < gh + 1 || p.life <= 0) {
                // into the sea or a lake: a section of airframe floats a while on the waves, then goes down
                if (h < 0 && p.obj.position.y < gh + 3 && !p.inert && this.floaters.length < 10) {
                    fx.waterSplash(p.obj.position, p.heavy ? 1.2 : 0.6);
                    this.floaters.push({ f: new Floater(p.obj, { size: Math.max(1.5, p.radius * 1.6), float: p.heavy ? 0.4 : 0.15, sinkAfter: rand(18, 45), yaw: rand(0, 6.28), spin: rand(-0.3, 0.3), drift: g.wind }), burn: p.burning ? rand(6, 14) : 0, smokeT: 0 });
                    this.parts.splice(i, 1);
                    continue;
                }
                if (p.obj.position.y < gh + 3) {
                    if (h < 0) fx.waterSplash(p.obj.position, p.heavy ? 1.2 : 0.6);
                    else if (p.inert) fx.groundImpact(p.obj.position);
                    else {
                        fx.explosion(p.obj.position, p.heavy ? 1.4 : 0.6);
                        g.audio.boom(g.camera.position.distanceTo(p.obj.position), p.heavy ? 1 : 0.5);
                        // a heavy section digs itself a small crater (craters.js)
                        if (p.heavy && !surf.ship && !surf.bridge && !surf.runway) g.weapons.addCrater(_v.set(p.obj.position.x, gh, p.obj.position.z), 'part', null);
                    }
                }
                this.removeObj(p.obj);
                this.parts.splice(i, 1);
            }
        }
        // ── wreckage afloat ──
        for (let i = this.floaters.length - 1; i >= 0; i--) {
            const w = this.floaters[i];
            const alive = w.f.update(dt);
            if (w.burn > 0) { // fuel burning on the water around it
                w.burn -= dt; w.smokeT -= dt;
                if (w.smokeT <= 0) { w.smokeT = 0.08; fx.puffSmoke(w.f.obj.position, _v.set(rand(-1, 1), 3, rand(-1, 1)), 3, 0.08, 4, 0.7); fx.puffFire(w.f.obj.position, _v.set(0, 2, 0), 2.5, 0.35); }
            }
            if (!alive) { this.removeObj(w.f.obj); this.floaters.splice(i, 1); }
        }
        // ── ejection seats / parachutes ──
        for (let i = this.seats.length - 1; i >= 0; i--) {
            const s = this.seats[i];
            s.t += dt;
            const r = s.root;
            if (!s.landed) {
                if (s.t < 0.45) {
                    // rocket motor
                    fx.puffFire(r.position, _v.set(0, -30, 0), 2.2, 0.25);
                    fx.puffSmoke(r.position, _v.set(0, -5, 0), 1.5, 0.5, 2, 0.5);
                    s.vel.y += 25 * dt;
                }
                if (!s.deployed && s.t > 1.4) {
                    s.deployed = true;
                    // seat falls away
                    s.seat.visible = false;
                    const seatDrop = s.seat.clone();
                    seatDrop.visible = true;
                    seatDrop.position.copy(r.position);
                    seatDrop.quaternion.copy(r.quaternion);
                    seatDrop.scale.copy(r.scale);
                    g.scene.add(seatDrop);
                    this.parts.push({ obj: seatDrop, vel: s.vel.clone(), spin: new THREE.Vector3(2, 1, 3), life: 20, smokeT: 99, burning: false, heavy: false, radius: 1, inert: true });
                    s.chute.visible = true;
                    if (s.character) s.character.setPose(s.dead ? 'limp' : s.player ? 'chuteArmed' : 'chute');
                }
                if (s.deployed) {
                    const k = clamp((s.t - 1.4) / 0.9, 0, 1);
                    // the canopy snaps open (a little overshoot), then breathes
                    const open = k < 1 ? 0.1 + k * 1.0 : 1 + 0.08 * Math.exp(-(s.t - 2.3) * 3) * Math.cos((s.t - 2.3) * 9);
                    s.chute.scale.setScalar(open);
                    const cm = s.chute.children[0];
                    if (cm && k >= 1) { const b = Math.sin(s.t * 1.9) * 0.025; cm.scale.set(1 + b, 1 - b * 1.5, 1 + b); }
                    if (s.dead && s.character && s.character.pose !== 'limp') s.character.setPose('limp');
                    // strong drag toward drift with the wind, gentle sink
                    const sink = s.dead ? -(s.sink ?? 9) : s.sink != null ? -s.sink : -6.5; // a shredded canopy (pilot.js raises s.sink) falls fast
                    const target = _v.set(g.wind.x * 1.5 + (s.glide ? s.glide.x : 0), sink, g.wind.z * 1.5 + (s.glide ? s.glide.z : 0));
                    s.vel.lerp(target, 1 - Math.exp(-(s.player ? 1.6 : 2.2) * dt));
                    // upright + gentle sway; a steered canopy banks into its turns
                    const sway = Math.sin(s.t * 1.3) * 0.12;
                    const yaw = s.heading != null ? s.heading : s.glide && s.glide.lengthSq() > 0.1 ? Math.atan2(-s.glide.x, -s.glide.z) : s.t * 0.15;
                    _q.setFromEuler(new THREE.Euler(sway * (s.player ? 0.4 : 1) + (s.dead ? 0.5 : 0) + (s.pitchLean || 0), yaw, (s.bank || 0) + Math.cos(s.t * 1.1) * 0.1 * (s.player ? 0.4 : 1)));
                    r.quaternion.slerp(_q, 1 - Math.exp(-2 * dt));
                } else {
                    s.vel.y -= 9.81 * dt;
                    s.vel.multiplyScalar(Math.exp(-0.6 * dt));
                    _q.setFromEuler(new THREE.Euler(dt * 2, dt * 0.5, dt * 1.5));
                    r.quaternion.multiply(_q);
                }
                r.position.addScaledVector(s.vel, dt);
                const su = g.surfaceAt(r.position.x, r.position.z, r.position.y + 2);
                const gh = su.h;
                if (r.position.y < gh + 0.3) {
                    r.position.y = gh + 0.3;
                    s.landed = true;
                    if (s.character && !s.dead) s.character.setPose(null);
                    s.onShip = su.ship || null;
                    if (su.water) {
                        g.effects.waterSplash(r.position, 0.25);
                        // afloat in a life vest: head and shoulders out, riding the swell (the player's own pilot
                        // is pilot.js's)
                        if (!s.player) s.floater = new Floater(r, { size: 1, float: -1.35, yaw: rand(0, 6.28), drift: g.wind });
                    }
                }
            } else if (s.floater) {
                s.landT += dt;
                s.floater.update(dt);
                s.chute.scale.y = Math.max(0.05, s.chute.scale.y - dt * 0.8);
            } else {
                s.landT += dt;
                // canopy collapses
                s.chute.scale.y = Math.max(0.05, s.chute.scale.y - dt * 0.8);
                s.chute.position.x += dt * 2;
            }
            if (!s.player && (s.landT > (s.floater ? 40 : 8) || s.t > (s.floater ? 160 : 120))) {
                this.removeSeat(s);
                this.seats.splice(i, 1);
                if (s.owner) s.owner.ejectSeat = null;
            }
        }
    }

    clear() {
        this.parts.forEach(p => this.removeObj(p.obj));
        this.seats.forEach(s => this.removeSeat(s));
        this.floaters.forEach(w => this.removeObj(w.f.obj));
        this.parts = []; this.seats = []; this.floaters = [];
    }
}
