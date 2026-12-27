import type { NowGroup } from "@/components/migration-lesson/before-now-pairs";

export type BeforeNowSide = "before" | "now";

/** What is lit and what is open, by chat id and once for both sides. */
export interface BeforeNowState {
  readonly lit: {
    /** Never empty. The last one is where the next Shift starts. */
    readonly chatIds: readonly string[];
    readonly from: BeforeNowSide;
  } | null;
  /** The chats at the top of Now whose workers are shown. */
  readonly open: ReadonlySet<string>;
}

export const NOTHING_LIT_OR_OPEN: BeforeNowState = {
  lit: null,
  open: new Set(),
};

/** A press on a chat's row, with the mouse or the keyboard. */
export interface RowPress {
  readonly chatId: string;
  readonly from: BeforeNowSide;
  /** With Ctrl or Cmd it adds the chat or takes it away. */
  readonly adds: boolean;
  /** With Shift it picks the rows up to the chat. */
  readonly extends: boolean;
}

/** The lit chats that are picked together: only those that can be. */
export function pickedTogether(
  { lit }: BeforeNowState,
  pickable: ReadonlySet<string>,
): readonly string[] {
  const picked = lit?.chatIds.filter((id) => pickable.has(id)) ?? [];
  return picked.length > 1 ? picked : [];
}

/** What a press on a row makes of `state`, in a list that shows `groups`. */
export function afterPress(
  state: BeforeNowState,
  press: RowPress,
  groups: readonly NowGroup[],
  pickable: ReadonlySet<string>,
): BeforeNowState {
  const { chatId, from, adds, extends: extendsPicked } = press;
  if ((adds || extendsPicked) && !pickable.has(chatId)) return state;
  const { open } = state;
  const lit = state.lit?.chatIds ?? [];
  const upTo = extendsPicked ? rowsUpTo(lit.at(-1), chatId, groups) : null;
  let chatIds = lit.length === 1 && lit[0] === chatId ? [] : [chatId];
  if (upTo !== null) chatIds = upTo.filter((id) => pickable.has(id));
  else if (adds) {
    const picked = lit.filter((id) => pickable.has(id));
    chatIds = picked.includes(chatId)
      ? picked.filter((id) => id !== chatId)
      : [...picked, chatId];
  }
  return chatIds.length === 0
    ? { lit: null, open }
    : { lit: { chatIds, from }, open: openWith(open, chatIds, groups) };
}

/**
 * Both chats and those between them, `start` at the end. `null` when they have
 * not one bot.
 */
function rowsUpTo(
  start: string | undefined,
  end: string,
  groups: readonly NowGroup[],
): readonly string[] | null {
  if (start === undefined) return null;
  for (const { threads, workers } of groups) {
    const rows = [...threads, ...workers].map(({ chat }) => chat.id);
    const at = [rows.indexOf(start), rows.indexOf(end)];
    if (!at.includes(-1))
      return [
        ...rows
          .slice(Math.min(...at), Math.max(...at) + 1)
          .filter((id) => id !== start),
        start,
      ];
  }
  return null;
}

/** Opens the bots whose workers are among the chats. */
function openWith(
  open: ReadonlySet<string>,
  chatIds: readonly string[],
  groups: readonly NowGroup[],
): ReadonlySet<string> {
  const tops = groups.flatMap(({ top, workers }) =>
    workers.some(({ chat }) => chatIds.includes(chat.id)) ? [top.id] : [],
  );
  return new Set([...open, ...tops]);
}
