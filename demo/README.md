# Screenshot harness

The screenshots in `docs/screenshots/` are produced by running the **real**
frontend in headless Chrome against a recorded Git repository, so they show
authentic component output rather than a hand-built mock layout.

```
demo/
├── build-fixture.mjs   # records a scenario from a real repo → fixtures/scenario.json
├── fixtures/           # the recording (committed, so captures are reproducible)
├── mock/               # stands in for window.__TAURI_INTERNALS__
├── boot.tsx            # renders the app and drives it into the captured state
├── main.tsx            # seeds local storage and starts the scene
├── index.html          # entry served by Vite at /demo/index.html
└── capture.mjs         # headless Chrome → docs/screenshots/*.png
```

## How the data is produced

`build-fixture.mjs` clones the project into a temporary directory, creates a
short in-progress change on a feature branch, and reads the result back with
the same `git` commands the Rust backend uses (`status --porcelain=v2`,
`log`, `show`, `blame`). Paths are rewritten to a neutral location so the
capture does not leak a developer's home directory, and the temporary clone is
deleted afterwards. The developer's own working tree is never touched.

To refresh the recording after changing the app:

```bash
node demo/build-fixture.mjs
```

## Regenerating the images

```bash
# 1. Start Vite (the app itself does not need a Tauri build for this).
pnpm dev

# 2. In another terminal, render the scenes.
pnpm screenshots
```

`screenshots` needs `puppeteer-core` and a local Chrome. It is deliberately not
a project dependency, because it is only needed to regenerate these images:

```bash
pnpm add -D puppeteer-core            # or: npm i -D puppeteer-core
# If Chrome lives elsewhere, point at it explicitly:
CHROME_PATH=/path/to/Chrome pnpm screenshots
```

## Scenes

| Scene | What it captures |
| --- | --- |
| `hero` (default) | Commit panel, editable side-by-side diff, Git Log drawer with graph and commit detail |
| `blame` | The same workbench with the Annotate (blame) gutter enabled |

Any scene can be opened directly for debugging at
`http://localhost:1420/demo/index.html?scene=blame`.

## Limitations

- Mutating actions (commit, push, checkout, resolve) are intentionally disabled
  in the mock layer; the screenshots only depend on read paths.
- The capture pins the window to a fixed size and draws macOS-style window
  chrome, so the images are not affected by the host display.
