// ═══════════════════════════════════════════════════════════════
// Where each type's gun is, and what kind of gun it is to look at (gunfx.js draws the flash and the gas there).
//
// GUN_PORTS[type]: the muzzle(s), in the model's own space as fractions of the type's length (x to the right, y up,
// z back: the nose is −z and the origin is the middle of the model file's bounding box, where models.js puts it).
//   at   the muzzle, a few centimetres off the skin
//   out  the way the skin faces there (unit): the side the gas spills to and the flash lights
// The bore is the jet's forward axis. Every point was put on the real aircraft's port (the F-16's M61 in the left
// strake beside the cockpit, the F/A-18's on top of the nose, the A-10's GAU-8 under the nose a little left of the
// centreline, the MiG-29's GSh-30-1 in the left wing root, the Flankers' in the right one, the F-15's in the right
// wing root, twin guns on both sides ...), then snapped to the model's skin and checked for a clear bore
// (tests/gunfx.test.mjs does it again on the model files: on the skin, the right side, nothing ahead of the muzzle).
// A type that isn't listed fires from its nose.
// ═══════════════════════════════════════════════════════════════
import * as THREE from 'three';
import { gunCalibre, gunRealRate } from './splash.js';

export const GUN_PORTS = {
    // M61 Vulcan in the left wing strake, beside and just behind the pilot
    f16: [{ at: [-0.0439, -0.0471, -0.1992], out: [-0.8423, 0.5359, -0.0579] }],
    f2: [{ at: [-0.0437, -0.0452, -0.1991], out: [-0.9071, 0.4153, -0.0685] }],
    // M61 in the right wing root, outboard of the intake
    f15: [{ at: [0.0942, -0.0153, -0.0991], out: [0.6336, 0.748, -0.1979] }],
    // M61A2 on top of the nose, ahead of the windscreen
    fa18: [{ at: [0, -0.0018, -0.3624], out: [0, 0.9724, -0.2333] }],
    // M61 low on the left of the nose, under the front cockpit
    f14: [{ at: [-0.0445, -0.0399, -0.2698], out: [-0.9993, -0.0163, -0.0351] }],
    // M61A2 on the right wing root's shoulder, behind a door
    f22: [{ at: [0.0781, -0.0392, -0.0785], out: [0.1744, 0.984, -0.0369] }],
    // GAU-22 on the left shoulder above the intake (F-35A); the F-35C's in a pod under the belly
    f35: [{ at: [-0.043, 0.0184, -0.1691], out: [-0.7526, 0.6575, -0.0366] }],
    f35n: [{ at: [0, -0.1103, -0.1], out: [0, -1, 0] }],
    // GAU-8 Avenger: out of the nose under the radome line, the firing barrel a little left of the centreline
    a10: [{ at: [-0.0109, -0.0481, -0.4989], out: [0, -0.1961, -0.9806] }],
    // M61 in the fairing under the Phantom's nose
    f4: [{ at: [0, -0.0765, -0.4336], out: [0, -0.2873, -0.9578] }],
    // GSh-30-1 (9A1-4071K) in the right wing root extension
    su57: [{ at: [0.0515, -0.0208, -0.1996], out: [0.6, 0.8, 0] }],
    su35: [{ at: [0.049, -0.0625, -0.1983], out: [0.4903, 0.8389, -0.2364] }],
    su47: [{ at: [0.0555, -0.0288, -0.1503], out: [0.3454, 0.9143, -0.2114] }],
    // GSh-30-1 in the left wing root extension
    mig29: [{ at: [-0.0383, -0.0262, -0.1684], out: [-0.5077, 0.8524, -0.1253] }],
    // six-barrel gun low on the right of the fuselage, by the main gear
    mig31: [{ at: [0.0742, -0.0699, -0.0301], out: [0.9999, -0.009, 0.0124] }],
    // BK-27 in the right wing root
    typhoon: [{ at: [0.0408, -0.0422, -0.1395], out: [0.8914, 0.4522, -0.0304] }],
    // GIAT 30M791 on the right, where the wing root meets the engine duct
    rafale: [{ at: [0.0716, -0.0793, -0.1508], out: [0.2697, 0.9544, -0.1281] }],
    // (the real J-20 has no gun: the game's sits on the right of the forward fuselage, ahead of the canard)
    j20: [{ at: [0.0453, -0.0048, -0.24], out: [0.7233, 0.6826, -0.1042] }],
    // BK-27 low on the left of the fuselage
    gripen: [{ at: [-0.0369, -0.0892, -0.2], out: [-0.9954, -0.0961, 0.0035] }],
    // GSh-23L twin-barrel pack under the belly
    mig21: [{ at: [0, -0.0925, -0.12], out: [0, -1, 0] }],
    j8: [{ at: [0, -0.0851, -0.12], out: [0, -1, 0] }],
    // Type 23-3 under the left of the forward fuselage, by the nose gear
    j10: [{ at: [-0.0417, -0.0887, -0.2201], out: [-0.9819, 0.1891, -0.0092] }],
    // two M39s in the top of the nose
    f5: [{ at: [-0.0207, -0.0252, -0.32], out: [-0.9659, 0.2588, 0] }, { at: [0.0207, -0.0252, -0.32], out: [0.9659, 0.2588, 0] }],
    // two DEFAs under the intakes; two ADENs low on the fuselage sides
    mirage: [{ at: [-0.0515, -0.0763, -0.1302], out: [-0.7192, -0.6944, -0.0249] }, { at: [0.0515, -0.0763, -0.1302], out: [0.7192, -0.6944, -0.0249] }],
    jaguar: [{ at: [-0.036, -0.07, -0.1697], out: [-0.9993, 0, -0.0379] }, { at: [0.036, -0.07, -0.1697], out: [0.9993, 0, -0.0379] }],
    // the X-100's four barrels along the chines
    x100: [{ at: [-0.0241, -0.004, -0.2989], out: [-0.8958, 0.4324, -0.1025] }, { at: [0.0241, -0.004, -0.2989], out: [0.8958, 0.4324, -0.1025] },
        { at: [-0.0379, -0.013, -0.2577], out: [-0.8236, 0.5458, -0.1549] }, { at: [0.0379, -0.013, -0.2577], out: [0.8236, 0.5458, -0.1549] }],
};
const NOSE = [{ at: [0, -0.01, -0.5], out: [0, 0, -1] }];

// a type's ports in metres (model space): [{ pos, out }], made once per type
const cache = new Map();
export function gunPorts(ac) {
    let p = cache.get(ac.type);
    if (!p) {
        const L = ac.spec.length;
        p = (GUN_PORTS[ac.type] || NOSE).map(g => ({ pos: new THREE.Vector3(g.at[0] * L, g.at[1] * L, g.at[2] * L), out: new THREE.Vector3().fromArray(g.out).normalize() }));
        cache.set(ac.type, p);
    }
    return p;
}

// What a gun (config.js `gun`) looks like firing, from its name: kept on the gun.
//   cal     calibre (mm);  real: the real gun's rounds a second (the flash flickers at that, not at the game's rate)
//   rotary  a Gatling gun (its flashes run together) rather than one or two barrels (each shot its own flash)
//   flash   the flash's size (about the length in metres of a typical tongue: a little less by day, more at night)
//   gas     the gas's size (1: an M61's ribbon);  carry: the share of the jet's speed the gas leaves with;
//   push    how fast the muzzle blast throws it ahead (m/s);  drag: how quickly the air stops it (1/s)
//   sparks  the chance of a burning grain with a flash;  light: its light at night (cd, firelight.js)
export function gunLook(gun) {
    if (gun.look) return gun.look;
    const name = String(gun.name || '');
    const cal = gunCalibre(name), real = gunRealRate(name) || gun.rate || 30;
    const rotary = /M61|GAU|GSh-6/.test(name), avenger = /GAU-8/.test(name), shot = !!gun.pellets;
    const flash = Math.pow(cal / 20, 0.8) * (rotary ? 1 : 1.1) * (avenger ? 1.2 : 1) * (shot ? 1.7 : 1);
    const gas = avenger ? 2.6 : shot ? 2 : (cal / 20) * (rotary ? 1 : 1.15);
    return (gun.look = {
        cal, real, rotary, flash, gas,
        carry: avenger ? 0.96 : 0.3, push: avenger ? 36 : shot ? 20 : 9, drag: avenger ? 4.5 : 6,
        sparks: rotary ? 0.75 : 0.9, light: 45 * flash * flash,
    });
}
