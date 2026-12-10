import { randomUUID } from "node:crypto";
import type {
  BrowserViewPasskeyAccount,
  BrowserViewPasskeyPickerAnswer,
} from "@traycer-clients/shared/platform/browser-view";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import type { BrowserViewEntry, BrowserViewSend } from "./browser-view-entry";

interface OpenPicker {
  readonly entry: BrowserViewEntry;
  /** Closes the card and answers the page's request; the first call wins. */
  readonly settle: (credentialId: string | undefined) => void;
}

/** Passkey account pickers shown on this desktop, in their tiles' cards. */
export class BrowserViewPasskeyPickers {
  private readonly send: BrowserViewSend;
  private readonly open = new Map<string, OpenPicker>();

  constructor(send: BrowserViewSend) {
    this.send = send;
  }

  /**
   * Shows the picker until it is answered or the guest's page goes. `choose`
   * is called exactly once, with `undefined` for every way but a pick. False
   * when no window took the card: nothing is open and `choose` is not called.
   */
  present(
    entry: BrowserViewEntry,
    request: {
      readonly relyingPartyId: string;
      readonly accounts: readonly BrowserViewPasskeyAccount[];
    },
    choose: (credentialId: string | undefined) => void,
  ): boolean {
    const { registrationId } = entry.identity;
    const pickerId = randomUUID();
    const shown = this.send(
      entry.identity.lifecycleWindowId,
      RunnerHostEvent.browserViewPasskeyPickerChange,
      {
        kind: "opened",
        registrationId,
        pickerId,
        relyingPartyId: request.relyingPartyId,
        accounts: request.accounts,
      },
    );
    if (!shown) return false;
    const webContents = entry.webContents;
    // The request belongs to the page that made it.
    const onNavigate = (
      _event: Event,
      _url: string,
      isInPlace: boolean,
      isMainFrame: boolean,
    ): void => {
      if (isMainFrame && !isInPlace) settle(undefined);
    };
    const onGone = (): void => {
      settle(undefined);
    };
    const settle = (credentialId: string | undefined): void => {
      if (!this.open.delete(pickerId)) return;
      webContents.off("did-start-navigation", onNavigate);
      webContents.off("render-process-gone", onGone);
      this.send(
        entry.identity.lifecycleWindowId,
        RunnerHostEvent.browserViewPasskeyPickerChange,
        { kind: "closed", registrationId, pickerId },
      );
      choose(credentialId);
    };
    webContents.on("did-start-navigation", onNavigate);
    webContents.on("render-process-gone", onGone);
    this.open.set(pickerId, { entry, settle });
    return true;
  }

  /** The person's answer. One for a picker no longer shown is dropped. */
  answer(windowId: string, answer: BrowserViewPasskeyPickerAnswer): void {
    const picker = this.open.get(answer.pickerId);
    if (picker?.entry.identity.lifecycleWindowId !== windowId) return;
    // An id the page did not offer cancels in Electron, as no pick does.
    picker.settle(answer.credentialId ?? undefined);
  }

  /** The guest is gone: its open pickers cancel. */
  forget(entry: BrowserViewEntry): void {
    for (const picker of Array.from(this.open.values())) {
      if (picker.entry === entry) picker.settle(undefined);
    }
  }
}
