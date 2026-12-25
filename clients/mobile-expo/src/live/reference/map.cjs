/**
 * The web app's modules the phone replaces, so its stores load without its
 * screens. Metro and Vitest read this map. A module here is one that opens
 * tabs, canvases or browser documents, which this app has none of.
 */
const path = require("node:path");

const gui = path.join(__dirname, "../../../../gui-app/src");
const own = (name) => path.join(__dirname, name);

module.exports = {
  packages: { "posthog-js": own("posthog.ts") },
  modules: Object.fromEntries(
    Object.entries({
      "lib/bots-in-tasks/chat-title-kind-for-task.ts": "chat-title-kinds.ts",
      "lib/chats/chat-tab-ownership.ts": "chat-tabs.ts",
      "lib/drafts/draft-image-byte-target.ts": "draft-images.ts",
      "lib/notifications/payload.ts": "notification-payload.ts",
      "stores/tabs/tab-command-coordinator.ts": "tab-commands.ts",
    }).map(([module, stub]) => [path.join(gui, module), own(stub)]),
  ),
};
