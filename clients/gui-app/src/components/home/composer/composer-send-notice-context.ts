import { createContext, type RefObject } from "react";

/** Send's tooltip, as the box opens it for a send it refused. */
export interface ComposerSendNotice {
  readonly open: () => void;
}

/**
 * Where a composer that says why Send is off on Send's own tooltip reaches
 * that tooltip, or `null` in a composer that says it in a toast.
 */
export const ComposerSendNoticeContext =
  createContext<RefObject<ComposerSendNotice | null> | null>(null);

/** Only a deliberate press on this draft's waiting button cancels its Send. */
export const CancelAccountWaitContext = createContext<(() => void) | null>(
  null,
);

/** Reopen a remedy hidden by dismissal when pressing a disabled Send. */
export const BlockedSendContext = createContext<(() => void) | null>(null);
