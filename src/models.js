// ═══════════════════════════════════════════════════════════════
// Aircraft models: loads real glTF jets where available, otherwise builds a
// detailed procedural model. Every model is normalised so the nose points -Z,
// up is +Y, and length (metres) matches the real aircraft.
// ═══════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { AIRCRAFT } from './config.js';
import { segmentModel, regionAt, prepareCaps } from './damage.js';
import { cutSurfaces } from './surfaces.js';
import { extractRigParts, attachRigParts, refuelTemplate, REFUEL } from './rigparts.js';
import { weldGeometry, splitTwoSided, drawsTwice } from './meshmerge.js';

// Loaded GLB models. rot = Euler to bring nose to -Z / up to +Y.
// Filled in by MODEL_FILES (see models/CREDITS.md for sources/licences).
const Q = Math.PI / 2;
export const MODEL_FILES = {
    f16: { file: 'f16.glb', rot: [0, 0, 0], cockpit: [0.07, -0.26] },
    f2: { file: 'f2.glb', rot: [0, Q, 0], cockpit: [0.07, -0.26] },
    f14: { file: 'aircraft/f14.glb', rot: [0, 0, 0], cockpit: [0.0225, -0.238] },
    f15: { file: 'aircraft/f15.glb', rot: [0, 0, 0], cockpit: [0.0135, -0.227] },
    // F-4E Phantom II: manilov.ap's F4 (CC BY) in the USAF South-East Asia scheme, with its crew, centreline and wing
    // tanks, AIM-7s and AIM-9s; the J79 nozzles under the tail, ahead of the stabilator
    f4: { file: 'aircraft/f4.glb', rot: [0, 0, 0], cockpit: [0.0154, -0.2055], nozzles: [[-0.0301, -0.0519, 0.31], [0.0301, -0.0519, 0.31]], nozzleR: 0.024 },
    typhoon: { file: 'aircraft/typhoon.glb', rot: [0, 0, 0], cockpit: [-0.0225, -0.238] },
    rafale: { file: 'aircraft/rafale.glb', rot: [0, 0, 0], cockpit: [-0.067, -0.272] },
    j20: { file: 'aircraft/j20.glb', rot: [0, 0, 0], nozzles: [[0.0389, -0.0481, 0.4507], [-0.0389, -0.0481, 0.4507]], nozzleR: 0.0271, cockpit: [0.024, -0.2783] },
    mig29: { file: 'aircraft/mig29.glb', rot: [0, 0, 0], cockpit: [0.021, -0.2198] },
    su57: { file: 'aircraft/su57.glb', rot: [0, 0, 0], cockpit: [0.016, -0.3] },
    f35: { file: 'aircraft/f35.glb', rot: [0, 0, 0], cockpit: [0.027, -0.295] },
    // F-35C: the F-35A model (WTigerTw, CC BY) re-proportioned to the carrier variant's wing and tails, bays closed,
    // US Navy markings (tools/aircraft/f35c.py, paint_f35c.py); nozzle found from the geometry as for the A
    f35n: { file: 'aircraft/f35c.glb', rot: [0, 0, 0], cockpit: [0.0157, -0.295] },
    b747: { file: 'aircraft/b747.glb', rot: [0, 0, 0], cockpit: [-0.009, -0.459] },
    // four six-bladed Dowty R391 props, 4.11 m across, on the nacelles' own spinners (the model's blades are cut out)
    c130: {
        file: 'aircraft/c130.glb', rot: [0, 0, 0], cockpit: [-0.061, -0.43],
        props: [[-0.3465, -0.0671], [-0.1689, -0.0727], [0.1689, -0.0727], [0.3465, -0.0671]].map(([x, y]) => ({ x, y, z: -0.2023, r: 0.069, blades: 6, style: 'scimitar' })),
    },
    mig21: { file: 'aircraft/mig21.glb', rot: [0, 0, 0], nozzles: [[0.0, -0.05, 0.44]], nozzleR: 0.029, cockpit: [0.009, -0.205] },
    mig25: { file: 'aircraft/mig25.glb', rot: [0, 0, 0], nozzles: [[0.034, -0.0565, 0.416], [-0.034, -0.0565, 0.416]], nozzleR: 0.03, cockpit: [-0.015, -0.175] },
    j10: { file: 'aircraft/j10.glb', rot: [0, 0, 0], nozzles: [[0.0, -0.0688, 0.4762]], nozzleR: 0.0256, cockpit: [-0.0018, -0.2318] },
    j8: { file: 'aircraft/j8.glb', rot: [0, 0, 0], nozzles: [[0.0232, -0.0352, 0.5], [-0.0232, -0.0352, 0.5]], nozzleR: 0.0199, cockpit: [0.0135, -0.2406] },
    // F-5E Tiger II: manilov.ap's F5 (CC BY), a US Navy VFC-13 adversary in the blue-grey splinter scheme, with
    // wingtip AIM-9s (tools/aircraft/f5_stores.py)
    f5: { file: 'aircraft/f5.glb', rot: [0, 0, 0], nozzles: [[0.0185, -0.047, 0.4985], [-0.0185, -0.047, 0.4985]], nozzleR: 0.0155, cockpit: [0.0099, -0.15] },
    // Mirage 5F: helijah's Dassault Mirage 5 (CC BY), repainted (tools/aircraft/paint_mirage.py)
    mirage: { file: 'aircraft/mirage.glb', rot: [0, 0, 0], nozzles: [[0.0, -0.0481, 0.4985]], nozzleR: 0.0315, cockpit: [0.0, -0.183] },
    // SEPECAT Jaguar GR1: manilov.ap's Jaguar (CC BY) with overwing AIM-9 launchers (tools/aircraft/jaguar_stores.py);
    // the twin Adours exhaust under the rear fuselage, well ahead of the tail
    jaguar: { file: 'aircraft/jaguar.glb', rot: [0, 0, 0], nozzles: [[0.0243, -0.0653, 0.3363], [-0.0243, -0.0653, 0.3363]], nozzleR: 0.0205, cockpit: [0.004, -0.184] },
    // X-100 Overkill: SKYWAR's own test jet, built with the kit (tools/aircraft/x100.py): black with gold; the flame
    // points at the exits of its 2-D paddle nozzles; its own retractable gear (tools/aircraft/x100_gear.py: the
    // generic struts would hang far below its shallow needle nose). livery 'regrey': a livery repaints the black, not
    // the gold
    x100: { file: 'aircraft/x100.glb', gear: 'aircraft/x100_gear.glb', rot: [0, 0, 0], nozzles: [[0.0467, -0.0316, 0.4723], [-0.0467, -0.0316, 0.4723]], nozzleR: 0.019, cockpit: [0.0166, -0.281], livery: 'regrey' },
    su47: { file: 'aircraft/su47.glb', rot: [0, 0, 0], cockpit: [-0.018, -0.205] },
    b2: { file: 'aircraft/b2.glb', rot: [0, 0, 0] },
    racer: { file: 'aircraft/racer.glb', rot: [0, 0, 0], nozzles: [], prop: { y: -0.028, r: 0.156, blades: 4 }, cockpit: [0.06, -0.08] },
    pitts: { file: 'aircraft/pitts.glb', rot: [0, 0, 0], nozzles: [], fixedGear: true, prop: { y: 0.055, r: 0.17, blades: 2 }, cockpit: [0.1, 0.05] },
    f22: { file: 'aircraft/f22.glb', rot: [0, 0, 0], nozzles: [[-0.033, -0.04, 0.415], [0.033, -0.04, 0.415]], nozzleR: 0.016, cockpit: [0.0, -0.265] },
    fa18: { file: 'aircraft/fa18.glb', rot: [0, 0, 0], cockpit: [0.016, -0.238] },
    a10: { file: 'aircraft/a10.glb', rot: [0, 0, 0], nozzles: [[-0.08, 0.024, 0.304], [0.08, 0.024, 0.304]], nozzleR: 0.027 },
    su35: { file: 'aircraft/su35.glb', rot: [0, 0, 0], nozzles: [[-0.058, -0.05, 0.425], [0.058, -0.05, 0.425]], nozzleR: 0.026 },
    mig31: { file: 'aircraft/mig31.glb', rot: [0, 0, 0], nozzles: [[0.0316, -0.0465, 0.492], [-0.0316, -0.0465, 0.492]], nozzleR: 0.03, cockpit: [0.006, -0.232] },
    gripen: { file: 'aircraft/gripen.glb', rot: [0, 0, 0], cockpit: [-0.0248, -0.2295] },
    cessna: { file: 'aircraft/cessna.glb', rot: [0, 0, 0], nozzles: [], fixedGear: true, prop: { y: -0.04, r: 0.11, blades: 2 }, cockpit: [0.03, -0.1] },
    b737: { file: 'aircraft/b737.glb', rot: [0, 0, 0], cockpit: [-0.054, -0.43] },
    // Canadair CL-415: its own retractable gear from a second file (normaliseGear), and two four-bladed Hamilton
    // Sundstrand 14SF-19 props, 3.97 m across, on the nacelles' own spinners (the model's blades are cut out)
    cl415: {
        file: 'aircraft/cl415.glb', gear: 'aircraft/cl415_gear.glb', rot: [0, 0, 0], cockpit: [-0.065, -0.395], nozzles: [],
        props: [-0.1723, 0.1723].map(x => ({ x, y: 0.004, z: -0.2651, r: 0.1, blades: 4, style: 'hs14sf' })),
    },

    // ── Air support, special mission, drones and heavy bombers (tools/aircraft/<id>.py; rig parts: rigparts.js) ──
    // flame: false — turbofans / turboprops: the nozzles mark the exhausts for contrails, with no afterburner plume
    e3: {
        file: 'aircraft/e3.glb', rot: [0, 0, 0], cockpit: [-0.0497, -0.41], flame: false, nozzleR: 0.009,
        nozzles: [[0.2058, -0.1075, -0.0215], [-0.2058, -0.1075, -0.0215], [0.3366, -0.0892, 0.0647], [-0.3366, -0.0892, 0.0647]],
    },
    kc135: {
        file: 'aircraft/kc135.glb', rot: [0, 0, 0], cockpit: [-0.05, -0.3997], flame: false, nozzleR: 0.012,
        nozzles: [[-0.3392, -0.0937, 0.056], [-0.2006, -0.1128, -0.054], [0.2006, -0.1128, -0.054], [0.3392, -0.0937, 0.056]],
    },
    a50: {
        file: 'aircraft/a50.glb', rot: [0, 0, 0], cockpit: [-0.0476, -0.3709], flame: false, nozzleR: 0.012,
        nozzles: [[0.1295, -0.0748, -0.0826], [-0.1295, -0.0748, -0.0826], [0.2176, -0.0799, -0.0402], [-0.2176, -0.0799, -0.0402]],
    },
    il78: {
        file: 'aircraft/il78.glb', rot: [0, 0, 0], cockpit: [-0.0575, -0.427], flame: false, nozzleR: 0.012,
        nozzles: [[0.1352, -0.0775, -0.1222], [-0.1352, -0.0775, -0.1222], [0.2254, -0.0816, -0.0742], [-0.2254, -0.0816, -0.0742]],
    },
    // Hartzell three-blade pusher, 3.1 m across, spun on the model's spinner behind the tail; the eye is the nose camera
    mq9: { file: 'aircraft/mq9.glb', rot: [0, 0, 0], cockpit: [0.0116, -0.4591], flame: false, nozzles: [], props: [{ x: 0, y: 0.0025, z: 0.4619, r: 0.1407, blades: 3 }] },
    rq4: { file: 'aircraft/rq4.glb', rot: [0, 0, 0], cockpit: [-0.055, -0.4517], flame: false, nozzleR: 0.0207, nozzles: [[0.0, 0.0158, 0.3731]] },
    b52: {
        file: 'aircraft/b52.glb', rot: [0, 0, 0], cockpit: [-0.0704, -0.4348], flame: false, nozzleR: 0.012,
        nozzles: [[0.2117, -0.0841, -0.1457], [0.3746, -0.0885, -0.0235], [-0.3746, -0.0885, -0.0235], [-0.2117, -0.0841, -0.1457]],
    },
    // four NK-12s, each with a contra-rotating pair of 5.6 m four-blade props 0.75 m apart: front dir 1, rear dir -1
    tu95: {
        file: 'aircraft/tu95.glb', rot: [0, 0, 0], cockpit: [-0.0558, -0.37], flame: false, nozzleR: 0.01,
        nozzles: [[-0.2499, -0.0932, -0.0721], [0.2493, -0.0932, -0.0724], [-0.1337, -0.0972, -0.1431], [0.1303, -0.0972, -0.1433]],
        props: [[-0.2492, -0.209], [0.2492, -0.209], [-0.1301, -0.2778], [0.1301, -0.2778]].flatMap(([x, z]) => [
            { x, y: -0.0873, z, r: 0.0573, blades: 4, dir: 1 }, { x, y: -0.0873, z: z + 0.0153, r: 0.0573, blades: 4, dir: -1 }]),
    },
    // the Growler: the F/A-18F file with its stores and pods (tools/aircraft/ea18g.py); the Super Hornet's nozzles given
    // explicitly (the pods confuse findNozzles), afterburner flame on
    ea18g: { file: 'aircraft/ea18g.glb', rot: [0, 0, 0], cockpit: [0.016, -0.238], nozzles: [[-0.0297, -0.0425, 0.4433], [0.0297, -0.0425, 0.4433]] },
    u2: { file: 'aircraft/u2.glb', rot: [0, 0, 0], cockpit: [-0.0616, -0.3035], nozzles: [[0, -0.039, 0.4974]], nozzleR: 0.012, flame: false },
    rc135: {
        file: 'aircraft/rc135.glb', rot: [0, 0, 0], cockpit: [-0.0501, -0.3644], flame: false, nozzleR: 0.012,
        nozzles: [[-0.3396, -0.0938, 0.092], [-0.2009, -0.1129, -0.0182], [0.2009, -0.1129, -0.0182], [0.3396, -0.0938, 0.092]],
    },
};

// Stores modelled into a third-party airframe file (missiles, bombs, drop tanks on a station the loadouts use): taken
// out at load, so the loadout's own stores hang there instead (pylons.js) and leave when they're fired. The file's
// pylons and launch rails stay. Rules, model space (metres, after scaling; boxes are [x0, y0, z0, x1, y1, z1] with x
// the distance from the centreline, so one box covers both sides):
//   { mat }       every triangle of the materials matching
//   { mat, box }  those of them wholly inside the box
//   { box }       every shell (connected piece of mesh) wholly inside the box, whatever its material
// (?stores=0 in the address switches the visible stores off, for comparing: the files' own stores stay, nothing hangs)
export const VISIBLE_STORES = !(typeof location !== 'undefined' && /[?&]stores=0\b/.test(location.search || ''));
const STRIP = {
    // the Tomcat's six Phoenixes / Sparrows and two Sidewinders
    f14: [{ mat: /^White_[01]$/ }],
    // the Eagle's four fuselage Sparrows and the four Sidewinders on the wing pylons' side rails (the centreline tank,
    // the pylons and the rails' crossbars stay)
    f15: [{ box: [1.24, -2.1, -1.85, 2.1, -1.2, 5.1] }, { box: [2.2, -1.2, -0.25, 2.75, -0.6, 2.95] }, { box: [3.08, -1.2, -0.25, 3.62, -0.6, 2.95] }],
    // the Super Hornet's tanks and missiles (its pylons and wingtip rails are another material)
    fa18: [{ mat: /^Material$/ }],
    // the Phantom's four Sparrows, four Sidewinders and centreline tank (the wing tanks stay: a Phantom is seldom without)
    f4: [{ mat: /^(Cylinder48|air_10|Cylinder27)-FACES$/ }],
    // the Tiger's wingtip Sidewinders (tools/aircraft/f5_stores.py) and centreline tank
    f5: [{ mat: /^(Store|Seeker|StoreBand|StoreMotor|Launcher|bak-FACES)$/ }],
    // the Jaguar's overwing Sidewinders (their launchers stay)
    jaguar: [{ mat: /^(Store|Seeker|StoreBand|StoreMotor)$/ }],
    a10: [{ mat: /^Alternatefile5Material$/ }],
    gripen: [{ mat: /weapons/ }],
    // the Reaper's Hellfires and Paveways (their racks stay)
    mq9: [{ mat: /^(Rocket_mat|Big_Rocket_mat)$/ }],
    // the Growler's HARMs and AMRAAMs (tools/aircraft/ea18g.py); its jamming pods and tanks stay
    ea18g: [{ box: [4.0, -1.65, -0.7, 4.9, -0.8, 3.5] }, { box: [1.0, -2.0, -1.0, 1.4, -1.6, 2.7] }],
    // the kit-built jets' missiles (tools/aircraft/<id>.py: bodies and fins in the trim atlas) and the J-8's tank
    mig31: [{ mat: /^Nozzle_Trim$/, box: [2.9, -2.0, 0.8, 3.9, -1.0, 5.4] }],
    mig25: [{ mat: /^Nozzle_Trim$/, box: [2.9, -2.3, 0.3, 5.45, -1.0, 6.4] }],
    j10: [{ mat: /^Nozzle_Trim$/, box: [2.3, -2.2, 1.4, 4.0, -1.6, 5.7] }],
    j8: [{ mat: /^Nozzle_Trim$/, box: [2.2, -1.65, 0.7, 3.75, -1.15, 5.2] }, { box: [0, -2.4, -1.5, 0.35, -1.7, 4.2] }],
};

// Apply a type's STRIP rules to its file's scene (already scaled into model space under `holder`). Exported for the
// tests' headless loader.
export function stripBakedStores(holder, id) {
    const rules = VISIBLE_STORES && STRIP[id];
    if (!rules) return 0;
    holder.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    const inBox = (b, p) => { const ax = Math.abs(p.x); return ax >= b[0] && ax <= b[3] && p.y >= b[1] && p.y <= b[4] && p.z >= b[2] && p.z <= b[5]; };
    const meshes = [];
    holder.traverse((o) => { if (o.isMesh && o.geometry && o.geometry.attributes.position) meshes.push(o); });
    let removed = 0;
    for (const o of meshes) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const name = (mats[0] && mats[0].name) || '';
        const g = o.geometry, P = g.attributes.position;
        const mine = rules.filter(r => !r.mat || (mats.length === 1 && r.mat.test(name)));
        if (!mine.length) continue;
        if (mine.some(r => r.mat && !r.box)) { removed += (g.index ? g.index.count : P.count) / 3; o.parent.remove(o); continue; }
        // which vertices lie in a box: bit 1 a material rule's (its triangles go one by one), bit 2 a shell rule's
        const flag = new Uint8Array(P.count);
        let any = false;
        for (let i = 0; i < P.count; i++) {
            v.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld);
            for (const r of mine) if (inBox(r.box, v)) { flag[i] |= r.mat ? 1 : 2; any = true; }
        }
        if (!any) continue;
        const idx = g.index ? g.index.array : null, n = idx ? idx.length : P.count;
        const vi = idx ? (k) => idx[k] : (k) => k;
        // shells: the box's vertices welded by position and joined through their triangles; a shell with a triangle
        // that reaches outside the box stays whole
        const rep = new Int32Array(P.count).fill(-1), par = new Int32Array(P.count);
        const byPos = new Map();
        for (let i = 0; i < P.count; i++) {
            par[i] = i;
            if (!(flag[i] & 2)) continue;
            v.fromBufferAttribute(P, i).applyMatrix4(o.matrixWorld);
            const k = Math.round(v.x * 2000) + ',' + Math.round(v.y * 2000) + ',' + Math.round(v.z * 2000);
            const r = byPos.get(k);
            if (r === undefined) { byPos.set(k, i); rep[i] = i; } else rep[i] = r;
        }
        const find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
        const keep = new Uint8Array(P.count); // by shell root: 1 = reaches outside
        for (let t = 0; t + 2 < n; t += 3) {
            const a = vi(t), b = vi(t + 1), c = vi(t + 2);
            const inside = (flag[a] & 2) && (flag[b] & 2) && (flag[c] & 2);
            if (inside) { const ra = find(rep[a]); par[find(rep[b])] = ra; par[find(rep[c])] = ra; }
        }
        for (let t = 0; t + 2 < n; t += 3) {
            const a = vi(t), b = vi(t + 1), c = vi(t + 2);
            if ((flag[a] & 2) && (flag[b] & 2) && (flag[c] & 2)) continue;
            for (const q of [a, b, c]) if (flag[q] & 2) keep[find(rep[q])] = 1;
        }
        const out = [];
        for (let t = 0; t + 2 < n; t += 3) {
            const a = vi(t), b = vi(t + 1), c = vi(t + 2);
            const byMat = (flag[a] & 1) && (flag[b] & 1) && (flag[c] & 1);
            const byShell = (flag[a] & 2) && (flag[b] & 2) && (flag[c] & 2) && !keep[find(rep[a])];
            if (byMat || byShell) removed++; else out.push(a, b, c);
        }
        if (out.length === n) continue;
        if (!out.length) { o.parent.remove(o); continue; }
        o.geometry = g.clone();
        o.geometry.setIndex(out);
        o.geometry.clearGroups();
    }
    return removed;
}

// A material the file marks as blended although nothing of it is see-through (full opacity, no transmission, not a
// pane of glass): from now on a solid, written to depth. True when it was one.
export function blendedSolid(m, glass) {
    if (!m.transparent || m.opacity < 1 || m.transmission > 0 || glass) return false;
    m.transparent = false; m.depthWrite = true;
    return true;
}

const cache = {};

export async function preloadModels(onProgress) {
    const loader = new GLTFLoader();
    // (a file for a type the game doesn't define yet can't be scaled to it: skip it)
    const entries = Object.entries(MODEL_FILES).filter(([id]) => AIRCRAFT[id]);
    let done = 0;
    await Promise.all(entries.map(async ([id, info]) => {
        try {
            const [gltf, gear] = await Promise.all([loader.loadAsync('models/' + info.file),
                info.gear && loader.loadAsync('models/' + info.gear).catch((e) => console.warn('[models] failed to load', info.gear, e))]);
            const r = normaliseGLTF(gltf.scene, id, info);
            if (gear) {
                try {
                    r.gear = normaliseGear(gear.scene, r.frame, r.object);
                    r.rig.gearContacts = r.gear.contacts;
                } catch (e) { r.gear = null; console.warn('[models] could not set up the gear of', id, e); }
            }
            r.object = safeSegment(r.object, id);
            weldModel(r.object); // (surfaces.js unwelds only what a flap or brake is cut from, models.js ensureSurfaces)
            cache[id] = r;
        } catch (e) {
            console.warn('[models] failed to load', info.file, e);
        }
        done++;
        onProgress && onProgress(done / entries.length);
    }));
}

function safeSegment(obj, id) {
    try { return segmentModel(obj, AIRCRAFT[id].length); } catch (e) { console.warn('[models] could not segment', id, e); return obj; }
}

function normaliseGLTF(root, id, info) {
    const spec = AIRCRAFT[id];
    const holder = new THREE.Group();
    const inner = new THREE.Group();
    inner.add(root);
    if (info.rot) inner.rotation.set(info.rot[0], info.rot[1], info.rot[2]);
    holder.add(inner);
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(holder);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const scale = spec.length / size.z;
    inner.position.copy(center).multiplyScalar(-scale);
    inner.scale.setScalar(scale);
    holder.updateMatrixWorld(true);
    // (after scaling and centring on the file as it came, so the model sits where it always did)
    stripBakedStores(holder, id);

    root.traverse((o) => {
        if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((m) => {
                if (!m) return;
                if (info.paint && m.color && !m.map) {
                    // uniform untextured models get the aircraft's paint scheme
                    const lum = m.color.r + m.color.g + m.color.b;
                    if (lum > 0.4 && !m.transparent) m.color.setHex(spec.proc?.paint ?? 0x7a848e);
                }
                // KHR_materials_transmission makes three.js re-render every opaque object into a
                // transmission target each frame: plain transparency looks the same on a canopy
                const glass = m.transmission > 0 || (m.transparent && m.opacity < 1) || /glass|canopy|cockpit|window/i.test(m.name || '');
                // An airframe exported as "blended" at full opacity would be drawn with the glass, without writing depth:
                // its far side shows through its near side, and clouds and haze are drawn over it (a see-through jet).
                // tools/aircraft/blended.mjs repairs such a file (tests/airframes.test.mjs keeps them repaired); a new
                // model that slips through is at least drawn as a solid
                if (blendedSolid(m, glass)) console.warn('[models]', id, 'material', m.name, 'is blended at full opacity: drawn as a solid (run tools/aircraft/blended.mjs)');
                // a dark painted skin with markings that must survive a livery (MODEL_FILES livery: 'regrey')
                if (info.livery === 'regrey' && m.map && !glass) m.userData.liveryRegrey = true;
                if (m.transmission > 0) {
                    m.transmission = 0;
                    m.transparent = true;
                    m.opacity = Math.min(m.opacity ?? 1, 0.35);
                }
                if ('roughness' in m) {
                    if (glass) {
                        m.roughness = Math.min(m.roughness ?? 0.1, 0.15);
                        m.envMapIntensity = 1.3;
                    } else {
                        // painted airframes: GLB metalness 1 turns them into sky mirrors (dark navy)
                        m.roughness = clamp01(m.roughness ?? 0.6, 0.35, 0.7);
                        // paint is a dielectric coat: at 0.3 metallic a dark grey skin mirrors the blue sky and reads royal blue
                        m.metalness = clamp01(m.metalness ?? 0.1, 0.02, info.metal ?? 0.1);
                        // the sky light (hemisphere + environment) is strongly blue: grey-blue paint under it
                        // turns royal blue, so keep military greys close to neutral and the sky fill modest
                        if (m.color && !m.userData.noPaint && !m.userData.tamed) { m.userData.tamed = true; tamePaint(m.color, !!m.map); }
                        m.envMapIntensity = 0.55;
                    }
                }
                if (m.transparent && m.opacity < 1) {
                    m.depthWrite = false;
                }
            });
        }
    });
    // moving parts (a rotodome, a tanker's boom and drogues: rigparts.js) are taken out before the airframe is cut
    // into damage sections, and each instance gets its own copy (createAircraftModel)
    const partTemplates = extractRigParts(holder);
    const box2 = new THREE.Box3().setFromObject(holder);
    const rig = {
        length: spec.length,
        halfSpan: (box2.max.x - box2.min.x) / 2,
        height: box2.max.y - box2.min.y,
        minY: box2.min.y,
        nozzles: info.nozzles ? info.nozzles.map(n => new THREE.Vector3(n[0] * spec.length, n[1] * spec.length, n[2] * spec.length)) : findNozzles(holder, spec, box2),
        nozzleR: (info.nozzleR ?? 0.028) * spec.length,
        wingtips: findWingtips(holder, box2),
        cockpit: new THREE.Vector3(0, (info.cockpit?.[0] ?? 0.05) * spec.length, (info.cockpit?.[1] ?? -0.27) * spec.length),
        fixedGear: !!info.fixedGear, // the model has its own (non-retracting) wheels
        flame: info.flame !== false, // false: turbofans / turboprops, the nozzles only mark the exhausts (contrails)
    };
    // propellers: separate spinning props (the model's own blades are removed at import, or static).
    // props: [{ x, y, z, r, blades, style }] in fractions of the length (a turboprop's engines), or the older
    // prop: { y, r, blades } for a single prop just ahead of the nose. aircraft.js spins them (updateProps).
    const L = spec.length;
    const hs = Math.max(-box2.min.x, box2.max.x);
    const props = info.props || (info.prop ? [{ ...info.prop, x: 0, z: (box2.min.z - 0.015 * L) / L }] : []);
    if (props.length) {
        rig.propTemplates = props.map((p) => {
            const prop = makeProp(p.r * L, p.blades, p);
            prop.position.set((p.x ?? 0) * L, p.y * L, p.z * L);
            // the airframe section it rides on (an outboard engine goes with its wing when that is shot off)
            prop.userData.region = regionAt(prop.position.x, prop.position.z, L, hs);
            return prop;
        });
    }
    // the rig parts ride on the airframe section they sit in; a receiver's refuelling point (rigparts.js REFUEL,
    // or the entry's own `refuel`) is an empty named 'refuel' among them
    const refuel = info.refuel ?? REFUEL[id.replace(/^new_/, '')];
    if (refuel) partTemplates.push(refuelTemplate(refuel, L));
    for (const t of partTemplates) t.userData.region = regionAt(t.position.x, t.position.z, L, hs);
    if (partTemplates.length) rig.partTemplates = partTemplates;
    // frame: the file → model space transform (a gear file in the same frame goes through it too)
    return { object: holder, rig, frame: inner.matrixWorld.clone() };
}

// ── Retractable gear of its own (MODEL_FILES `gear`) ──
// For a model whose real gear should fold away rather than the game's generic struts (aircraft.js buildGear): a
// second file in the airframe file's own frame, modelled extended. Each top-level node is one leg (nose, left main,
// right main): origin on its retraction pivot, glTF extras axis [x, y, z] (file coordinates), angle (degrees from down
// to up, a positive turn about axis), kind ('nose' | 'main') and contact (the bottom of its wheels). A child with its
// own axis / angle extras is a linked sub-part that follows the leg's turn (gearLinkUpdate): extras from, to (the
// share of the leg's travel it moves in) and fixed (it stays on the airframe: a door hinged to the hull). A material
// with extras share: <airframe material name> draws with that (already tuned) material (paint 1: takes the livery
// with the airframe, like a door in the hull's skin) or a copy of it liveries leave alone (legs, wheels); any other
// material is used as it comes. Returns templates in model space (never segmented or cut: createAircraftModel adds
// fresh copies, addGear) and the contact points in model space, in the same order.
export function normaliseGear(root, frame, airframe) {
    const byName = new Map(), own = new Map();
    airframe.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) if (m) byName.set(m.name, m); });
    const material = (m) => {
        const src = m && m.userData.share && byName.get(m.userData.share);
        if (!src) return m;
        if (m.userData.paint) return src;
        if (!own.has(m.name)) {
            const c = src.clone();
            c.name = m.name;
            c.userData.noPaint = true;
            own.set(m.name, c);
        }
        return own.get(m.name);
    };
    const holder = new THREE.Group();
    holder.matrixAutoUpdate = false;
    holder.matrix.copy(frame);
    holder.add(root);
    holder.updateMatrixWorld(true);
    const rot = new THREE.Quaternion();
    frame.decompose(new THREE.Vector3(), rot, new THREE.Vector3());
    const dir = (a) => new THREE.Vector3().fromArray(a).applyQuaternion(rot).normalize();
    // a leg or linked sub-part: a group on its pivot (no turn, no scale) holding its meshes, baked into model space
    const bake = (node, parentOrigin) => {
        const origin = node.getWorldPosition(new THREE.Vector3());
        const g = new THREE.Group();
        g.name = node.name;
        g.position.copy(origin).sub(parentOrigin);
        const take = (o) => {
            if (o.isMesh) {
                const geo = o.geometry.clone().applyMatrix4(o.matrixWorld).translate(-origin.x, -origin.y, -origin.z);
                const m = new THREE.Mesh(geo, Array.isArray(o.material) ? o.material.map(material) : material(o.material));
                m.castShadow = true; m.receiveShadow = true;
                g.add(m);
            }
            for (const c of o.children) {
                if (!c.userData.axis) { take(c); continue; }
                const u = c.userData, sub = bake(c, origin);
                sub.userData.gearLink = { axis: dir(u.axis).toArray(), angle: u.angle * Math.PI / 180, from: u.from ?? 0, to: u.to ?? 1, fixed: !!u.fixed, home: sub.position.toArray() };
                g.add(sub);
            }
        };
        take(node);
        return g;
    };
    const parts = [], contacts = [];
    for (const node of [...root.children]) {
        const u = node.userData;
        if (!u.axis || !u.angle) continue;
        const part = bake(node, new THREE.Vector3());
        part.userData.gear = { axis: dir(u.axis), angle: u.angle * Math.PI / 180, kind: u.kind || (/nose/i.test(node.name) ? 'nose' : 'main') };
        parts.push(part);
        contacts.push(u.contact ? new THREE.Vector3().fromArray(u.contact).applyMatrix4(frame) : lowestPoint(part));
    }
    return { parts, contacts };
}

function lowestPoint(obj) {
    const v = new THREE.Vector3(), best = new THREE.Vector3(0, Infinity, 0);
    obj.updateMatrixWorld(true);
    obj.traverse((o) => {
        if (!o.isMesh) return;
        const p = o.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) if (v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).y < best.y) best.copy(v);
    });
    return best;
}

// A linked gear sub-part follows its leg's turn: the leg's quaternion (the game turns it about userData.gear.axis)
// says how far up it is (0 down … 1 up); the sub-part turns link.angle · k about its own origin, k running 0 → 1 over
// [from, to] of that. A fixed one (a door on the hull, a direct child of the leg) stays put on the airframe instead of
// riding on the leg. So the game only turns the three legs; installed as the sub-part's updateMatrix (addGear).
const _glq = new THREE.Quaternion(), _glp = new THREE.Quaternion(), _gla = new THREE.Vector3();
function gearLinkUpdate() {
    const L = this.userData.gearLink;
    let leg = this.parent;
    while (leg && !leg.userData.gear) leg = leg.parent;
    let t = 0;
    if (leg) {
        const g = leg.userData.gear, q = leg.quaternion, s = q.w < 0 ? -1 : 1;
        t = clamp01(2 * Math.atan2(s * (q.x * g.axis.x + q.y * g.axis.y + q.z * g.axis.z), s * q.w) / g.angle, 0, 1);
    }
    const k = L.to > L.from ? clamp01((t - L.from) / (L.to - L.from), 0, 1) : +(t >= L.to);
    _glq.setFromAxisAngle(_gla.fromArray(L.axis), L.angle * k);
    if (L.fixed) {
        _glp.copy(this.parent.quaternion).invert();
        this.position.fromArray(L.home).applyQuaternion(_glp);
        this.quaternion.copy(_glp).multiply(_glq);
    } else {
        this.quaternion.copy(_glq);
    }
    THREE.Object3D.prototype.updateMatrix.call(this);
}

// Fresh copies of a type's gear legs on a new model instance: direct children of the model, sharing the templates'
// geometry and materials (don't dispose them). rig.gearParts: the legs, in the gear file's order (the same as
// rig.gearContacts), each with userData.gear = { axis, angle, kind }.
export function addGear(object, rig, templates) {
    rig.gearParts = templates.map((t) => {
        const c = t.clone(true);
        const g = t.userData.gear;
        c.userData.gear = { axis: g.axis.clone(), angle: g.angle, kind: g.kind };
        c.traverse(o => { if (o.userData.gearLink) o.updateMatrix = gearLinkUpdate; });
        object.add(c);
        return c;
    });
    rig.retractGear = true;
}

// Pose a model's own gear (preview tool / hangar): k = 1 down … 0 up, turning each leg by (1 − k) · angle about its
// axis as the game does (the linked sub-parts follow)
export function poseGear(rig, k) {
    for (const p of rig.gearParts || []) p.quaternion.setFromAxisAngle(p.userData.gear.axis, (1 - k) * p.userData.gear.angle);
}

// ── Propellers ──
// A prop is `blades` twisted, two-sided blades plus a blur disc, built facing forward: the disc lies in the local
// xy plane and the prop turns about local z (the aircraft's long axis), clockwise seen from behind. The disc starts
// hidden and the blades opaque (parked aircraft merge them as they are); aircraft.js fades the blades and shows the
// disc as the prop speeds up. Blade stations: [radius, chord, sweep back, pitch in degrees], radius / chord / sweep as
// fractions of the prop radius. 'scimitar': the C-130J's six-bladed Dowty R391, wide blades with swept-back tips.
// 'hs14sf': the Hamilton Sundstrand 14SF (CL-415, Dash 8, ATR 42): broad straight blades with rounded tips.
// opts.dir -1: a prop turning the other way (counter-clockwise seen from behind: the rear prop of a contra-rotating
// pair), its blades mirrored so they still bite the air leading edge first.
const PROP_BLADES = {
    paddle: [[0.12, 0.07, 0, 42], [0.3, 0.095, 0, 34], [0.55, 0.095, 0, 27], [0.8, 0.085, 0, 21], [0.95, 0.065, 0, 18], [1, 0.035, 0, 17]],
    scimitar: [[0.14, 0.075, 0, 50], [0.26, 0.11, -0.012, 43], [0.45, 0.14, -0.006, 34], [0.63, 0.145, 0.015, 27], [0.78, 0.13, 0.045, 23],
        [0.89, 0.105, 0.08, 20], [0.96, 0.075, 0.115, 18], [1, 0.035, 0.14, 17]],
    hs14sf: [[0.13, 0.07, 0, 50], [0.22, 0.105, 0, 44], [0.35, 0.13, 0, 37], [0.5, 0.14, 0, 31], [0.65, 0.138, 0, 26], [0.78, 0.128, 0.002, 22],
        [0.88, 0.11, 0.008, 19.5], [0.95, 0.085, 0.016, 18], [0.99, 0.05, 0.024, 17], [1, 0.02, 0.026, 16.5]],
};
function makeProp(R, n, opts = {}) {
    const st = PROP_BLADES[opts.style] || PROP_BLADES.paddle;
    const pos = [], idx = [];
    for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const base = pos.length / 3;
        for (const [r, chord, sweep, pitch] of st) {
            // along the chord: leading edge (+x, the way the blade moves) 45 %, trailing edge 55 %; the pitch turns
            // the chord about the blade's own axis, leading edge forward (-z)
            const p = pitch * Math.PI / 180, cp = Math.cos(p), sp = Math.sin(p);
            for (const u of [0.45 * chord, -0.55 * chord]) {
                const x = (u * cp - sweep) * R, y = r * R, z = -u * sp * R;
                pos.push(x * ca - y * sa, x * sa + y * ca, z);
            }
        }
        for (let i = 0; i < st.length - 1; i++) {
            const q = base + i * 2;
            idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
        }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const dir = opts.dir < 0 ? -1 : 1;
    if (dir < 0) geo.scale(-1, 1, 1);
    geo.computeVertexNormals();
    const bladeMat = new THREE.MeshStandardMaterial({ color: opts.color ?? 0x1c1d1f, roughness: 0.55, metalness: 0.25, side: THREE.DoubleSide });
    const discMat = new THREE.MeshBasicMaterial({ color: 0x1d1f22, map: propBlurTexture(n), transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    bladeMat.userData.noPaint = discMat.userData.noPaint = true;
    const blades = new THREE.Mesh(geo, bladeMat);
    blades.name = 'propBlades';
    const disc = new THREE.Mesh(new THREE.RingGeometry(0.1 * R, R, 48, 1), discMat);
    disc.name = 'propDisc';
    disc.visible = false;
    if (dir < 0) disc.scale.x = -1; // the blur trails the blades the other way round
    const prop = new THREE.Group();
    prop.add(blades, disc);
    prop.userData.isProp = true;
    prop.userData.blades = n;
    prop.userData.dir = dir;
    return prop;
}

// The blur disc: a smear behind each blade (densest right behind it, the prop turns clockwise seen from behind),
// clear over the hub, a soft rim. Drawn as seen from behind: canvas x → +x, canvas up → +y.
const _propBlur = new Map();
function propBlurTexture(n) {
    if (_propBlur.has(n)) return _propBlur.get(n);
    const S = 256, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    const cg = g.createConicGradient(-Math.PI / 2, S / 2, S / 2); // offsets run clockwise from +y (blade 0)
    for (let k = 0; k < n; k++) {
        cg.addColorStop(k / n, 'rgba(255,255,255,0.4)');
        cg.addColorStop((k + 0.985) / n, 'rgba(255,255,255,1)');
    }
    g.fillStyle = cg;
    g.fillRect(0, 0, S, S);
    g.globalCompositeOperation = 'destination-in';
    const rg = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    rg.addColorStop(0, 'rgba(0,0,0,0)'); rg.addColorStop(0.13, 'rgba(0,0,0,0)'); rg.addColorStop(0.24, 'rgba(0,0,0,0.75)');
    rg.addColorStop(0.85, 'rgba(0,0,0,0.9)'); rg.addColorStop(0.96, 'rgba(0,0,0,1)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, S, S);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    _propBlur.set(n, t);
    return t;
}

// A fresh instance of a model's props, with materials of their own (each prop fades as it spins up or down),
// hung on the airframe section it sits in, or on the model itself.
function addProps(object, templates) {
    return (templates || []).map((t) => {
        const c = t.clone(true);
        c.traverse(o => { if (o.isMesh) o.material = o.material.clone(); });
        const g = (t.userData.region && object.children.find(ch => ch.userData.region === t.userData.region)) || object;
        if (g !== object) c.position.sub(g.position);
        g.add(c);
        return c;
    });
}

// Find the engine exhausts from the geometry: the rear-most vertices close to the
// centreline (excluding fins/stabilisers), split left/right for twin engines.
function findNozzles(obj, spec, box) {
    if (spec.category === 'civil') return []; // airliners/transports: engines are on the wings
    const L = spec.length;
    const n = spec.proc?.engines ?? 1;
    const pts = [];
    const v = new THREE.Vector3();
    obj.traverse((o) => {
        if (!o.isMesh || !o.geometry.attributes.position) return;
        const p = o.geometry.attributes.position;
        const step = Math.max(1, Math.floor(p.count / 6000));
        for (let i = 0; i < p.count; i += step) {
            v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
            if (v.z > box.max.z - L * 0.12 && Math.abs(v.x) < L * 0.12) pts.push(v.clone());
        }
    });
    if (pts.length < 8) return defaultNozzles(spec, box);
    // the fuselage tail: median height of those points, then keep points near it
    const ys = pts.map(p => p.y).sort((a, b) => a - b);
    const yMed = ys[Math.floor(ys.length * 0.4)];
    const near = pts.filter(p => Math.abs(p.y - yMed) < L * 0.05);
    if (near.length < 4) return defaultNozzles(spec, box);
    const zMax = Math.max(...near.map(p => p.z));
    const rear = near.filter(p => p.z > zMax - L * 0.05);
    const y = rear.reduce((a, p) => a + p.y, 0) / rear.length;
    const z = zMax - L * 0.01;
    if (n === 1) return [new THREE.Vector3(0, y, z)];
    const side = rear.filter(p => Math.abs(p.x) > L * 0.005);
    const xs = side.map(p => Math.abs(p.x));
    const x = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : (spec.proc?.spacing ?? 0.05) * L;
    const sx = clamp01(x, L * 0.025, L * 0.09);
    return [new THREE.Vector3(-sx, y, z), new THREE.Vector3(sx, y, z)];
}

function defaultNozzles(spec, box) {
    const n = spec.proc?.engines ?? 1;
    const L = spec.length;
    const z = box.max.z - L * 0.02;
    const y = (box.min.y + box.max.y) * 0.5 - L * 0.01;
    if (n === 1) return [new THREE.Vector3(0, y, z)];
    const s = (spec.proc?.spacing ?? 0.06) * L;
    return [new THREE.Vector3(-s, y, z), new THREE.Vector3(s, y, z)];
}

function findWingtips(obj, box) {
    // locate the extreme-x vertices: those are the wingtips (for contrails and nav lights)
    let best = [null, null];
    const v = new THREE.Vector3();
    obj.traverse((o) => {
        if (!o.isMesh) return;
        const p = o.geometry.attributes.position;
        o.updateMatrixWorld(true);
        const step = Math.max(1, Math.floor(p.count / 4000));
        for (let i = 0; i < p.count; i += step) {
            v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
            if (!best[0] || v.x < best[0].x) best[0] = v.clone();
            if (!best[1] || v.x > best[1].x) best[1] = v.clone();
        }
    });
    if (!best[0]) return [new THREE.Vector3(box.min.x, 0, 2), new THREE.Vector3(box.max.x, 0, 2)];
    return best;
}

// ── Public: get a fresh model instance for an aircraft ──
// Flaps and speed brakes are cut from a type's skin once, before any copy of it shares the geometry: in the
// background while the menu is up (precutSurfaces), or on the spot when a type is needed before that
function ensureSurfaces(id) {
    const src = cache[id];
    if (!src || src.surfacesCut) return;
    src.surfacesCut = true;
    try { cutSurfaces(src.object, id, AIRCRAFT[id].length); } catch (e) { console.warn('[models] could not cut surfaces for', id, e); }
    // the torn ends its sections show when one is shot off (damage.js: worked out now, hung on a jet when it loses one)
    try { prepareCaps(id, src.object); } catch (e) { console.warn('[models] could not cap the sections of', id, e); }
    weldModel(src.object); // (the cut needs the segmented soup; every copy shares the welded geometry from here on)
    splitTwoSidedAll(src.object);
}

// see-through two-sided parts (canopies) as back- and front-face meshes: three would switch such a material's side,
// and with it the shader program, twice every draw (meshmerge.js splitTwoSided)
function splitTwoSidedAll(root) {
    const list = [];
    root.traverse((o) => { if (o.isMesh && drawsTwice(o.material)) list.push(o); });
    for (const o of list) splitTwoSided(o);
}

// share each mesh's duplicate vertices through an index (meshmerge.js weldGeometry: the same triangles, a third
// to a half of the memory)
export function weldModel(root) {
    const done = new Map(); // (meshes sharing a geometry share its welded copy)
    root.traverse((o) => {
        if (!o.isMesh) return;
        if (done.has(o.geometry)) { o.geometry = done.get(o.geometry); o.userData.welded = true; return; }
        if (o.geometry.index) return;
        const src = o.geometry, g = weldGeometry(src);
        if (g !== src) { done.set(src, g); src.dispose(); o.geometry = g; o.userData.welded = true; }
    });
}

// Cut every loaded type's surfaces, one type per idle moment (a type takes up to ~0.4 s), so a type first
// seen mid-sortie (a new enemy wave) doesn't stall a frame
export function precutSurfaces() {
    const ids = Object.keys(cache).filter(id => !cache[id].surfacesCut);
    const idle = window.requestIdleCallback || ((f) => setTimeout(f, 30));
    const next = () => {
        const id = ids.shift();
        if (!id) return;
        ensureSurfaces(id);
        idle(next, { timeout: 500 });
    };
    idle(next, { timeout: 500 });
}

export function createAircraftModel(id) {
    if (cache[id]) {
        const src = cache[id];
        ensureSurfaces(id);
        const object = src.object.clone(true);
        const rig = cloneRig(src.rig);
        rig.props = addProps(object, src.rig.propTemplates);
        if (src.gear) addGear(object, rig, src.gear.parts);
        rig.parts = attachRigParts(object, src.rig.partTemplates); // rigparts.js: rotodome, boom, drogues, refuel
        return { object, rig, fromFile: true };
    }
    if (!cache['proc_' + id]) {
        const r = buildProcedural(id);
        // spinning props stay separate so segmentation doesn't bake them into the airframe
        r.rig.propTemplates = (r.rig.props || []).map(pr => {
            pr.parent && pr.parent.remove(pr);
            pr.userData.region = regionAt(pr.position.x, pr.position.z, AIRCRAFT[id].length, AIRCRAFT[id].span / 2);
            return pr;
        });
        r.rig.props = [];
        r.object = safeSegment(r.object, id);
        weldModel(r.object);
        splitTwoSidedAll(r.object);
        r.surfacesCut = true; // (no surface definitions to cut from a procedural model: precutSurfaces passes it by)
        cache['proc_' + id] = r;
    }
    const src = cache['proc_' + id];
    const object = src.object.clone(true);
    const rig = cloneRig(src.rig);
    rig.props = addProps(object, src.rig.propTemplates);
    rig.parts = {};
    return { object, rig, fromFile: false };
}

export function hasFileModel(id) { return !!cache[id]; }

// A type's model as it is kept here (whole, its surfaces cut and stowed; every jet of the type is a copy of it), or
// null if none has been made yet. Read only: pylons.js measures the stations on it.
export function modelTemplate(id, cut = true) {
    if (cache[id]) {
        // (cut false: only if its flaps and brakes are cut already: don't do that work now)
        if (!cache[id].surfacesCut) { if (!cut) return null; ensureSurfaces(id); }
        return cache[id].object;
    }
    return cache['proc_' + id] ? cache['proc_' + id].object : null;
}

// ── Paint schemes ──
export const LIVERIES = {
    default: { label: 'STOCK', color: null },
    ghost: { label: 'GHOST', color: 0xb9c3cc },
    navy: { label: 'NAVY', color: 0x3d74d0 },
    desert: { label: 'DESERT', color: 0xe0bf82 },
    arctic: { label: 'ARCTIC', color: 0xf4f7fa },
    black: { label: 'STEALTH', color: 0x3c4046 },
    red: { label: 'RED ACE', color: 0xe8321f },
    orange: { label: 'ORANGE', color: 0xff8a1c },
    green: { label: 'JUNGLE', color: 0x5f9a3a },
};

export function applyLivery(model, key) {
    const liv = LIVERIES[key] || LIVERIES.default;
    const white = new THREE.Color(1, 1, 1);
    model.traverse((o) => {
        if (!o.isMesh || Array.isArray(o.material)) return;
        if (!o.userData.origMat) o.userData.origMat = o.material;
        const base = o.userData.origMat;
        // paint goes on the airframe only: not the pilot, seat, glass, tyres or engine parts
        const unpainted = /pilot|seat|helmet|glass|canopy|cockpit|tyre|tire|wheel|nozzle|engine|exhaust/i.test(base.name || '');
        if (!liv.color || unpainted || base.isShaderMaterial || base.transparent || base.isMeshPhysicalMaterial || base.userData?.noPaint || !base.color) {
            if (o.material !== base) o.material.dispose();
            o.material = base;
            return;
        }
        const lum = (base.color.r + base.color.g + base.color.b) / 3;
        if (lum < 0.06 && !base.map) { o.material = base; return; } // keep dark trim, tyres, nozzles
        if (o.material !== base) o.material.dispose();
        const m = base.clone();
        const c = new THREE.Color(liv.color);
        if (base.map && base.userData.liveryRegrey) {
            // black (or any dark) paint can't be multiplied into a colour: the texture itself is repainted instead
            // (the paint in the livery's colour, the markings kept), and the material colour stays
            m.map = regreyTexture(base.map, key, c);
        } else if (base.map) {
            // textured skins are dark grey, and colour multiplies the texture: compensate so paint reads bright
            const texLum = base.map.userData.avgLum ?? (base.map.userData.avgLum = textureLuminance(base.map));
            m.color.copy(c).multiplyScalar(clamp01(0.55 / Math.max(texLum, 0.08), 1, 3.2));
        }
        else m.color.copy(c).multiplyScalar(clamp01(lum / 0.4, 0.85, 1.2));
        // paint is less metallic than bare metal, so it reads as a bright colour
        if ('metalness' in m) { m.metalness = Math.min(m.metalness, 0.15); m.roughness = Math.max(0.4, Math.min(m.roughness, 0.6)); }
        o.material = m;
    });
}
function clamp01(v, a, b) { return Math.max(a, Math.min(b, v)); }

// A livery on a 'regrey' skin (MODEL_FILES livery): the texture's unsaturated pixels (the paint with its panel lines,
// stencils and baked shading) are repainted in the livery colour, keeping their brightness relative to the paint's
// own (the median of the unsaturated pixels), while saturated ones (gold, red stencils, a badge) stay as they are;
// the same rule as tools/aircraft/atlas.py regrey(). Saturation is measured against a floor of 64: the JPEG's
// subsampled colour leaves tinted near-black pixels round bright markings, and dark paint must be repainted however
// tinted it looks. d: RGBA bytes (sRGB), repainted in place; hex: the livery colour (sRGB).
export function regreyPixels(d, hex) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if ((mx - mn) < 0.22 * Math.max(mx, 64) && lum > 4) hist[lum | 0]++;
    }
    let n = 0, ref = 40;
    const half = hist.reduce((a, b) => a + b, 0) / 2;
    for (let v = 0; v < 256; v++) { n += hist[v]; if (n >= half) { ref = Math.max(v, 4); break; } }
    const tr = (hex >> 16) & 255, tg = (hex >> 8) & 255, tb = hex & 255;
    for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const k = clamp01(((mx - mn) / Math.max(mx, 64) - 0.22) / 0.12, 0, 1);
        if (k >= 1) continue;
        const f = (0.2126 * r + 0.7152 * g + 0.0722 * b) / ref;
        d[i] = Math.min(255, tr * f) * (1 - k) + r * k;
        d[i + 1] = Math.min(255, tg * f) * (1 - k) + g * k;
        d[i + 2] = Math.min(255, tb * f) * (1 - k) + b * k;
    }
    return d;
}
// The repainted texture: a canvas copy per livery, the last two kept per texture (an older one is disposed: three.js
// uploads it again if anything still draws with it).
const _regrey = new WeakMap();
function regreyTexture(map, key, color) {
    let cache = _regrey.get(map);
    if (!cache) _regrey.set(map, cache = new Map());
    if (cache.has(key)) { const t = cache.get(key); cache.delete(key); cache.set(key, t); return t; }
    let tex = map;
    try {
        const img = map.image, w = img.width, h = img.height;
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const id = ctx.getImageData(0, 0, w, h);
        regreyPixels(id.data, color.getHex());
        ctx.putImageData(id, 0, 0);
        tex = new THREE.CanvasTexture(cv);
        for (const p of ['flipY', 'colorSpace', 'wrapS', 'wrapT', 'anisotropy', 'channel', 'minFilter', 'magFilter', 'generateMipmaps']) tex[p] = map[p];
        tex.needsUpdate = true;
    } catch (e) { tex = map; }
    cache.set(key, tex);
    while (cache.size > 2) {
        const [k0, t0] = cache.entries().next().value;
        cache.delete(k0);
        if (t0 !== map) t0.dispose();
    }
    return tex;
}

// Low-saturation paints (greys, grey-blues) are pulled toward neutral; bright liveries are left alone.
// A textured skin gets a faint warm tint instead (its colour multiplies the texture).
const _hsl = {};
function tamePaint(color, textured) {
    if (textured) { color.multiply(_warm); return color; }
    color.getHSL(_hsl);
    if (_hsl.s < 0.4) color.setHSL(_hsl.h, _hsl.s * 0.35, _hsl.l);
    return color;
}
const _warm = new THREE.Color(1.03, 1.0, 0.94);

// Panel lines, rivets and a little grime, tiled at ~2 m (multiplies the paint colour)
let panelTex = null;
function panelTexture() {
    if (panelTex) return panelTex;
    const S = 256, c = document.createElement('canvas');
    c.width = c.height = S;
    const x = c.getContext('2d');
    x.fillStyle = '#e6e6e6'; x.fillRect(0, 0, S, S);
    const img = x.getImageData(0, 0, S, S), d = img.data;
    for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 12; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
    x.putImageData(img, 0, 0);
    // a few big soft grime patches
    for (let k = 0; k < 10; k++) {
        const px = Math.random() * S, py = Math.random() * S, r = 20 + Math.random() * 50;
        const g = x.createRadialGradient(px, py, 0, px, py, r);
        g.addColorStop(0, 'rgba(90,90,90,0.08)'); g.addColorStop(1, 'rgba(90,90,90,0)');
        x.fillStyle = g; x.fillRect(0, 0, S, S);
    }
    // panel seams (a staggered grid), rivet lines along some of them
    x.strokeStyle = 'rgba(40,40,40,0.22)'; x.lineWidth = 1.2;
    const rows = [0, 70, 140, 200];
    for (let r = 0; r < rows.length; r++) {
        x.beginPath(); x.moveTo(0, rows[r] + 0.5); x.lineTo(S, rows[r] + 0.5); x.stroke();
        const y0 = rows[r], y1 = rows[r + 1] ?? S;
        for (let cx = (r % 2) * 48; cx < S; cx += 96) { x.beginPath(); x.moveTo(cx + 0.5, y0); x.lineTo(cx + 0.5, y1); x.stroke(); }
    }
    x.fillStyle = 'rgba(30,30,30,0.16)';
    for (const y of [4, 74, 144]) for (let px = 3; px < S; px += 8) x.fillRect(px, y, 1.5, 1.5);
    // a couple of access hatches
    x.strokeStyle = 'rgba(40,40,40,0.25)'; x.lineWidth = 1;
    x.strokeRect(20.5, 90.5, 28, 18); x.strokeRect(160.5, 20.5, 22, 30);
    panelTex = new THREE.CanvasTexture(c);
    panelTex.colorSpace = THREE.SRGBColorSpace;
    panelTex.wrapS = panelTex.wrapT = THREE.RepeatWrapping;
    panelTex.repeat.set(0.3, 0.3); // uvs are in metres: one tile per ~3.3 m
    panelTex.anisotropy = 4;
    return panelTex;
}

// Average brightness of a texture (0..1), sampled on a tiny canvas
function textureLuminance(tex) {
    try {
        const img = tex.image;
        if (!img || !img.width) return 0.5;
        const c = document.createElement('canvas');
        c.width = c.height = 16;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, 16, 16);
        const d = ctx.getImageData(0, 0, 16, 16).data;
        let sum = 0;
        for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 765;
        const srgb = sum / (d.length / 4);
        return srgb * srgb; // rough sRGB → linear
    } catch (e) { return 0.5; }
}

function cloneRig(r) {
    return {
        ...r,
        nozzles: r.nozzles.map(v => v.clone()),
        wingtips: r.wingtips.map(v => v.clone()),
        cockpit: r.cockpit.clone(),
        props: r.props ? [...r.props] : [],
        ...(r.gearContacts && { gearContacts: r.gearContacts.map(v => v.clone()) }),
    };
}

// ═══════════════════════════════════════════════════════════════
// Procedural builder
// ═══════════════════════════════════════════════════════════════
const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x1a2430, metalness: 0.1, roughness: 0.05, transmission: 0, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.6 });
const goldGlassMat = new THREE.MeshPhysicalMaterial({ color: 0x5a4a20, metalness: 0.6, roughness: 0.08, clearcoat: 1, envMapIntensity: 1.8 });
const nozzleMat = new THREE.MeshStandardMaterial({ color: 0x3a3632, metalness: 0.85, roughness: 0.35 });
const darkMat = new THREE.MeshStandardMaterial({ color: 0x1b1d20, metalness: 0.3, roughness: 0.6 });
const radomeMat = new THREE.MeshStandardMaterial({ color: 0x4a4f54, metalness: 0.05, roughness: 0.6, envMapIntensity: 0.6 });
radomeMat.userData.noPaint = true;

// Superellipse loft along z. stations: [z, halfWidth, halfHeight, yOffset, squareness]
export function loft(stations, radial = 20) {
    const pos = [], idx = [], uv = [];
    for (let s = 0; s < stations.length; s++) {
        const [z, w, h, y, n = 2.2] = stations[s];
        // uvs in metres: u around the section (approximate arc length), v along the length
        const perim = Math.PI * (w + h);
        for (let i = 0; i <= radial; i++) {
            const a = (i / radial) * Math.PI * 2;
            const c = Math.cos(a), sn = Math.sin(a);
            const px = w * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
            const py = h * Math.sign(sn) * Math.pow(Math.abs(sn), 2 / n);
            pos.push(px, py + y, z);
            uv.push((i / radial) * perim, z);
        }
    }
    const R = radial + 1;
    for (let s = 0; s < stations.length - 1; s++) for (let i = 0; i < radial; i++) {
        const a = s * R + i, b = a + 1, c = a + R, d = c + 1;
        idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
}

// Planform polygon (x = span, z = chord) extruded to a thin lifting surface
function surface(points, thickness) {
    const shape = new THREE.Shape();
    points.forEach(([x, z], i) => (i ? shape.lineTo(x, z) : shape.moveTo(x, z)));
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, {
        depth: thickness * 0.4, bevelEnabled: true, bevelThickness: thickness * 0.3, bevelSize: thickness * 0.5, bevelSegments: 2, curveSegments: 1,
    });
    g.rotateX(Math.PI / 2);
    g.translate(0, thickness * 0.2, 0);
    g.computeVertexNormals();
    return g;
}

function wingPlanform(halfSpan, rootZ, rc, tc, sweepDeg, rootX = 0) {
    const tipLE = rootZ + halfSpan * Math.tan(sweepDeg * Math.PI / 180);
    return [
        [-halfSpan, tipLE], [-rootX, rootZ], [rootX, rootZ], [halfSpan, tipLE],
        [halfSpan, tipLE + tc], [rootX, rootZ + rc], [-rootX, rootZ + rc], [-halfSpan, tipLE + tc],
    ];
}

function buildProcedural(id) {
    const spec = AIRCRAFT[id];
    const p = spec.proc || {};
    const L = spec.length;
    // painted, not bare metal: at metalness 0.35 the sky reflection turned every jet blue
    const paint = new THREE.MeshStandardMaterial({ color: p.paint ?? 0x7a848e, metalness: 0.12, roughness: 0.48, map: panelTexture(), envMapIntensity: 0.7 });
    const accent = new THREE.MeshStandardMaterial({ color: p.accent ?? 0x5d666f, metalness: 0.12, roughness: 0.52, map: panelTexture(), envMapIntensity: 0.7 });
    tamePaint(paint.color); tamePaint(accent.color);
    const g = new THREE.Group();
    const add = (geo, mat, x = 0, y = 0, z = 0) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z);
        m.castShadow = true; m.receiveShadow = true;
        g.add(m);
        return m;
    };
    const rig = { length: L, nozzles: [], wingtips: [], cockpit: new THREE.Vector3(), nozzleR: 0.03 * L, props: [] };

    if (p.flyingWing) return buildFlyingWing(spec, paint, accent, rig);
    if (p.airliner || p.prop) return buildTransport(spec, paint, accent, rig);

    const [bw, bh] = p.body || [0.085, 0.075];
    const W = bw * L, H = bh * L;
    // ── fuselage ──
    const st = [
        [-0.5 * L, 0.004 * L, 0.004 * L, 0.0, 2],
        [-0.46 * L, 0.018 * L, 0.018 * L, 0.0, 2],
        [-0.38 * L, 0.034 * L, 0.032 * L, 0.002 * L, 2.1],
        [-0.29 * L, 0.043 * L, 0.042 * L, 0.006 * L, 2.3],
        [-0.2 * L, 0.05 * L, 0.05 * L, 0.008 * L, 2.5],
        [-0.1 * L, W * 0.85, H * 0.95, 0.004 * L, 3.0],
        [0.0, W, H, 0.0, 3.2],
        [0.2 * L, W, H * 0.95, 0.0, 3.2],
        [0.36 * L, W * 0.92, H * 0.8, -0.002 * L, 3.0],
        [0.45 * L, W * 0.8, H * 0.62, -0.004 * L, 2.6],
        [0.49 * L, W * 0.74, H * 0.55, -0.004 * L, 2.4],
    ];
    add(loft(st, 24), paint);
    // darker radome over the nose (a hair proud of the skin so it doesn't z-fight)
    add(loft([
        [-0.5 * L, 0.0045 * L, 0.0045 * L, 0.0, 2], [-0.46 * L, 0.0185 * L, 0.0185 * L, 0.0, 2],
        [-0.41 * L, 0.0305 * L, 0.0285 * L, 0.0015 * L, 2.05],
    ], 24), radomeMat);

    // ── canopy ──
    const canopy = add(new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), id === 'f22' || id === 'f35' ? goldGlassMat : glassMat, 0, 0.034 * L, -0.25 * L);
    canopy.scale.set(0.034 * L, 0.036 * L, 0.11 * L);
    rig.cockpit.set(0, 0.052 * L, -0.26 * L);

    // ── intakes ──
    if (p.intake === 'side') {
        for (const s of [-1, 1]) {
            const it = add(loft([
                [-0.18 * L, 0.028 * L, 0.036 * L, 0, 4],
                [-0.05 * L, 0.03 * L, 0.04 * L, 0, 4],
                [0.1 * L, 0.024 * L, 0.036 * L, 0, 4],
            ], 12), accent, s * (0.045 * L + 0.012 * L), -0.012 * L, 0);
            add(new THREE.CircleGeometry(0.026 * L, 12), darkMat, s * 0.057 * L, -0.012 * L, -0.181 * L).rotation.y = Math.PI;
            void it;
        }
    } else if (p.intake === 'chin' || p.intake === 'under') {
        const count = p.intake === 'under' ? 2 : 1;
        for (let k = 0; k < count; k++) {
            const x = count === 1 ? 0 : (k ? 1 : -1) * (p.spacing ?? 0.08) * L;
            add(loft([
                [-0.14 * L, 0.03 * L, 0.024 * L, 0, 5],
                [0.05 * L, 0.032 * L, 0.028 * L, 0, 5],
                [0.2 * L, 0.028 * L, 0.024 * L, 0, 4],
            ], 12), accent, x, -H * 0.95, 0);
        }
    }

    // ── wings ──
    const halfSpan = spec.span / 2;
    const w = p.wing || { rc: 0.4, tc: 0.1, sweep: 40, z: 0.1 };
    const rootZ = w.z * L - w.rc * L * 0.5;
    const thick = 0.012 * L;
    const wingMesh = add(surface(wingPlanform(halfSpan, rootZ, w.rc * L, w.tc * L, w.sweep, W * 0.5), thick), paint, 0, -H * 0.2, 0);
    void wingMesh;
    const tipZ = rootZ + halfSpan * Math.tan(w.sweep * Math.PI / 180) + w.tc * L * 0.5;
    rig.wingtips.push(new THREE.Vector3(-halfSpan, -H * 0.2, tipZ), new THREE.Vector3(halfSpan, -H * 0.2, tipZ));

    // leading-edge root extensions
    if (p.lerx) {
        add(surface([[-W * 1.4, rootZ], [0, -0.3 * L], [W * 1.4, rootZ], [W * 0.5, rootZ + 0.1 * L], [-W * 0.5, rootZ + 0.1 * L]], thick * 0.6), paint, 0, -H * 0.05, 0);
    }
    // canards
    if (p.canard) {
        const cs = halfSpan * 0.42;
        add(surface(wingPlanform(cs, -0.2 * L, 0.1 * L, 0.035 * L, 50, W * 0.6), thick * 0.6), accent, 0, 0.01 * L, 0);
    }
    // horizontal stabilisers
    if (p.hstab) {
        const hs = halfSpan * 0.55;
        add(surface(wingPlanform(hs, 0.33 * L, 0.16 * L, 0.06 * L, 42, W * 0.7), thick * 0.7), accent, 0, -H * 0.15, 0);
    }
    // vertical tails
    const finH = 0.2 * L;
    const finShape = (sweep) => {
        const lz = 0.3 * L;
        const tipLE = lz + finH * Math.tan(sweep * Math.PI / 180);
        return [[0, lz], [finH, tipLE], [finH, tipLE + 0.065 * L], [0, lz + 0.19 * L]];
    };
    const makeFin = (x, cant) => {
        const geo = surface(finShape(p.delta ? 55 : 45), thick * 0.7);
        geo.rotateZ(Math.PI / 2); // span along +y
        const m = add(geo, accent, x, H * 0.55, 0);
        m.rotation.z = -cant;
        return m;
    };
    if (p.tail === 'twin') {
        const sp = (p.spacing ?? 0.06) * L + W * 0.35;
        makeFin(-sp, -(p.cant ?? 10) * Math.PI / 180);
        makeFin(sp, (p.cant ?? 10) * Math.PI / 180);
    } else if (p.tail === 'single') {
        makeFin(0, 0);
    }

    // ── engines ──
    const n = p.engines ?? 1;
    const nozR = (n === 1 ? 0.042 : 0.03) * L;
    rig.nozzleR = nozR;
    const nzXs = n === 1 ? [0] : [-(p.spacing ?? 0.06) * L, (p.spacing ?? 0.06) * L];
    if (p.layout === 'tailpods') {
        // A-10 style pods above the rear fuselage
        for (const s of [-1, 1]) {
            const x = s * 0.1 * L, y = H * 1.5, z = 0.25 * L;
            add(loft([[z - 0.12 * L, 0.04 * L, 0.04 * L, 0, 2], [z, 0.05 * L, 0.05 * L, 0, 2], [z + 0.1 * L, 0.04 * L, 0.04 * L, 0, 2]], 16), paint, x, y, 0);
            add(new THREE.CircleGeometry(0.038 * L, 16), darkMat, x, y, z - 0.119 * L).rotation.y = Math.PI; // intake face
            add(new THREE.CircleGeometry(0.036 * L, 16), darkMat, x, y, z + 0.098 * L);                     // exhaust
            add(new THREE.CylinderGeometry(0.02 * L, 0.02 * L, 0.06 * L, 8).rotateZ(Math.PI / 2), darkMat, x - s * 0.03 * L, y - 0.03 * L, z);
            rig.nozzles.push(new THREE.Vector3(x, y, z + 0.1 * L));
        }
        rig.nozzleR = 0.035 * L;
    } else {
        for (const x of nzXs) {
            const noz = add(new THREE.CylinderGeometry(nozR * 0.95, nozR * 1.08, 0.07 * L, 16, 1, true), nozzleMat, x, -0.004 * L, 0.5 * L);
            noz.rotation.x = Math.PI / 2;
            noz.material.side = THREE.DoubleSide;
            add(new THREE.CircleGeometry(nozR * 0.9, 16), darkMat, x, -0.004 * L, 0.505 * L); // the engine's dark throat
            rig.nozzles.push(new THREE.Vector3(x, -0.004 * L, 0.53 * L));
        }
    }

    // ── weapons on rails: wingtip missiles for flavour ──
    const mslMat = new THREE.MeshStandardMaterial({ color: 0xd8d8d0, roughness: 0.5, metalness: 0.2 });
    for (const s of [-1, 1]) {
        const m = add(new THREE.CylinderGeometry(0.1, 0.1, 3, 8), mslMat, s * (halfSpan * 0.97), -H * 0.3, tipZ - 0.3);
        m.rotation.x = Math.PI / 2;
    }

    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return { object: g, rig };
}

function buildTransport(spec, paint, accent, rig) {
    const p = spec.proc;
    const L = spec.length;
    const g = new THREE.Group();
    const add = (geo, mat, x = 0, y = 0, z = 0) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(x, y, z);
        m.castShadow = true; m.receiveShadow = true;
        g.add(m);
        return m;
    };
    const white = paint;
    const [bw, bh] = p.body || [0.1, 0.1];
    const R = bw * L * 0.5 * (p.prop ? 1.2 : 1);
    const Rh = bh * L * 0.5 * (p.prop ? 1.2 : 1);
    const st = p.prop ? [
        [-0.5 * L, R * 0.5, Rh * 0.5, 0, 2.5], [-0.42 * L, R * 0.9, Rh * 0.8, 0, 3], [-0.2 * L, R, Rh, Rh * 0.1, 3.5],
        [0.05 * L, R * 0.9, Rh * 0.9, Rh * 0.1, 3], [0.4 * L, R * 0.3, Rh * 0.35, Rh * 0.4, 2.5], [0.5 * L, R * 0.1, Rh * 0.15, Rh * 0.5, 2],
    ] : [
        [-0.5 * L, R * 0.05, Rh * 0.05, -Rh * 0.1, 2], [-0.48 * L, R * 0.55, Rh * 0.5, -Rh * 0.12, 2], [-0.44 * L, R * 0.85, Rh * 0.85, -Rh * 0.05, 2],
        [-0.38 * L, R, Rh, 0, 2], [0.28 * L, R, Rh, 0, 2], [0.42 * L, R * 0.6, Rh * 0.65, Rh * 0.25, 2], [0.5 * L, R * 0.12, Rh * 0.2, Rh * 0.55, 2],
    ];
    add(loft(st, 24), white);
    if (p.hump) {
        add(loft([[-0.44 * L, R * 0.3, Rh * 0.2, Rh * 0.8, 2], [-0.36 * L, R * 0.75, Rh * 0.45, Rh * 0.85, 2], [-0.15 * L, R * 0.7, Rh * 0.4, Rh * 0.8, 2], [-0.05 * L, R * 0.3, Rh * 0.1, Rh * 0.8, 2]], 16), white);
    }
    // cheatline
    add(loft([[-0.38 * L, R * 1.005, Rh * 0.12, -Rh * 0.2, 2], [0.28 * L, R * 1.005, Rh * 0.12, -Rh * 0.2, 2]], 24), accent);
    // cockpit windows
    const win = add(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), glassMat, 0, Rh * 0.35, -0.45 * L);
    win.scale.set(R * 0.7, Rh * 0.3, R * 0.8);
    rig.cockpit.set(0, Rh * 0.5, -0.44 * L);

    const halfSpan = spec.span / 2;
    const sweep = p.prop || p.turboprop ? 2 : 30;
    const rc = (p.prop ? 0.18 : 0.22) * L, tc = rc * (p.prop ? 1 : 0.35);
    const wy = p.highWing ? Rh * 0.95 : -Rh * 0.55;
    add(surface(wingPlanform(halfSpan, -0.05 * L, rc, tc, sweep, R * 0.5), 0.012 * L + 0.2), white, 0, wy, 0);
    const tipZ = -0.05 * L + halfSpan * Math.tan(sweep * Math.PI / 180) + tc / 2;
    rig.wingtips.push(new THREE.Vector3(-halfSpan, wy, tipZ), new THREE.Vector3(halfSpan, wy, tipZ));
    // tail
    const hs = halfSpan * 0.34;
    add(surface(wingPlanform(hs, 0.36 * L, 0.1 * L, 0.04 * L, sweep + 5, R * 0.2), 0.01 * L), white, 0, Rh * 0.4, 0);
    const finH = 0.17 * L;
    const fin = surface([[0, 0.28 * L], [finH, 0.28 * L + finH * 0.9], [finH, 0.28 * L + finH * 0.9 + 0.07 * L], [0, 0.49 * L]], 0.01 * L);
    fin.rotateZ(Math.PI / 2);
    add(fin, accent, 0, Rh * 0.5, 0);

    const n = p.engines || 1;
    if (p.prop) {
        const prop = makeProp(0.95, 4);
        prop.position.set(0, 0, -0.51 * L);
        g.add(prop);
        rig.props.push(prop);
        rig.nozzles = [];
    } else {
        const xs = n === 2 ? [0.33] : [0.3, 0.62];
        const engR = (p.turboprop ? 0.018 : 0.028) * L * (n === 4 && !p.turboprop ? 0.8 : 1);
        for (const f of xs) for (const s of [-1, 1]) {
            const x = s * halfSpan * f;
            const z = -0.05 * L + halfSpan * f * Math.tan(sweep * Math.PI / 180) - 0.02 * L;
            const y = wy - (p.highWing ? -engR * 0.2 : engR * 1.3);
            const nac = add(loft([[z - 0.07 * L, engR, engR, 0, 2], [z, engR * 1.05, engR * 1.05, 0, 2], [z + 0.06 * L, engR * 0.7, engR * 0.7, 0, 2]], 16), white, x, y, 0);
            void nac;
            if (p.turboprop) {
                const prop = makeProp(2.1, 6, { style: 'scimitar' });
                prop.position.set(x, y, z - 0.075 * L);
                g.add(prop);
                rig.props.push(prop);
            } else {
                rig.nozzles.push(new THREE.Vector3(x, y, z + 0.06 * L));
            }
        }
        rig.nozzleR = engR * 0.6;
    }
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    rig.civil = true;
    return { object: g, rig };
}

function buildFlyingWing(spec, paint, accent, rig) {
    const L = spec.length, hs = spec.span / 2;
    const g = new THREE.Group();
    // Sawtooth trailing edge B-2 planform
    const pts = [
        [0, -0.5 * L], [hs, 0.28 * L], [hs * 0.8, 0.38 * L], [hs * 0.55, 0.18 * L], [hs * 0.28, 0.4 * L], [0, 0.2 * L],
        [-hs * 0.28, 0.4 * L], [-hs * 0.55, 0.18 * L], [-hs * 0.8, 0.38 * L], [-hs, 0.28 * L],
    ];
    const wing = new THREE.Mesh(surface(pts, 0.5), paint);
    g.add(wing);
    const hump = new THREE.Mesh(loft([
        [-0.5 * L, 0.2, 0.1, 0.2, 2], [-0.35 * L, 2.2, 1.1, 0.4, 2.2], [-0.1 * L, 3.4, 1.6, 0.4, 2.5], [0.15 * L, 3.2, 1.0, 0.3, 2.5], [0.3 * L, 1.5, 0.3, 0.2, 2],
    ], 20), paint);
    g.add(hump);
    const win = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), glassMat);
    win.scale.set(1.4, 0.6, 1.4);
    win.position.set(0, 1.5, -0.32 * L);
    g.add(win);
    for (const s of [-1, 1]) for (const f of [0.12, 0.2]) {
        const x = s * hs * f;
        const eng = new THREE.Mesh(loft([[-0.1 * L, 0.6, 0.3, 0, 2], [0.12 * L, 1.0, 0.5, 0, 2.4], [0.26 * L, 0.8, 0.15, 0, 3]], 12), accent);
        eng.position.set(x, 0.55, 0);
        g.add(eng);
        rig.nozzles.push(new THREE.Vector3(x, 0.6, 0.27 * L));
    }
    rig.nozzleR = 0.5;
    rig.wingtips.push(new THREE.Vector3(-hs, 0, 0.28 * L), new THREE.Vector3(hs, 0, 0.28 * L));
    rig.cockpit.set(0, 1.9, -0.3 * L);
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return { object: g, rig };
}
