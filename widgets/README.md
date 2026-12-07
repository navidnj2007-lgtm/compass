# Compass Widgets

Compass on the Windows desktop: five small widgets that sit on the wallpaper,
under your windows, and keep themselves up to date.

| Widget | Shows |
|---|---|
| **Now & next** | The lesson or block happening now, with a progress bar and time left, then what's next. At night it shows what the day starts with. Dots along the bottom are the whole day. |
| **Today's plan** | Today's Lectio lessons and planner blocks in order, with a red now-line, done ticks and cancelled lessons struck through. |
| **Hand-ins & countdowns** | Open Lectio hand-ins and to-dos with a due date, coloured red under 48 h and amber under a week, plus countdown tiles (Christmas break, Danish oral, IB exams …). |
| **Nutrition** | Today's calories as a ring and protein, carbs and fat against your goals. |
| **To-dos & habits** | Today's to-do list, focus minutes against your daily goal, and this week's habit grid. |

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

- **Move:** drag a widget. Widgets you haven't moved stack themselves down the
  right-hand edge of the main screen.
- **Open Compass:** double-click a widget, or its ↗ button (top right on hover).
- **Tray icon** (the compass by the clock): show or hide each widget, lock
  positions, tidy everything back into a column, refresh, open settings, start
  with Windows, quit.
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
trimming, URL checks).

## Where things are

```
widgets/
  ui/            the pages: widget.html (all five widgets), settings.html,
                 data.js (reads Compass's state), demo.js (sample data)
  src-tauri/     the Rust side
    src/lib.rs     windows, tray, polling, commands
    src/sync.rs    the worker call (sync.get only) and trimming
    src/secret.rs  DPAPI for the passphrase
    src/desk.rs    desktop pinning, work area, start with Windows
    src/config.rs  config.json and cache.json
```

`data.js` mirrors how `index.html` stores things (`S.plan.blocks`,
`S.lectio`, `S.days[...]`, `S.habits`, `S.nutri`). If Compass changes one of
those shapes, that's the file to update. The countdown dates are in
`MILESTONES` at the top of `data.js`.
