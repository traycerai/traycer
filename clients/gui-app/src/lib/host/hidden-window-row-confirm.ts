import {
  confirmRowWithin,
  type RowConfirmationAttach,
} from "@traycer-clients/shared/host-transport/row-confirmation";

interface CatchingUpDirectory {
  catchUpAfterHidden(
    stillWaiting: () => boolean,
    ended: Promise<void>,
  ): Promise<void>;
}

/**
 * A visible window with no outstanding mark can attach immediately.
 * A hidden window or a mark from hiding, a skipped push or an era change
 * requires directory catch-up. All reads share one monotonic budget from
 * confirmation start. Start no more once it expires or the attach ends.
 * On failure or timeout, use the last committed row for sign-in.
 */
export function confirmRowWhenHidden(
  directory: () => CatchingUpDirectory | null,
): (attach: RowConfirmationAttach) => Promise<void> {
  return async (attach) => {
    const current = directory();
    if (current === null) return;
    await confirmRowWithin(
      (stillWaiting, ended) => current.catchUpAfterHidden(stillWaiting, ended),
      attach,
    );
  };
}
