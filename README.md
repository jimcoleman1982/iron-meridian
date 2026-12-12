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
```

## License

MIT, see `LICENSE`. Credits and the clean-room statement are in `NOTICE`.
