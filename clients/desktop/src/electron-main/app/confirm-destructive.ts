import { dialog, type MessageBoxOptions } from "electron";

/**
 * A destructive or trust-changing action confirmed by the process that owns
 * the data.
 *
 * Treat renderer requests to forget logins, clear a site or trust a
 * certificate permanently as unconfirmed. Main shows a native dialog
 * that the renderer cannot draw over or dismiss.
 *
 * Cancel is both the default and the escape key's answer, so a dialog raced or
 * dismissed refuses.
 */
export interface MainConfirmation {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly confirmLabel: string;
}

/**
 * Await confirmation immediately before the first mutation. Main handles
 * browser.sessions socket pings, so a synchronous dialog can block pongs
 * past the 60 s timeout and drop every jar stream.
 * `browser-view/__tests__/no-sync-dialog.test.ts` fails on a synchronous
 * dialog anywhere on the browser plane.
 */
export async function confirmDestructiveInMain(
  confirmation: MainConfirmation,
): Promise<boolean> {
  const answer = await dialog.showMessageBox(messageBoxOptions(confirmation));
  return answer.response === 1;
}

function messageBoxOptions(confirmation: MainConfirmation): MessageBoxOptions {
  return {
    type: "warning",
    buttons: ["Cancel", confirmation.confirmLabel],
    defaultId: 0,
    cancelId: 0,
    title: confirmation.title,
    message: confirmation.message,
    detail: confirmation.detail,
    noLink: true,
  };
}
