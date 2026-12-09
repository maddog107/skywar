// The gun's flash, gas and light (gunfx.js) and where each type's gun is (gunports.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { src } from './helpers/setup.mjs';
import { loadAircraft } from './helpers/aircraftmodel.mjs';
import { seeded } from './helpers/arena.mjs';

const THREE = await import('three');
const { AIRCRAFT } = await src('config.js');
const { GUN_PORTS, gunPorts, gunLook } = await src('gunports.js');
const { GunFX } = await src('gunfx.js');
const { fireLights } = await src('firelight.js');
const { stripBakedStores } = await src('models.js');

const ARMED = Object.keys(AIRCRAFT).filter(id => AIRCRAFT[id].gun);

// ── the model files' skins as triangle soups (opaque parts, the files' own stores taken out as the game does) ──
const soups = new Map();
async function soup(id) {
    if (soups.has(id)) return soups.get(id);
    const { holder } = await loadAircraft(id);
    stripBakedStores(holder, id);
    holder.updateMatrixWorld(true);
    const out = [], a = new THREE.Vector3();
    holder.traverse((o) => {
        if (!o.isMesh) return;
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        if (m.transparent && m.opacity < 0.99) return;
        const P = o.geometry.attributes.position, idx = o.geometry.index, n = idx ? idx.count : P.count;
        for (let t = 0; t < n; t++) { a.fromBufferAttribute(P, idx ? idx.getX(t) : t).applyMatrix4(o.matrixWorld); out.push(a.x, a.y, a.z); }
    });
    const T = new Float32Array(out);
    soups.set(id, T);
    return T;
}
const tri = new THREE.Triangle(), q = new THREE.Vector3();
function skinDistance(T, p) {
    let best = Infinity;
    for (let i = 0; i < T.length; i += 9) {
        tri.a.set(T[i], T[i + 1], T[i + 2]); tri.b.set(T[i + 3], T[i + 4], T[i + 5]); tri.c.set(T[i + 6], T[i + 7], T[i + 8]);
        const d = tri.closestPointToPoint(p, q).distanceToSquared(p);
        if (d < best) best = d;
    }
    return Math.sqrt(best);
}
const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), hh = new THREE.Vector3(), ss = new THREE.Vector3(), qq = new THREE.Vector3();
function rayHit(T, o, d, tmax) {
    let best = tmax;
    for (let i = 0; i < T.length; i += 9) {
        e1.set(T[i + 3] - T[i], T[i + 4] - T[i + 1], T[i + 5] - T[i + 2]); e2.set(T[i + 6] - T[i], T[i + 7] - T[i + 1], T[i + 8] - T[i + 2]);
        hh.crossVectors(d, e2); const det = e1.dot(hh);
        if (Math.abs(det) < 1e-12) continue;
        const f = 1 / det; ss.set(o.x - T[i], o.y - T[i + 1], o.z - T[i + 2]);
        const u = f * ss.dot(hh); if (u < 0 || u > 1) continue;
        qq.crossVectors(ss, e1); const v = f * d.dot(qq); if (v < 0 || u + v > 1) continue;
        const t = f * e2.dot(qq);
        if (t > 1e-4 && t < best) best = t;
    }
    return best;
}

describe('gun ports (gunports.js)', () => {
    test('every armed type has its ports, the unarmed none', () => {
        for (const id of ARMED) assert.ok(GUN_PORTS[id] && GUN_PORTS[id].length, `${id} has no gun port`);
        for (const id of Object.keys(GUN_PORTS)) assert.ok(AIRCRAFT[id] && AIRCRAFT[id].gun, `${id} has a port but no gun`);
        for (const id of ARMED) for (const p of GUN_PORTS[id]) {
            assert.equal(p.at.length, 3); assert.ok(Math.abs(Math.hypot(...p.out) - 1) < 0.01, `${id}: out is a unit vector`);
            assert.ok(p.at[2] < 0, `${id}: the gun is in the front half`);
        }
    });

    test('each gun is where the real one is', () => {
        const x = (id, k = 0) => GUN_PORTS[id][k].at[0], y = (id) => GUN_PORTS[id][0].at[1], out = (id) => GUN_PORTS[id][0].out;
        // left: the F-16 (and F-2) strake, the Tomcat's nose, the F-35A's shoulder, the MiG-29's wing root, Gripen, J-10
        for (const id of ['f16', 'f2', 'f14', 'f35', 'mig29', 'gripen', 'j10']) assert.ok(x(id) < -0.015, `${id}: on the left`);
        // right: the Eagle's and Raptor's wing roots, the Flankers, Typhoon, Rafale, MiG-31
        for (const id of ['f15', 'f22', 'su35', 'su57', 'su47', 'typhoon', 'rafale', 'mig31', 'j20']) assert.ok(x(id) > 0.015, `${id}: on the right`);
        // the Super Hornet's on top of the nose, on the centreline, ahead of the cockpit
        assert.ok(Math.abs(x('fa18')) < 0.004 && out('fa18')[1] > 0.9 && GUN_PORTS.fa18[0].at[2] < -0.3);
        // the A-10's out of the nose itself, low and a little left of the centreline
        assert.ok(GUN_PORTS.a10[0].at[2] < -0.47 && x('a10') < 0 && x('a10') > -0.03 && out('a10')[2] < -0.9);
        // under the nose / the belly
        for (const id of ['f4', 'f35n', 'mig21', 'j8']) assert.ok(Math.abs(x(id)) < 0.004 && y(id) < -0.07, `${id}: under the centreline`);
        // the F-16's is beside the cockpit, not in the nose
        assert.ok(GUN_PORTS.f16[0].at[2] > -0.26 && GUN_PORTS.f16[0].at[2] < -0.15);
        // twin guns mirrored, the X-100's four
        for (const id of ['f5', 'mirage', 'jaguar']) {
            assert.equal(GUN_PORTS[id].length, 2);
            assert.ok(Math.abs(x(id, 0) + x(id, 1)) < 1e-6 && x(id, 0) < 0, `${id}: one a side`);
        }
        assert.equal(GUN_PORTS.x100.length, 4);
    });

    test('on the real model files: every port sits just off the skin with open air beside it and a clear bore ahead', async () => {
        const fwd = new THREE.Vector3(0, 0, -1), p = new THREE.Vector3(), o = new THREE.Vector3();
        const rows = [];
        for (const id of ARMED) {
            const T = await soup(id), L = AIRCRAFT[id].length;
            for (const g of GUN_PORTS[id]) {
                p.set(g.at[0] * L, g.at[1] * L, g.at[2] * L); o.fromArray(g.out);
                const d = skinDistance(T, p), bore = rayHit(T, p, fwd, 30), side = rayHit(T, p, o, 4);
                rows.push(`${id.padEnd(8)} ${d.toFixed(2)} m off the skin, bore clear ${bore >= 30 ? '30+' : bore.toFixed(1)} m`);
                assert.ok(d > 0.02 && d < 0.45, `${id}: the port is ${d.toFixed(2)} m from the skin`);
                assert.ok(bore >= 8, `${id}: the airframe is ${bore.toFixed(1)} m ahead of the muzzle`);
                assert.ok(side >= 4, `${id}: the port faces into the airframe`);
            }
        }
        console.log(rows.join('\n'));
    });

    test('the ports in metres, and what each gun looks like', () => {
        const f16 = gunPorts({ type: 'f16', spec: AIRCRAFT.f16 });
        assert.equal(f16.length, 1);
        assert.ok(Math.abs(f16[0].pos.z - GUN_PORTS.f16[0].at[2] * 15) < 1e-6 && Math.abs(f16[0].out.length() - 1) < 1e-6);
        assert.equal(gunPorts({ type: 'f16', spec: AIRCRAFT.f16 }), f16, 'made once');
        // a type without an entry fires from its nose
        const odd = gunPorts({ type: 'no_such_type', spec: { length: 10 } });
        assert.ok(odd[0].pos.z === -5);
        const m61 = gunLook(AIRCRAFT.f16.gun), gsh = gunLook(AIRCRAFT.mig29.gun), gau = gunLook(AIRCRAFT.a10.gun);
        assert.ok(m61.rotary && gau.rotary && !gsh.rotary);
        assert.equal(m61.real, 100); assert.equal(gsh.real, 30); assert.equal(gau.cal, 30);
        assert.ok(gsh.flash > m61.flash * 1.5 && gau.flash > m61.flash * 1.5, 'a 30 mm flash is bigger than a 20 mm');
        assert.ok(gau.gas > 2 * m61.gas && gau.carry > 0.9 && gau.push > 3 * m61.push, 'the GAU-8 throws a cloud ahead of the nose');
        for (const id of ARMED) { const l = gunLook(AIRCRAFT[id].gun); assert.ok(l.flash > 0.8 && l.flash < 3.5 && l.real >= 13 && l.light > 5, id); }
    });
});

// ── the effect on a stand-in for effects.js ──
function pool() {
    const p = { list: [], emit(pos, vel, life, s0, s1, c0, c1, a0) { p.list.push({ pos: pos.clone(), vel: vel.clone(), life, s0, s1, a0 }); } };
    return p;
}
function rig(quality = 'high') {
    const fx = { scene: new THREE.Scene(), smoke: pool(), sparks: pool(), quality };
    return { fx, gun: new GunFX(fx) };
}
function jet(type, speed = 250) {
    const ac = {
        type, spec: AIRCRAFT[type], alive: true, pos: new THREE.Vector3(1000, 3000, -2000), quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.7, -0.4)),
        vel: new THREE.Vector3(), model: { position: new THREE.Vector3() },
        getForward(out) { return out.set(0, 0, -1).applyQuaternion(ac.quat); },
    };
    ac.vel.copy(ac.getForward(new THREE.Vector3())).multiplyScalar(speed);
    return ac;
}
const cam = (ac, off) => ({ position: new THREE.Vector3(...off).applyQuaternion(ac.quat).add(ac.pos) });
const FOG = { density: 0 };
// fire for `secs` at `fps` as the game does (a round every 1 / rate s), the camera riding `off` from the jet; returns
// per frame { quads: [{ pos, len, w, I, kind }], puffs, sparks }
function burst(gun, fx, ac, secs, fps, off = [30, 2, 0], fire = true) {
    const dt = 1 / fps, frames = [];
    let owed = 1;
    for (let f = 0; f < Math.round(secs * fps); f++) {
        ac.pos.addScaledVector(ac.vel, dt);
        owed += ac.spec.gun.rate / (ac.spec.gun.pellets || 1) * dt;
        if (fire && owed >= 1) { owed -= Math.floor(owed); gun.fire(ac); }
        const s0 = fx.smoke.list.length, k0 = fx.sparks.list.length;
        gun.update(dt, cam(ac, off), FOG);
        const quads = [];
        for (let i = 0; i < gun.count; i++) {
            const A = gun.aAxis.array, P = gun.aPos.array, R = gun.aPar.array;
            quads.push({ pos: new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]), len: Math.hypot(A[i * 4], A[i * 4 + 1], A[i * 4 + 2]), w: A[i * 4 + 3], I: R[i * 4 + 1], kind: R[i * 4 + 2] });
        }
        frames.push({ quads, puffs: fx.smoke.list.slice(s0), sparks: fx.sparks.list.length - k0, ports: gunPorts(ac).map((_, k) => portWorld(ac, k)) });
    }
    return frames;
}
const portWorld = (ac, k = 0) => gunPorts(ac)[k].pos.clone().applyQuaternion(ac.quat).add(ac.pos);
const mean = (a) => a.reduce((s, v) => s + v, 0) / Math.max(a.length, 1);

describe('the gun firing (gunfx.js)', () => {
    test('an M61: a flame at the port (not the nose) that flickers, never the same twice', () => seeded(3, () => {
        fireLights.clear(); fireLights.night = 0;
        const { fx, gun } = rig(), ac = jet('f16');
        const fr = burst(gun, fx, ac, 1, 60);
        const lit = fr.filter(f => f.quads.length);
        assert.ok(lit.length >= 48 && lit.length < 60, `lit on ${lit.length} of 60 frames: nearly all, with a dark one now and then`);
        // every quad starts at the port, which is beside the cockpit: metres behind the nose
        for (const f of lit) for (const qd of f.quads) assert.ok(qd.pos.distanceTo(f.ports[0]) < 1e-3);
        const port = portWorld(ac), nose = new THREE.Vector3(0, 0, -7.5).applyQuaternion(ac.quat).add(ac.pos);
        assert.ok(port.distanceTo(nose) > 4);
        // tongues (kind 0) along the bore and a burst (kind 1) at the port; the main tongue's length all over the place
        const main = lit.map(f => f.quads.find(qd => qd.kind === 0).len);
        assert.ok(lit.every(f => f.quads.some(qd => qd.kind === 1) && f.quads.length >= 3 && f.quads.length <= 5));
        const m = mean(main), sd = Math.sqrt(mean(main.map(v => (v - m) ** 2)));
        assert.ok(m > 0.5 && m < 1.4, `mean tongue ${m.toFixed(2)} m by day`);
        assert.ok(sd / m > 0.2 && Math.max(...main) > 1.6 * Math.min(...main), `lengths vary (sd ${(sd / m).toFixed(2)} of the mean)`);
        assert.equal(new Set(main.map(v => v.toFixed(4))).size, main.length, 'no two alike');
        // small against the airframe: the widest quad under a metre
        assert.ok(Math.max(...lit.flatMap(f => f.quads.map(qd => qd.w))) < 1);
        console.log(`    F-16 by day: lit ${lit.length}/60 frames, tongue ${Math.min(...main).toFixed(2)}–${Math.max(...main).toFixed(2)} m (mean ${m.toFixed(2)})`);
    }));

    test('a single-barrel 30 mm strobes at its own rate whatever the frame rate; a Gatling runs together', () => seeded(5, () => {
        fireLights.clear(); fireLights.night = 0;
        const count = (type, fps) => { const { fx, gun } = rig(), ac = jet(type); return burst(gun, fx, ac, 2, fps).filter(f => f.quads.length).length / 2; };
        const m60 = count('mig29', 60), m120 = count('mig29', 120), m30 = count('mig29', 30);
        // a GSh-30-1's 30 rounds a second: about 27 flashes a second (a tenth lost to the flicker) at any frame rate
        assert.ok(m60 > 22 && m60 < 30, `${m60} flashes a second at 60 fps`);
        assert.ok(m120 > 22 && m120 < 30, `${m120} at 120 fps`);
        assert.ok(m30 > 22 && m30 <= 30, `${m30} at 30 fps`);
        assert.ok(count('f16', 60) > 48, 'the M61 is lit on nearly every frame');
    }));

    test('the flash stops with the gun, and the jet is forgotten', () => seeded(7, () => {
        fireLights.clear(); fireLights.night = 0;
        const { fx, gun } = rig(), ac = jet('f16');
        burst(gun, fx, ac, 0.5, 60);
        assert.equal(gun.active.length, 1);
        const after = burst(gun, fx, ac, 0.5, 60, [30, 2, 0], false);
        const lastLit = after.map(f => f.quads.length > 0).lastIndexOf(true);
        assert.ok(lastLit < 8, `still flashing ${lastLit + 1} frames after the last round`);
        assert.equal(gun.active.length, 0); assert.equal(ac.gunFxOn, false);
        assert.equal(gun.mesh.visible, false);
        // a jet shot down mid-burst stops at once
        burst(gun, fx, ac, 0.2, 60); ac.alive = false;
        gun.update(1 / 60, cam(ac, [30, 2, 0]), FOG);
        assert.equal(gun.count, 0); assert.equal(gun.active.length, 0);
    }));

    test('gun gas: a ribbon laid along the path at speed, a cloud that hangs when slow, the A-10\'s a big one', () => seeded(9, () => {
        fireLights.clear(); fireLights.night = 0;
        const run = (type, speed, quality = 'high', off = [30, 2, 0]) => { const { fx, gun } = rig(quality), ac = jet(type, speed); const fr = burst(gun, fx, ac, 0.5, 60, off); return { fr, puffs: fx.smoke.list, ac }; };
        const fast = run('f16', 250);
        // 250 m/s is 4.2 m a frame: several puffs a frame, spread back along the frame's path so the ribbon has no gaps
        const per = fast.fr.map(f => f.puffs.length);
        assert.ok(Math.min(...per) >= 3 && Math.max(...per) <= 4, `${Math.min(...per)}–${Math.max(...per)} puffs a frame`);
        const f = fast.fr[10], along = f.puffs.map(p => p.pos.clone().sub(portWorld(fast.ac)).dot(fast.ac.getForward(new THREE.Vector3())));
        // (portWorld is at the end of the burst: the frame's own puffs lie in a 4.2 m stretch of the path)
        assert.ok(Math.max(...along) - Math.min(...along) > 1.5 && Math.max(...along) - Math.min(...along) < 4.3);
        // left behind: each starts with under a third of the jet's speed
        assert.ok(fast.puffs.every(p => p.vel.length() < 0.4 * 250));
        // slow (a jet on the ground): they hang about several times longer, and grow bigger
        const slow = run('f16', 5);
        assert.ok(mean(slow.puffs.map(p => p.life)) > 3.5 * mean(fast.puffs.map(p => p.life)));
        assert.ok(mean(slow.puffs.map(p => p.s1)) > 1.3 * mean(fast.puffs.map(p => p.s1)));
        assert.ok(slow.puffs.length < fast.puffs.length / 3, 'and need far fewer puffs');
        // the GAU-8: puffs two and a half times the size that leave with the jet and are thrown ahead of the nose
        const hog = run('a10', 150), viper = run('f16', 150);
        assert.ok(mean(hog.puffs.map(p => p.s1)) > 2.2 * mean(viper.puffs.map(p => p.s1)));
        const ahead = (r) => mean(r.puffs.map(p => p.vel.dot(r.ac.getForward(new THREE.Vector3())))) - 150;
        assert.ok(ahead(hog) > 5 && ahead(viper) < -80, `A-10 gas ${ahead(hog).toFixed(0)} m/s relative to the jet, F-16 ${ahead(viper).toFixed(0)}`);
        // budgets: nothing on low, less on medium, one puff a frame for a jet a kilometre off, none beyond 1.5 km
        assert.equal(run('f16', 250, 'low').puffs.length, 0);
        assert.ok(run('f16', 250, 'medium').puffs.length <= 60);
        assert.equal(Math.max(...run('f16', 250, 'high', [1000, 0, 0]).fr.map(f => f.puffs.length)), 1);
        assert.equal(run('f16', 250, 'high', [2000, 0, 0]).puffs.length, 0);
    }));

    test('far away: one sprite a flash, kept big enough to see; low quality: two quads, no sparks', () => seeded(11, () => {
        fireLights.clear(); fireLights.night = 0;
        const { fx, gun } = rig(), ac = jet('f16');
        const far = burst(gun, fx, ac, 0.5, 60, [3000, 100, 0]).filter(f => f.quads.length);
        assert.ok(far.length > 20);
        for (const f of far) { assert.equal(f.quads.length, 1); assert.equal(f.quads[0].kind, 1); assert.ok(f.quads[0].w >= 3000 * 0.0024 * 0.99); }
        assert.equal(fx.sparks.list.length, 0);
        const lo = rig('low'), ac2 = jet('mig29');
        const fr = burst(lo.gun, lo.fx, ac2, 0.5, 60).filter(f => f.quads.length);
        assert.ok(fr.every(f => f.quads.length === 2));
        assert.equal(lo.fx.sparks.list.length, 0); assert.equal(lo.fx.smoke.list.length, 0);
        assert.equal(fireLights.keys.has(ac2), false, 'no light on low');
        // near, on high: burning grains fly ahead of the jet
        const hi = rig(), ac3 = jet('fa18');
        burst(hi.gun, hi.fx, ac3, 0.5, 60);
        assert.ok(hi.fx.sparks.list.length > 10);
        const f3 = ac3.getForward(new THREE.Vector3());
        assert.ok(hi.fx.sparks.list.every(s => s.vel.dot(f3) > 250 + 30), 'faster than the jet, forward');
    }));

    test('night: bigger, brighter, and it lights the airframe while it fires; the cockpit is spared the glare', () => seeded(13, () => {
        const flashOf = (night, off) => {
            fireLights.clear(); fireLights.night = night;
            const { fx, gun } = rig(), ac = jet('f16');
            const fr = burst(gun, fx, ac, 1, 60, off).filter(f => f.quads.length);
            return { I: mean(fr.map(f => f.quads[0].I)), len: mean(fr.map(f => f.quads[0].len)), ac, gun, fx };
        };
        const day = flashOf(0, [30, 2, 0]), night = flashOf(1, [30, 2, 0]);
        assert.ok(night.I > 1.6 * day.I && night.len > 1.3 * day.len, `night ${night.I.toFixed(2)} / ${night.len.toFixed(2)} m, day ${day.I.toFixed(2)} / ${day.len.toFixed(2)} m`);
        // the light: kept on the jet while it fires, by the port, brighter at night; gone a moment after
        const e = fireLights.keys.get(night.ac);
        assert.ok(e && e.used && e.pos.distanceTo(portWorld(night.ac)) < 1.5);
        burst(night.gun, night.fx, night.ac, 0.3, 60, [30, 2, 0], false);
        fireLights.update(0.2, { position: new THREE.Vector3(), matrixWorldInverse: new THREE.Matrix4(), projectionMatrix: new THREE.Matrix4().makePerspective(-1, 1, 1, -1, 1, 1000), isPerspectiveCamera: true, fov: 60 });
        assert.equal(fireLights.keys.has(night.ac), false, 'the light goes out with the gun');
        // from the pilot's seat (the port a couple of metres from the eye) it is dimmed to under half
        const port = gunPorts(day.ac)[0].pos;
        const seat = flashOf(1, [port.x + 1.2, port.y + 1, port.z - 0.5]);
        assert.ok(seat.I < 0.5 * night.I, `from the seat ${seat.I.toFixed(2)} against ${night.I.toFixed(2)}`);
        fireLights.clear(); fireLights.night = 1;
    }));

    test('twin guns flash on both sides; a sky full of gunfire stays inside the pool', () => seeded(15, () => {
        fireLights.clear(); fireLights.night = 0;
        const { fx, gun } = rig(), ac = jet('f5');
        const fr = burst(gun, fx, ac, 0.5, 60).filter(f => f.quads.length);
        const both = fr.filter(f => f.quads.some(qd => qd.pos.distanceTo(f.ports[0]) < 1e-3) && f.quads.some(qd => qd.pos.distanceTo(f.ports[1]) < 1e-3));
        assert.ok(both.length > fr.length / 2, 'both guns on most flashes');
        assert.ok(fr.every(f => f.quads.every(qd => qd.pos.distanceTo(f.ports[0]) < 1e-3 || qd.pos.distanceTo(f.ports[1]) < 1e-3)));
        const many = rig(), jets = [];
        for (let i = 0; i < 120; i++) { const j = jet(ARMED[i % ARMED.length]); j.pos.x += i * 40; jets.push(j); }
        for (let f = 0; f < 30; f++) {
            for (const j of jets) many.gun.fire(j);
            many.gun.update(1 / 60, { position: new THREE.Vector3(1000, 3000, -1900) }, FOG);
            assert.ok(many.gun.count <= 192 && many.gun.geo.instanceCount === many.gun.count);
        }
        assert.equal(many.gun.active.length, 120, 'one entry a jet however long it fires');
        many.gun.clear();
        assert.equal(many.gun.active.length, 0); assert.ok(jets.every(j => !j.gunFxOn));
        fireLights.clear(); fireLights.night = 1;
    }));
});

// ── in the real effects.js ──
const { Effects } = await src('effects.js');

describe('the gun in effects.js and weapons.js', () => {
    const fog = { color: new THREE.Color(0.5, 0.6, 0.7), density: 0.00002 };
    const stage = () => {
        const e = new Effects(new THREE.Scene());
        e.groundHeight = () => 0; e.isWater = () => false;
        e.water = { blast() {}, update() {}, clear() {}, setQuality() {}, impact() {}, spout() {} };
        fireLights.clear();
        return e;
    };
    const fly = (e, ac, secs, fire, off = [30, 3, 0]) => {
        const cam = new THREE.PerspectiveCamera(55, 16 / 9, 1, 50000);
        let quads = 0;
        for (let f = 0; f < Math.round(secs * 60); f++) {
            ac.pos.addScaledVector(ac.vel, 1 / 60);
            cam.position.copy(ac.pos).add(new THREE.Vector3(...off)); cam.lookAt(ac.pos); cam.updateMatrixWorld();
            if (fire && f % 4 === 0) e.gun.fire(ac);
            e.update(1 / 60, cam, fog, () => 0);
            quads += e.gun.count;
        }
        return quads;
    };

    test('Effects carries the gun: fire() then update() draws the flash and lays gas; clear() stops it', () => seeded(21, () => {
        fireLights.night = 0;
        const e = stage(), ac = jet('fa18');
        assert.ok(e.gun instanceof GunFX && e.gun.mesh.parent === e.scene);
        const quads = fly(e, ac, 0.5, true);
        assert.ok(quads > 60, `${quads} flash quads in half a second`);
        assert.ok(e.smoke.count > 30, `${e.smoke.count} puffs of gas in the air`);
        // gas is there at once (no fade-in at the port): the newest puff has already lived a little of its life
        const i = e.smoke.count - 1;
        assert.ok(e.smoke.life[i] < e.smoke.maxLife[i] * 0.92);
        e.clear();
        assert.equal(e.gun.active.length, 0); assert.equal(e.gun.mesh.visible, false); assert.equal(e.gun.ribbons.length, 0);
        fireLights.night = 1;
    }));

    test('at speed the gas is a ribbon from the port: one a port, left to fade when the gun stops and used again', () => seeded(23, () => {
        fireLights.night = 0;
        const e = stage(), ac = jet('f16');
        fly(e, ac, 0.5, true);
        assert.equal(e.gun.ribbons.length, 1);
        const r = e.gun.ribbons[0];
        assert.equal(r.gunOwner, ac);
        // it runs back from the port along the path flown: its points lie behind the port, up to its life's worth
        const port = portWorld(ac), fwd = ac.getForward(new THREE.Vector3()), p = new THREE.Vector3();
        let far = 0;
        for (let k = 0; k < r.n; k++) {
            const q = (r.head + k) % r.max;
            p.set(r.px[q], r.py[q], r.pz[q]).sub(port);
            const back = -p.dot(fwd);
            assert.ok(back > -0.5 && p.addScaledVector(fwd, back).length() < 0.5, 'on the path behind the port');
            far = Math.max(far, back);
        }
        assert.ok(far > 60 && far < 250 * 0.6 + 6, `the ribbon is ${far.toFixed(0)} m long`);
        assert.ok(r.width < 0.3, 'thin');
        // the gun stops: the ribbon is let go, fades, and the next burst (a second later) takes it up again
        fly(e, ac, 1.0, false);
        assert.equal(r.gunOwner, null); assert.equal(r.n, 0);
        fly(e, ac, 0.3, true);
        assert.equal(e.gun.ribbons.length, 1, 'the same ribbon');
        assert.equal(r.gunOwner, ac);
        // a pause too short for the smoke to clear: a second ribbon, not a bridge across the gap
        fly(e, ac, 0.2, false);
        fly(e, ac, 0.2, true);
        assert.equal(e.gun.ribbons.length, 2);
        // slow (taxiing): no ribbon, puffs only
        const e2 = stage(), slow = jet('f16', 8);
        fly(e2, slow, 0.5, true);
        assert.equal(e2.gun.ribbons.length, 0); assert.ok(e2.smoke.count > 5);
        // twenty jets firing near the camera: never more than a dozen ribbons
        const e3 = stage(), many = [];
        for (let k = 0; k < 20; k++) { const j = jet('f16'); j.pos.x += k * 15; many.push(j); }
        const cam = new THREE.PerspectiveCamera(55, 16 / 9, 1, 50000);
        for (let f = 0; f < 20; f++) {
            for (const j of many) { j.pos.addScaledVector(j.vel, 1 / 60); e3.gun.fire(j); }
            cam.position.copy(many[10].pos).add(new THREE.Vector3(0, 30, 60)); cam.lookAt(many[10].pos); cam.updateMatrixWorld();
            e3.update(1 / 60, cam, fog, () => 0);
        }
        assert.equal(e3.gun.ribbons.length, 12);
        fireLights.night = 1;
    }));

    test('a tracer lights 30 m out of the barrel and is fully alight by 100 m (it does not dazzle the cockpit)', () => {
        const e = stage();
        const round = (age) => ({ pos: new THREE.Vector3(0, 100, -age * 1050), vel: new THREE.Vector3(0, 0, -1050), life: 1.9 - age, t0: 1.9, tracer: true, color: [4, 2, 0.5] });
        const drawn = (b) => { e.drawTracers([b], new THREE.Vector3(0, 100, 5)); return e.tracers.geometry.drawRange.count / 6; };
        const bright = () => e.tracerCol[0];
        fireLights.night = 0;
        assert.equal(drawn(round(0.01)), 0, 'dark at 10 m');
        assert.equal(drawn(round(0.028)), 0, 'dark at 29 m');
        assert.equal(drawn(round(0.06)), 1);
        const half = bright();
        assert.equal(drawn(round(0.2)), 1);
        const full = bright();
        assert.ok(half > 0.3 * full && half < 0.7 * full, `half alight at 63 m (${half.toFixed(2)} of ${full.toFixed(2)})`);
        // a round with no birth time kept is drawn as before
        const old = round(0.01); delete old.t0;
        assert.equal(drawn(old), 1);
        fireLights.night = 1;
    });
});
