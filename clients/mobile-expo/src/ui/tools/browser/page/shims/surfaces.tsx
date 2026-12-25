import { useEffect, useEffectEvent } from "react";
import type { BrowserDialogOverlay as DialogOverlay } from "@/components/browser-tile/browser-dialog-overlay";
import type { BrowserTouchMenu as TouchMenu } from "@/components/browser-tile/browser-touch-menu";
import { onCommand, post } from "../bridge";
import type { Command } from "../protocol";

type Props<Component extends (props: never) => unknown> =
  Parameters<Component>[0];

/** The app shows a page's alert, confirm or prompt as its own sheet. */
export function BrowserDialogOverlay({
  dialog,
  promptAnswerMaxChars,
  onRespond,
}: Props<typeof DialogOverlay>) {
  const { generation, type, message, defaultValue } = dialog;
  useEffect(() => {
    post({
      type: "dialog",
      dialog: {
        generation,
        type,
        message,
        defaultValue,
        maxLength: promptAnswerMaxChars,
      },
    });
    return () => post({ type: "dialog", dialog: null });
  }, [generation, type, message, defaultValue, promptAnswerMaxChars]);
  const answer = useEffectEvent((command: Command) => {
    if (command.type === "answerDialog" && command.generation === generation)
      onRespond(command.generation, command.accept, command.text);
  });
  useEffect(() => onCommand((command) => answer(command)), []);
  return null;
}

/** The app shows a pressed link's or image's menu as its own sheet. */
export function BrowserTouchMenu({
  menu,
  onAction,
  onDismiss,
}: Props<typeof TouchMenu>) {
  const { target, linkText } = menu;
  const address =
    (target === "link" ? (menu.href ?? linkText) : menu.src) ?? "";
  useEffect(() => {
    post({ type: "menu", menu: { target, address, linkText } });
    return () => post({ type: "menu", menu: null });
  }, [target, address, linkText]);
  const act = useEffectEvent((command: Command) => {
    if (command.type === "menuAction") onAction(command.action);
    else if (command.type === "dismissMenu") onDismiss();
  });
  useEffect(() => onCommand((command) => act(command)), []);
  return null;
}

/** The app covers this page with the computer's local servers. */
export function BrowserStartPage() {
  useEffect(() => {
    post({ type: "startPage", shown: true });
    return () => post({ type: "startPage", shown: false });
  }, []);
  return null;
}

/** The app says where the tab is open, and offers to continue it here. */
export function BrowserNativeElsewhereSurface() {
  useEffect(() => {
    post({ type: "elsewhere", shown: true });
    return () => post({ type: "elsewhere", shown: false });
  }, []);
  return null;
}

/** Drawn by the app, or only in a window with a mouse. */
function Nothing() {
  return null;
}
export {
  Nothing as BrowserContinueHereButton,
  Nothing as OpenOnThisPhoneButton,
  Nothing as BrowserViewportToolbar,
  Nothing as BrowserViewportHandles,
  Nothing as BrowserVideoStatsOverlay,
};
