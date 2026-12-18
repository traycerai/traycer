import type { ComponentProps, ReactNode } from "react";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { HostScopeConnecting } from "@/components/settings/host-scope/host-scope-gate";
import { HostAutoUpdateRow } from "@/components/settings/host-scope/host-registry-updates";
import type { UpdateHostVersionPolicyMutation } from "@/components/settings/host-scope/use-host-registry-update-mutation";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";
import { HostOverviewAnswerCard } from "@/components/settings/panels/host-overview-updates";
import {
  VersionPicker,
  type VersionPickerProps,
} from "@/components/settings/panels/host-overview-version-picker";

/** The update answer, update row, Auto-update policy and version picker. */
export interface HostOverviewUpdatesTabProps {
  /**
   * The answer card's inputs, or `null` while the host can't be reached or
   * is still connecting: the answer needs the host. The card itself decides
   * whether the answer is worth drawing.
   */
  readonly answerCard: ComponentProps<typeof HostOverviewAnswerCard> | null;
  /** The local desktop app's update, or the selected machine's parked automatic update. */
  readonly updateRow: ReactNode;
  /**
   * The account's auto-update policy, or `null` for a host with no registry
   * row. An account write, so it needs no route to the host: it stays while
   * the host cannot be reached.
   */
  readonly autoUpdate: {
    readonly item: HostListItem;
    readonly mutation: UpdateHostVersionPolicyMutation;
    readonly writable: boolean;
  } | null;
  /**
   * The version picker, or `null` while the host connects, restarts, cannot
   * be reached, or cannot manage updates here. Picking a version means asking
   * the host which ones exist, so an unreachable host gets no picker at all.
   */
  readonly versions: VersionPickerProps | null;
  /**
   * An update is running, waiting or restarting: the picker's Check now is
   * hidden, not disabled, for that span, as the answer card is.
   */
  readonly inFlight: boolean;
  /**
   * Why the version list is withheld; the account switch remains available.
   * `null` when it is not withheld, and when updates are not manageable here:
   * the answer card states that reason itself, directly above.
   */
  readonly versionFallback:
    | { readonly kind: "connecting"; readonly hostName: string }
    | { readonly kind: "unreachable"; readonly hostName: string }
    | null;
}

export function HostOverviewUpdatesTab(
  props: HostOverviewUpdatesTabProps,
): ReactNode {
  return (
    <HostOverviewTabSections>
      {props.answerCard === null ? null : (
        <HostOverviewAnswerCard {...props.answerCard} />
      )}
      {props.updateRow}
      {props.autoUpdate === null ? null : (
        <div className="rounded-md border border-border/40 px-4 py-3">
          <HostAutoUpdateRow
            item={props.autoUpdate.item}
            mutation={props.autoUpdate.mutation}
            writable={props.autoUpdate.writable}
            statusLine={null}
            className=""
          />
        </div>
      )}
      {props.versions === null ? null : (
        <VersionPicker {...props.versions} checkNowShown={!props.inFlight} />
      )}
      {props.versionFallback?.kind === "connecting" ? (
        <HostScopeConnecting hostName={props.versionFallback.hostName} />
      ) : null}
      {props.versionFallback?.kind === "unreachable" ? (
        <p className="text-ui-sm text-muted-foreground">
          Connect to {props.versionFallback.hostName} to choose a version.
        </p>
      ) : null}
    </HostOverviewTabSections>
  );
}
