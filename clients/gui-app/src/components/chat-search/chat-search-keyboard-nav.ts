import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";

/**
 * Marks a result control (a row, an expand toggle, a show-more button) as a
 * stop for the dialog's arrow keys. The traversal order is the DOM order,
 * read fresh on each keystroke, so expanded rows and newly loaded pages join
 * it the moment they mount.
 */
const NAV_ATTRIBUTE = "data-chat-search-nav";
const ENTER_TARGET_ATTRIBUTE = "data-enter-target";

type NavKeyDown = (event: KeyboardEvent<HTMLElement>) => void;

const ChatSearchNavKeyDownContext = createContext<NavKeyDown | null>(null);

export const ChatSearchNavProvider = ChatSearchNavKeyDownContext.Provider;

/**
 * Props for a result control: the traversal marker, and the arrow-key handler
 * on the control itself - on the interactive element rather than on the list,
 * which is what `jsx-a11y/no-noninteractive-element-interactions` asks for
 * (the same shape as `use-history-list-keyboard-nav.ts`). Outside the panel
 * (a test rendering the result view alone) the handler is absent.
 */
export function useChatSearchNavProps(): {
  readonly [NAV_ATTRIBUTE]: "";
  readonly onKeyDown: NavKeyDown | undefined;
} {
  const onKeyDown = useContext(ChatSearchNavKeyDownContext);
  return useMemo(
    () => ({ [NAV_ATTRIBUTE]: "", onKeyDown: onKeyDown ?? undefined }),
    [onKeyDown],
  );
}

function navStops(scope: HTMLElement | null): ReadonlyArray<HTMLElement> {
  if (scope === null) return [];
  return Array.from(
    scope.querySelectorAll<HTMLElement>(`[${NAV_ATTRIBUTE}]`),
  ).filter((element) => !element.hasAttribute("disabled"));
}

/**
 * ArrowDown from the query input drops into the first result; ArrowUp/Down on
 * a result walks the results, and ArrowUp from the first returns to the input.
 * Enter in the input presses the first result, which is drawn as its target
 * (`data-enter-target`) while `answered`: the results are for what is typed.
 */
export function useChatSearchKeyboardNav(
  inputRef: RefObject<HTMLInputElement | null>,
  scopeRef: RefObject<HTMLElement | null>,
  answered: boolean,
): {
  readonly onInputKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onResultKeyDown: NavKeyDown;
} {
  // Every commit: the rows come and go without this hook's inputs changing.
  useLayoutEffect(() => {
    const scope = scopeRef.current;
    if (scope === null) return;
    const first = answered ? navStops(scope).at(0) : undefined;
    for (const marked of scope.querySelectorAll(
      `[${ENTER_TARGET_ATTRIBUTE}]`,
    )) {
      if (marked !== first) marked.removeAttribute(ENTER_TARGET_ATTRIBUTE);
    }
    first?.setAttribute(ENTER_TARGET_ATTRIBUTE, "");
  });
  const onInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (isPlainEnter(event)) {
        const target = scopeRef.current?.querySelector<HTMLElement>(
          `[${ENTER_TARGET_ATTRIBUTE}]`,
        );
        if (target === null || target === undefined) return;
        event.preventDefault();
        target.click();
        return;
      }
      if (listNavigationKey(event) !== "ArrowDown") return;
      const stops = navStops(scopeRef.current);
      if (stops.length === 0) return;
      event.preventDefault();
      stops[0].focus();
    },
    [scopeRef],
  );
  const onResultKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const navigationKey = listNavigationKey(event);
      if (navigationKey !== "ArrowDown" && navigationKey !== "ArrowUp") return;
      const stops = navStops(scopeRef.current);
      const index = stops.indexOf(event.currentTarget);
      if (index < 0) return;
      event.preventDefault();
      if (navigationKey === "ArrowUp" && index === 0) {
        inputRef.current?.focus();
        return;
      }
      const next =
        stops[
          navigationKey === "ArrowDown"
            ? Math.min(stops.length - 1, index + 1)
            : index - 1
        ];
      next.focus();
      next.scrollIntoView({ block: "nearest" });
    },
    [inputRef, scopeRef],
  );
  return { onInputKeyDown, onResultKeyDown };
}
