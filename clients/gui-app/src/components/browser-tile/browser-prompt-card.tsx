import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { BrowserViewPagePrompt } from "@traycer-clients/shared/platform/browser-view";
import {
  browserGuestOverlay,
  isBrowserGuestFocused,
  subscribeBrowserGuestOverlays,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import {
  answerPagePrompt,
  usePagePrompt,
} from "@/lib/browser-view/guest/page-prompts";
import { BrowserDialogOverlay } from "./browser-dialog-overlay";

/**
 * The card for a local guest whose page waits on `prompt()`, drawn in the
 * guest's own overlay: anywhere in the tile it would be under the page.
 */
export function BrowserPromptCard(props: {
  /** Whether the guest's page is on screen. */
  readonly shown: boolean;
  readonly registrationId: string;
  /** Hands keyboard focus to the page, if it is still where it was. */
  readonly focusPage: () => Promise<void>;
}) {
  const prompt = usePagePrompt(props.registrationId);
  const overlay = useSyncExternalStore(subscribeBrowserGuestOverlays, () =>
    browserGuestOverlay(props.registrationId),
  );
  if (!props.shown || prompt === null || overlay === null) return null;
  return createPortal(
    <PromptCard
      key={prompt.promptId}
      prompt={prompt}
      registrationId={props.registrationId}
      focusPage={props.focusPage}
    />,
    overlay,
  );
}

function PromptCard(props: {
  readonly prompt: BrowserViewPagePrompt;
  readonly registrationId: string;
  readonly focusPage: () => Promise<void>;
}) {
  const { prompt, registrationId, focusPage } = props;
  const cardRef = useRef<HTMLDivElement>(null);

  // Someone at the page types their answer; someone elsewhere is left there.
  // A card that goes while they type in it, to an answer elsewhere or to the
  // phone taking control, leaves their keys with the page.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (isBrowserGuestFocused(registrationId)) {
      const input = card?.querySelector("input");
      input?.focus({ preventScroll: true });
      input?.select();
    }
    return () => {
      if (card?.contains(document.activeElement) === true) void focusPage();
    };
  }, [registrationId, focusPage]);

  const respond = async (accepted: boolean, text: string): Promise<void> => {
    // Before the answer takes the card, and the focus in it, away.
    if (cardRef.current?.contains(document.activeElement) === true) {
      await focusPage();
    }
    answerPagePrompt({ promptId: prompt.promptId, accepted, text });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key !== "Escape") return;
    event.preventDefault();
    void respond(false, "");
  };

  return (
    <div
      ref={cardRef}
      role="presentation"
      // The overlay passes the pointer through to the page; the card takes it.
      className="pointer-events-auto contents"
      onKeyDown={onKeyDown}
    >
      <BrowserDialogOverlay
        dialog={{
          generation: 0,
          type: "prompt",
          message: prompt.message,
          defaultValue: prompt.defaultValue,
        }}
        sheet={false}
        promptAnswerMaxChars={null}
        acceptOnEnter
        onRespond={(_generation, accept, text) => {
          void respond(accept, text ?? "");
        }}
      />
    </div>
  );
}
