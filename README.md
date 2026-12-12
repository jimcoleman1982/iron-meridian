# Iron Meridian

A browser real-time strategy game in the style of the classic 1996 top-down RTS, rebuilt from scratch with original art, names, sounds and music. Two factions, The Atlantic Concord and The Iron Directorate, fight skirmish battles on land, in the air and at sea against a computer opponent. The simulation is headless, deterministic and integer only; rendering uses PixiJS on WebGL. See `NOTICE` for credits.

Play it: https://iron-meridian-play.netlify.app (unlisted). Every push to `main` deploys there through Netlify.

## Run it

Requires Node 24 and npm 11.

```sh
npm install
npm run dev        # local dev server
npm test           # unit tests (Vitest, Node environment)
npm run typecheck  # strict TypeScript, plus a no-DOM check of src/sim and src/core
npm run lint       # ESLint, including the simulation fences
npm run build      # production build into dist/, ends with the banned-name check
npm run golden:update  # regenerate the golden replays in tests/golden/ (see below)
```

## Golden replays

`tests/golden/*.replay.json` are recorded games in the replay format of `src/game/replay.ts`: a map, a seed, a rules hash, a command log and the world hash every 30 ticks. The F6 export uses the same format. `npm test` plays each one back twice and fails if any hash differs, which catches any change to how the simulation turns out. When a change is meant to alter the outcome (new movement rules, new content numbers), run `npm run golden:update` and commit the new files together with the change that caused them. Never update a golden to make an unexplained failure go away.

## Saves and new state

`src/sim/serialize.ts` saves the whole sim state as plain JSON (typed arrays run-length encoded) and refuses a save made with other content. `npm test` checks that a world saved at tick 500 and restored fresh ends on the same hash as one that never stopped. A card that adds state lists each new field in the coverage tables in `src/sim/hash.ts` and `src/sim/serialize.ts` (the typecheck fails until it does), hashes it, and regenerates the goldens on purpose.

## Controls (so far)

Left click selects an own unit, Shift + left click toggles one, a left drag boxes a group, left click on the ground moves the selection, right click clears it. Ctrl + 0..9 assigns a control group, 0..9 selects it, Alt + 0..9 (or pressing the digit twice quickly) centers the view on it. Edge or arrow keys scroll, F3 shows the debug readout, F4 the path and zone overlay. F5 quick saves (in the browser's IndexedDB), F9 quick loads, F6 downloads a replay of the game so far, which plays back headless with `playReplay` in `src/game/replay.ts` (send it with a bug report).

## License

MIT, see `LICENSE`. Credits and the clean-room statement are in `NOTICE`.
