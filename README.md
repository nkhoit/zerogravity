# Zerogravity

An anti-gravity racer that runs in the browser with nothing to download. Three laps of Halcyon Reach, a 7.7 km circuit over the sea with a crest and dive, a tunnel, a 230 m loop and a corkscrew, against seven rivals.

Every ship, building, texture, sound and piece of music was made for this project. Models are built by Blender scripts. Sound effects and music were generated with [ElevenLabs](https://elevenlabs.io) and ship as static files; the game never contacts it.

## Play

You need [Node.js](https://nodejs.org) 22.18 or newer.

```
npm install
npm run build
npm run serve
```

Then open [localhost:4173](http://localhost:4173/) in Chrome or Edge.

The build in `dist/` is plain static files with relative paths, so it can be hosted anywhere, including in a subfolder. It has to be served over HTTP; opening `index.html` from disk will not work.

## Deployment

Pushes to `main` run [GitHub Actions](.github/workflows/deploy.yml) on Node 24. The workflow runs the simulation tests and checks the production build in Chrome through the first acceleration, then publishes only `dist/` to [Azure Static Web Apps](https://black-forest-010ffa81e.3.azurestaticapps.net/). It verifies the live entry page and revision. The title screen shows the short commit; `/build.txt` serves the full SHA.

The deployment uses the `ZEROGRAVITY_URL` repository variable and this app's `AZURE_STATIC_WEB_APPS_API_TOKEN` Actions secret. To retry, run the workflow on `main`; to roll back, revert the change on `main`.

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Accelerate | `W` or `Up` | RT or A |
| Steer | `A` `D` or `Left` `Right` | Left stick |
| Air brakes, for tight corners | `Q` `E` or `Z` `X` | LB, RB |
| Boost | `Space` or `Shift` | X or B |
| Brake | `S` or `Down` | LT |
| Change view | `C` | Y |
| Pause and settings | `Esc` or `P` | Start |
| Restart (paused, or on the results screen) | `R` | |
| Change race music | `N` | |
| Mute | `M` | |

Things worth knowing:

- Energy is your shield and your boost. Boosting and hitting walls both spend it. The green strips give it back.
- Boost comes online four seconds after the start.
- Press accelerate on the last beep before GO for a launch boost.
- Orange pads are free speed. Sitting close behind a rival gives you a slipstream.
- There are three pieces of race music: drum and bass, industrial rock and trance. Switch with `N` while driving, or under Race music in the settings.
- If the steering feels too helpful, lower Steering assist in the settings.

## If it runs slowly

The game asks for the fast GPU, but on Windows the browser has the last word. The settings screen shows which one is in use. If it is the integrated one, open Windows Settings, then System, Display, Graphics, add your browser and choose High performance.

Graphics has four presets, picked automatically from the GPU. Adaptive resolution lowers the internal resolution when frames run long.

## Development

```
npm run dev      # dev server on port 5173
npm test         # physics, race and handling tests
npm run art      # rebuild public/models with Blender (5.1 used)
python art/audio/master.py   # rebuild public/audio from raw takes, see below
```

| Path | What it is |
|---|---|
| `src/sim` | Track, ship physics, AI and race rules. No rendering, so it also runs in Node. |
| `src/render` | Three.js renderer: sky, road, scenery, ships, effects, post-processing, cameras |
| `src/audio` | Mixes the recorded engine layers, effects and music to follow the race |
| `src/ui` | Menus and HUD |
| `art/blender` | Scripts that build the models |
| `art/audio` | Prompts, generator and mastering script for the sounds and music |
| `tools` | Test drivers, listed below |

The simulation steps at a fixed 240 Hz and rendering interpolates between steps, so handling is the same on any display.

Tools for checking changes, all using installed Chrome (start `npm run dev` first):

```
node tools/capture.mjs out all            # screenshots around the lap
node tools/capture.mjs out seq:loop:0.1:12:12   # a frame sequence
node tools/perf.mjs --q=high              # GPU and CPU time at 1440p and 4K
node tools/keyrace.mjs                    # a full race through real key presses
node tools/humanrace.ts standard lance    # simulated human players, in Node
node tools/simrace.ts standard            # bot races, in Node
node tools/flowtest.mjs                   # menus, race flow and audio, against npm run serve
node tools/audiocheck.mjs out files,sweep,race:rock   # loop seams, and WAVs of what the game really plays
node tools/clip.mjs clip.mp4 --wav=out/race_rock_all.wav   # a gameplay video with that sound
```

### Audio

`art/audio/prompts.json` holds every prompt. `generate.mjs` sends them to ElevenLabs, saves raw takes in `art/audio/takes` (not in git) and refuses to go over the spending caps at the top of the file. `master.py` lists the chosen takes and turns them into `public/audio` and `src/audio/manifest.json`: it trims, builds loops, cuts music on bar lines and evens out loudness.

```
node art/audio/generate.mjs status
node art/audio/generate.mjs sfx boost --takes=2      # needs ELEVENLABS_API_KEY, costs credits
pip install numpy scipy soundfile pyloudnorm
python art/audio/master.py
```

Generated audio is never the same twice, so the shipped files cannot be recreated from the prompts alone. Levels of effects are set in `src/audio/sfx.ts`, engine layers in `src/audio/engine.ts`, and the overall balance in `src/audio/audio.ts`.

## Licences

Code and assets here are original. Sounds and music were generated on an ElevenLabs Starter plan, whose [music terms](https://elevenlabs.io/music-terms) allow use by an individual in an indie game, without attribution, but not release on music streaming services. The build includes [three.js](https://github.com/mrdoob/three.js) (MIT) and the [Barlow Condensed](https://github.com/jpt/barlow) typeface (SIL Open Font License 1.1).
