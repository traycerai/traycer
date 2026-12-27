import { useState, type ReactNode } from "react";
import { describeHostBusy } from "@/components/host/host-restart-copy";
import type { OsServiceSectionProps } from "@/components/settings/panels/host-overview-os-service-section";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";

export interface OsServiceConfirms {
  readonly anyPending: boolean;
  readonly askRegister: () => void;
  readonly askDeregister: () => void;
  readonly dialogs: ReactNode;
}

/**
 * The two confirms, held above both places that ask: Needs attention has
 * Register, and Host details the rest.
 */
export function useOsServiceConfirms(
  props: OsServiceSectionProps | null,
): OsServiceConfirms {
  const [confirmDeregister, setConfirmDeregister] = useState(false);
  const [confirmRegister, setConfirmRegister] = useState(false);

  const anyPending =
    props === null ||
    props.registerPending ||
    props.deregisterPending ||
    props.busy;

  // A confirmation that outlives the state it asked about is a stale
  // question: these dialogs close BEFORE dispatching, so an armed page-wide
  // gate while one is open can only mean some OTHER lifecycle operation
  // (an automatic install, a restart) began after it opened. Its description
  // — session counts included — no longer describes the world, and its
  // confirm button would dispatch into the very operation the gate protects.
  // Close it; the reopen path is a button `anyPending` already disables.
  // Adjust-during-render, not an effect: the close must land in the same
  // commit the gate arms in, not a frame later.
  if (anyPending && (confirmRegister || confirmDeregister)) {
    setConfirmRegister(false);
    setConfirmDeregister(false);
  }
  // The same stale question from the other side: what the button offers became
  // withheld under an open confirm (a host started in a terminal began, or the
  // host reconnected without the service calls), and its Confirm would still
  // dispatch it.
  if (
    confirmRegister &&
    props !== null &&
    (props.registerBlockedReason !== null || props.degrade !== null)
  ) {
    setConfirmRegister(false);
  }
  if (confirmDeregister && props !== null && props.degrade !== null) {
    setConfirmDeregister(false);
  }

  const askRegister = (): void => setConfirmRegister(true);
  const askDeregister = (): void => setConfirmDeregister(true);
  if (props === null)
    return { anyPending, askRegister, askDeregister, dialogs: null };
  const registerLabel = osServiceRegisterLabel(props);
  return {
    anyPending,
    askRegister,
    askDeregister,
    dialogs: (
      <>
        <ConfirmDestructiveDialog
          blockedReason={null}
          open={confirmRegister}
          onOpenChange={(next) => {
            if (!next) setConfirmRegister(false);
          }}
          title={`${registerLabel} this host's background service?`}
          description={describeRegisterConfirm(props)}
          cascadeSummary={null}
          actionLabel={registerLabel}
          isPending={props.registerPending}
          onConfirm={() => {
            setConfirmRegister(false);
            props.onRegister();
          }}
        />
        <ConfirmDestructiveDialog
          blockedReason={null}
          open={confirmDeregister}
          onOpenChange={(next) => {
            if (!next) setConfirmDeregister(false);
          }}
          title="Deregister this host's background service?"
          description={describeDeregisterConfirm(
            props.hostName,
            props.foregroundRun,
          )}
          cascadeSummary={null}
          actionLabel="Deregister"
          isPending={props.deregisterPending}
          onConfirm={() => {
            setConfirmDeregister(false);
            props.onDeregister();
          }}
        />
      </>
    ),
  };
}

export function osServiceRegisterLabel(section: OsServiceSectionProps): string {
  return section.nothingToDeregister ? "Register" : "Re-register";
}

/** Whether the host is known to have no registration, and one can be made here. */
export function osServiceNeedsRegistering(
  section: OsServiceSectionProps | null,
): section is OsServiceSectionProps {
  return (
    section !== null &&
    section.degrade === null &&
    section.nothingToDeregister &&
    section.canRegister
  );
}

/**
 * The deregister confirm's body. During a foreground run it must not say the
 * host stops: removing the registration leaves a host started in a terminal
 * running, on every platform, so the promise is only about the service.
 */
function describeDeregisterConfirm(
  hostName: string,
  foregroundRun: boolean,
): string {
  const tail =
    "Nothing is uninstalled and no data is deleted — but Traycer cannot start this host again from here, so bringing it back means running 'traycer host service install' on the computer itself.";
  return foregroundRun
    ? `This removes the registration that starts ${hostName} at login. The host you started in a terminal keeps running until you stop it there. ${tail}`
    : `This stops ${hostName} and removes the registration that starts it again at login. ${tail}`;
}

/**
 * The register confirm's body, sized to what is known about work on the host.
 * A null helper sentence is NOT idle: a host that has not said it is idle
 * gets the hedged sentence, never a claim that nothing is running.
 */
function describeRegisterConfirm(input: OsServiceSectionProps): string {
  const restart = input.nothingToDeregister
    ? `Registering can restart ${input.hostName}, so that its background service runs it.`
    : `Re-registering restarts ${input.hostName}: its background service is stopped and registered again.`;
  const copy = describeHostBusy({
    breakdown: input.settledBusyBreakdown,
    busySessionCount: input.settledBusySessionCount,
    busy: input.settledBusy,
  });
  if (copy.sentence === null) {
    return `${restart} Any work running on it right now will be interrupted.`;
  }
  return `${restart} ${copy.sentence}`;
}
