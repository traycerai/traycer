import { useId, type ReactNode } from "react";
import type { HostBusyBreakdown } from "@traycer/protocol/host/status/index";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { OverviewDegradeReason } from "@/components/settings/panels/host-overview-model";
import {
  osServiceRegisterLabel,
  type OsServiceConfirms,
} from "@/components/settings/panels/use-os-service-confirms";
import { SETTINGS_ROW_STACK } from "@/components/settings/settings-row-layout";
import { cn } from "@/lib/utils";

/**
 * The OS service registration, restored — and for every host, not just the one
 * on this desk.
 *
 * Re-register and Deregister used to be local-CLI-bridge calls, which is why
 * they vanished when the Overview replaced the bridge page for all hosts:
 * there was no way to ask a remote machine. `host.service.*` is that way. It
 * matters most for a headless box, where the alternative to this section is an
 * SSH session.
 *
 * The two buttons are NOT symmetric and are not presented as such. Registering
 * leaves a supervised host running. Deregistering stops the host and does not
 * bring it back — on a remote machine that is a one-way door out of the UI, so
 * it is destructive-styled and confirmed, with copy that says so plainly.
 *
 * PURELY PRESENTATIONAL, and that is load-bearing rather than tidy. Two callers
 * drive this from genuinely different places — the Overview over
 * `host.service.*`, the recovery console over the local CLI bridge, which is the
 * only one that can answer when there is no host process to ask. Holding the
 * RPC hooks in here would have forced the console to keep its own copy of the
 * section, which is exactly the duplication that let the offline surface drift
 * a full redesign behind the online one.
 */
export interface OsServiceSectionProps {
  readonly hostName: string;
  /** The registration, in a sentence. The ADAPTER decides the wording. */
  readonly description: string;
  /** Identifier and path for this registration; null when unknown. */
  readonly manifestLine: string | null;
  /** Retires the whole section: no description to trust, nothing safe to press. */
  readonly degrade: OverviewDegradeReason | null;
  readonly canRegister: boolean;
  /**
   * Why Re-register is withheld, or `null`: this machine's host was started
   * in a terminal (`serviceRegisterForegroundReason`). Disabled with the
   * reason rather than hidden, so the row says what unblocks it.
   */
  readonly registerBlockedReason: string | null;
  /**
   * This machine's host was started in a terminal. Deregister stays offered -
   * removing the registration leaves that run alone on every platform - but
   * its confirm must not say the host stops.
   */
  readonly foregroundRun: boolean;
  readonly canDeregister: boolean;
  /**
   * Nothing is registered, so there is nothing to remove.
   *
   * Distinct from "we could not find out". An unknown registration leaves
   * Deregister ENABLED on purpose: removing an already-absent service is
   * idempotent, and disabling on unknown state would block the repair on
   * precisely the hosts whose registration is broken enough not to answer.
   */
  readonly nothingToDeregister: boolean;
  readonly registerPending: boolean;
  readonly deregisterPending: boolean;
  readonly busy: boolean;
  /**
   * What the host said is working, `null`/false while unsettled. The register
   * CONFIRM names it: on macOS re-registering bootouts the running job before
   * bootstrapping it again, ending that work without ever consulting the
   * busy-session refusal the restart flow enforces.
   */
  readonly settledBusy: boolean;
  readonly settledBusySessionCount: number | null;
  readonly settledBusyBreakdown: HostBusyBreakdown | null;
  readonly onRegister: () => void;
  readonly onDeregister: () => void;
}

/** The registration in words, and where it is written. */
export function OsServiceState(props: {
  readonly section: OsServiceSectionProps;
}): ReactNode {
  const { description, manifestLine } = props.section;
  return (
    <>
      <p
        className="text-ui-sm text-foreground"
        data-testid="host-overview-service-description"
      >
        {description}
      </p>
      {manifestLine === null ? null : (
        <p
          className="font-mono text-code-xs break-all text-muted-foreground"
          data-testid="host-overview-service-manifest"
        >
          {manifestLine}
        </p>
      )}
    </>
  );
}

/**
 * The repair verbs. The clicks only OPEN the confirms; nothing dispatches from
 * here.
 */
export function OsServiceActions(props: {
  readonly section: OsServiceSectionProps;
  readonly confirms: OsServiceConfirms;
}): ReactNode {
  const { section, confirms } = props;
  if (!section.canRegister && !section.canDeregister) return null;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2",
        SETTINGS_ROW_STACK.control,
      )}
    >
      {section.canRegister ? (
        <OsServiceRegisterButton section={section} confirms={confirms} />
      ) : null}
      {!section.canDeregister ? null : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={confirms.anyPending || section.nothingToDeregister}
          data-testid="host-overview-service-deregister"
          onClick={confirms.askDeregister}
        >
          {section.deregisterPending ? (
            <AgentSpinningDots
              className="mr-2 size-3"
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Deregister
        </Button>
      )}
    </div>
  );
}

/** Register, or Re-register, and under it the reason while it is withheld. */
export function OsServiceRegisterButton(props: {
  readonly section: OsServiceSectionProps;
  readonly confirms: OsServiceConfirms;
}): ReactNode {
  const { section, confirms } = props;
  const reasonId = useId();
  const blocked = section.registerBlockedReason;
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={confirms.anyPending || blocked !== null}
        aria-describedby={blocked === null ? undefined : reasonId}
        data-testid="host-overview-service-register"
        // Confirmed, always: on macOS this bootouts the running job before
        // bootstrapping it again - a host restart wearing repair clothes -
        // and it does so WITHOUT the busy-session refusal the restart flow
        // gets, so the dialog is where the open-session fact is put in
        // front of the person about to end them.
        onClick={confirms.askRegister}
      >
        {section.registerPending ? (
          <AgentSpinningDots
            className="mr-2 size-3"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {osServiceRegisterLabel(section)}
      </Button>
      {blocked === null ? null : (
        // Last in the row, on a line of its own, so it reads as the reason
        // under the actions rather than splitting them.
        <p
          id={reasonId}
          className="order-last basis-full text-ui-xs text-muted-foreground"
          data-testid="host-overview-service-register-reason"
        >
          {blocked}
        </p>
      )}
    </>
  );
}
