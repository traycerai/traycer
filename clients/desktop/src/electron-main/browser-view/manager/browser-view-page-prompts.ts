import { BROWSER_DIALOG_MESSAGE_MAX_CHARS } from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewPagePromptAnswer } from "@traycer-clients/shared/platform/browser-view";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import type {
  DialogAnswer,
  RelayedDialog,
} from "../capture/native-dialog-relay";
import type { BrowserViewEntry, BrowserViewSend } from "./browser-view-entry";

interface OpenPrompt {
  readonly entry: BrowserViewEntry;
  readonly resolve: (answer: DialogAnswer) => void;
}

/** Pages' `prompt()` dialogs shown on this desktop, in their tiles' cards. */
export class BrowserViewPagePrompts {
  private readonly send: BrowserViewSend;
  private readonly open = new Map<string, OpenPrompt>();

  constructor(send: BrowserViewSend) {
    this.send = send;
  }

  /** Shows the card until `signal` aborts; rejects when no window took it. */
  async present(
    entry: BrowserViewEntry,
    dialog: RelayedDialog,
    signal: AbortSignal,
  ): Promise<DialogAnswer> {
    const { lifecycleWindowId, registrationId } = entry.identity;
    const promptId = dialog.dialogId;
    const shown = this.send(
      lifecycleWindowId,
      RunnerHostEvent.browserViewPagePromptChange,
      {
        kind: "opened",
        registrationId,
        promptId,
        message: dialog.message.slice(0, BROWSER_DIALOG_MESSAGE_MAX_CHARS),
        // Whole: OK on an untouched field answers with the page's own text.
        defaultValue: dialog.defaultPrompt,
      },
    );
    if (!shown) throw new Error("no window to show the prompt in");
    const { promise, resolve } = Promise.withResolvers<DialogAnswer>();
    this.open.set(promptId, { entry, resolve });
    signal.addEventListener("abort", () => {
      this.open.delete(promptId);
      this.send(
        lifecycleWindowId,
        RunnerHostEvent.browserViewPagePromptChange,
        { kind: "closed", registrationId, promptId },
      );
    });
    return promise;
  }

  /** The person's answer. One for a prompt no longer shown is dropped. */
  answer(windowId: string, answer: BrowserViewPagePromptAnswer): void {
    const prompt = this.open.get(answer.promptId);
    if (prompt?.entry.identity.lifecycleWindowId !== windowId) return;
    this.open.delete(answer.promptId);
    prompt.resolve({
      accepted: answer.accepted,
      userInput: answer.accepted ? answer.text : "",
    });
  }
}
