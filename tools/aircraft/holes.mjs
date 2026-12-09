// ═══════════════════════════════════════════════════════════════
// See-through aircraft, measured: every type parked alone against a flat background and drawn from a sphere of
// directions, once as the game draws it and once with every surface forced to show both its faces.
//
// Run (the game served from this checkout; one headless browser on the machine at a time):
//   node tools/aircraft/holes.mjs --url http://localhost:8080/ --types all --out /tmp/holes [--sheets offenders|all|none]
//        [--types f16,fa18,...] [--states clean,gear,canopy,far,dmg,piece] [--size 384] [--quality high]
//        [--dirs "0,0,1;1,1,0"] [--cell 256]    only these directions, in bigger cells (a closer look at one view)
// Writes <out>/holes.json (every number), <out>/<type>-<state>.png contact sheets and prints a table.
//
// Per view, three pictures of the one aircraft (its own scene, the game's renderer, materials and shader programs):
//   N  as the game draws it, over a transparent background: alpha 1 where an opaque surface was drawn, between 0 and
//      1 where only glass was, 0 where nothing was
//   F  every solid (non-glass) surface drawn two-sided in one flat material that says which face it shows: the
//      silhouette, and where the nearest surface is seen from behind
//   G  the glass alone (silhouette)
// From those:
//   hole      inside the solid silhouette but nothing opaque drawn: you see through the airframe (back faces culled
//             with nothing in front of them, a see-through texture, a missing face). THE number that must be 0.
//   holeMax   the largest connected patch of that (px): a few px on an edge are rasterisation, a patch is a hole
//   back      the nearest solid surface shows its back face: an open shell seen from inside (looking into an intake, a
//             nozzle, a wheel well, a cut left by a shot-off wing) or inverted winding. Two-sided materials draw it,
//             one-sided ones leave a hole
//   inv       drawn, but lit inside out: the normal it is shaded with points away from the eye (the winding and the
//             stored normals disagree; a two-sided material hides the hole and leaves the lighting wrong)
//   glassSky  glass with nothing solid behind it (the sky through the canopy: fine over the sill of a bubble canopy
//             with a pilot in it, wrong when it is most of the glass from every side)
//   sort      pixels that change when materials that are blended but meant to be solid (transparent, opacity 1: no
//             depth write, drawn in the transparent pass) are drawn as solids: the airframe's parts showing through
//             each other depending on the angle
// States: clean (gear up, stores on) · gear (gear, flaps and airbrake out) · canopy (ten close views round the
// cockpit) · far (the far level of detail, farmodel.js, against the real silhouette: `cover`) · dmg (a wing, the
// tail, the nose shot off: what is left) · piece (each section on its own, as it tumbles away).
// Sheets: top half the 26 views as drawn over magenta; bottom half the diagnosis (grey solid, dull red back faces,
// orange lit inside out, yellow holes, blue glass over the sky, pale blue glass over the airframe).
// ═══════════════════════════════════════════════════════════════
import { writeFile, mkdir } from 'node:fs/promises';
import { open } from '../shots/harness.mjs';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(a => { const [k, ...v] = a.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const URL_ = args.url || 'http://localhost:8080/';
const OUT = args.out || 'holes-out';
const SIZE = +(args.size || 384);
const SHEETS = args.sheets || 'offenders';
const STATES = (args.states || 'clean,gear,canopy,far,dmg,piece').split(',');
const HOLE_PX = +(args.holepx || 12); // a connected see-through patch this big (at --size) makes a state an offender
const DIRS = args.dirs ? String(args.dirs).split(';').map(d => d.split(',').map(Number)) : null;
const CELL = +(args.cell || 256);

// ── in the page ──
// (one function, sent to the page once; it keeps its state in window.__holes)
async function pageSetup(S) {
    const THREE = await import('three');
    const at = (f) => new URL('src/' + f, location.href).href;
    const [{ Aircraft }, pyl, far, cfg, dmg] = await Promise.all([import(at('aircraft.js')), import(at('pylons.js')), import(at('farmodel.js')), import(at('config.js')), import(at('damage.js'))]);
    const game = window.skywar.game, renderer = window.skywar.renderer;
    const scene = new THREE.Scene();
    scene.environment = game.scene.environment; scene.environmentIntensity = game.scene.environmentIntensity ?? 1;
    scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x77736a, 1.5));
    const sun = new THREE.DirectionalLight(0xfff4e4, 2.8); sun.position.set(0.45, 1, 0.35); scene.add(sun);
    const cam = new THREE.PerspectiveCamera(14, 1, 1, 60000);
    const rt = new THREE.WebGLRenderTarget(S, S, { depthTexture: new THREE.DepthTexture(S, S, THREE.FloatType) });
    // red: a back face; blue: the normal it is lit with (turned over on a back face, as three does for a two-sided
    // material) points away from the eye, so it is lit inside out
    const facing = new THREE.ShaderMaterial({
        side: THREE.DoubleSide,
        vertexShader: 'varying vec3 vN, vP; void main() { vN = normalMatrix * normal; vec4 mv = modelViewMatrix * vec4(position, 1.0); vP = mv.xyz; gl_Position = projectionMatrix * mv; }',
        fragmentShader: 'varying vec3 vN, vP; void main() { float f = gl_FrontFacing ? 1.0 : -1.0; float d = dot(normalize(vN) * f, normalize(-vP)); gl_FragColor = vec4(f < 0.0 ? 1.0 : 0.0, f > 0.0 ? 1.0 : 0.0, d < -0.3 ? 1.0 : 0.0, 1.0); }',
    });
    const flat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    const dirs = [];
    for (const y of [1, 0, -1]) for (const z of [-1, 0, 1]) for (const x of [-1, 0, 1]) if (x || y || z) dirs.push([x, y, z]);
    window.__holes = { THREE, Aircraft, pyl, far, cfg, dmg, game, renderer, scene, cam, rt, facing, flat, dirs, S, bufN: new Uint8Array(S * S * 4), bufF: new Uint8Array(S * S * 4), bufG: new Uint8Array(S * S * 4), bufO: new Uint8Array(S * S * 4), stack: new Int32Array(S * S), seen: new Uint8Array(S * S) };
    return Object.keys(cfg.AIRCRAFT);
}

async function pageMeasure({ id, states, sheets, holePx, cell, dirs }) {
    const W = window.__holes, { THREE, renderer, scene, cam, rt, S } = W;
    const DIRS = dirs || W.dirs;
    const ac = new W.Aircraft(W.game, id, { team: 'blue' });
    scene.add(ac.root); // (out of the game's scene, into ours)
    ac.root.position.set(0, 0, 0); ac.root.quaternion.identity();
    ac.gear = false; ac.gearAnim = 0; ac.updateGearVisual();
    ac.flaps = 0; ac.airbrake = false; ac.updateSurfaces(100);
    W.pyl.syncStores(ac, true);
    ac.root.updateMatrixWorld(true);

    // ── what is what ──
    const isFx = (o) => {
        if (o.isSprite) return true;
        for (let p = o; p; p = p.parent) if (p.userData && p.userData.isProp) return true;
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        return !m || m.isShaderMaterial || m.blending === THREE.AdditiveBlending;
    };
    const matsOf = (o) => (Array.isArray(o.material) ? o.material : [o.material]);
    // glass: blended and not fully opaque, or blended and named as glass (its panes are in its texture's alpha).
    // "blended solids": anything else blended at full opacity (meant to be solid)
    const glassMat = (m) => m.transparent && (m.opacity < 0.99 || /glass|canopy|window/i.test(m.name || ''));
    const isGlass = (o) => matsOf(o).some(glassMat);
    // (what the game has hidden stays hidden: stowed flap wells, the caps of sections that are still attached)
    const classify = () => {
        const L = { fx: [], glass: [], solid: [] };
        ac.root.traverse((o) => { if ((o.isMesh || o.isSprite) && o.visible) (isFx(o) ? L.fx : isGlass(o) ? L.glass : L.solid).push(o); });
        return L;
    };

    // ── the materials as the game has them ──
    const materials = [];
    {
        const seen = new Map();
        ac.model.traverse((o) => {
            if (!o.isMesh || isFx(o)) return;
            for (const m of matsOf(o)) {
                let r = seen.get(m);
                if (!r) {
                    r = { name: m.name || '', type: m.type, transparent: !!m.transparent, opacity: +m.opacity.toFixed(2), depthWrite: !!m.depthWrite, side: ['front', 'back', 'double'][m.side], alphaTest: m.alphaTest || 0, map: !!m.map, tris: 0, meshes: 0 };
                    seen.set(m, r); materials.push(r);
                }
                r.tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3 | 0; r.meshes++;
            }
        });
    }

    // ── one view ──
    const show = (list, on) => { for (const o of list) o.visible = on; };
    const render = (buf, override) => {
        scene.overrideMaterial = override || null;
        renderer.setRenderTarget(rt);
        renderer.setClearColor(0x000000, 0); renderer.clear();
        renderer.render(scene, cam);
        renderer.readRenderTargetPixels(rt, 0, 0, S, S, buf);
        scene.overrideMaterial = null;
        renderer.setRenderTarget(null);
    };
    // the largest 4-connected patch of set pixels in mask (Uint8Array S*S)
    const largest = (mask) => {
        const seen = W.seen.fill(0), st = W.stack;
        let best = 0;
        for (let i = 0; i < S * S; i++) {
            if (!mask[i] || seen[i]) continue;
            let n = 0, top = 0; st[top++] = i; seen[i] = 1;
            while (top) {
                const p = st[--top]; n++;
                const x = p % S;
                if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; st[top++] = p - 1; }
                if (x < S - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; st[top++] = p + 1; }
                if (p >= S && mask[p - S] && !seen[p - S]) { seen[p - S] = 1; st[top++] = p - S; }
                if (p < S * S - S && mask[p + S] && !seen[p + S]) { seen[p + S] = 1; st[top++] = p + S; }
            }
            if (n > best) best = n;
        }
        return best;
    };
    const holeMask = new Uint8Array(S * S);
    // sheet: 13 × 2 cells as drawn (over magenta) above 13 × 2 of the diagnosis
    let sheet = null, sctx = null, tmp = null, tctx = null;
    let cols = 13;
    const sheetStart = (n) => {
        cols = Math.min(13, n);
        const rows = Math.ceil(n / cols);
        sheet = document.createElement('canvas'); sheet.width = cols * cell; sheet.height = rows * 2 * cell;
        sctx = sheet.getContext('2d'); sctx.fillStyle = '#222'; sctx.fillRect(0, 0, sheet.width, sheet.height);
        if (!tmp) { tmp = document.createElement('canvas'); tmp.width = tmp.height = S; tctx = tmp.getContext('2d'); }
        return rows;
    };
    const lin = (v) => Math.round(255 * Math.pow(Math.min(v / 255, 1), 1 / 2.2));
    const sheetCell = (k, rows, label, N, F, G) => {
        const img = tctx.createImageData(S, S), d = img.data;
        // as drawn, over magenta (linear → display)
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
            const s = ((S - 1 - y) * S + x) * 4, o = (y * S + x) * 4, a = N[s + 3] / 255;
            d[o] = lin(N[s] + 255 * (1 - a)); d[o + 1] = lin(N[s + 1]); d[o + 2] = lin(N[s + 2] + 255 * (1 - a)); d[o + 3] = 255;
        }
        tctx.putImageData(img, 0, 0);
        const cx = (k % cols) * cell, cy = Math.floor(k / cols) * cell;
        sctx.drawImage(tmp, cx, cy, cell, cell);
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
            const s = ((S - 1 - y) * S + x) * 4, o = (y * S + x) * 4;
            const solid = F[s + 3] > 0, back = F[s] > 128, inv = F[s + 2] > 128, glass = G[s + 3] > 0, opaque = N[s + 3] >= 250;
            let c = [24, 24, 28];
            if (solid && !opaque) c = [255, 230, 0];
            else if (solid && inv) c = [255, 120, 0];
            else if (solid && back) c = [150, 60, 60];
            else if (glass && solid) c = [150, 200, 235];
            else if (solid) c = [150, 150, 150];
            else if (glass) c = [40, 90, 255];
            d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
        }
        tctx.putImageData(img, 0, 0);
        sctx.drawImage(tmp, cx, (rows + Math.floor(k / cols)) * cell, cell, cell);
        sctx.fillStyle = '#fff'; sctx.font = '11px monospace';
        sctx.fillText(label, cx + 3, cy + 12);
    };

    // blended-at-full-opacity materials drawn as solids (for `sort`)
    const blendedSolid = [];
    ac.root.traverse((o) => { if (o.isMesh && !isFx(o)) for (const m of matsOf(o)) if (m.transparent && !glassMat(m) && !blendedSolid.includes(m)) blendedSolid.push(m); });
    const asSolid = (on) => { for (const m of blendedSolid) { m.transparent = !on; m.depthWrite = on; m.needsUpdate = true; } };

    const view = (L, pos, target, up, fov, k, rows, label, wantSheet) => {
        cam.fov = fov; cam.up.set(...up); cam.position.set(...pos); cam.lookAt(...target); cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
        show(L.fx, false);
        const N = W.bufN, F = W.bufF, G = W.bufG, O = W.bufO;
        render(N, null);
        show(L.glass, false); render(F, W.facing); show(L.glass, true);
        show(L.solid, false); render(G, W.flat); show(L.solid, true);
        let sort = 0;
        if (blendedSolid.length) {
            asSolid(true); render(O, null); asSolid(false);
            for (let i = 0; i < S * S * 4; i += 4) if (Math.abs(N[i] - O[i]) + Math.abs(N[i + 1] - O[i + 1]) + Math.abs(N[i + 2] - O[i + 2]) > 36 || Math.abs(N[i + 3] - O[i + 3]) > 24) sort++;
        }
        show(L.fx, true);
        let solid = 0, hole = 0, back = 0, inv = 0, glass = 0, glassSky = 0, glassHole = 0, silh = 0;
        for (let p = 0, i = 0; p < S * S; p++, i += 4) {
            const s = F[i + 3] > 0, g = G[i + 3] > 0, opaque = N[i + 3] >= 250;
            holeMask[p] = 0;
            if (s || g) silh++;
            if (s) { solid++; if (F[i] > 128) back++; if (F[i + 2] > 128 && opaque) inv++; if (!opaque) { hole++; holeMask[p] = 1; if (g) glassHole++; } }
            if (g) { glass++; if (!s && !opaque) glassSky++; }
        }
        const holeMax = hole ? largest(holeMask) : 0;
        if (wantSheet) sheetCell(k, rows, label, N, F, G);
        return { silh, solid, hole, holeMax, back, inv, glass, glassSky, glassHole, sort };
    };

    // framing: the model's solid and glass parts
    const frame = () => {
        const box = new THREE.Box3(), b2 = new THREE.Box3();
        ac.root.updateMatrixWorld(true);
        ac.root.traverse((o) => { if (o.isMesh && o.visible && !isFx(o)) { let p = o, vis = true; for (; p; p = p.parent) if (!p.visible) vis = false; if (vis) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); b2.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld); box.union(b2); } } });
        const sph = box.getBoundingSphere(new THREE.Sphere());
        return sph;
    };
    const sphereViews = (name, wantSheet, sph0 = null) => {
        const L = classify();
        const sph = sph0 || frame(), R = Math.max(sph.radius, 0.5), fov = 14, d = R / Math.sin(fov * Math.PI / 360) * 1.04, c = sph.center;
        const rows = wantSheet ? sheetStart(DIRS.length) : 0;
        const out = [];
        DIRS.forEach(([x, y, z], k) => {
            const n = Math.hypot(x, y, z);
            const up = x === 0 && z === 0 ? [0, 0, -1] : [0, 1, 0];
            const r = view(L, [c.x + x / n * d, c.y + y / n * d, c.z + z / n * d], [c.x, c.y, c.z], up, fov, k, rows, `${x},${y},${z}`, wantSheet);
            r.dir = [x, y, z];
            out.push(r);
        });
        return out;
    };
    const result = { id, materials, states: {} };
    const offender = (views) => views.some(v => v.holeMax >= holePx || v.sort > 40 || v.inv > 0.03 * v.solid);
    const finish = (name, views, force = false) => {
        const st = result.states[name] = { views };
        if (sheets === 'all' || force || (sheets === 'offenders' && offender(views))) {
            // (a sheet is only kept when wanted: draw the state again with the cells on)
            return true;
        }
        return false;
    };
    const run = (name, fn, force = false) => {
        let views = fn(false);
        if (finish(name, views, force)) { views = fn(true); result.states[name] = { views, sheet: sheet.toDataURL('image/png') }; }
    };
    const want = (s) => states.includes(s);
    let cleanSph = null, cleanViews = null;
    if (want('clean') || want('far')) {
        cleanSph = frame();
        run('clean', (sh) => (cleanViews = sphereViews('clean', sh, cleanSph)));
    }
    if (want('far')) {
        // the far version against the real silhouette, from the same places
        const fm = W.far.farMesh(ac);
        if (!fm) result.states.far = { none: true, views: [] };
        else {
            ac.model.visible = false; fm.visible = true;
            run('far', (sh) => {
                const v = sphereViews('far', sh, cleanSph);
                v.forEach((r, i) => { r.cover = cleanViews[i].silh ? +(r.silh / cleanViews[i].silh).toFixed(3) : 1; });
                return v;
            }, sheets !== 'none' && false);
            result.states.far.triangles = fm.geometry.index.count / 3;
            fm.visible = false; ac.model.visible = true;
            ac.root.remove(fm);
        }
    }
    if (want('gear')) {
        ac.gear = true; ac.gearAnim = 1; ac.updateGearVisual();
        ac.flaps = 2; ac.airbrake = true; ac.updateSurfaces(100);
        if (ac.hookMesh) { ac.hook = true; ac.hookAnim = 1; ac.updateHookVisual(); }
        run('gear', (sh) => sphereViews('gear', sh));
        ac.gear = !!ac.fixedGear; ac.gearAnim = ac.fixedGear ? 1 : 0; ac.updateGearVisual();
        ac.flaps = 0; ac.airbrake = false; ac.updateSurfaces(100);
        if (ac.hookMesh) { ac.hook = false; ac.hookAnim = 0; ac.updateHookVisual(); }
    }
    if (want('canopy')) {
        // ten close views round the cockpit (the pilot's eye point): eight round it a little above, two from higher
        run('canopy', (sh) => {
            const L = classify(), e = ac.rig.cockpit, D = Math.min(Math.max(ac.spec.length * 0.42, 4.5), 14);
            const list = [];
            for (let a = 0; a < 8; a++) list.push([a * 45, 18]);
            list.push([20, 55], [200, 55]);
            const rows = sh ? sheetStart(list.length) : 0;
            return list.map(([az, el], k) => {
                const A = az * Math.PI / 180, E = el * Math.PI / 180;
                // az 0 = from ahead (−Z), 90 = from the right
                const r = view(L, [e.x + Math.sin(A) * Math.cos(E) * D, e.y + Math.sin(E) * D, e.z - Math.cos(A) * Math.cos(E) * D], [e.x, e.y - 0.2, e.z], [0, 1, 0], 30, k, rows, `az${az} el${el}`, sh);
                r.dir = [az, el];
                return r;
            });
        });
    }
    if (want('dmg') || want('piece')) {
        W.pyl.syncStores(ac, false);
        const regs = Object.keys(ac.regions);
        // (the torn ends: hung on a jet when it first loses a section, Wreckage.detach)
        if (W.dmg.prepareCaps) W.dmg.addCaps(ac.regions, W.dmg.prepareCaps(ac.type, ac.model));
        if (want('dmg')) for (const r of ['wingL', 'tail', 'nose']) {
            if (!ac.regions[r]) continue;
            ac.regions[r].visible = false;
            if (W.dmg.showCaps) W.dmg.showCaps(ac.regions, new Set([r])); // (as Wreckage.detach does)
            run('dmg-' + r, (sh) => sphereViews('dmg-' + r, sh, cleanSph));
            ac.regions[r].visible = true;
            if (W.dmg.showCaps) W.dmg.showCaps(ac.regions, new Set());
        }
        if (want('piece')) for (const r of regs) {
            for (const q of regs) ac.regions[q].visible = q === r;
            if (W.dmg.showCaps) W.dmg.showCaps(ac.regions, new Set([r]));
            const others = []; // (gear legs, hook: direct children of the model that are not sections)
            for (const c of ac.model.children) if (!c.userData.region && c.visible) { others.push(c); c.visible = false; }
            run('piece-' + r, (sh) => sphereViews('piece-' + r, sh));
            for (const c of others) c.visible = true;
        }
        for (const q of regs) ac.regions[q].visible = true;
        if (W.dmg.showCaps) W.dmg.showCaps(ac.regions, new Set());
    }
    // put everything back and free the jet
    W.pyl.disposeStores(ac);
    scene.remove(ac.root);
    W.game.scene.add(ac.root);
    ac.remove();
    return result;
}

// ── node side ──
const s = await open({ url: URL_, settings: { mode: 'freeflight', aircraft: 'cessna', quality: args.quality || 'high' }, size: [640, 400] });
await s.step(5);
const all = await s.eval(pageSetup, SIZE);
const types = !args.types || args.types === 'all' ? all : String(args.types).split(',');
await mkdir(OUT, { recursive: true });
let json = {};
try { json = JSON.parse(await (await import('node:fs/promises')).readFile(`${OUT}/holes.json`, 'utf8')); } catch (e) { /* a new file */ }
const pct = (a, b) => (b ? (100 * a / b).toFixed(a / b < 0.001 ? 3 : 2) : '0') + '%';
console.log('type     state         worst hole (view)            holeMax  back%   inv%    glassSky%  sort   far cover');
for (const id of types) {
    let r;
    try { r = await s.eval(pageMeasure, { id, states: STATES, sheets: SHEETS, holePx: HOLE_PX, cell: CELL, dirs: DIRS }); } catch (e) { console.log(id, 'FAILED', String(e).slice(0, 400)); continue; }
    for (const [name, st] of Object.entries(r.states)) {
        if (st.sheet) { await writeFile(`${OUT}/${id}-${name}.png`, Buffer.from(st.sheet.split(',')[1], 'base64')); delete st.sheet; st.hasSheet = true; }
        if (!st.views.length) { console.log(id.padEnd(8), name.padEnd(13), st.none ? '(no far model)' : ''); continue; }
        const worst = st.views.reduce((a, b) => (b.holeMax > a.holeMax ? b : a));
        const back = Math.max(...st.views.map(v => v.back / Math.max(v.solid, 1)));
        const inv = Math.max(...st.views.map(v => v.inv / Math.max(v.solid, 1)));
        const gs = st.views.filter(v => v.glass > 30).map(v => v.glassSky / v.glass);
        const sort = Math.max(...st.views.map(v => v.sort));
        const cover = st.views[0].cover !== undefined ? Math.min(...st.views.map(v => v.cover)).toFixed(2) + '-' + Math.max(...st.views.map(v => v.cover)).toFixed(2) : '';
        console.log(id.padEnd(8), name.padEnd(13), (pct(worst.hole, worst.solid) + ' (' + worst.dir.join(',') + ')').padEnd(28), String(worst.holeMax).padEnd(8), (100 * back).toFixed(1).padEnd(7), (100 * inv).toFixed(1).padEnd(7),
            (gs.length ? (100 * Math.min(...gs)).toFixed(0) + '-' + (100 * Math.max(...gs)).toFixed(0) : '-').padEnd(10), String(sort).padEnd(6), cover, st.hasSheet ? ' [sheet]' : '');
    }
    json[id] = r;
}
await writeFile(`${OUT}/holes.json`, JSON.stringify(json));
if (s.errors.length) console.log('page errors:', s.errors.slice(0, 5));
await s.close();
