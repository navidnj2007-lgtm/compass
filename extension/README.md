# Compass for Lectio

A small Chrome extension that keeps Compass up to date with Lectio by itself.

Lectio sits behind MitID, so no server can log in for you. This extension runs in
your own logged-in Chrome: whenever you open Lectio (at most every 30 minutes, or
when you press **Update now** in its toolbar popup) it reads your timetable for this
week and the next three and your hand-ins, exactly like the "Send to Compass"
bookmark, and sends them to your Compass worker (`/lectio`). Every Compass — phone,
the Windows app, the desktop widgets — picks them up from there.

It only reads Lectio. It never sees your Lectio login or your Compass passphrase.

## Install (once)

1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Press **Load unpacked** and choose this folder (installed on Navid's PC at
   `%LOCALAPPDATA%\Programs\Compass for Lectio`).
3. Open Compass (https://navidnj2007-lgtm.github.io/compass/) in the same Chrome.
   It connects the extension by itself: Compass hands it your worker address and a
   key that can only send Lectio data (derived from your passphrase in the worker).

That's it. Open Lectio and a small note in the corner says what was sent.

## Files

- `lectio.js` — runs on lectio.dk; reads Skema (4 weeks) and Opgaver.
- `pair.js` — runs on Compass; asks Compass for the worker address and key.
- `background.js` — keeps the pairing and sends to the worker.
- `popup.html` / `popup.js` — status and **Update now**.
