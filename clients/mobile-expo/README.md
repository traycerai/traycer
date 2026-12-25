# Traycer Lab

A native Expo and React Native version of the Traycer iPhone app. It has its own bundle identifier, `ai.traycer.lab`, so it installs beside Traycer. The shipped Capacitor app in `clients/mobile` is unchanged.

The app signs in to staging. Sending messages, creating tasks, answering requests and changing settings there start real work and change real data. **Try a sample workspace** on the welcome screen needs no account and no network.

## How it is put together

- `src/ui` has the screens. They are native; no app screen is a web page.
- `src/live` holds the connections to computers and the data they stream.
- `src/native` is what the phone itself provides: notifications, icon badge, files and sharing, clipboard, dictation, haptics, storage, hardware keys.
- Files the app keeps for itself go in `privateFolder(name)`, from `src/native/private-folder.ts`. The Files app shows `Paths.document` to the person, so only downloads belong there.
- `modules` has the app's own Swift modules. `expo prebuild` links them by itself.
- Logic is shared with today's app through `@/…` (`clients/gui-app/src`), `@traycer-clients/shared` and `@traycer/protocol`. `clients/mobile/src` supplies the phone shell, over the Expo plugins in `src/ui/auth/runner/plugins` and `src/native/plugins`.

Shared code sometimes imports a web library or a web screen. `src/native/module-map.cjs` lists what is swapped for a file of this app, and Metro and Vitest both read it. Libraries that draw web pages become a stub that throws when called. The list is `webOnly` in `metro.config.js`.

The Providers, Connectors and message review settings are the web app's own pages, drawn with native views by `src/ui/settings/agents/render`. `babel.config.js` prepares shared code for that, and expands Vite's `import.meta.glob`, which Metro does not have.

## Build for a simulator or an iPhone

You need Bun 1.4.4, Node 22.13 or newer, Xcode and CocoaPods. Every dependency of the app is in the root `package.json`. Run the install from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts \
  --filter traycer --filter @traycer-clients/shared --filter @traycer/protocol \
  --filter @traycer/html-source --filter @traycer-clients/gui-app \
  --filter @traycer-clients/mobile --filter @traycer-clients/mobile-expo
cd clients/mobile-expo
../../node_modules/.bin/expo prebuild --platform ios --no-install --skip-dependency-update react,react-native,expo
(cd ios && pod install)
open ios/TraycerLab.xcworkspace
```

Run prebuild in a disposable copy. It writes the native project and can edit the workspace manifest. Select the TraycerLab scheme and set its Run configuration to Release for a build that needs no development server. A physical iPhone needs a signing team and Developer Mode.

Change a file under `modules`, `plugins` or `app.json`, or add a native dependency, and the native project has to be built again.

### Build variables

All are optional and read at build time.

| Variable                                     | Effect                                                                                                                                                                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXPO_PUBLIC_TRAYCER_ENVIRONMENT=production` | Signs in to production instead of staging                                                                                                                                                                         |
| `EXPO_PUBLIC_TRAYCER_PUSH=1`                 | Registers this phone for push. Set it only once Traycer's server sends to this bundle identifier                                                                                                                  |
| `TRAYCER_IAP_AUDIENCE`, `TRAYCER_IAP_SA_KEY` | The proxy audience and key that staging's server asks for. `expo prebuild` writes them to a file in the native project, never into the JavaScript. Without them, credits and sandbox lists on staging are refused |

## What does not work under this bundle identifier

- **Push notifications.** They need an Apple App ID with Push Notifications, and a server that sends to it. A build signed by a personal Apple team has no push at all.
- **Links from Camera, Mail or Safari.** They need Associated Domains, and the site has to list this bundle identifier.
- **`traycer://` links.** They belong to the installed Traycer app. This app has only `traycer-lab://`.
- **Crash reports.** None are sent.

## Checks

Run these from this directory, on the files you changed.

```sh
bun run vitest run <test file>
../../node_modules/.bin/oxfmt <files>
../../node_modules/.bin/oxlint <files>
```
