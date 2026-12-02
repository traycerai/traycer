import { useHostCredentialStatus } from "@/hooks/host/use-host-credential-status";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
/** Docs: see ../SETTINGS.md (Host Overview's settings source). */
import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  HostOverviewSettingsCardSlot,
  type OwnershipReceipt,
  type StartedGive,
} from "@/components/settings/panels/host-overview-settings-card";
import { isHostScopeUsable } from "@/components/settings/host-scope/host-scope-status";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useAuthStore } from "@/stores/auth/auth-store";
import { giveNotFinishedLine } from "@/components/settings/panels/team-give-copy";
import {
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
import { answerCount } from "@/components/settings/move/answered-this-opening";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";

/**
 * One Environment row, read through the host named by the page.
 *
 * A failed read shows nothing. The row does not guess Personal or a team
 * from sandbox ownership: that binding is not this read.
 */
export function HostEnvironmentSection(props: {
  readonly scope: HostScope;
  readonly hostName: string;
  readonly shownFromRow: boolean;
}): ReactNode {
  const { scope } = props;
  const credentialStatus = useHostCredentialStatus(scope.hostId);
  const local = scope.host?.isLocalMachine ?? false;
  // A computer shown from its account row starts no read the wait did not.
  const { readOwner, receipt, onReturn } = useOwnershipReceipt(
    scope.client,
    scope.hostId,
    local && !props.shownFromRow,
  );
  const owner = local ? readOwner : (scope.host?.item?.owner ?? null);
  return (
    <>
      {credentialStatus === "team-unavailable" && owner?.kind !== "user" ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          This computer can't work for the team right now.
        </p>
      ) : null}
      <HostOverviewSettingsCardSlot
        client={scope.client}
        hostId={scope.hostId}
        hostName={props.hostName}
        owner={owner}
        isLocalMachine={scope.host?.isLocalMachine ?? false}
        usable={isHostScopeUsable(scope.status) && scope.client !== null}
        receipt={receipt}
        onReturn={onReturn}
        shownFromRow={props.shownFromRow}
      />
    </>
  );
}

/**
 * The give and claim receipt, held here because this section stays mounted
 * while the owner change restarts the computer and the card is away.
 */
function useOwnershipReceipt(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  readsOwner: boolean,
): {
  /** This section's own owner read; null while unread or not read. */
  readonly readOwner: HostOwnerPrincipal | null;
  readonly receipt: OwnershipReceipt;
  readonly onReturn: () => void;
} {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  // The card's own key: a receipt belongs to one computer and one sign-in.
  const holder = JSON.stringify([hostId, userId]);
  const [shown, setShown] = useState<HeldLine | null>(null);
  const [started, setStarted] = useState<HeldGive | null>(null);
  const startedGive = started?.holder === holder ? started : null;
  const giveStarted = startedGive !== null;
  const ownership = useHostOwnership(hostId, readsOwner || giveStarted);
  // A give whose dialog went with the card ends here, once an owner read
  // answered after its start names its team.
  if (
    startedGive !== null &&
    ownership.data?.owner.kind === "team" &&
    ownership.data.owner.id === startedGive.teamId &&
    ownership.dataUpdatedAt > startedGive.startedAt
  ) {
    setShown({ holder, line: startedGive.line });
    setStarted(null);
  }
  // A give that ended unfinished is over here; a dialog still open shows
  // the end itself, and one released leaves it to this section, once.
  const { ended, reread } = useGiveEndedUnfinished(client, startedGive);
  const [endedReleased, setEndedReleased] = useState<HeldGive | null>(null);
  if (ended !== null) {
    setStarted(null);
    if (!ended.send.watched) setEndedReleased(ended);
  }
  useEffect(() => {
    if (endedReleased !== null)
      toast.error(giveNotFinishedLine(endedReleased.teamLabel));
  }, [endedReleased]);
  const { refetch } = ownership;
  // When the host drops first, the dialog's ownership invalidation dies with it.
  const onReturn = useCallback(() => {
    if (giveStarted) void refetch();
  }, [giveStarted, refetch]);
  return {
    readOwner: ownership.data?.owner ?? null,
    receipt: {
      line: shown?.holder === holder ? shown.line : null,
      show: (line) => {
        setShown({ holder, line });
        setStarted(null);
      },
      giveSent: (give, answer) => {
        const sent: GiveSend = { watched: true };
        void answer.then((settled) => {
          if (settled.kind === "started")
            setStarted({
              ...give,
              holder,
              startedAt: Date.now(),
              attemptId: settled.attemptId,
              answersBefore: reread(),
              send: sent,
            });
          else if (
            !sent.watched &&
            (settled.kind === "not_finished" || settled.kind === "failed")
          )
            toast.error(settled.failure);
        });
        return () => {
          sent.watched = false;
        };
      },
    },
    onReturn,
  };
}

interface HeldLine {
  readonly holder: string;
  readonly line: string;
}

/**
 * One press's give, watched by its dialog until the dialog releases it; from
 * then on an end it would have shown is this section's to say.
 */
interface GiveSend {
  watched: boolean;
}

interface HeldGive extends StartedGive, HeldLine {
  readonly startedAt: number;
  readonly attemptId: string;
  /** The status answers taken before the start's own re-read. */
  readonly answersBefore: number;
  readonly send: GiveSend;
}

/**
 * `ended` is the started give once a status asked after its start shows its
 * attempt needing the person or replaced by another; null while it runs or is
 * done. A status naming no attempt says neither: the computer restarts as the
 * team's once the give is done. `reread` asks the status again, cancelling a
 * read sent before the start, and returns the answers taken before it.
 */
function useGiveEndedUnfinished(
  client: HostClient<HostRpcRegistry> | null,
  give: HeldGive | null,
): { readonly ended: HeldGive | null; readonly reread: () => number } {
  const entry = {
    cacheKeyIdentity: undefined,
    client,
    method: "environment.status",
    params: {},
  } as const;
  const status = useHostQuery<HostRpcRegistry, "environment.status">({
    ...entry,
    options: { enabled: give !== null, poll: true },
  });
  const queryClient = useQueryClient();
  const hash = useHostQueryEntryHash<HostRpcRegistry, "environment.status">(
    entry,
  );
  const answers = useSyncExternalStore(
    (onChange) => queryClient.getQueryCache().subscribe(onChange),
    () => answerCount(queryClient, hash),
  );
  const ended =
    give !== null &&
    answers > give.answersBefore &&
    attemptEndedUnfinished(status.data, give.attemptId)
      ? give
      : null;
  return {
    ended,
    reread: () => {
      const before = answerCount(queryClient, hash);
      void status.refetch().catch(ignoreError);
      return before;
    },
  };
}

function attemptEndedUnfinished(
  status: EnvironmentStatusResponseV13 | undefined,
  attemptId: string,
): boolean {
  const move = status?.move ?? null;
  if (move === null) return false;
  return move.attemptId !== attemptId || move.state === "needs_person";
}
