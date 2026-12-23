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

Then open [localhost:4173](http://localhost:4173/) in Chrome, Edge or Firefox.

The build in `dist/` is plain static files with relative paths, so it can be hosted anywhere, including in a subfolder. It has to be served over HTTP; opening `index.html` from disk will not work.

## On a phone

Works in Safari on iPhone and iPad and in Chrome on Android, held sideways. For full screen on an iPhone, use Share, then Add to Home Screen.

| Thumb | What it does |
|---|---|
| Left, anywhere on the left half | Slide to steer. About a centimetre is full lock. |
| Right, big button | Boost, one per tap |
| Right, two curved arrows | Air brakes, for tight corners |
| Right, down arrows | Brake |
| Top right | Pause, with settings, race music and camera |

The ship accelerates by itself. Tap Boost when the countdown shows 1 for a flying start. A keyboard or gamepad connected to an iPad works as on a desktop, and the buttons on screen step aside.

To see the frame rate, resolution and GPU, add `?stats` to the address or switch on Show frame rate in the settings.

## Deployment

Pushes to `main` run [GitHub Actions](.github/workflows/deploy.yml) on Node 24. The workflow runs the simulation tests and checks the production build in Chrome through the first acceleration, then publishes only `dist/` to [Azure Static Web Apps](https://black-forest-010ffa81e.3.azurestaticapps.net/). It verifies the live entry page and revision. The title screen shows the short commit; `/build.txt` serves the full SHA.

A copy that is still open, or that a phone brings back from memory, compares itself with `/build.txt` when it starts, when it becomes visible again and on every return to the title screen. If a newer build is live it reloads itself, only from the title screen and once per build. Builds made without `VITE_BUILD_SHA` never do this.

The deployment uses the `ZEROGRAVITY_URL` repository variable and this app's `AZURE_STATIC_WEB_APPS_API_TOKEN` Actions secret. To retry, run the workflow on `main`; to roll back, revert the change on `main`.

After the live revision check, a separate job requests a [fresh arcade build](https://github.com/nkhoit/games.khoit.dev/actions/workflows/deploy.yml). It needs the `ARCADE_DISPATCH_TOKEN` Actions secret (fine-grained GitHub token, only `nkhoit/games.khoit.dev`, Actions: read and write). If unset, the job warns and the standalone game stays live. The arcade still checks periodically; you can also run **Publish arcade** on `main` manually. The arcade selects the deployed revision itself and reruns its own checks before publishing.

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

The game asks for the fast GPU, but on Windows the browser has the last word. The title screen says so if the browser picked the integrated one. In that case open Windows Settings, then System, Display, Graphics, add your browser and choose High performance.

Graphics has four presets, picked automatically from the GPU. Phones and tablets have a fifth of their own, used by Auto. Firefox hides which GPU it runs on and names an old relative instead, so there Auto times a short calculation while loading. A preset you choose yourself always wins. Adaptive resolution lowers the internal resolution when frames run long.

## Development

```
npm run dev      # dev server on port 5173
npm test         # physics, race and handling tests
npm run art      # rebuild public/models with Blender (5.1 used)
npm run art -- phone         # only repack the smaller phone models, no Blender needed
python art/audio/master.py   # rebuild public/audio from raw takes, see below
```

| Path | What it is |
|---|---|
| `src/sim` | Track, ship physics, AI and race rules. No rendering, so it also runs in Node. |
| `src/render` | Three.js renderer: sky, road, scenery, ships, effects, post-processing, cameras |
| `src/audio` | Mixes the recorded engine layers, effects and music to follow the race |
| `src/ui` | Menus and HUD |
| `src/touch.ts`, `src/device.ts` | On-screen controls, and what counts as a phone |
| `art/blender` | Scripts that build the models |
| `art/audio` | Prompts, generator and mastering script for the sounds and music |
| `tools` | Test drivers, listed below |

The simulation steps at a fixed 240 Hz and rendering interpolates between steps, so handling is the same on any display.

Tools for checking changes, all using installed Chrome (start `npm run dev` first). `keyrace`, `flowtest`, `pacing` and `audiocheck` also take `--firefox` to run in installed Firefox, in a throwaway profile:

```
node tools/capture.mjs out all            # screenshots around the lap
node tools/capture.mjs out seq:loop:0.1:12:12   # a frame sequence
node tools/perf.mjs --q=high              # GPU and CPU time at 1440p and 4K
node tools/keyrace.mjs                    # a full race through real key presses
node tools/pacing.mjs --q=high            # how evenly frames arrive during a race
node tools/humanrace.ts standard lance    # simulated human players, in Node; add `touch` for two thumbs
node tools/touch.mjs shots out            # every screen at phone and tablet sizes
node tools/touch.mjs race                 # a full race through real multi-touch events
node tools/simrace.ts standard            # bot races, in Node
node tools/flowtest.mjs                   # menus, race flow and audio, against npm run serve
node tools/updatetest.mjs                 # an old copy meeting a newer deployment, in Chrome and WebKit
node tools/audiocheck.mjs out files,sweep,race:rock   # loop seams, and WAVs of what the game really plays
node tools/clip.mjs clip.mp4 --wav=out/race_rock_all.wav   # a gameplay video with that sound
```

`.github/workflows/ios-safari.yml` plays the game in real Mobile Safari in the iOS Simulator, using the UI test in `tools/ios`. It only runs when started by hand, because macOS minutes are expensive. The screenshots and log are attached to the run. Simulator speed says nothing about a real phone.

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
