# Traycer Lab

A separate staging-only Expo client for iPhone. The native application has its own bundle identifier and can stay installed beside Traycer. The existing Capacitor app and host are unchanged.

## What to try

- **Try sample chat** opens local examples. Choose Sample Mac, Test the checkout flow and Checkout review. Send a message, scroll during the simulated reply and check that an unsent draft survives going back and reopening the conversation. Exit sample clears the session.
- **Sign in to staging** starts the mobile device approval flow. Open the approval page, check the code, approve and return to the app. Pick an online personal computer on staging, then an existing task and chat. Messages here are real. Sending can start work on that computer using the chat’s current settings.
- Compare typing, swipe back, keyboard dismissal, scrolling and background resume in the same conversation on both clients.

Only the access token is kept in device storage. When it expires, sign out and sign in again. The shared host transport runs on the phone. Host key pins and drafts live in memory for this prototype. The task list shows up to 50 recent tasks on the selected computer. Chats show recent text from the host and queued prompts. Tasks without an eligible chat can appear. Use a current staging host. Use the existing client for older history, approvals, files, tools, terminals, new chats, team computers, push and voice.

## Run locally

Use Bun 1.4.4 and Node 22.13+ from the repository root. An iPhone build needs Xcode and CocoaPods on macOS. All app dependencies live in the root manifest. The native crypto module requires a native build.

```sh
bun install --frozen-lockfile --ignore-scripts --filter traycer --filter @traycer-clients/shared --filter @traycer/protocol --filter @traycer-clients/mobile-expo
cd clients/mobile-expo
../../node_modules/.bin/expo prebuild --platform ios --no-install --skip-dependency-update react,react-native,expo
(cd ios && pod install)
open ios/TraycerLab.xcworkspace
```

Run prebuild in a disposable copy. It generates the native folders and may also add dependencies to the workspace manifest. Keep those generated edits out of the source checkout. Select the TraycerLab scheme. Set the Run configuration to Release for a self-contained JavaScript bundle. Select a simulator, or choose a development signing team and a connected, trusted iPhone with Developer Mode enabled.

Run the focused checks individually from this directory.

```sh
bun run vitest run src/__tests__/staging.test.ts
bun run vitest run src/live/__tests__/computer.test.ts
bun run vitest run src/ui/__tests__/drafts.test.ts
```
