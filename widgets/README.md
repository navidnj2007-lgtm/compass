# Compass Widgets

Compass on the Windows desktop: ten widgets that sit on the wallpaper, under
your windows, line up on one grid like a dashboard, and keep themselves up to
date.

| Widget | Size | Shows |
|---|---|---|
| **Now & next** | 2×1 | What's on now with the time left, or what's next and how long until it, on a ruler of the next few hours with every lesson and block as a coloured bar. Overnight it shows how tomorrow starts. |
| **Today** | 2×3 | The date, a ring of how much of the day is done, classes left, minutes studied against your daily focus goal, blocks done, and the day as a timeline with a now-line. |
| **This week** | 4×2 | A calendar of the whole week: every lesson and planner block in its time slot, hand-ins as orange diamonds, today highlighted, minutes studied per day, and this week against last. |
| **Road to the exams** | 4×1 | Days to the IB exams and how far through the diploma you are, then a timeline to May with the Danish oral, TOK essay, Chemistry IA, the breaks and every hand-in. |
| **Study time** | 4×1 | Minutes studied this week against last, your streak, and six months of focus sessions as a heatmap. |
| **Past papers** | 2×2 | Your average and ≈ grade per subject from the last five papers, and the predicted total when every subject has a grade. |
| **Revision** | 2×2 | Topics due today in Compass's Leitner boxes, the boxes as one bar, how much is solid (box 4+), the due list (or new topics to start), and the week ahead. |
| **To-dos & habits** | 2×3 | Today's to-dos, focus against your goal, and each habit's week as ticks and crosses. |
| **Hand-ins & countdowns** | 2×2 | Open hand-ins with countdowns (orange under 48 h, yellow under a week) and the next milestones. |
| **Nutrition** | 2×1 | Today's calories as a gauge split into carbs, protein and fat. |
| **Syllabus** | 4×2 | Your four Notion subject databases as rings: share of sections ticked, the chapter in progress, what waits for revision. |

## How it gets your data

From the same Cloudflare worker Compass syncs through, using only the
`sync.get` action, every 2 minutes. **The widgets never write**, so they can't
clash with or overwrite anything; Compass stays the only thing that changes your
data. Changes you make in Compass appear once Compass has synced them.

The worker URL and sync passphrase are typed once into the widgets' own
settings window. The passphrase is checked against the worker first, then
stored encrypted with Windows DPAPI for your Windows account
(`%APPDATA%\app.compass.widgets\config.json`). It is never shown again, and is
only ever sent to the worker URL it was entered with. The last fetched data is
cached next to it (`cache.json`), trimmed to what the widgets draw, so they
have something to show at start-up or offline.

Until it's connected, the widgets show sample data and a **Demo** tag.

## Using it

- **Layout:** every widget is a whole number of cells on one grid (a cell is
  150 px plus a 12 px gap) against the right-hand edge of the main screen.
  Widgets you haven't moved take their place in the default layout (see
  `WIDGETS` in `lib.rs`); on a smaller screen, the right-most free spot.
- **Move:** drag a widget. When you let go it snaps to the nearest cell.
- **Open Compass:** double-click a widget, or its ↗ button.
- **Tray icon** (the compass by the clock): show or hide each widget, lock
  positions, tidy everything back into the default layout, refresh, open
  settings, start with Windows, quit.
- Opening **Compass Widgets** from the Start menu while it's running opens its
  settings.

The widget windows are owned by the desktop (Progman) and kept at the bottom of
the window stack, the usual way desktop widgets stay put when you press
**Win+D**. They never take focus from what you're typing in, and they stay out
of Alt+Tab and the taskbar.

## Build and install

Needs Rust (MSVC) and the Visual Studio C++ build tools, the same as the
desktop app. From the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File widgets\install.ps1
```

That builds a release exe, installs it to
`%LOCALAPPDATA%\Programs\Compass Widgets`, adds a Start menu entry, turns on
start with Windows (`-NoAutostart` to skip) and starts it. `-Uninstall` removes
it again.

Tests: `cargo test --release --lib` in `widgets/src-tauri` (DPAPI round trip,
trimming, URL checks, the grid and the default layout).

To work on the design, open `ui/widget.html?w=week` in a browser: without
Tauri it draws demo data. `&at=2026-12-07T10:42` pins the clock and
`&src=file.js` loads a script that sets `window.PREVIEW_STATE`.

## Where things are

```
widgets/
  ui/            the pages: widget.html (all ten widgets), settings.html,
                 data.js (reads Compass's state), demo.js (sample data)
  src-tauri/     the Rust side
    src/lib.rs     windows, the grid and layout, snapping, tray, polling, commands
    src/sync.rs    the worker call (sync.get only) and trimming
    src/secret.rs  DPAPI for the passphrase
    src/desk.rs    desktop pinning, work area, mouse state, start with Windows
    src/config.rs  config.json and cache.json
```

`data.js` mirrors how `index.html` stores things (`S.plan.blocks`,
`S.lectio`, `S.days[...]`, `S.habits`, `S.focus.log`, `S.subjects`, `S.papers`,
`S.rev`, `S.nutri`). If Compass changes one of
those shapes, that's the file to update. The countdown dates, breaks
and exam dates are in `MILESTONES`, `BREAKS` and `EXAMS` at the top of `data.js`.
