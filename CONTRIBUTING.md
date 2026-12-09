# Contributing

Use Node.js 22 or newer and install dependencies with `npm ci`. Run `npm test`,
`npm run lint`, and `npm run test:pack` before opening a change.

Include a minimal fixture and expected reference evidence with parser or resolver
changes. Keep fixture assets original or explicitly licensed. Run
`node schema/generate.mjs` after building when a configuration or report shape
changes.
