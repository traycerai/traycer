import type { ReactNode } from "react";
import { isLarge } from "@/components/migration-lesson/before-now-state";

/** Where the Tab key can stop. */
const STOPS =
  'a[href], button:enabled:not([tabindex="-1"]), input:enabled:not([tabindex="-1"])';

/**
 * Stands right before a list of so many chats, in front of one of a large task,
 * and is seen only when Tab reaches it. It goes to what comes after the list.
 */
export function SkipList(props: { readonly chats: number }): ReactNode {
  return isLarge(props.chats) ? (
    <div className="relative">
      <button
        type="button"
        onClick={({ currentTarget }) => {
          const list = currentTarget.parentElement?.nextElementSibling;
          const stops =
            currentTarget
              .closest('[role="dialog"]')
              ?.querySelectorAll<HTMLElement>(STOPS) ?? [];
          [...stops]
            .find(
              (stop) =>
                // Exactly: a stop inside the list follows its start too.
                list?.compareDocumentPosition(stop) ===
                Node.DOCUMENT_POSITION_FOLLOWING,
            )
            ?.focus();
        }}
        className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-1 focus-visible:right-3 focus-visible:z-30 focus-visible:rounded-md focus-visible:bg-popover focus-visible:px-2 focus-visible:py-1 focus-visible:text-ui-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden"
      >
        Skip the list
      </button>
    </div>
  ) : null;
}
