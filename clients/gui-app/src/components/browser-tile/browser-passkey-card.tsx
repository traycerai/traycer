import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type {
  BrowserViewPasskeyAccount,
  BrowserViewPasskeyPicker,
} from "@traycer-clients/shared/platform/browser-view";
import { Button } from "@/components/ui/button";
import { isBrowserGuestFocused } from "@/lib/browser-view/guest/persistent-browser-guest-host";
import {
  answerPasskeyPicker,
  usePasskeyPicker,
} from "@/lib/browser-view/guest/passkey-pickers";
import { OverGuestPage } from "./over-guest-page";

/** The card for a local guest whose page waits on a passkey choice, drawn over the page. */
export function BrowserPasskeyCard(props: {
  /** Whether the guest's page is on screen. */
  readonly shown: boolean;
  readonly registrationId: string;
  /** Hands keyboard focus to the page. */
  readonly focusPage: () => void;
}) {
  const picker = usePasskeyPicker(props.registrationId);
  if (!props.shown || picker === null) return null;
  return (
    <OverGuestPage registrationId={props.registrationId}>
      <PasskeyCard
        key={picker.pickerId}
        picker={picker}
        registrationId={props.registrationId}
        focusPage={props.focusPage}
      />
    </OverGuestPage>
  );
}

function PasskeyCard(props: {
  readonly picker: BrowserViewPasskeyPicker;
  readonly registrationId: string;
  readonly focusPage: () => void;
}) {
  const { picker, registrationId, focusPage } = props;
  const cardRef = useRef<HTMLDivElement>(null);

  // Someone at the page chooses from the card; someone elsewhere is left
  // there. A card that goes while they use it leaves their keys with the page.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (isBrowserGuestFocused(registrationId)) {
      card?.querySelector("button")?.focus({ preventScroll: true });
    }
    return () => {
      if (card?.contains(document.activeElement) === true) focusPage();
    };
  }, [registrationId, focusPage]);

  const respond = (credentialId: string | null): void => {
    // Before the answer takes the card, and the focus in it, away.
    if (cardRef.current?.contains(document.activeElement) === true) {
      focusPage();
    }
    answerPasskeyPicker({ pickerId: picker.pickerId, credentialId });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Escape") return;
    event.preventDefault();
    respond(null);
  };

  return (
    <div
      ref={cardRef}
      role="presentation"
      // The overlay passes the pointer through to the page; the card takes it.
      className="pointer-events-auto contents"
      onKeyDown={onKeyDown}
    >
      <dialog
        open
        aria-label="passkey dialog"
        aria-modal="true"
        className="absolute inset-0 z-10 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center border-0 bg-background/60 p-4 text-foreground"
      >
        <div className="flex max-h-full w-full max-w-md flex-col rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-lg">
          <div className="shrink-0 break-words text-ui-base font-medium">
            Choose a passkey for {picker.relyingPartyId}
          </div>
          <div className="mt-3 flex min-h-0 flex-col gap-2 overflow-y-auto">
            {picker.accounts.map((account) => (
              <Button
                key={account.credentialId}
                type="button"
                variant="card-row"
                size="card-row"
                onClick={() => respond(account.credentialId)}
              >
                <AccountLabel account={account} />
              </Button>
            ))}
          </div>
          <div className="mt-4 flex shrink-0 justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => respond(null)}>
              Cancel
            </Button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

/** Both names when they differ; "Passkey" when the site gave neither. */
function AccountLabel(props: { readonly account: BrowserViewPasskeyAccount }) {
  const { displayName, name } = props.account;
  const title = displayName ?? name ?? "Passkey";
  const detail = displayName !== null && name !== null && name !== displayName;
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate">{title}</span>
      {detail ? (
        <span className="truncate text-ui-xs text-muted-foreground">
          {name}
        </span>
      ) : null}
    </span>
  );
}
