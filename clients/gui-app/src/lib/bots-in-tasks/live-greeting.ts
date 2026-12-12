import type { CreateChatGreeting } from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/schemas";
import { readFirstName } from "@/components/home/read-first-name";
import { isBotGreetingRow } from "@/lib/bots-in-tasks/bot-greeting-row";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectEpicRunSettingsEntry,
  selectGlobalLastRunSettings,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatGreetingScript } from "@/stores/task-bots/chat-greeting-store";

/**
 * Which new chats greet the person with a turn of their own rather than the
 * fixed greeting: a bot added to a task does; a new task's and a new
 * factory's first bot keep the fixed one.
 */
export const LIVE_GREETING: Readonly<Record<ChatGreetingScript, boolean>> = {
  bot: true,
  task: false,
  factory: false,
};

/**
 * Whether a host's `epic.createChat` reads `greeting`. A host below `@1.7`
 * strips the key and starts no turn, so the app asks only from `@1.7`.
 */
export function createsLiveGreetings(
  version: NegotiatedMethodVersion,
): boolean {
  return (
    version !== null &&
    version !== false &&
    version.major === 1 &&
    version.minor >= 7
  );
}

/** What a create sends to ask for a live greeting. */
export interface LiveGreetingAsk {
  readonly settings: ChatRunSettings;
  readonly greeting: CreateChatGreeting;
}

/**
 * The live greeting a new bot of `taskId` on `hostId` asks for: the settings
 * its message box would show (this task's last on that computer, else that
 * computer's last, else the defaults), the person's first name and the
 * account sends are billed to. `null` when those settings name no model yet,
 * which only the message box can resolve: the bot then greets with the fixed
 * greeting.
 */
export function liveGreetingAsk(
  taskId: string,
  hostId: string,
): LiveGreetingAsk | null {
  const remembered = useComposerRunSettingsStore.getState();
  const defaults = useSettingsStore.getState();
  const settings =
    selectEpicRunSettingsEntry(remembered, taskId, hostId)?.settings ??
    selectGlobalLastRunSettings(remembered, hostId) ??
    buildChatRunSettings({
      selection: defaults.defaultSelection,
      permission: defaults.defaultPermission,
      reasoning: defaults.defaultReasoning,
      serviceTier: defaults.defaultServiceTier,
      ultracode: false,
    });
  if (settings.model.length === 0) return null;
  const profile = useAuthStore.getState().profile;
  return {
    settings,
    greeting: {
      kind: "live",
      firstName: profile === null ? null : greetingFirstName(profile.userName),
      accountContext: useAccountContextStore.getState().accountContext,
    },
  };
}

const MAX_GREETING_FIRST_NAME_CHARS = 32;

/**
 * The person's first name as a greeting may carry it: letters, marks, `'`
 * and `-`, at most {@link MAX_GREETING_FIRST_NAME_CHARS}. `null` when nothing
 * is left, so an odd name never refuses the bot's create.
 */
function greetingFirstName(userName: string): string | null {
  const first = readFirstName(userName);
  if (first === null) return null;
  const kept = first
    .replace(/[^\p{L}\p{M}'-]/gu, "")
    .slice(0, MAX_GREETING_FIRST_NAME_CHARS);
  return kept.length === 0 ? null : kept;
}

/**
 * Where a top-level bot's live greeting stands, read from its transcript
 * alone, so every device agrees and the create's answer matters only until
 * the first snapshot:
 * - `absent`: the chat has no greeting row. What this device recorded decides.
 * - `working`: the greeting is queued or running.
 * - `ended`: it ended and the person has not written. The bots view shows
 *   the fixed greeting only when nothing from it reached them.
 * - `answered`: the person has written since (a message or an answer).
 */
export type LiveGreetingState = "absent" | "working" | "ended" | "answered";

export function liveGreetingState(input: {
  readonly messages: ReadonlyArray<
    Pick<ChatMessage, "id" | "role" | "runState" | "agentSenderInfo">
  >;
  /** A turn of the chat is queued or running. */
  readonly working: boolean;
}): LiveGreetingState {
  const { messages } = input;
  const at = messages.findIndex(isBotGreetingRow);
  if (at === -1) return "absent";
  const after = messages.slice(at + 1);
  if (after.some((message) => message.role === "user")) return "answered";
  if (input.working || after.length === 0) return "working";
  return after.every((message) => message.runState === null)
    ? "ended"
    : "working";
}
