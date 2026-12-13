# Compass for iPhone and iPad

A native app for Compass that installs with Developer Mode, with no Mac needed.
It shows the same live Compass as the browser, so every update to the web app
arrives on its own, and sync, the assistant and Notion work as they do now.

On top of the web app it adds:

- notifications from Compass, such as the end of a focus block
- opening offline, from the last copy it loaded
- Backup and other downloads open the share sheet, so you can save them to Files
- links to other sites open in Safari
- pull down at the top to reload
- the status bar follows Compass's dark or light theme

## How it gets built

GitHub builds the app on one of its Macs (the `iOS app` workflow in the Actions
tab) every time something in `ios/` changes on `main`. The result is published as
the **ios-latest** release:
<https://github.com/navidnj2007-lgtm/compass/releases/tag/ios-latest>

The `Compass.ipa` there is unsigned. Sideloadly signs it with your own Apple ID
while it installs it.

## Install it from a Windows PC (free Apple ID)

1. On the PC, install **iTunes from apple.com** (not the Microsoft Store version)
   and **Sideloadly** from <https://sideloadly.io>.
2. Download `Compass.ipa` from the ios-latest release above.
3. Plug the iPhone (or iPad) into the PC with a cable, unlock it and tap
   **Trust**.
4. Open Sideloadly. Drag `Compass.ipa` onto it, choose your device, type your
   Apple ID email and press **Start**. Enter your Apple ID password and the
   two-factor code when it asks. It is sent only to Apple. A spare Apple ID
   works too.
5. On the iPhone, turn on Developer Mode: **Settings → Privacy & Security →
   Developer Mode → On**. The phone restarts; confirm with **Turn On** after it
   does. (The switch only appears once an app like this has been installed.)
6. Trust your Apple ID once: **Settings → General → VPN & Device Management →**
   your Apple ID **→ Trust**.
7. Open Compass. Go to **Tools → Data & sync** and connect sync with your usual
   passphrase. The app keeps its own storage, separate from Safari and from a
   home-screen Compass, so this is how your data gets in.

Do the same for the iPad.

### Every 7 days

Apps signed with a free Apple ID stop opening after 7 days. Plug in, open
Sideloadly and install `Compass.ipa` again. Your data stays, because it is the
same app. Sideloadly can also refresh it automatically over Wi-Fi while the PC
is on. A paid Apple Developer account (99 USD a year) makes an install last a
year and allows TestFlight instead.

## With a Mac, later

Open `ios/Compass.xcodeproj` in Xcode 16 or newer. Choose your team under
**Signing & Capabilities**, pick the iPhone and press Run. If Xcode says the
bundle identifier is taken, change `io.github.navidnj2007.compass` to anything
unique.

## Files

- `Compass/CompassApp.swift`: the app entry point; notifications show while it is open
- `Compass/WebViewController.swift`: the web view and everything it adds
- `Compass/Assets.xcassets`: the icon, accent colour and launch colour
- `Info.plist`: the dark launch screen; everything else is set in the project
- `../.github/workflows/ios.yml`: the cloud build
