# Traycer Lab

A separate staging-only Expo client for iPhone. The native application has its own bundle identifier and can stay installed beside Traycer. The existing Capacitor app and host are unchanged.

## Evaluate on an iPhone

- **Try a sample workspace** opens the new task composer directly. Tap **View history**, then **Test the checkout flow** to enter **Checkout review**. Send a message, interrupt the sample reply, then start a draft and reopen the chat. Exit sample clears the session.
- Tap the model in a new task, factory, or focused message field. The sheet opens on the current provider. The tabs use the provider marks from the desktop picker. Try searching across providers, then clear the search. Browsing tabs leaves your model unchanged. Pick a model and reopen the sheet to adjust reasoning or speed when available.
- In a portrait chat, drag up on the message field and release at the height you want. Drag the handle down to return to a single row. Scroll away from the end for the down arrow. Scroll back slowly and check that it disappears before the latest message, without shifting the bubbles.
- In **Checkout review**, focus the composer while reading the last reply. The newest line should remain visible above the keyboard. Scroll back and check that incoming text leaves your reading position alone.
- Open **Improve search on mobile** from the sample drawer. In **Search design**, check the numbered steps, inline code and TypeScript block. Use the copy button in the block to copy just the code. Hold the answer to preview it. Try Reply, Copy, Select text or Message details. On a supported bot reply, tap an emoji to react, then hold and tap the same one to remove it. A staging reaction goes to the bot.
- Swipe from the left edge or tap the left button to move the screen aside for open factories and tasks grouped by environment. Tap the exposed edge of the chat or drag it back to return. Tap the heading to filter environments. The active task stays visible. Pull down to refresh. Use **History** to search all recent tasks, **New factory** to start a factory, and the floating **New task** to start a draft. Hold a task to see bots and actions. Closing a task removes its tab.
- Tap the bot and task title in a chat for active bots and other open chats in that task. Tap the title again or outside the dropdown to dismiss it. Tap the gear or hold the title to edit the current bot. Tap **•••** at the top right to open the task sheet from the bottom. Swipe down or tap **×** to dismiss it. Swipe across the tabs to see all categories. A fade shows which side has more tabs. The sheet’s **•••** menu has Usage and Worktree cleanup. Use the Sharing tab for access. To close a task, hold it in the left drawer and tap **×**.
- Use **Settings → Appearance → Themes** to compare Neutral and AMOLED. System mode follows the phone. AMOLED uses true black in dark mode. Under **Start page**, turn off both the greeting and recent tasks to center the composer. Appearance preferences are device-local.
- For staging, scan the QR code or enter the link code shown by the staging desktop. Compare the codes before approving. Alternatively choose **Sign in**, approve in the browser and return to the app. The app automatically connects to an available personal computer. Change computers from the composer. Sending messages, creating tasks, answering requests and changing host settings here can start real work or change real data.

### Scope

The staging client currently connects to personal computers. History loads recent tasks in pages. The drawer uses desktop grouping for this phone’s open tabs. A team or shared section does not grant access to a team host. A bot on a different personal computer opens after that computer confirms the chat and owner. The app saves the sign-in token, up to 20 open task IDs and the focused chat or panel for the most recent account and host, and appearance preferences on device. After relaunch, the app rechecks access and restores a valid focused tab. Open tabs survive a failed bot lookup. The drawer retries unresolved tabs by ID when opened or refreshed. History stays separate from this phone’s tabs. With no saved focus or a missing chat it opens the composer. An expired access token requires a new sign-in. Host key pins and draft text live in memory. The Drafts sheet on the start page covers unsent task text in this session. It does not sync with other devices or store folder or model selections.

In a bot or thread, **Focused** shows the conversation with the person, including delivered replies, selected decisions, questions and artifact cards. Tap the message field, then the eye for **Detailed** to read work notes and worker reports. Both views show one centered timestamp at the start of a conversation, after five minutes of quiet or when the local day changes. Tap a bubble to toggle its time. Actions only appear on a long press. Tap an update to expand it. The iOS toolbar uses system symbols and glass where available. Tap the message field to see the computer and folder above the draft. The model, permission and view controls appear inside the field. Dismiss the keyboard to return to a single row. On iPhone, scroll behind the floating message field. The newest reply should clear both the controls and the keyboard at the bottom.

During a starting or running turn, follow-ups request Steer when the host supports it and the current settings match. A change that would restart the turn keeps the new settings for the next turn. The host can still queue a follow-up. The message label reflects its delivery state.

In a long staging chat, scroll toward the oldest visible reply for earlier pages. Pages that contain only activity may contribute no bubbles in Focused. Tap **Load earlier messages** to continue or retry a failed read. **Jump to latest** returns to the newest reply. The native client uses the same transcript window as the existing app to track revisions, match row identities and request missing recent messages. A split opening response can show a loading indicator until the rest of the exchange arrives. A foreground refresh keeps the previous conversation visible while the gap fills. Full desktop equivalence for older chat formats, tool events, edits and complex approvals is still incomplete.

Image and file posts retain their attachment labels. Tap an available image for a preview. File downloads, device uploads, voice and push require the existing client. Some tool panels show snapshots. Terminal input and browser or simulator management are sample-only. File, diff, pull request, comment and sharing views focus on reading. HTML and canvas artifacts show files and source. Some settings are view-only. See [Settings coverage](src/ui/settings/README.md).

For the simulator build on an Apple silicon Mac, unzip the archive and drag TraycerLab.app onto an open iPhone simulator. A physical iPhone needs a separate signed build for that device. No development server is required for the Release build.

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
bun run vitest run src/__tests__/demo.test.ts
bun run vitest run src/live/__tests__/computer.test.ts
bun run vitest run src/ui/__tests__/drafts.test.ts
bun run vitest run src/ui/__tests__/navigation.test.ts
bun run vitest run src/ui/__tests__/startup.test.ts
bun run vitest run src/ui/chat/__tests__/format.test.ts
bun run vitest run src/ui/create/__tests__/creation.test.ts
bun run vitest run src/ui/resources/__tests__/resources.test.ts
bun run vitest run src/ui/tools/__tests__/tools.test.ts
bun run vitest run src/ui/settings/__tests__/settings.test.ts
```
