// The missile camera's hold (autopilot.js CamHold, run by game.js while K's camera or a strike's is up), headless:
// the real Aircraft over the real terrain. It holds the height the jet had (over the mountains, at several speeds and
// types), the gentle bank it had, climbs away from a ridge it is flying into and never sinks onto it; the stick waits
// (a fresh press, a trigger, a new warning bring the view back); control comes back smoothly with the throttle as it
// was; on approach it says so; with no camera up it changes nothing.
import { src } from './helpers/setup.mjs';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { autolandGame } from './helpers/autoland.mjs';

const THREE = await import('three');
const { Aircraft } = await src('aircraft.js');
const { CamHold } = await src('autopilot.js');
const { terrainHeight } = await src('world.js');

const ground = (x, z) => Math.max(terrainHeight(x, z), 0);
const bankOf = (ac) => {
    const r = new THREE.Vector3(1, 0, 0).applyQuaternion(ac.qv), u = new THREE.Vector3(0, 1, 0).applyQuaternion(ac.qv);
    return Math.atan2(-r.y, u.y);
};
// the roughest country on the map: its highest peak (1,785 m), valleys near sea level a few km off
const MOUNTAINS = { x: -14000, z: 38400 };
// the highest ground within r of (x, z)
const highest = (x, z, r) => { let h = 0; for (let i = -r; i <= r; i += r / 5) for (let j = -r; j <= r; j += r / 5) h = Math.max(h, ground(x + i, z + j)); return h; };

// a jet in the air at (x, y, z) heading `heading` (0: north, -z) at speedFrac of its top speed, `bank` rad rolled
function flying(type, { x, y, z, heading = 0, speedFrac = 0.6, throttle = 0.7, bank = 0 }) {
    const g = autolandGame();
    const ac = new Aircraft(g, type, { team: 'blue', isPlayer: true });
    g.aircraft.push(ac); g.player = ac;
    ac.spawnAir(new THREE.Vector3(x, y, z), heading, speedFrac);
    if (bank) { ac.qv.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -bank)); ac.syncBody(); }
    ac.controls.throttle = throttle;
    return { g, ac };
}
// hold it for `secs` (the camera up the whole time); a trace of what it did
function hold(g, ac, secs, { dt = 1 / 60, h = new CamHold(), watching = () => true, press = () => false } = {}) {
    const tr = [];
    for (let t = 0; t < secs; t += dt) {
        g.time += dt;
        const r = h.update(dt, ac, ac.controls, { watching: watching(t), press: press(t), now: g.time });
        ac.update(dt);
        tr.push({ t, r, y: ac.pos.y, agl: ac.pos.y - ground(ac.pos.x, ac.pos.z), bank: bankOf(ac), x: ac.pos.x, z: ac.pos.z, V: ac.speed, c: { ...ac.controls } });
        if (!ac.alive) break;
    }
    return { h, tr };
}

describe('missile camera hold (autopilot.js CamHold)', () => {
    // over the mountains, 300 m above the highest peak: the height held for a minute at several speeds
    const CASES = [['f16', 0.35, 0.45], ['f16', 0.6, 0.7], ['f16', 0.85, 0.9], ['a10', 0.6, 0.8], ['c130', 0.6, 0.85], ['cessna', 0.75, 0.9]];
    for (const [type, speedFrac, throttle] of CASES) {
        test(`${type} at ${Math.round(speedFrac * 100)}% of top speed over the mountains: height held ±30 m for 60 s, wings level`, (t) => {
            // (over the top of the highest peak half way through the minute)
            const g0 = flying(type, { x: 0, y: 3000, z: 0, speedFrac });
            const { g, ac } = flying(type, { x: MOUNTAINS.x, y: 1785 + 300, z: MOUNTAINS.z + g0.ac.speed * 30, speedFrac, throttle });
            const y0 = ac.pos.y;
            const { tr } = hold(g, ac, 60);
            assert.ok(ac.alive, `${type}: lost`);
            const off = Math.max(...tr.map(s => Math.abs(s.y - y0))), bank = Math.max(...tr.slice(300).map(s => Math.abs(s.bank)));
            const minAgl = Math.min(...tr.map(s => s.agl));
            t.diagnostic(`${type} ${Math.round(tr[0].V)}→${Math.round(ac.speed)} m/s: worst ${off.toFixed(1)} m off the height, bank ≤ ${(bank * 57.3).toFixed(1)}°, ${Math.round(minAgl)} m over the ground at the lowest`);
            assert.ok(tr.every(s => s.r === 'hold'));
            assert.ok(off < 30, `${off.toFixed(1)} m off the height it had`);
            assert.ok(bank < 5 * Math.PI / 180, `bank ${(bank * 57.3).toFixed(1)}°`);
            assert.ok(Math.abs(ac.controls.throttle - throttle) < 1e-9 || ac.speed < 80, 'the throttle as it was');
        });
    }

    test('a gentle bank is held: round and round at 20°, the height kept', () => {
        const { g, ac } = flying('f16', { x: 0, y: 3500, z: 0, speedFrac: 0.55, throttle: 0.7, bank: 20 * Math.PI / 180 });
        const y0 = ac.pos.y;
        const { tr } = hold(g, ac, 60);
        const late = tr.slice(300);
        const bank = late.reduce((a, s) => a + s.bank, 0) / late.length;
        assert.ok(Math.abs(bank - 20 * Math.PI / 180) < 4 * Math.PI / 180, `bank ${(bank * 57.3).toFixed(1)}°`);
        assert.ok(Math.max(...tr.map(s => Math.abs(s.y - y0))) < 30);
        // and a steep one is rolled out level
        const s = flying('f16', { x: 0, y: 3500, z: 0, speedFrac: 0.55, bank: 70 * Math.PI / 180 });
        const r = hold(s.g, s.ac, 30).tr;
        assert.ok(Math.abs(r[r.length - 1].bank) < 3 * Math.PI / 180, `rolled out to ${(r[r.length - 1].bank * 57.3).toFixed(1)}°`);
    });

    test('low in the mountains, flying at a ridge higher than it is: it climbs away, never sinks back onto the ground', (t) => {
        // from all round the highest peak, 7 km out and 200 m over the hills there, flying at it: nothing hit in a minute
        let flights = 0, climbed = 0, lowest = Infinity;
        for (const [type, speedFrac] of [['f16', 0.5], ['f16', 0.8], ['a10', 0.55], ['c130', 0.6]]) for (let k = 0; k < 8; k++) {
            const a = k * Math.PI / 4, x = MOUNTAINS.x + Math.sin(a) * 7000, z = MOUNTAINS.z + Math.cos(a) * 7000, heading = a;
            const { g, ac } = flying(type, { x, y: highest(x, z, 1000) + 200, z, heading, speedFrac, throttle: 0.7 });
            const y0 = ac.pos.y;
            const { tr } = hold(g, ac, 60);
            flights++;
            assert.ok(ac.alive, `${type} from ${k * 45}°: hit the ground`);
            const minAgl = Math.min(...tr.map(s => s.agl));
            lowest = Math.min(lowest, minAgl);
            assert.ok(minAgl > 30, `${type} from ${k * 45}°: down to ${minAgl.toFixed(0)} m over the ground`);
            assert.ok(Math.min(...tr.map(s => s.y)) > y0 - 40, `${type} from ${k * 45}°: sank ${(y0 - Math.min(...tr.map(s => s.y))).toFixed(0)} m below the height it had`);
            if (Math.max(...tr.map(s => s.y)) > y0 + 100) climbed++;
        }
        t.diagnostic(`${flights} flights, ${climbed} climbed over higher ground, lowest ${lowest.toFixed(0)} m over the ground`);
        assert.ok(climbed > 0, 'some of them met a ridge');
    });

    test('the stick waits: a press held from before is ignored, a fresh one (or the trigger) brings the view back', () => {
        const { g, ac } = flying('f16', { x: 0, y: 3000, z: 0 });
        const h = new CamHold();
        let r;
        // held from before the camera came up: not a fresh press
        for (let i = 0; i < 60; i++) { g.time += 1 / 60; r = h.update(1 / 60, ac, ac.controls, { watching: true, press: true, now: g.time }); ac.update(1 / 60); }
        assert.equal(r, 'hold');
        g.time += 1 / 60;
        assert.equal(h.update(1 / 60, ac, ac.controls, { watching: true, press: false, now: g.time }), 'hold');
        g.time += 1 / 60;
        assert.equal(h.update(1 / 60, ac, ac.controls, { watching: true, press: true, now: g.time }), 'leave');
        assert.ok(!h.on && h.blend > 0);
    });

    test('a new warning brings the view back: a missile launched at it, a hit', () => {
        for (const warn of [(ac) => ac.incoming.push({}), (ac) => { ac.health -= 5; }]) {
            const { g, ac } = flying('f16', { x: 0, y: 3000, z: 0 });
            const h = new CamHold();
            ac.incoming.push({}); // (one already on its way when the camera came up: not new)
            for (let i = 0; i < 30; i++) { g.time += 1 / 60; assert.equal(h.update(1 / 60, ac, ac.controls, { watching: true, now: g.time }), 'hold'); ac.update(1 / 60); }
            warn(ac);
            g.time += 1 / 60;
            assert.equal(h.update(1 / 60, ac, ac.controls, { watching: true, now: g.time }), 'leave');
        }
    });

    test('control comes back smoothly: the hold blends into the stick, the throttle as it was', () => {
        const { g, ac } = flying('f16', { x: MOUNTAINS.x + 2000, y: ground(MOUNTAINS.x + 2000, MOUNTAINS.z) + 150, z: MOUNTAINS.z, speedFrac: 0.6, throttle: 0.55 });
        const h = new CamHold();
        hold(g, ac, 20, { h }); // (climbing away from the hills at full power some of the time)
        // the pilot: wings level, a little back stick; the camera goes
        const dt = 1 / 60;
        let prev = { ...ac.controls }, jump = 0, r = null;
        for (let i = 0; i < 90; i++) {
            g.time += dt;
            ac.controls.pitch = 0.1; ac.controls.roll = 0; ac.controls.yaw = 0; // (what updatePlayer puts there)
            r = h.update(dt, ac, ac.controls, { watching: false, now: g.time }) || r;
            if (i === 0) assert.equal(ac.controls.throttle, 0.55, 'the throttle as it was');
            jump = Math.max(jump, Math.abs(ac.controls.pitch - prev.pitch), Math.abs(ac.controls.roll - prev.roll));
            prev = { ...ac.controls };
            ac.update(dt);
        }
        assert.equal(r, null);
        assert.ok(!h.on && h.blend === 0, 'handed back');
        assert.equal(ac.controls.pitch, 0.1, 'the pilot has it');
        assert.ok(jump < 0.25, `the stick jumped ${jump.toFixed(2)} in a frame`);
        assert.ok(ac.alive);
    });

    test('on the ground nothing; gear down on approach: the camera is not offered', () => {
        const { g, ac } = flying('f16', { x: 0, y: 3000, z: 0 });
        const h = new CamHold();
        ac.gear = true;
        assert.equal(h.update(1 / 60, ac, ac.controls, { watching: true, approach: true, now: g.time }), 'approach');
        assert.ok(!h.on);
        ac.onGround = true;
        const before = { ...ac.controls };
        assert.equal(h.update(1 / 60, ac, ac.controls, { watching: true, press: true, now: g.time }), null);
        assert.deepEqual(ac.controls, before);
    });

    test('no camera up: nothing changes (the same flight to the bit with and without it)', () => {
        const run = (withHold) => {
            const { g, ac } = flying('f16', { x: MOUNTAINS.x, y: 2400, z: MOUNTAINS.z, speedFrac: 0.6 });
            const h = new CamHold();
            for (let i = 0; i < 600; i++) {
                g.time += 1 / 60;
                ac.controls.pitch = Math.sin(i / 50) * 0.3; ac.controls.roll = Math.cos(i / 70) * 0.4;
                if (withHold) assert.equal(h.update(1 / 60, ac, ac.controls, { watching: false, press: i % 7 === 0, now: g.time }), null);
                ac.update(1 / 60);
            }
            return [ac.pos.x, ac.pos.y, ac.pos.z, ac.vel.x, ac.vel.y, ac.vel.z, ac.controls.throttle];
        };
        assert.deepEqual(run(true), run(false));
    });
});
