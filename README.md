# MathPath Terminal — Major Project (Problem Statement #354)

A **raw-mode ANSI Terminal Application & Pipe-Friendly CLI** for the **Community-Driven Personalized Mathematics Learning Roadmap Platform**, built with zero external runtime dependencies on **Node.js 24** (`node:sqlite`, `node:child_process`, `node:fs`, raw TTY `setRawMode`, ANSI escape sequences, and optional Firebase Firestore REST sync).

## Syllabus Coverage (Module 1: CLI-1 through CLI-4)
- **CLI-1 (Files, Bytes & Processes)**:
  - `mathpath inspect` reads `fs.statSync` metadata (`inode`, `hardLinks`, `atime`, `mtime`, `ctime`, `birthtime`) and dumps `xxd`-style hex & binary byte views of the SQLite database or any target file.
  - Supports Unix pipes (`echo "linear-algebra" | node bin/mathpath.js roadmap --pipe`, `node bin/mathpath.js export --format md | grep Eigenvalues`).
  - Displays live `process.pid` in the status footer.
- **CLI-2 (CLI Communication)**:
  - Interactive `find -> show -> pick -> act` TUI loop reading raw `stdin` and writing to `stdout`.
  - Spawns child processes via `spawn()` (`open`/`xdg-open` for external links, plus a piped worker child process with `stdio: 'pipe'` and `Buffer` handling).
- **CLI-3 (Raw Mode, Key Input & Signals)**:
  - Uses `process.stdin.setRawMode(true)` with a byte-level parser (`src/terminal/input.js`) decoding `Ctrl+C` (byte `3`) and 3-byte arrow sequences (`27 91 65..68`).
  - Uses modulo wrap-around `(i + 1) % n` and `(i - 1 + n) % n` across all menus.
  - Handles `SIGINT` / `SIGTERM` cleanly, kills spawned child processes (`SIGSTOP` / `SIGCONT` / `SIGTERM` live demo in `[5] Focus & Sys`), restores cooked mode, and exits with zero orphan processes.
- **CLI-4 (Terminal Output, Escape Sequences & Progress Bar)**:
  - Byte-level `process.stdout.write` rendering with `\x1B[2J`, `\x1B[row;colH`, `\x1B[K`, `\x1B[?25l` / `\x1B[?25h`.
  - Live `\r` single-line progress bar (`filled = Math.floor((elapsed / duration) * width)`) in `[5] Focus & Sys`.

## Major Features
1. **Personalized Roadmap & ASCII Dependency Graph (`[1]`)**: Tailor domains, level, and goal; track prerequisites, personal notes, and export Markdown.
2. **5 Built-in Terminal Math Simulations (`[2]`)**: 2D Matrix Linear Transformation Grid, Bayes 2,000-Trial Monte Carlo Simulator, Gradient Descent ASCII Plotter, Toy RSA Encryption Stepper, and Graph BFS Shortest Path Explorer.
3. **Thought-Problem Quiz Engine (`[3]`)**: Interactive puzzles with hints, explanations, XP, and streaks.
4. **Community Study Chat & Resource Contributions (`[4]`)**: Optimistic UI (`sending -> delivered / failed`), failure simulation & retry, upvoting, and optional Firebase Firestore REST sync.
5. **Focus Timer & File/Process Inspector (`[5]`)**: Live `\r` focus sprint, child worker `SIGSTOP`/`SIGCONT`/`SIGTERM` controls, and SQLite inode/byte inspector.

## Run & Test
```bash
npm start          # Launch interactive raw-mode TUI
npm test           # Run automated unit + piped CLI integration tests
node bin/mathpath.js --help
```
