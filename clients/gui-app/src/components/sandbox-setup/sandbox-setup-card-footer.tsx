import { use, useState, type ReactNode, type Ref } from "react";
import { ChatSendButton } from "@/components/chat/chat-send-button";
import {
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
} from "@/components/chat/segments/request-look";
import { TranscriptEndInsetContext } from "@/components/chat/transcript-end-inset-context";
import { cn } from "@/lib/utils";
import { SandboxSetupOnSave } from "./sandbox-setup-on-save";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";
import { useCoveredByFooter, usePinnedFooter } from "./use-pinned-footer";
import {
  sandboxSetupSaveCost,
  type SandboxSetupSaveFacts,
} from "./use-sandbox-setup-save-facts";

/** What is asked before it is sent: a note to go with it, or a reason. */
export type SandboxSetupMessageKind = "send" | "decline-version";

interface FooterButtonAction {
  readonly label: string;
  readonly onPress: () => void;
  /** This is the action being sent. */
  readonly working: boolean;
  readonly disabled: boolean;
  /** Why it is off, where it sends to the chat and the chat can't take it. */
  readonly offReason: string | null;
}

export interface SandboxSetupFooterAction extends FooterButtonAction {
  /** The form it opens, rather than doing it at once. */
  readonly opens: SandboxSetupMessageKind | null;
}

export interface SandboxSetupFooterActions {
  readonly primary: SandboxSetupFooterAction | null;
  readonly secondary: SandboxSetupFooterAction | null;
  readonly openChat: SandboxSetupFooterAction | null;
  readonly discard: SandboxSetupFooterAction | null;
}

interface FooterButtonsProps {
  readonly actions: SandboxSetupFooterActions;
  /** Who a send goes to, beside the buttons; `null` for a card that says none. */
  readonly to: string | null;
  /** The form just closed, whose button takes the focus back. */
  readonly closedForm: SandboxSetupMessageKind | null;
  /** Forgets `closedForm`, so a button drawn anew later takes no focus. */
  readonly onFocusReturned: () => void;
}

/**
 * The card's decision, in view for as long as the card is: a card too tall to
 * show whole keeps it at the bottom of the view.
 */
export function SandboxSetupCardFooter(
  props: FooterButtonsProps & {
    /** What became of the last press, above the buttons. */
    readonly message: ReactNode;
    /** What saving sets off, said above the footer; `null` with nothing to save. */
    readonly onSave: SandboxSetupSaveFacts | null;
    /** What a press asks for before it is sent, in place of the buttons. */
    readonly form: ReactNode;
  },
) {
  const { onSave, form } = props;
  const { primary, secondary, openChat, discard } = props.actions;
  const endInset = use(TranscriptEndInsetContext);
  const { footer, footerRef, covered, coveredRef, pinned } = usePinnedFooter();
  const [block, blockRef] = useState<HTMLElement | null>(null);
  const hidden = useCoveredByFooter(pinned ? block : null, footer, covered);
  if (
    primary === null &&
    secondary === null &&
    openChat === null &&
    discard === null &&
    props.message === null
  )
    return null;
  return (
    <>
      {onSave === null ? null : (
        <div ref={blockRef}>
          <SandboxSetupOnSave facts={onSave} />
        </div>
      )}
      <div
        ref={footerRef}
        className={cn(
          // As wide as the rows, which it covers while pinned.
          "-mx-1 flex flex-col gap-2 bg-background px-1 pt-1",
          pinned && "sticky z-20 border-t border-border/40 py-2",
        )}
        style={pinned ? { bottom: endInset } : undefined}
      >
        <div aria-hidden className="-mb-2 h-0 overflow-hidden">
          <div ref={coveredRef} style={{ height: endInset }} />
        </div>
        {props.message}
        {/* The cost is Save's, which an open form takes the place of. */}
        <SaveCost facts={hidden && form === null ? onSave : null} />
        {form ?? (
          <FooterButtons
            {...props}
            pinned={pinned}
            mac={onSave?.os === "macos"}
          />
        )}
      </div>
    </>
  );
}

function FooterButtons(
  props: FooterButtonsProps & {
    readonly pinned: boolean;
    readonly mac: boolean;
  },
) {
  const { closedForm, onFocusReturned, pinned } = props;
  const { primary, secondary, openChat, discard } = props.actions;
  const takeFocus = (button: HTMLButtonElement | null) => {
    if (button === null) return;
    button.focus();
    onFocusReturned();
  };
  const refOf = ({ opens }: SandboxSetupFooterAction) =>
    opens !== null && opens === closedForm ? takeFocus : undefined;
  if (
    props.mac &&
    primary &&
    discard &&
    !secondary &&
    !openChat &&
    props.to === null
  ) {
    return (
      <div className="flex w-full flex-wrap items-center justify-end gap-2">
        <SandboxSetupFooterButton
          ref={refOf(discard)}
          action={discard}
          variant="outline"
          className="min-w-0 @max-3xs:w-full"
        />
        <SandboxSetupFooterButton
          ref={refOf(primary)}
          action={primary}
          variant="default"
          className="min-w-0 @max-3xs:w-full"
        />
      </div>
    );
  }
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      {primary === null ? null : (
        <SandboxSetupFooterButton
          ref={refOf(primary)}
          action={primary}
          variant="default"
          className={REQUEST_PRIMARY_TARGET}
        />
      )}
      {/* The transcript's jump button floats over the middle of a pinned
            footer's last line. Two buttons on that line leave it clear. */}
      {pinned && primary !== null && (secondary ?? openChat) !== null ? (
        <span aria-hidden className="basis-full" />
      ) : null}
      {secondary === null ? null : (
        <SandboxSetupFooterButton
          ref={refOf(secondary)}
          action={secondary}
          variant="outline"
          className={undefined}
        />
      )}
      {openChat === null ? null : (
        <SandboxSetupFooterButton
          ref={refOf(openChat)}
          action={openChat}
          variant="outline"
          className={undefined}
        />
      )}
      {props.to === null ? null : (
        <span className="min-w-0 text-ui-xs text-muted-foreground wrap-anywhere">
          to {props.to}
        </span>
      )}
      {discard === null ? null : (
        <SandboxSetupFooterButton
          ref={refOf(discard)}
          action={discard}
          variant="ghost"
          className={REQUEST_END_TARGET}
        />
      )}
    </div>
  );
}

/**
 * Said here only while the footer covers the block that says it in full, and
 * above the buttons, clear of what floats over the footer's last line.
 */
function SaveCost(props: { readonly facts: SandboxSetupSaveFacts | null }) {
  return props.facts?.saves !== true ? null : (
    <p className="text-ui-xs text-muted-foreground">
      {sandboxSetupSaveCost(props.facts)}
    </p>
  );
}

/** At least 44px tall on a narrow column, whatever the root font size. */
export function SandboxSetupFooterButton(props: {
  readonly ref?: Ref<HTMLButtonElement> | undefined;
  readonly action: FooterButtonAction;
  readonly variant: "default" | "outline" | "ghost";
  readonly className: string | undefined;
}) {
  const { ref, action, variant, className } = props;
  const { label, onPress, working, disabled, offReason } = action;
  return (
    <ChatSendButton
      ref={ref}
      type="button"
      label={null}
      offReason={offReason}
      size="sm"
      variant={variant}
      className={cn(className, "@max-md:min-h-[max(2.75rem,44px)]")}
      onClick={onPress}
      disabled={disabled}
      aria-busy={working}
    >
      {label}
      {working ? <SandboxSetupWorking /> : null}
    </ChatSendButton>
  );
}
