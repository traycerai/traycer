import { useHostCredentialStatus } from "@/hooks/host/use-host-credential-status";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
/** Docs: see ../SETTINGS.md (Host Overview's settings source). */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
import type { GiveAnswer } from "@/components/settings/panels/team-give-dialog";
import {
  useGiveAttempt,
  type GiveAttemptRecord,
  type FollowedGive,
} from "@/components/settings/panels/use-give-attempt";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";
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
  const auth = useHostBinding()?.auth ?? null;
  // A give whose dialog went with the card ends here: once an owner read
  // answered after its start names its team, or its own record ends it.
  // The status's `done` alone is not the receipt: an owner read confirms it.
  const attempt = useGiveAttempt(
    client,
    followedHeldGive(startedGive, { auth, userId, hostId }),
  );
  const { confirmed, attemptId, reread } = attempt;
  if (
    startedGive !== null &&
    (confirmed || ownerReadNamesTeam(ownership, startedGive))
  ) {
    setShown({ holder, line: startedGive.line });
    setStarted(null);
  }
  useHeldGiveEnding(startedGive, attempt, () => setStarted(null));
  useHandOverOnUnmount(
    { holder, hostId, userId, takesBack: readsOwner },
    withSeenAttempt(startedGive, attemptId),
    (handed) =>
      setStarted({
        ...handed,
        startedAt: Date.now(),
        answersBefore: reread(),
        send: { watched: false },
      }),
  );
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
      giveSent: (give, answer) =>
        followSentGive(answer, (attemptId, send) =>
          setStarted({
            ...give,
            holder,
            startedAt: Date.now(),
            attemptId,
            answersBefore: reread(),
            send,
          }),
        ),
    },
    onReturn,
  };
}

/**
 * One press's start answer. A start that answered, or whose answer was lost,
 * is followed (`follow`): the status's give to this team, or the owner read,
 * says how it went. An end the released dialog would have shown is said here.
 * Returns the dialog's release.
 */
function followSentGive(
  answer: Promise<GiveAnswer>,
  follow: (attemptId: string | null, send: GiveSend) => void,
): () => void {
  const sent: GiveSend = { watched: true };
  void answer.then((settled) => {
    switch (settled.kind) {
      case "started":
        follow(settled.attemptId, sent);
        return;
      case "unknown":
        follow(null, sent);
        return;
      case "not_finished":
      case "failed":
        if (!sent.watched) toast.error(settled.failure);
        return;
      case "not_awaiting":
      case "sign_in_changed":
        return;
    }
  });
  return () => {
    sent.watched = false;
  };
}

/** A lost start's give carries the attempt a status has shown since. */
function withSeenAttempt(
  give: HeldGive | null,
  attemptId: string | null,
): HeldGive | null {
  return give === null ? null : { ...give, attemptId };
}

function followedHeldGive(
  give: HeldGive | null,
  signIn: Pick<FollowedGive, "auth" | "userId" | "hostId">,
): FollowedGive | null {
  if (give === null) return null;
  return {
    attemptId: give.attemptId,
    answersBefore: give.answersBefore,
    team: { environmentId: give.environmentId, teamId: give.teamId },
    ...signIn,
  };
}

/**
 * A held give that ended unfinished, or whose lost start never began, is over
 * here. Only the first is said: by a dialog still open, or by this section,
 * once, for one released.
 */
function useHeldGiveEnding(
  give: HeldGive | null,
  attempt: Pick<GiveAttemptRecord, "ended" | "notBegun">,
  release: () => void,
): void {
  const [endedReleased, setEndedReleased] = useState<HeldGive | null>(null);
  if (give !== null && (attempt.ended || attempt.notBegun)) {
    release();
    if (attempt.ended && !give.send.watched) setEndedReleased(give);
  }
  useEffect(() => {
    if (endedReleased !== null)
      toast.error(giveNotFinishedLine(endedReleased.teamLabel));
  }, [endedReleased]);
}

/** An owner read answered since the give started names its team. */
function ownerReadNamesTeam(
  ownership: {
    readonly data: { readonly owner: HostOwnerPrincipal } | undefined;
    readonly dataUpdatedAt: number;
  },
  give: HeldGive,
): boolean {
  return (
    ownership.data?.owner.kind === "team" &&
    ownership.data.owner.id === give.teamId &&
    ownership.dataUpdatedAt > give.startedAt
  );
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
  readonly attemptId: string | null;
  readonly answersBefore: number;
  readonly startedAt: number;
  readonly send: GiveSend;
}

/**
 * A give still open when the card unmounts goes to the app-wide watcher,
 * which says its ending once; a card for the same computer and sign-in takes
 * it back when it mounts (`resume`), unless it reads no owner of its own (a
 * computer shown from its account row starts no read), which leaves it there.
 */
function useHandOverOnUnmount(
  card: {
    readonly holder: string;
    readonly hostId: string | null;
    readonly userId: string | null;
    readonly takesBack: boolean;
  },
  startedGive: HeldGive | null,
  resume: (handed: HandedGiveFields) => void,
): void {
  const open = useRef<HeldGive | null>(startedGive);
  const resumeRef = useRef(resume);
  useEffect(() => {
    open.current = startedGive;
    resumeRef.current = resume;
  });
  const { holder, hostId, userId, takesBack } = card;
  useEffect(() => {
    const handed = takesBack
      ? useHandedGivesStore.getState().take(holder)
      : null;
    if (handed !== null) resumeRef.current(handed);
    return () => {
      const give = open.current;
      if (give === null || hostId === null || userId === null) return;
      useHandedGivesStore.getState().hand({
        holder,
        hostId,
        userId,
        environmentId: give.environmentId,
        teamId: give.teamId,
        teamLabel: give.teamLabel,
        line: give.line,
        attemptId: give.attemptId,
      });
    };
  }, [holder, hostId, userId, takesBack]);
}

type HandedGiveFields = Pick<
  HeldGive,
  "holder" | "environmentId" | "teamId" | "teamLabel" | "line" | "attemptId"
>;
