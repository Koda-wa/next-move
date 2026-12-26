<p align="center">
  <img src="build/icon.png" width="88" alt="">
</p>

<h1 align="center">Next Move</h1>

<p align="center">
  A chess analysis app for Windows. Set up a position, get the best move.<br>
  Stockfish 19 running natively on every core, Syzygy endgame tablebases and full game review.<br>
  <a href="https://next-move-gray.vercel.app/"><b>Website</b></a> · <a href="https://github.com/Koda-wa/next-move/releases/latest"><b>Download</b></a> · <a href="https://kodawa.dev/projects/nextmove"><b>Case study on kodawa.dev</b></a>
</p>

<p align="center">
  <a href="https://github.com/Koda-wa/next-move/releases/latest"><img src="https://img.shields.io/github/v/release/Koda-wa/next-move?style=flat-square&label=download&color=d8a24a&labelColor=1b1d20" alt="Latest release"></a>
  <a href="https://github.com/Koda-wa/next-move/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Koda-wa/next-move/ci.yml?branch=main&style=flat-square&label=tests&labelColor=1b1d20" alt="Tests"></a>
  <img src="https://img.shields.io/badge/windows-10%20%7C%2011-7f9471?style=flat-square&labelColor=1b1d20" alt="Windows 10 and 11">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-7f9471?style=flat-square&labelColor=1b1d20" alt="License: GPL-3.0"></a>
</p>

![Next Move analysing move 24 of Kasparov vs Topalov, Wijk aan Zee 1999, with three engine lines and the review graph](docs/screenshot.png)

Next Move started as a faster, offline take on the "paste a position, get the best move" kind of website. Everything runs on your own machine: no account, no ads, no network requests at all, and the engine gets your whole CPU instead of one browser thread.

## Features

**Analysis**

- Analysis starts the moment the position changes. The best move is drawn as an arrow and written out with the evaluation, the reply it expects and the win/draw/loss odds.
- Up to five candidate lines at once. Hover a line to highlight its first move on the board; click any move inside a line to play it out up to that point.
- You choose how long it thinks (1, 3, 5 or 10 seconds, or until you stop it), how many threads it uses and how much hash memory it gets, up to 4 GB.
- With tablebases installed, every position with five pieces or fewer is solved exactly and shows `+TB` instead of an estimate.

**Board and games**

- Drag pieces from the trays to set up any position. Click a tray piece to stamp it on several squares; drag a piece off the board or right-click it to remove it.
- Side to move, castling rights, start position, empty board and flip.
- Paste a FEN or a PGN anywhere with Ctrl+V, or copy either one back out.
- Undo and redo for every change.

**Game review**

- Reviews a whole game: an evaluation graph, an accuracy score for each player and every inaccuracy, mistake and blunder marked in the move list.
- Uses the lichess win-percentage and accuracy formulas, so the numbers are comparable with what you already know.

**On the desktop**

- One portable executable with the engine built in. Nothing to install.
- Stockfish runs at below-normal priority, so the rest of the PC stays responsive while every core is busy.
- If the engine ever crashes, it is restarted and the analysis carries on.
- The game, review marks, settings and window position are kept between sessions. Opening the app a second time brings the existing window forward.

On a Core Ultra 9 275HX (24 threads) it searches around 20 million positions per second and usually reaches depth 25 within three seconds.

## Download

Get `Next-Move-1.0.0-windows-x64.exe` from the [latest release](https://github.com/Koda-wa/next-move/releases/latest) and run it. You need 64-bit Windows 10 or 11 with the Microsoft Edge WebView2 Runtime, which Windows 11 and an up-to-date Windows 10 already have.

The executable is not code-signed, so SmartScreen may show "Windows protected your PC" the first time. Click **More info**, then **Run anyway**. If you would rather not, build it yourself from source.

## Endgame tablebases (optional)

The Syzygy tables for every position with up to five pieces are 290 files, about 940 MB. From a copy of this repository, run:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\fetch-tablebases.ps1
```

The script downloads the tables from the lichess.org mirror, checks each file against its SHA-256 checksum and saves them to `%LOCALAPPDATA%\in.kukzze.nextmove\syzygy`, which is where the app looks for them. Running it again resumes an interrupted download. Restart Next Move afterwards and the Engine panel will read `Endgame tablebases: 145 Syzygy files in use.`

Already have Syzygy files? Copy them into that folder instead.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| Enter | Analyse the current position |
| Space | Play the best move |
| ← / → | Step back and forward through the game |
| Home / End | Jump to the start or the end |
| F | Flip the board |
| R | Start position |
| C | Empty board |
| T | Switch the side to move |
| Ctrl+Z / Ctrl+Y | Undo / redo |
| Ctrl+V | Paste a FEN or PGN |
| Esc | Cancel |
| F11 | Full screen |

Pieces move by dragging or clicking. Before any move has been played, dragging places a piece anywhere; after that, hold Alt while dragging to edit the position.

## Build from source

You need 64-bit Windows 10 or 11 with:

- [Rust](https://rustup.rs) (stable, MSVC toolchain)
- [Node.js](https://nodejs.org) 20 or newer
- The Microsoft C++ Build Tools and WebView2, as listed in the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)

```powershell
git clone https://github.com/Koda-wa/next-move.git
cd next-move
npm install
powershell -ExecutionPolicy Bypass -File scripts\fetch-engine.ps1
npm run build
```

`fetch-engine.ps1` downloads the official Stockfish 19 release and verifies its checksum. The engine is embedded into the app at compile time, and the finished build is `src-tauri\target\release\next-move.exe`.

To run the checks:

```powershell
npm test
npm run lint
```

## How it works

`src-tauri/src/main.rs` is the native shell, written in Rust with Tauri 2. On first launch it unpacks the embedded Stockfish into the app data folder, then runs it as a child process at below-normal priority, passes UCI commands and output between the engine and the interface, and restarts the engine if it exits unexpectedly.

`renderer/` is the interface: plain HTML, CSS and ES modules, with no framework and no bundler. `app.js` drives the board and the panels. Everything that does not touch the page lives in `renderer/lib` (position parsing and editing, the game model with undo, the review maths and a UCI client that never mixes output from two searches), and that code is covered by the tests in `tests/`.

```
renderer/       interface: index.html, app.js, piece set
  lib/          position, game, review, format and UCI logic
  vendor/       chess.js
src-tauri/      Rust shell: window, engine process, IPC
scripts/        engine and tablebase download scripts
tests/          unit tests (node:test)
```

## Contributing

Pull requests are welcome. The interface runs in any browser with nothing but Node.js installed, and [CONTRIBUTING.md](CONTRIBUTING.md) shows how. [Good first issues](../../issues?q=is%3Aopen+label%3A%22good+first+issue%22) are a good place to start.

## Fair play

Next Move is for studying positions and reviewing finished games. Using an engine during a game you are playing online breaks the rules of every chess site, and this app is not made for that.

## Credits

- [Stockfish](https://stockfishchess.org), the engine, GPL-3.0. Source of the bundled build: [official-stockfish/Stockfish at sf_19](https://github.com/official-stockfish/Stockfish/tree/sf_19)
- [chess.js](https://github.com/jhlywa/chess.js) by Jeff Hlywa, BSD-2-Clause, with its license kept in `renderer/vendor/chess.js`
- The cburnett piece set by Colin M.L. Burnett, GPLv2 or later, as used on [lichess.org](https://github.com/lichess-org/lila)
- Syzygy tablebases by Ronald de Man, downloaded from the [lichess.org mirror](https://tablebase.lichess.ovh)
- [Tauri](https://tauri.app)

## License

Copyright © 2026 kukzze. Next Move is free software under the [GNU General Public License v3.0](LICENSE) or any later version.

<br>

<p align="center">Made by <a href="https://github.com/Kukzze">@kukzze</a> · <a href="https://www.instagram.com/kukzze/">Instagram</a></p>
