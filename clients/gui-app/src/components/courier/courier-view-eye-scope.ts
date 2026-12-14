import {
  createContext,
  use,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

/**
 * What a press leaves for the eye that follows it. A switch can move the eye
 * between the footer row and its own row (Detailed view draws the full
 * question card in the composer's place), and the eye drawn there is a new
 * button: it takes the focus, and keeps the words up to the scope's
 * `wordsUntil`.
 */
export interface ViewEyePress {
  /** Whether the press had the focus, which the next eye drawn takes. */
  focusPending: boolean;
}

export interface ViewEyeScope {
  readonly chatId: string;
  readonly loaded: boolean;
  readonly hasMessages: boolean;
  /** How many eyes the composer's footer row draws now: 0 or 1. */
  readonly rowEyes: number;
  readonly setRowEyes: Dispatch<SetStateAction<number>>;
  readonly press: RefObject<ViewEyePress>;
  /** Until when the words stay after the last press that switched. */
  readonly wordsUntil: number;
  readonly setWordsUntil: Dispatch<SetStateAction<number>>;
}

export const CourierViewEyeScopeContext = createContext<ViewEyeScope | null>(
  null,
);

/**
 * The chat's eye scope as this place sees it: `null` outside a chat or under
 * a subagent's conversation. A surface that draws the chat's composer in a
 * tree of its own (a restored draft's composer) carries it over.
 */
export function useCourierViewEyeScope(): ViewEyeScope | null {
  return use(CourierViewEyeScopeContext);
}
