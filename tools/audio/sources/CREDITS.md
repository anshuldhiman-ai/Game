# Recorded audio sources

These are real recordings, not synthesised. `tools/audio/render.mjs` reads them,
trims/resamples/levels them, and writes the runtime assets into `public/audio/`.
They live in the repository rather than being fetched at build time so that
`npm run audio` is reproducible offline.

Everything else in `public/audio/` is generated from scratch by the renderer and
carries no third-party rights.

| File | Used for | Licence | Author | Source |
| --- | --- | --- | --- | --- |
| `horn-car-cc0.wav` | `horn.car`, `horn.bus`, `horn.rick` | **CC0 1.0** (public domain dedication — no obligations) | 15HPanska_Ruttner_Jan | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Car_Horn.wav), originally [Freesound #461679](https://freesound.org/people/15HPanska_Ruttner_Jan/sounds/461679/) |
| `glass-break-ccby.wav` | `glass.0` | **CC BY 4.0** (attribution required) | Gravity Sound | [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Glass_breaking_3_(Gravity_Sound).wav) |

## Attribution obligation

`glass-break-ccby.wav` is CC BY 4.0, which **requires credit to be shown to
users of the deployed game** — not only in this file. The credit line lives in
`public/audio/CREDITS.txt` and is surfaced in-game (see `GameApp` help panel).

`horn-car-cc0.wav` is CC0 and needs no attribution; the credit above is
courtesy only.

## Replacing a source

Keep the filename and the licence column honest. If you swap in a different
recording, check its licence first — CC BY-SA and "free for personal use" are
both unsuitable here: the first would impose share-alike terms on the whole
game, the second does not permit the public deployment.
