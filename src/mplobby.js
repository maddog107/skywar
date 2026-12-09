// ═══════════════════════════════════════════════════════════════
// The multiplayer lobby in the menu (index.html #mpLobby, docs/MULTIPLAYER.md): callsign, room code, side, and the
// connection made when LAUNCH is pressed. Nothing here touches the network until then, and nothing else in the menu
// knows about multiplayer beyond calling refresh() and join(). The jets nobody may fly in a room (netproto.js MP_BANNED:
// the X-100) are taken off the hangar's list while the mode is selected, and the jet it names instead is picked.
// Everything that came from another player or from the relay goes into the page as text (textContent), never as HTML.
// ═══════════════════════════════════════════════════════════════
import { cleanCallsign, cleanRoom, mpBanned, mpAircraft } from './netproto.js';

const CALLSIGNS = ['VIPER', 'MAVERICK', 'JESTER', 'ICEMAN', 'GHOST', 'REAPER', 'HAWK', 'NOMAD', 'COBRA', 'RAVEN', 'TALON', 'BANDIT'];
const TIME_LABEL = { dawn: 'DAWN', day: 'MIDDAY', dusk: 'DUSK', night: 'NIGHT' };

// ctx: { game, settings, save, audio, seg(id, options, key, cb), select(aircraft id): the hangar's pick }
export function setupLobby(ctx) {
    const { game, settings, save } = ctx;
    const $ = (id) => document.getElementById(id);
    const name = $('mpName'), room = $('mpRoom'), status = $('mpStatus'), hint = $('mpHint'), btn = $('launchBtn');
    let busy = false;

    if (!settings.mpName) settings.mpName = CALLSIGNS[Math.floor(Math.random() * CALLSIGNS.length)];
    if (settings.mpTeam !== 'red') settings.mpTeam = 'blue';
    name.value = cleanCallsign(settings.mpName);
    room.value = cleanRoom(settings.mpRoom) === 'PUBLIC' ? '' : cleanRoom(settings.mpRoom);
    // what's typed is cleaned as it goes (the relay enforces the same rules again)
    name.addEventListener('input', () => { const v = name.value.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 14).toUpperCase(); if (v !== name.value) name.value = v; settings.mpName = cleanCallsign(v); save(); });
    room.addEventListener('input', () => { const v = room.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); if (v !== room.value) room.value = v; settings.mpRoom = v; save(); say(''); });
    for (const el of [name, room]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { el.blur(); btn.click(); } e.stopPropagation(); });
    ctx.seg('segTeam', [['blue', 'BLUE'], ['red', 'RED']], 'mpTeam');
    hint.textContent = 'Leave the room code empty for the PUBLIC room, or agree a code with friends. The time of day and the weather are set by whoever opens a room. Every jet is unlocked (the X-100 stays home: not fair on the others).';

    function say(text, err = false) { status.textContent = text; status.classList.toggle('err', !!err); }
    const on = () => settings.mode === 'multiplayer';
    // a jet nobody may fly here: the one named instead (the hangar shows it selected)
    const fair = () => { if (mpBanned(settings.aircraft)) { if (ctx.select) ctx.select(mpAircraft(settings.aircraft)); else { settings.aircraft = mpAircraft(settings.aircraft); save(); } } };

    return {
        get on() { return on(); },
        // the mode was (de)selected: show or hide the lobby, the single-player rows, the career locks
        refresh() {
            const mp = on();
            $('mpLobby').parentElement.classList.toggle('mp', mp);
            $('menu').classList.toggle('mp-open', mp);
            // the hangar's list: the banned jets (and a heading left with nothing under it) hidden while in the mode
            document.querySelectorAll('#acList .ac-item').forEach(el => el.classList.toggle('mp-banned', mpBanned(el.dataset.id)));
            document.querySelectorAll('#acList .ac-group').forEach(h => {
                let n = 0, banned = 0;
                for (let el = h.nextElementSibling; el && !el.classList.contains('ac-group'); el = el.nextElementSibling) { n++; if (el.classList.contains('mp-banned')) banned++; }
                h.classList.toggle('mp-banned', n > 0 && banned === n);
            });
            if (mp) fair();
            if (!mp) say('');
        },
        // LAUNCH in multiplayer: join the room first. Resolves with the room { code, time, weather, … } to launch
        // into, or null (the reason is on the screen and the menu stays up).
        async join() {
            if (busy) return null;
            const callsign = cleanCallsign(name.value) || 'PILOT';
            fair();
            name.value = callsign; settings.mpName = callsign; save();
            busy = true;
            btn.classList.add('busy');
            say('CONNECTING…');
            try {
                const r = await game.mp.connect({ name: callsign, room: cleanRoom(room.value), team: settings.mpTeam, ac: mpAircraft(settings.aircraft), lv: settings.livery || 'default', time: settings.time, weather: settings.weather });
                say('ROOM ' + r.code + ' · ' + r.players + ' PILOT' + (r.players === 1 ? '' : 'S') + ' · ' + (TIME_LABEL[r.time] || '') + ' · ' + String(r.weather).toUpperCase());
                return r;
            } catch (e) {
                say(String((e && e.message) || 'Could not connect.'), true);
                if (ctx.audio && ctx.audio.tick) ctx.audio.tick(220, 0.12, 0.15);
                return null;
            } finally { busy = false; btn.classList.remove('busy'); }
        },
    };
}
