# SKYWAR: where we left off (2026-11-21)

Live at https://maddog107.com/skywar/ (deploy: `tools/deploy.sh main`; target in the untracked `.deploy.env`).
`main` = `skywar-2` = 03c899c, all pushed and deployed. Tests: 1,539, 1,538 pass, 1 skipped.

## Live now (done this session)
- Multiplayer (rooms, PvP guns/missiles/flares, co-op AI bandits with N, host migration, Tab / SCORE scoreboard), and
  since protocol 2: bombs, rockets and their impacts seen by everyone, town buildings destroyed alike for all, late
  joiners get the ruins. Relay: sandboxed systemd service behind nginx (docs/MULTIPLAYER.md, "Production").
- Fireball explosions from baked fire simulations (models/fx, src/flipbook.js).
- Weapons drawn on the jets' pylons and released from them (src/pylons.js).
- Physical sky, sunlight and haze (src/atmosphere.js, docs/ATMOSPHERE.md).
- Redone town buildings: procedural facades, roofs, lots, night lighting (src/facades.js, src/towns.js).

## 0. In progress since 2026-12-09 (the owner: "continue now, do everything")
Agents work in their own worktrees under `.claude/worktrees/`, one branch each; the lead merges each with
`git merge --no-ff` into `skywar-2`, checks, pushes, fast-forwards main, deploys. If a session died mid-way:
`git worktree list` and `git log main..<branch>` show what each got done; unmerged branches are still worth merging.

**NOT DEPLOYED YET (2026-12-09):** the web server stopped answering ssh / ping from this Mac after a network outage
(the site itself is up). Everything below marked "merged" is on GitHub `main` but the website still runs 03c899c
(protocol 2). When ssh works again: `tools/deploy.sh main` (relay.mjs changed: it restarts the relay), then both e2e
runs against the website (see "How to check a change").

- Merged: **multiplayer protocol 3** (ejecting with J J, bridges and airbase buildings destructible for everyone,
  damage for late joiners, no X-100 in rooms, no career XP for shooting down humans).
- Merged: **bomb sight** from the pylon (marker within 0.3 m of the impact) and the **missile camera hold** (an
  autopilot flies the jet while K's camera is on; note on screen; M-CAM touch button).
- Merged: **aircraft looks** (the owner, 2026-12-09: "depending on the angle, some of them are see through" and "make
  the flash of the muzzle of the guns on the plane more realistic"): Typhoon, Rafale, A-10, MQ-9, 737 fixed, capped
  ends on shot-off sections, `tools/aircraft/holes.mjs` measures it; the gun flash rebuilt (src/gunfx.js,
  src/gunports.js). Left: the Rafale's far-side canopy bows are thin see-through strips from the side; the caps on
  long-triangle wings (Rafale, C-130, U-2) are ragged; a 5 cm slit behind the U-2's lowered flaps; the F-16 and
  Su-35 cockpit eye point sits about 1 m above the canopy (noticed, not touched); the Rafale and A-10 take no liveries.
- Running: **clouds** (section 1 below: merges `clouds-wip`, verifies, fixes) and the **flight model** (section 3).
- **Stopped twice by the model's safety filter, not built:** the weapon steered through its own camera (section 3's
  missile-camera item 1). Do not retry without the owner asking.
Queued (not started): dusk/dawn + fireball polish, towns polish (section 2).
Offered to the owner, not asked for: a bot "player" that joins a multiplayer room flown by the game's AI.

## 1. Finish the clouds (next up)
Unmerged work on the local branch **`clouds-wip`** (3bc7213; also checked out in the worktree
`.claude/worktrees/agent-a193892ecb34891c4`). Branched from 367a0ea, so it lacks the towns and multiplayer merges:
merge it into `skywar-2`, don't rebase. Files: src/clouds.js, src/cloudnoise.js, src/weather.js (cloud parameters),
src/ocean.js (6 lines), src/world.js (2 lines), tests/clouds.test.mjs, docs/ATMOSPHERE.md ("Clouds"), tests/README.md.

What it does: cumulus with crisp growing tops and ragged evaporating sides, flat darker bases, light by which way the
surface faces, sky light from the atmosphere, a high cirrus/altocumulus layer in its own cheap pass, thunderstorm cells
(trunk, turreted walls, anvil), storm cost cuts (empty-space skipping by an anvil map), sea reflection of clouds.

Still to do before merging:
- `for f in src/*.js; do node --check $f; done` and `node --test tests/` on the merged result.
- Before/after contact sheets (old = main, new = branch) with tools/shots/harness.mjs: clear / cloudy / rain / storm x
  day / dusk (+ night), from 300 m looking up, beside a big cumulus at cloud level, above the tops at 4,000 m, inside a
  cloud edge, straight up at the high cloud. Look at them: no blobs, no "popcorn" (the owner's word for the old ones).
- Check the known bug: at dusk the clouds' image on the sea broke into stacks of horizontal pink stripes, one per
  cloud (main build, 300 m over the big city looking across the bay). The branch's later commits fixed stripe/ladder
  artefacts in the shadow map and in tower flanks: confirm it is gone.
- Temporal stability (camera passing a cloud at 250 m/s: no boiling or flicker), cloud shadows lining up with clouds
  from straight above.
- Cost: `node tools/perf/bench.mjs --scenarios dogfight,war --sync --frames 300` old vs new on a quiet machine; no
  camera more than ~5% slower, 'low' as cheap as before.
- What AI, missile seekers and sensors can see through cloud must not change by accident (CPU copy of the field must
  match the shader; tests/nightweather.test.mjs, tests/clouds.test.mjs).
- Then: push `skywar-2`, fast-forward and push `main`, `tools/deploy.sh main`, remove the worktree and `clouds-wip`.

## 2. Small fixes worth doing
- (Done 2026-12-09: the bomb sight predicts from the pylon. Cluster bomblets still scatter round the marker.)
- **Multiplayer**: (protocol 3 closed the X-100, career XP, bridges / airbase buildings, ejecting and late joiners'
  damage gaps.) Still: a bomb on a runway digs a pavement crater (bases.js) on the bomber's screen only; ejecting when
  shot down (single player's automatic ejection) isn't in multiplayer, only J J.
- **Dusk/dawn** ground about 10% darker since the physical sky; lens flare weaker at dusk. Check against photos.
- **Fireballs**: atlases use ~128 MB of GPU memory on high/ultra (consider smaller atlases on medium); slightly soft
  close up; a short gap at night after the fireball burns out and before the smoke reads.
- **Towns**: street level costs +5-9% (levers: narrow the near-window range, drop balcony shadows); lit windows stay
  lit while a building falls; terrain can poke through block ground patches on rough ground; airbase buildings still
  use the old plain shader.

## 3. Bigger ideas (not started)
- Per-panel wing flight model (lift per wing section: realistic stalls, spins, asymmetric damage).
- **Missile camera (K)** (asked for 2026-11-29, "later, not now"). Today K only watches the newest missile
  (src/game.js `missilecam` case and the `mode === 'missile'` camera); the stick still flies the unseen jet and the HUD
  is hidden, so the owner thought they were steering the missile. Two additions:
  1. A man-in-the-loop guided weapon steered through its own camera (like the real AGM-130 / GBU-15): stick moves the
     seeker aim point, a TV/IR-style overlay, limited turn rate and range, works with the strikes camera too.
  2. While any missile camera is on, an autopilot holds the jet's attitude/altitude (or levels it) so watching a
     missile can't fly you into the ground; show a small "AUTOPILOT HOLD" note.

## How to check a change (from CLAUDE.md and this session)
- `node --check` every src file, `node --test tests/`, the game starts with no console errors
  (`node tools/shots/harness.mjs out.png '{"mode":"dogfight"}'`).
- Multiplayer: `node tools/net/e2e.mjs --url http://localhost:8080/` and the same with `--part p3` (restart
  `node server.mjs` first if relay.mjs or the protocol changed), and after deploying the same against
  `--url https://maddog107.com/skywar/`.
- The bench numbers swing 20-40% when other heavy work runs on the machine: compare on a quiet machine.
