import type { ReactNode } from "react";
import {
  REQUEST_END_TARGET,
  REQUEST_PRIMARY_TARGET,
} from "@/components/chat/segments/request-look";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";
import { usePinnedFooter } from "./use-pinned-footer";

export interface SandboxSetupFooterAction {
  readonly label: string;
  readonly onPress: () => void;
  /** This is the action being sent. */
  readonly working: boolean;
  readonly disabled: boolean;
}

export interface SandboxSetupFooterActions {
  readonly primary: SandboxSetupFooterAction | null;
  readonly secondary: SandboxSetupFooterAction | null;
  readonly discard: SandboxSetupFooterAction | null;
}

/**
 * The card's decision, in view for as long as the card is: a card too tall to
 * show whole keeps it at the bottom of the view.
 */
export function SandboxSetupCardFooter(props: {
  readonly actions: SandboxSetupFooterActions;
  /** What became of the last press, above the buttons. */
  readonly message: ReactNode;
}) {
  const { primary, secondary, discard } = props.actions;
  const { footerRef, coveredRef, pinned } = usePinnedFooter();
  if (
    primary === null &&
    secondary === null &&
    discard === null &&
    props.message === null
  )
    return null;
  return (
    <div
      ref={footerRef}
      className={cn(
        // As wide as the rows, which it covers while pinned.
        "-mx-1 flex flex-col gap-2 bg-background px-1 pt-1",
        pinned &&
          "sticky bottom-[var(--transcript-end-inset,0px)] z-20 border-t border-border/40 py-2",
      )}
    >
      <div aria-hidden className="-mb-2 h-0 overflow-hidden">
        <div ref={coveredRef} className="h-(--transcript-end-inset)" />
      </div>
      {props.message}
      <div className="flex w-full flex-wrap items-center gap-2">
        {primary === null ? null : (
          <FooterButton
            action={primary}
            variant="default"
            className={REQUEST_PRIMARY_TARGET}
          />
        )}
        {/* The transcript's jump button floats over the middle of a pinned
            footer's last line. Two buttons on that line leave it clear. */}
        {pinned && primary !== null && secondary !== null ? (
          <span aria-hidden className="basis-full" />
        ) : null}
        {secondary === null ? null : (
          <FooterButton
            action={secondary}
            variant="outline"
            className="@max-md:min-h-11"
          />
        )}
        {discard === null ? null : (
          <FooterButton
            action={discard}
            variant="ghost"
            className={REQUEST_END_TARGET}
          />
        )}
      </div>
    </div>
  );
}

function FooterButton(props: {
  readonly action: SandboxSetupFooterAction;
  readonly variant: "default" | "outline" | "ghost";
  readonly className: string;
}) {
  const { label, onPress, working, disabled } = props.action;
  return (
    <Button
      type="button"
      size="sm"
      variant={props.variant}
      className={props.className}
      onClick={onPress}
      disabled={disabled}
      aria-busy={working}
    >
      {label}
      {working ? <SandboxSetupWorking /> : null}
    </Button>
  );
}
