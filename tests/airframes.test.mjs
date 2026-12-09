// See-through aircraft, kept fixed. The model files: no airframe drawn "blended", the see-through and one-sided
// materials only the reviewed ones, no mirrored parts, windings that agree with their normals, one-sided skins that
// face outward, something to see under every canopy. The damage sections' torn ends (damage.js addCaps / showCaps).
// (Measured in the browser, from every side and in the game's own renderer, by tools/aircraft/holes.mjs.)
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { src } from './helpers/setup.mjs';
import { loadAircraft } from './helpers/aircraftmodel.mjs';

const THREE = await import('three');
const { AIRCRAFT } = await src('config.js');
const { MODEL_FILES, stripBakedStores, blendedSolid } = await src('models.js');
const { segmentModel, addCaps, showCaps, Wreckage, REGIONS } = await src('damage.js');
const { readGlb, blendedSolids, aircraftFiles } = await import('../tools/aircraft/blended.mjs');

const FILES = aircraftFiles();
const glb = (f) => readGlb(readFileSync(new URL('../models/' + f, import.meta.url)));
const TYPES = Object.keys(MODEL_FILES).filter(id => AIRCRAFT[id]);

// ── reviewed lists (tools/aircraft/holes.mjs shows what each looks like from every side) ──
// see-through materials: canopies, cabin windows, a HUD glass, wingtip light lenses
const GLASS = {
    'f16.glb': ['Solid_Glass'], 'f2.glb': ['F-2-hud', 'Glass'],
    'aircraft/a50.glb': ['Canopy_Glass'], 'aircraft/cl415.glb': ['window_glass'], 'aircraft/e3.glb': ['material_5'],
    'aircraft/ea18g.glb': ['Material.002'], 'aircraft/f35.glb': ['Material.008'], 'aircraft/f35c.glb': ['Material.008'],
    'aircraft/f4.glb': ['kab-FACES_0'], 'aircraft/f5.glb': ['kabina_steklo-FACES_0'], 'aircraft/fa18.glb': ['Material.002'],
    'aircraft/gripen.glb': ['TransGreen', 'TransRed', 'transparent'], 'aircraft/il78.glb': ['Sphere01-FACES'],
    'aircraft/j10.glb': ['Canopy_Glass'], 'aircraft/j20.glb': ['Canopy_Glass'], 'aircraft/j8.glb': ['Canopy_Glass'], 'aircraft/x100.glb': ['Canopy_Glass'],
    'aircraft/jaguar.glb': ['fuzel-FACES_0', 'kabin20-FACES_0'], 'aircraft/kc135.glb': ['material_5'], 'aircraft/rc135.glb': ['material_5'],
    'aircraft/mig21.glb': ['kabina01-FACES_0', 'kabina02-FACES_0'], 'aircraft/mig25.glb': ['kab_-FACES_0', 'kabina_vn-FACES_0'],
    'aircraft/mig29.glb': ['Mig29_Glass'], 'aircraft/mig31.glb': ['KABIN_ILL-FACES'], 'aircraft/mirage.glb': ['transparent0'],
    'aircraft/rafale.glb': ['low_Material__29'], 'aircraft/su47.glb': ['Material.001'],
    'aircraft/tu95.glb': ['Box08-FACES_0', 'fuzelag-FACES_0'], 'aircraft/typhoon.glb': ['lambert1_Glass'],
};
// one-sided materials: two closed, professionally made airframes (the C-130, the ER-2 / U-2), the Rafale's skin with
// the cockpit tools/aircraft/interior.mjs gave it (each of its parts seen from one side only), the Super Hornet's glass
const ONE_SIDED = {
    'aircraft/c130.glb': ['GlassM', 'MetalM', 'MetalPM', 'PaintM', 'PaintPM', 'PlasticM', 'PlasticPM'],
    'aircraft/u2.glb': ['GlassM', 'GlassPM', 'MetalM', 'PaintM', 'PaintPM'],
    'aircraft/rafale.glb': ['Pilot_Helmet', 'Pilot_Seat', 'Pilot_Suit', 'Tub_Interior', 'low_Material__31'],
    'aircraft/fa18.glb': ['Material.002'], 'aircraft/ea18g.glb': ['Material.002'],
};
// the one-sided skins that are whole airframes: their faces must look outward
const SKINS = { c130: 'PaintM', u2: 'PaintM', rafale: 'low_Material__31' };

const isGlass = (m) => m.alphaMode === 'BLEND' || !!(m.extensions && m.extensions.KHR_materials_transmission);

describe('aircraft model files: nothing see-through that should be solid', () => {
    test('no airframe material is blended at full opacity (it would be drawn without depth: a see-through jet)', () => {
        for (const f of FILES) {
            const rows = blendedSolids(glb(f));
            assert.deepEqual(rows.map(r => r.name), [], `${f}: run  node tools/aircraft/blended.mjs --fix ${f.replace(/^aircraft\/|\.glb$/g, '')}`);
        }
    });

    test('the see-through materials are the reviewed ones, each less than opaque or a pane split from a skin', () => {
        for (const f of FILES) {
            const mats = glb(f).json.materials || [];
            const names = mats.filter(isGlass).map(m => m.name).sort();
            assert.deepEqual(names, (GLASS[f] || []).slice().sort(), `${f}: see-through materials changed: look at it with tools/aircraft/holes.mjs, then update GLASS here`);
            for (const m of mats.filter(isGlass)) {
                const a = m.pbrMetallicRoughness && m.pbrMetallicRoughness.baseColorFactor ? m.pbrMetallicRoughness.baseColorFactor[3] : 1;
                assert.ok(a < 0.99 || /_Glass$/.test(m.name) || (m.extensions && m.extensions.KHR_materials_transmission), `${f} ${m.name}`);
            }
        }
        for (const f of Object.keys(GLASS)) assert.ok(FILES.includes(f), `${f} in GLASS is not a model file`);
    });

    test('one-sided materials are the reviewed ones (everything else shows both faces)', () => {
        for (const f of FILES) {
            const names = (glb(f).json.materials || []).filter(m => !m.doubleSided).map(m => m.name).sort();
            assert.deepEqual(names, (ONE_SIDED[f] || []).slice().sort(), `${f}: one-sided materials changed: a one-sided mesh must be closed and wound outward (tools/aircraft/holes.mjs)`);
        }
    });

    test('no mirrored parts: no node with a negative scale', () => {
        for (const f of FILES) for (const n of glb(f).json.nodes || []) {
            if (n.scale) assert.ok(n.scale[0] * n.scale[1] * n.scale[2] > 0, `${f}: node ${n.name} is mirrored`);
            if (n.matrix) { const m = new THREE.Matrix4().fromArray(n.matrix); assert.ok(m.determinant() > 0, `${f}: node ${n.name} is mirrored`); }
        }
    });

    test('the loader draws a blended-at-full-opacity material as a solid, and leaves glass alone', () => {
        const mk = (o) => Object.assign(new THREE.MeshStandardMaterial(), o);
        const skin = mk({ name: 'lambert1', transparent: true, opacity: 1, depthWrite: false });
        assert.equal(blendedSolid(skin, false), true);
        const pane = mk({ name: 'lambert1_Glass', transparent: true, opacity: 1, depthWrite: false });
        assert.equal(blendedSolid(pane, true), false);
        assert.equal(blendedSolid(mk({ name: 'x', transparent: true, opacity: 0.4 }), true), false);
        assert.equal(blendedSolid(mk({ name: 'paint' }), false), false);
    });
});

// ── the geometry, as the game scales it ──
const cache = new Map();
async function soup(id) {
    if (cache.has(id)) return cache.get(id);
    const { holder, info } = await loadAircraft(id);
    holder.updateMatrixWorld(true);
    const T = [], F = [], mats = new Map();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), vn = new THREE.Vector3();
    holder.traverse((o) => {
        if (!o.isMesh) return;
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        const glass = m.transparent, dbl = m.side === THREE.DoubleSide;
        const P = o.geometry.attributes.position, N = o.geometry.attributes.normal, idx = o.geometry.index, cnt = idx ? idx.count : P.count;
        const nm = new THREE.Matrix3().getNormalMatrix(o.matrixWorld);
        let r = mats.get(m.name);
        if (!r) mats.set(m.name, r = { tris: 0, against: 0, dbl, glass, list: [], box: new THREE.Box3() });
        for (let t = 0; t + 2 < cnt; t += 3) {
            const i = idx ? idx.getX(t) : t, j = idx ? idx.getX(t + 1) : t + 1, k = idx ? idx.getX(t + 2) : t + 2;
            a.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld); b.fromBufferAttribute(P, j).applyMatrix4(o.matrixWorld); c.fromBufferAttribute(P, k).applyMatrix4(o.matrixWorld);
            n.subVectors(b, a).cross(vn.subVectors(c, a));
            const area = n.length() / 2;
            if (area < 1e-10) continue;
            n.normalize();
            r.tris++; r.list.push(T.length / 9); r.box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
            if (N) { vn.fromBufferAttribute(N, i).applyMatrix3(nm); if (vn.dot(n) < 0) r.against++; }
            T.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z); F.push(n.x, n.y, n.z, glass ? 1 : 0, dbl ? 1 : 0, area);
        }
    });
    const s = { T: new Float32Array(T), F: new Float32Array(F), mats, n: T.length / 9, info };
    cache.set(id, s);
    return s;
}
const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), hh = new THREE.Vector3(), ss = new THREE.Vector3(), qq = new THREE.Vector3();
// every triangle a ray meets: cb(t, triangle)
function cast({ T, n }, o, d, cb) {
    for (let i = 0; i < n; i++) {
        const k = i * 9;
        e1.set(T[k + 3] - T[k], T[k + 4] - T[k + 1], T[k + 5] - T[k + 2]); e2.set(T[k + 6] - T[k], T[k + 7] - T[k + 1], T[k + 8] - T[k + 2]);
        hh.crossVectors(d, e2); const det = e1.dot(hh); if (Math.abs(det) < 1e-12) continue;
        const f = 1 / det; ss.set(o.x - T[k], o.y - T[k + 1], o.z - T[k + 2]);
        const u = f * ss.dot(hh); if (u < 0 || u > 1) continue;
        qq.crossVectors(ss, e1); const v = f * d.dot(qq); if (v < 0 || u + v > 1) continue;
        const t = f * e2.dot(qq); if (t > 1e-4) cb(t, i);
    }
}
const centre = ({ T }, i, out) => out.set((T[i * 9] + T[i * 9 + 3] + T[i * 9 + 6]) / 3, (T[i * 9 + 1] + T[i * 9 + 4] + T[i * 9 + 7]) / 3, (T[i * 9 + 2] + T[i * 9 + 5] + T[i * 9 + 8]) / 3);
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

describe('aircraft models: windings, skins, canopies', () => {
    test('no mesh is wound against its normals (a mirrored part: culled where one-sided, lit inside out where two-sided)', async () => {
        let worst = 0, where = '';
        for (const id of TYPES) {
            const s = await soup(id);
            for (const [name, r] of s.mats) {
                if (r.tris < 50) continue;
                const f = r.against / r.tris;
                if (f > worst) { worst = f; where = `${id} ${name}`; }
                assert.ok(f < 0.15, `${id} ${name}: ${(100 * f).toFixed(0)}% of its triangles are wound against their normals`);
            }
        }
        console.log(`    worst: ${(100 * worst).toFixed(1)}% of ${where}`);
    });

    test('the one-sided skins face outward (a ray off a face along its normal leaves the airframe)', async () => {
        const o = new THREE.Vector3(), d = new THREE.Vector3();
        for (const [id, name] of Object.entries(SKINS)) {
            const s = await soup(id), r = s.mats.get(name), R = rng(7);
            assert.ok(r && !r.dbl && r.tris > 10000, `${id} ${name}`);
            let even = 0;
            const N = 150;
            for (let k = 0; k < N; k++) {
                const ti = r.list[Math.floor(R() * r.list.length)];
                d.set(s.F[ti * 6], s.F[ti * 6 + 1], s.F[ti * 6 + 2]);
                centre(s, ti, o).addScaledVector(d, 0.002);
                let hits = 0;
                cast(s, o, d, () => { hits++; });
                if (hits % 2 === 0) even++;
            }
            assert.ok(even / N > 0.88, `${id} ${name}: only ${(100 * even / N).toFixed(0)}% of its faces look outward`);
        }
    });

    test('under every canopy there is something to see: looking down through the glass never leaves the airframe', async () => {
        const o = new THREE.Vector3(), d = new THREE.Vector3(), rows = [];
        const tilt = 20 * Math.PI / 180, dirs = [[0, -1, 0]];
        for (const k of [1, 3]) dirs.push([0, -Math.cos(tilt), Math.sin(k * Math.PI / 2) * Math.sin(tilt)]);
        for (const id of TYPES) {
            const s = await soup(id), R = rng(11);
            const glass = [];
            for (const r of s.mats.values()) if (r.glass) for (const ti of r.list) if (Math.abs(s.F[ti * 6 + 1]) >= 0.25) glass.push(ti);
            if (!glass.length) continue;
            const pick = glass.length > 56 ? Array.from({ length: 56 }, () => glass[Math.floor(R() * glass.length)]) : glass;
            let seen = 0, through = 0;
            for (const ti of pick) {
                centre(s, ti, o);
                for (const dd of dirs) {
                    d.set(...dd);
                    // something the game draws from this side: a two-sided surface, or a one-sided one facing the eye
                    let drawn = false;
                    cast(s, o, d, (t, i) => { if (!s.F[i * 6 + 3] && (s.F[i * 6 + 4] || s.F[i * 6] * d.x + s.F[i * 6 + 1] * d.y + s.F[i * 6 + 2] * d.z < 0)) drawn = true; });
                    seen += s.F[ti * 6 + 5]; if (!drawn) through += s.F[ti * 6 + 5];
                }
            }
            const f = through / seen;
            rows.push(`${id} ${(100 * f).toFixed(1)}%`);
            assert.ok(f < 0.1, `${id}: ${(100 * f).toFixed(0)}% of the views down through its glass see nothing behind it (the Rafale's was 85% before it got a cockpit)`);
        }
        console.log('    through the glass and out: ' + rows.join(', '));
    });

    test('the Rafale has a cockpit: a tub under the glass, a seat, a pilot with his head at the eye point, all inside the skin', async () => {
        const s = await soup('rafale'), L = AIRCRAFT.rafale.length;
        const tub = s.mats.get('Tub_Interior'), helmet = s.mats.get('Pilot_Helmet'), glass = s.mats.get('low_Material__29');
        assert.ok(tub && helmet && s.mats.get('Pilot_Seat') && s.mats.get('Pilot_Suit'));
        const eye = new THREE.Vector3(0, s.info.cockpit[0] * L, s.info.cockpit[1] * L);
        assert.ok(helmet.box.getCenter(new THREE.Vector3()).distanceTo(eye) < 0.15, 'the helmet is at the eye');
        assert.ok(helmet.box.max.y < glass.box.max.y, 'under the canopy');
        // the tub runs the length of the glass, below it, no wider
        assert.ok(Math.abs(tub.box.min.z - glass.box.min.z) < 0.3 && Math.abs(tub.box.max.z - glass.box.max.z) < 0.3);
        assert.ok(tub.box.max.y < glass.box.max.y && tub.box.min.x > glass.box.min.x - 0.02 && tub.box.max.x < glass.box.max.x + 0.02);
        // inside: below every point of the tub's floor there is the fuselage's belly
        const o = new THREE.Vector3(), down = new THREE.Vector3(0, -1, 0);
        let inside = 0;
        for (const ti of tub.list) {
            centre(s, ti, o);
            let belly = false;
            cast(s, o, down, (t, i) => { if (!s.F[i * 6 + 3] && s.F[i * 6 + 1] < 0 && !tub.list.includes(i)) belly = true; });
            if (belly) inside++;
        }
        assert.ok(inside / tub.list.length > 0.97, `${inside} of ${tub.list.length} tub faces have the belly under them`);
    });
});

// ── the torn ends of a broken airframe ──
const capsOf = (seg) => seg.children.flatMap(g => g.children.filter(m => m.userData.cap).map(m => ({ region: g.userData.region, facing: m.userData.cap, mesh: m })));
const areaOf = (mesh) => {
    const P = mesh.geometry.attributes.position, idx = mesh.geometry.index, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    let A = 0;
    const n = idx ? idx.count : P.count;
    for (let i = 0; i < n; i += 3) {
        a.fromBufferAttribute(P, idx ? idx.getX(i) : i); b.fromBufferAttribute(P, idx ? idx.getX(i + 1) : i + 1); c.fromBufferAttribute(P, idx ? idx.getX(i + 2) : i + 2);
        A += b.sub(a).cross(c.sub(a)).length() / 2;
    }
    return A;
};
// a closed box airframe: a 2 × 2 m fuselage 20 m long with a 12 × 0.4 × 3 m wing through it
function boxJet() {
    const holder = new THREE.Group(), mat = new THREE.MeshStandardMaterial();
    holder.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 20, 4, 4, 40), mat));
    holder.add(new THREE.Mesh(new THREE.BoxGeometry(12, 0.4, 3, 24, 2, 6), mat));
    return segmentModel(holder, 20);
}

describe('damage sections: torn ends instead of a hollow shell', () => {
    test('a box airframe: a cap on both sides of every cut, hidden until a section leaves', () => {
        const seg = boxJet();
        const before = seg.children.reduce((n, g) => n + g.children.length, 0);
        const made = addCaps(seg);
        const caps = capsOf(seg);
        assert.equal(made, caps.length);
        assert.equal(seg.children.reduce((n, g) => n + g.children.length, 0), before + made);
        const pair = (a, b) => caps.filter(c => c.region === a && c.facing.length === 1 && c.facing[0] === b);
        for (const r of ['nose', 'tail', 'wingL', 'wingR']) { assert.equal(pair('center', r).length, 1, `centre|${r}`); assert.equal(pair(r, 'center').length, 1, `${r}|centre`); }
        assert.ok(caps.every(c => c.mesh.visible === false), 'hidden while the airframe is whole');
        assert.ok(caps.every(c => c.mesh.material.side === THREE.DoubleSide && c.mesh.material.userData.noPaint && !c.mesh.material.transparent));
        // the fuselage's cross-section is 4 m², the wing's 1.2 m²: the caps fill them (and more: a cap is pleated, it
        // follows the stair-stepped edge the triangles leave)
        for (const r of ['nose', 'tail']) { const A = areaOf(pair('center', r)[0].mesh); assert.ok(A >= 4 && A < 12, `${r} cap ${A.toFixed(1)} m²`); }
        for (const r of ['wingL', 'wingR']) { const A = areaOf(pair('center', r)[0].mesh); assert.ok(A >= 1.2 && A < 6, `${r} cap ${A.toFixed(1)} m²`); }
        // the two copies of a cap are the same surface (each in its own section's space)
        const A = pair('center', 'wingL')[0].mesh, B = pair('wingL', 'center')[0].mesh;
        assert.ok(Math.abs(areaOf(A) - areaOf(B)) < 1e-3);
        seg.updateMatrixWorld(true);
        const first = (m) => m.localToWorld(new THREE.Vector3().fromBufferAttribute(m.geometry.attributes.position, 0));
        assert.ok(first(A).distanceTo(first(B)) < 1e-4);
        // every edge between the centre and the wing is one cap triangle: the ring is closed all the way round
        // (the wing's section is 2 × (3 + 0.4) m round, cut along triangles 0.5 m and 0.2 m on a side)
        assert.ok(A.geometry.attributes.position.count / 3 >= 16);
    });

    test('showCaps: the lost section\'s own ends and the ones that faced it, nothing else', () => {
        const seg = boxJet();
        addCaps(seg);
        const regions = Object.fromEntries(seg.children.map(g => [g.userData.region, g]));
        const vis = () => capsOf(seg).filter(c => c.mesh.visible).map(c => `${c.region}|${c.facing}`).sort();
        showCaps(regions, new Set(['wingL']));
        assert.deepEqual(vis(), ['center|wingL', 'wingL|center']);
        showCaps(regions, new Set(['wingL', 'tail']));
        assert.deepEqual(vis(), ['center|tail', 'center|wingL', 'tail|center', 'wingL|center']);
        showCaps(regions, new Set(REGIONS));
        assert.equal(vis().length, capsOf(seg).length, 'blown apart: every end');
        showCaps(regions, new Set());
        assert.deepEqual(vis(), []);
    });

    test('Wreckage.detach shows them: a wing shot off leaves a closed stub and takes a closed root with it', () => {
        const seg = boxJet();
        assert.equal(capsOf(seg).length, 0, 'a whole airframe carries no caps');
        const scene = new THREE.Scene(), root = new THREE.Group();
        root.add(seg); scene.add(root); root.updateMatrixWorld(true);
        const sys = { emit() {} };
        const game = { scene, time: 0, camera: { position: new THREE.Vector3() }, wind: new THREE.Vector3(), surfaceAt: () => ({ h: -1e4, water: false }), weapons: { addCrater() {} }, events: { emit() {} },
            effects: { sparks: sys, smoke: sys, puffSmoke() {}, puffFire() {}, explosion() {}, waterSplash() {}, groundImpact() {}, smokeColumn() {} } };
        const ac = { type: 'boxjet', model: seg, pos: new THREE.Vector3(), vel: new THREE.Vector3(0, 0, -200), regions: Object.fromEntries(seg.children.map(g => [g.userData.region, g])), lostRegions: new Set(), spec: { length: 20, span: 12 }, root };
        const w = new Wreckage(game);
        const wing = ac.regions.wingL;
        w.detach(ac, 'wingL', 1);
        assert.equal(wing.parent, scene, 'the wing is on its own');
        const root0 = wing.children.filter(m => m.userData.cap);
        assert.ok(root0.length === 1 && root0[0].visible, 'its root is closed');
        const stub = ac.regions.center.children.filter(m => m.userData.cap);
        assert.equal(stub.length, 4, 'the centre got all its caps at the first loss');
        assert.deepEqual(stub.filter(m => m.visible).map(m => m.userData.cap.join()), ['wingL']);
        // the next jet of the type shares the rings (worked out once), and a second loss adds no more meshes
        const all = () => Object.values(ac.regions).reduce((n, g) => n + g.children.filter(m => m.userData.cap).length, 0);
        const n = all();
        assert.equal(n, 8);
        w.detach(ac, 'tail', 1);
        assert.equal(all(), n);
        assert.deepEqual(stub.filter(m => m.visible).map(m => m.userData.cap.join()).sort(), ['tail', 'wingL']);
        const seg2 = boxJet(), root2 = new THREE.Group();
        root2.add(seg2); scene.add(root2); root2.updateMatrixWorld(true);
        const ac2 = { ...ac, model: seg2, regions: Object.fromEntries(seg2.children.map(g => [g.userData.region, g])), lostRegions: new Set(), capsMade: false, root: root2 };
        w.detach(ac2, 'nose', 1);
        const c2 = ac2.regions.center.children.filter(m => m.userData.cap);
        assert.equal(c2.find(m => m.userData.cap.join() === 'nose').geometry, stub.find(m => m.userData.cap.join() === 'nose').geometry, 'one geometry a type');
    });

    test('on the real models: every section of every type has its ends, and the one-sided airframes are closed by them', async () => {
        const rows = [];
        for (const id of TYPES) {
            const { holder, spec } = await loadAircraft(id);
            stripBakedStores(holder, id);
            const seg = segmentModel(holder, spec.length);
            addCaps(seg);
            const caps = capsOf(seg), names = seg.children.map(g => g.userData.region);
            for (const r of names) {
                if (r === 'center') continue;
                // (a section that touches the centre is closed against it; a biplane's wings hang on the nose)
                const mine = caps.filter(c => c.region === r);
                assert.ok(mine.length >= 1 && mine.every(c => c.mesh.geometry.attributes.position.count >= 9), `${id}: ${r} has no torn end`);
                assert.ok(caps.some(c => c.facing.includes(r) && c.region !== r), `${id}: nothing closes the airframe where ${r} was`);
            }
            assert.ok(caps.every(c => !c.mesh.visible));
            rows.push(`${id} ${caps.length}`);
        }
        console.log('    caps: ' + rows.join(', '));
    });
});
