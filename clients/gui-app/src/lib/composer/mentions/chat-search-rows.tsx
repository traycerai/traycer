import type { ReactElement } from "react";
import { ChevronDown, RotateCw } from "lucide-react";

import { MENU_ICON_CLASS } from "./mention-entry-display";
import type { MentionMenuEntry, MentionStepEntries } from "./providers";

/** The row after a chat title search's matches that loads its next page. */
const SHOW_MORE_MATCHES_LABEL = "Show more matches";

/**
 * `ranked` with a chat title search's rows in the place of the held chat
 * rows: after the rows the root search matched and before the ones it only
 * appended, or after a category's rows. `matches` of `rows` count as matches.
 */
export function withChatSearchRows(
  ranked: MentionStepEntries,
  rows: ReadonlyArray<MentionMenuEntry>,
  matches: number,
): MentionStepEntries {
  const matched = ranked.matchedCount;
  if (matched === null) {
    return { entries: [...ranked.entries, ...rows], matchedCount: null };
  }
  return {
    entries: [
      ...ranked.entries.slice(0, matched),
      ...rows,
      ...ranked.entries.slice(matched),
    ],
    matchedCount: matched + matches,
  };
}

/** The row that loads a chat title search's next page, or asks it again. */
export function chatSearchMoreEntry(run: () => void): MentionMenuEntry {
  return pickerActionEntry({
    id: "mention-chat-search:more",
    label: SHOW_MORE_MATCHES_LABEL,
    icon: <ChevronDown className={MENU_ICON_CLASS} aria-hidden />,
    run,
  });
}

/** The row that asks a failed chat title search again. */
export function chatSearchRetryEntry(
  label: string,
  run: () => void,
): MentionMenuEntry {
  return pickerActionEntry({
    id: "mention-chat-search:retry",
    label,
    icon: <RotateCw className={MENU_ICON_CLASS} aria-hidden />,
    run,
  });
}

function pickerActionEntry(args: {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactElement;
  readonly run: () => void;
}): MentionMenuEntry {
  return {
    id: args.id,
    labelPrefix: null,
    label: args.label,
    detail: "",
    description: "",
    searchText: null,
    disabledReason: null,
    icon: args.icon,
    action: { kind: "run", run: args.run },
    updatedAt: null,
    archived: false,
    dormant: false,
    preview: null,
  };
}
