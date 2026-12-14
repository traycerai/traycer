import { slackHandleSchema } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorBinding } from "@traycer/protocol/environment/connector-bindings";

/** The longest handle the prefill offers. */
const PREFILL_HANDLE_MAX = 21;

/**
 * The handle offered before a bot's first connect: its name lowercased, each
 * run of anything outside a-z and 0-9 one hyphen, cut to 21, edges trimmed
 * (a cut can end on a hyphen). Empty when nothing is left; the person types
 * one then.
 */
export function prefillHandle(botName: string): string {
  return botName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, PREFILL_HANDLE_MAX)
    .replace(/-+$/, "");
}

/** What the person typed, as a handle: trimmed, without a leading `@`, lowercase. */
export function handleOfInput(text: string): string {
  return text.trim().replace(/^@/, "").toLowerCase();
}

export function isValidHandle(handle: string): boolean {
  return slackHandleSchema.safeParse(handle).success;
}

const SLACK_HANDLE_EMPTY_HINT = "Enter a handle like triage-bot.";
const SLACK_HANDLE_RULES_HINT =
  "Start with a letter or number. Use only letters, numbers, dots, underscores and hyphens.";

function slackHandleFormatHint(text: string): string | null {
  const handle = handleOfInput(text);
  if (handle.length === 0) return SLACK_HANDLE_EMPTY_HINT;
  if (isValidHandle(handle)) return null;
  const parsed = slackHandleSchema.safeParse(handle);
  if (parsed.success) return null;
  for (const issue of parsed.error.issues) {
    if (issue.code === "too_big") {
      return "Handle must be 80 characters or fewer.";
    }
    if (issue.message === "a retired handle") {
      return "That handle is retired. Choose another.";
    }
  }
  return SLACK_HANDLE_RULES_HINT;
}

export type SlackHandleFieldHints = {
  readonly invalid: boolean;
  readonly formatHint: string | null;
  readonly showFormatHint: boolean;
  readonly showConnectHint: boolean;
};

export function slackHandleFieldHints(input: {
  readonly text: string;
  readonly taken: boolean;
  readonly disabled: boolean;
  readonly connecting: boolean;
}): SlackHandleFieldHints {
  if (input.taken || input.disabled) {
    return {
      invalid: input.taken,
      formatHint: null,
      showFormatHint: false,
      showConnectHint: false,
    };
  }
  const formatHint = slackHandleFormatHint(input.text);
  const valid = formatHint === null;
  const showConnectHint = input.connecting && valid;
  return {
    invalid: !valid,
    formatHint,
    showFormatHint: formatHint !== null,
    showConnectHint,
  };
}

type Trigger = ConnectorBinding["triggers"][number];

/** What starts the bot in one bound channel, as the person picks it. */
export interface SlackChannelSelection {
  readonly mention: boolean;
  readonly everyMessage: boolean;
  readonly emoji: boolean;
  /** The reaction's name without colons; kept while `emoji` is off. */
  readonly emojiName: string;
}

export const DEFAULT_SLACK_CHANNEL_SELECTION: SlackChannelSelection = {
  mention: true,
  everyMessage: false,
  emoji: false,
  emojiName: "",
};

const KNOWN_KINDS: ReadonlySet<string> = new Set([
  "mention",
  "thread_reply",
  "every_message",
  "reaction",
]);

/** A reaction's name as typed, `:eyes:` or `eyes`, without its colons. */
export function emojiOfInput(text: string): string {
  return text.trim().replace(/^:+|:+$/g, "");
}

/** Whether the typed reaction names one emoji. */
export function isValidEmojiInput(text: string): boolean {
  return /^[^\s:]{1,100}$/u.test(emojiOfInput(text));
}

/** Whether the selection starts the bot on something and names a usable reaction. */
export function isValidSelection(selection: SlackChannelSelection): boolean {
  if (!selection.mention && !selection.everyMessage && !selection.emoji) {
    return false;
  }
  return !selection.emoji || isValidEmojiInput(selection.emojiName);
}

/** The person's picks on a stored binding; triggers this build does not show are left out. */
export function selectionOfTriggers(
  triggers: ReadonlyArray<Trigger>,
): SlackChannelSelection {
  const reaction = triggers.find((trigger) => trigger.kind === "reaction");
  const emojiName = reaction?.parameters.emoji;
  return {
    mention: triggers.some((trigger) => trigger.kind === "mention"),
    everyMessage: triggers.some((trigger) => trigger.kind === "every_message"),
    emoji: reaction !== undefined,
    emojiName: typeof emojiName === "string" ? emojiName : "",
  };
}

/**
 * The triggers a binding stores for `selection`, starting from what it
 * stores now: a kind still wanted keeps its stored triggers as they are
 * (every instance, every parameter), a kind turned off loses them, and a
 * kind turned on gets one. The Emoji field names the first reaction; any
 * other reaction stays. Kinds this build does not show are kept.
 */
export function triggersOfSelection(
  selection: SlackChannelSelection,
  stored: ReadonlyArray<Trigger>,
): Trigger[] {
  const ofKind = (kind: string): Trigger[] =>
    stored.filter((trigger) => trigger.kind === kind);
  const kept = (kind: string, wanted: boolean): Trigger[] => {
    if (!wanted) return [];
    const existing = ofKind(kind);
    return existing.length > 0 ? existing : [{ kind, parameters: {} }];
  };
  return [
    // Replies in a thread the bot is already in reach it on every bound
    // channel: the server matches only the triggers a binding stores, so
    // every binding carries this one, unshown.
    ...kept("thread_reply", true),
    ...kept("mention", selection.mention),
    ...kept("every_message", selection.everyMessage),
    ...(selection.emoji
      ? reactionTriggers(ofKind("reaction"), emojiOfInput(selection.emojiName))
      : []),
    ...stored.filter((trigger) => !KNOWN_KINDS.has(trigger.kind)),
  ];
}

function reactionTriggers(
  stored: ReadonlyArray<Trigger>,
  emoji: string,
): Trigger[] {
  const first = stored.at(0);
  if (first === undefined) return [{ kind: "reaction", parameters: { emoji } }];
  return [
    { ...first, parameters: { ...first.parameters, emoji } },
    ...stored.slice(1),
  ];
}

/** Whether two trigger lists start the bot on the same things, in any order. */
export function sameTriggers(
  left: ReadonlyArray<Trigger>,
  right: ReadonlyArray<Trigger>,
): boolean {
  const canonical = (list: ReadonlyArray<Trigger>): string =>
    JSON.stringify(
      list
        .map((trigger) =>
          JSON.stringify([
            trigger.kind,
            Object.entries(trigger.parameters).sort(([a], [b]) =>
              a.localeCompare(b),
            ),
          ]),
        )
        .sort(),
    );
  return canonical(left) === canonical(right);
}

/** The scope key's channel id, shown when the install's list does not name it. */
export function channelIdOfScopeKey(scopeKey: string): string {
  return scopeKey.startsWith("channel:")
    ? scopeKey.slice("channel:".length)
    : scopeKey;
}
