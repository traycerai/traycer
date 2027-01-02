import { modLabel } from "@/lib/keybindings/platform";
import { isWebApp } from "@/lib/mobile-app";
import {
  alwaysAvailable,
  isAgentFeedbackRowAvailable,
  isDesktopAppUpdatesRowAvailable,
  isHostLifecycleRowAvailable,
  isPreventSleepRowAvailable,
  isVoiceInputRowAvailable,
} from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

/**
 * The composer's steering chord, and the only General copy that is
 * platform-derived. The row's label and description are built from it here, so
 * the result a search shows and the row it lands on print the same chord; the
 * panel names its switch by that label. Read per call: the website's flag, which
 * decides whether an iPhone counts as a Mac, is set after this file loads.
 */
function modEnterLabel(): string {
  return `${modLabel()}+Enter`;
}

export const GENERAL = defineSettingsSection("general", {
  page: {
    availableWhen: alwaysAvailable,
    label: "General",
    description: "App behavior, agent activity, and local data controls.",
    keywords: ["preferences", "options", "misc"],
  },
  desktopApp: {
    kind: "group",
    search: { anchor: "general-desktop-app" },
    label: "Traycer Desktop",
    description: null,
    breadcrumb: null,
    availableWhen: isDesktopAppUpdatesRowAvailable,
    keywords: [
      "version",
      "update",
      "updates",
      "desktop",
      "release",
      "check for updates",
    ],
  },
  desktopAppVersion: {
    kind: "row",
    group: "desktopApp",
    search: { contributesTo: "desktopApp" },
    label: "Traycer Desktop",
    description: null,
    availableWhen: isDesktopAppUpdatesRowAvailable,
    keywords: [],
  },
  chatComposer: {
    kind: "group",
    search: { anchor: "general-chat-composer" },
    label: "Messages & composer",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["prompt", "input", "message box", "editor"],
  },
  defaultChatView: {
    kind: "row",
    group: "chatComposer",
    search: { anchor: "general-default-chat-view" },
    label: "Default chat view",
    description:
      "For bot chats and threads you haven't switched yourself, on this device.",
    availableWhen: alwaysAvailable,
    keywords: [
      "default view",
      "detailed view",
      "focused view",
      "bot",
      "thread",
      "transcript",
      "conversation",
      "eye",
    ],
  },
  voiceInput: {
    kind: "row",
    group: "chatComposer",
    search: { anchor: "general-voice-input" },
    label: "Voice input",
    // A getter, so it answers after the shell's entry has set its flag.
    get description(): string {
      const audio = isWebApp()
        ? "Audio is sent to your computer to be written down."
        : "Audio never leaves this device.";
      return `Dictate prompts with the mic button or its shortcut. The microphone opens only while you are dictating, and turning this off closes it. ${audio}`;
    },
    availableWhen: isVoiceInputRowAvailable,
    keywords: ["dictation", "dictate", "speech", "microphone", "mic", "audio"],
  },
  callVoice: {
    kind: "row",
    group: "chatComposer",
    // Drawn only while the server offers voices for calls.
    search: { contributesTo: "chatComposer" },
    label: "Voice for calls",
    description:
      "The voice you hear when you call a bot, on this device. A change applies to your next call.",
    availableWhen: alwaysAvailable,
    keywords: ["call", "call voice", "speaker", "spoken", "talk"],
  },
  quoteReply: {
    kind: "row",
    group: "chatComposer",
    search: { anchor: "general-quote-reply" },
    label: "Quote reply on text selection",
    description:
      "Selecting assistant text shows a quote button that inserts the selection into the composer.",
    availableWhen: alwaysAvailable,
    keywords: ["quote", "select", "highlight", "cite", "reply"],
  },
  steerOnModEnter: {
    kind: "row",
    group: "chatComposer",
    search: { anchor: "general-steer-on-mod-enter" },
    get label(): string {
      return `Steer with ${modEnterLabel()}`;
    },
    get description(): string {
      return `While a turn is running on a supported harness, ${modEnterLabel()} sends the composer text as a same-turn steering message that jumps the queue. Plain Enter keeps queueing, except in a bot's or a thread's chat outside Detailed view, where Enter steers too.`;
    },
    availableWhen: alwaysAvailable,
    keywords: [
      "steer",
      "steering",
      "interrupt",
      "queue",
      "same turn",
      "cmd",
      "ctrl",
      "shortcut",
    ],
  },
  askBeforeEndingTurn: {
    kind: "row",
    group: "chatComposer",
    search: { anchor: "general-ask-before-ending-turn" },
    label: "Ask before ending a turn to send a message",
    description:
      "When off, a message that ends the current turn ends it without asking.",
    availableWhen: alwaysAvailable,
    keywords: ["steer", "interrupt", "end turn", "confirm", "don't ask again"],
  },

  // Availability varies by row. The branch prefix renders in every shell,
  // keeping the group visible even when other rows are unavailable.
  agents: {
    kind: "group",
    search: { anchor: "general-agents" },
    label: "Agents",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["activity", "background", "running agents", "worktrees"],
  },
  preventSleep: {
    kind: "row",
    group: "agents",
    search: { anchor: "general-prevent-sleep" },
    label: "Prevent sleep while running",
    description:
      "Keep the computer awake while an agent is running, so work continues when you step away.",
    availableWhen: isPreventSleepRowAvailable,
    keywords: [
      "sleep",
      "idle",
      "keep awake",
      "caffeinate",
      "power",
      "screensaver",
      "suspend",
    ],
  },
  // Machine-local (works before any host is installed); signed out, it renders
  // standalone at `/when-you-quit`. The row displays the chosen mode's status
  // sentence, so `description` is for settings search.
  hostLifecycle: {
    kind: "row",
    group: "agents",
    search: { anchor: "general-host-lifecycle" },
    label: "When you quit Traycer",
    description:
      "Choose what happens to the host on this computer when you quit: keep it running in the background, ask each time, stop it if idle, stop it with the app, or don't run a host here.",
    availableWhen: isHostLifecycleRowAvailable,
    keywords: [
      "quit",
      "host",
      "background",
      "keep running",
      "stop host",
      "linked",
      "lifecycle",
      "login",
      "ask",
      "idle",
      "remote",
      "wsl",
      "no local host",
    ],
  },
  // Signed out, the standalone card at `/when-you-quit` has no settings
  // search. Signed in, search results land on the hostLifecycle row.
  hostLifecycleCard: {
    kind: "group",
    search: { contributesTo: "hostLifecycle" },
    label: "When you quit Traycer",
    description: null,
    breadcrumb: null,
    availableWhen: isHostLifecycleRowAvailable,
    keywords: [],
  },
  // Its sentence embeds a live preview of the next branch name, so the row
  // passes it as a `status` and the keywords carry the vocabulary.
  branchPrefix: {
    kind: "row",
    group: "agents",
    search: { anchor: "general-branch-prefix" },
    label: "Worktree branch prefix",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: ["branch", "naming", "prefix", "git", "worktree", "checkout"],
  },
  agentFeedback: {
    kind: "row",
    group: "agents",
    search: { anchor: "general-agent-feedback" },
    label: "Let agents draft feedback for you to review",
    description:
      "Agents can draft problems and suggestions about Traycer for its maintainers. Nothing is sent until you review a draft and press Send.",
    availableWhen: isAgentFeedbackRowAvailable,
    keywords: ["feedback", "suggestions", "telemetry", "privacy", "sentry"],
  },
  askBeforeArchivingBot: {
    kind: "row",
    group: "agents",
    search: { anchor: "general-ask-before-archiving-bot" },
    label: "Ask before archiving a bot",
    description:
      "When off, one press archives the bot and removes its triggers and channels.",
    availableWhen: alwaysAvailable,
    keywords: ["archive", "confirm", "don't ask again"],
  },
  askBeforeDeletingBot: {
    kind: "row",
    group: "agents",
    search: { anchor: "general-ask-before-deleting-bot" },
    label: "Ask before deleting a bot",
    description:
      "When off, one press deletes the bot for good and removes its triggers and channels.",
    availableWhen: alwaysAvailable,
    keywords: ["delete", "remove", "confirm", "don't ask again"],
  },
  askBeforeDeletingInnerWorktrees: {
    kind: "row",
    group: "agents",
    search: { anchor: "general-ask-before-deleting-inner-worktrees" },
    label: "Ask before deleting a worktree inside another one",
    description:
      "When off, deleting a worktree in Settings also deletes the ones inside it, even when work in them would be lost.",
    availableWhen: alwaysAvailable,
    keywords: ["delete", "nested", "confirm", "always allow"],
  },
  closeMigrationWindowWhenDone: {
    kind: "row",
    group: "agents",
    // Drawn only for a person with a migrated task.
    search: { contributesTo: "agents" },
    label: "Close the migration window when done",
    description:
      'When off, an old task stays on "What changed in this task" until you press Continue.',
    availableWhen: alwaysAvailable,
    keywords: ["migrate", "migrated", "migration", "old tasks", "what changed"],
  },
  beta: {
    kind: "group",
    search: { anchor: "general-beta" },
    label: "Beta",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["experimental", "preview", "early access"],
  },
  tracy: {
    kind: "row",
    group: "beta",
    search: { anchor: "general-tracy" },
    label: "Tracy",
    description:
      "An assistant that starts tasks for you and follows them up, with its own place beside your tasks.",
    availableWhen: alwaysAvailable,
    keywords: ["assistant", "bot", "sidebar", "tab"],
  },
  dangerZone: {
    kind: "group",
    search: { anchor: "general-danger-zone" },
    label: "Danger Zone",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["reset", "destructive", "wipe"],
  },
  localAppState: {
    kind: "row",
    group: "dangerZone",
    search: { anchor: "general-local-app-state" },
    label: "Local app state",
    description:
      "Reset this device's app state - open tabs, layout, drafts, settings, and view preferences - then reload. You stay signed in. File edit snapshots are cleared from the host's own Overview page.",
    availableWhen: alwaysAvailable,
    keywords: ["clear", "reset", "cache", "storage", "wipe", "tabs", "layout"],
  },
});
