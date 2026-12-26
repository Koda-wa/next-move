# Contributing to Next Move

Bug fixes, features, tests and documentation are all welcome.

## Pick something

- [Good first issues](../../issues?q=is%3Aopen+label%3A%22good+first+issue%22) are small and say where in the code to look.
- Comment on an issue before you start, so two people do not build the same thing.
- For anything bigger than a bug fix, open an issue first and describe what you want to change.
- Questions belong in [Discussions](../../discussions).

## Run it

Most changes only touch the interface, which is plain HTML, CSS and ES modules. For those you need Node.js 20 or newer, on any operating system:

```
git clone https://github.com/YOUR-NAME/next-move.git
cd next-move
npm ci --ignore-scripts
npx serve renderer
```

Open the address it prints. In a browser the page loads a single-threaded Stockfish 19 from unpkg instead of the native engine. Everything works there except tablebases, extra threads and the app window.

To build the desktop app, follow [Build from source](README.md#build-from-source).

## Before you open a pull request

```
npm run lint
npm test
```

If you changed anything in `src-tauri`, also run:

```
cd src-tauri
cargo fmt
cargo clippy --locked --all-targets
```

- One change per pull request, with a link to its issue.
- Logic that does not touch the page goes in `renderer/lib`, with a test in `tests`. A bug fix comes with a test that failed before it.
- Add a screenshot if the look changes.
- Agree on new dependencies in the issue before adding them.
- Only send code you can explain. Questions about it are part of every review.

A review can take up to a week.

## Licence

Next Move is released under GPL-3.0-or-later. By opening a pull request you agree that your contribution is released under the same licence.
