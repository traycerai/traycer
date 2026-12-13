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
import { GiveUnderWayDialog } from "@/components/settings/panels/give-under-way-dialog";
import {
  HostOverviewSettingsCardSlot,
  type CardGive,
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
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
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
  const { readOwner, receipt, onReturn, met } = useOwnershipReceipt(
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
        sandboxHost={scope.host?.sandbox ? scope.host : null}
        client={scope.client}
        hostId={scope.hostId}
        hostName={props.hostName}
        owner={owner}
        isLocalMachine={local}
        usable={isHostScopeUsable(scope.status) && scope.client !== null}
        receipt={receipt}
        onReturn={onReturn}
        shownFromRow={props.shownFromRow}
      />
      {met.shown === null || met.shown.phase === "not_finished" ? null : (
        <GiveUnderWayDialog
          hostName={props.hostName}
          teamLabel={met.shown.give.teamLabel}
          given={met.shown.phase === "given"}
          onClose={met.close}
        />
      )}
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
  readonly met: {
    readonly shown: MetGive | null;
    readonly close: () => void;
  };
} {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  // The card's own key: a receipt belongs to one computer and one sign-in.
  const holder = JSON.stringify([hostId, userId]);
  const [shown, setShown] = useState<HeldLine | null>(null);
  const [started, setStarted] = useState<HeldGive | null>(null);
  const [last, setLast] = useState<EndedGive | null>(null);
  const met = useMetGive(holder);
  const startedGive = started?.holder === holder ? started : null;
  const giveStarted = startedGive !== null;
  const ownership = useHostOwnership(hostId, readsOwner || giveStarted);
  const binding = useHostBinding();
  // A give whose dialog went with the card ends here: once an owner read
  // answered after its start names its team, or its own record ends it.
  // The status's `done` alone is not the receipt: an owner read confirms it.
  const attempt = useGiveAttempt(
    client,
    followedHeldGive(startedGive, {
      auth: binding?.auth ?? null,
      userId,
      hostId,
    }),
  );
  const { attemptId, reread } = attempt;
  const endGive = (give: HeldGive, end: GiveEnding): void => {
    if (end === "given") setShown({ holder, line: give.line });
    setLast({
      give: { ...give, attemptId },
      ending: end,
      say: !met.end(end) && give.send?.watched === false,
    });
  };
  const ending = giveEnding(startedGive, attempt, ownership);
  if (startedGive !== null && ending !== null) {
    setStarted(null);
    // A lost start that never began is over here too, and says nothing.
    if (ending !== "not_begun") endGive(startedGive, ending);
  }
  const heldGive = (
    give: StartedGive,
    heldAttemptId: string | null,
    send: GiveSend | null,
  ): HeldGive => ({
    ...give,
    holder,
    startedAt: Date.now(),
    attemptId: heldAttemptId,
    answersBefore: reread(),
    send,
  });
  const follow = (give: HeldGive): void => {
    setLast(null);
    setStarted(give);
  };
  useHandOverOnUnmount(
    { holder, hostId, userId, takesBack: readsOwner },
    withSeenAttempt(startedGive, attemptId),
    (handed) => follow(heldGive(handed, handed.attemptId, { watched: false })),
  );
  useEffect(() => {
    if (last?.ending === "not_finished" && last.say)
      toast.error(giveNotFinishedLine(last.give.teamLabel));
  }, [last]);
  const { refetch } = ownership;
  useOwnerReadAgain({
    last,
    doneGive: attempt.given ? startedGive : null,
    ownership,
    binding,
  });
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
        setLast(null);
      },
      giveSent: (give, answer) =>
        followSentGive(answer, (sentAttemptId, send) =>
          follow(heldGive(give, sentAttemptId, send)),
        ),
      give: cardGive(withSeenAttempt(startedGive, attemptId), last, holder),
      attemptSeen: (seenAttemptId, give) => {
        if (last?.ending === "not_finished") setLast(null);
        // A lost start no status has shown does not hold the place of one it
        // has, and a status behind the owner read still shows a given one.
        if (
          give !== null &&
          (startedGive === null || attempt.unseen) &&
          seenAttemptId !== last?.give.attemptId
        ) {
          const seen = heldGive(give, seenAttemptId, null);
          // A give dialog can meet the same give on the same status answer: the
          // one it met keeps its place.
          setStarted((current) => (current === started ? seen : current));
        }
      },
      giveMet: (give, metAttemptId) => {
        met.meet(give);
        // Once its dialog here is closed, its ending is this section's to say.
        if (startedGive !== null && attemptId === metAttemptId)
          setStarted({ ...startedGive, send: { watched: false } });
        else follow(heldGive(give, metAttemptId, { watched: false }));
      },
      askAgain: met.askAgain,
      askedAgain: met.close,
    },
    onReturn,
    met,
  };
}

/** How the followed give ended, once it has. */
function giveEnding(
  give: HeldGive | null,
  attempt: Pick<GiveAttemptRecord, "confirmed" | "ended" | "notBegun">,
  ownership: OwnerRead,
): GiveEnding | "not_begun" | null {
  if (give === null) return null;
  if (attempt.confirmed || ownerReadNamesTeam(ownership, give)) return "given";
  if (attempt.notBegun) return "not_begun";
  return attempt.ended ? "not_finished" : null;
}

/** The followed give once its attempt is known, or the last one while it stands unfinished. */
function cardGive(
  followed: HeldGive | null,
  last: EndedGive | null,
  holder: string,
): CardGive | null {
  if (followed !== null)
    return followed.attemptId === null
      ? null
      : { kind: "giving", teamLabel: followed.teamLabel };
  return last?.ending === "not_finished" && last.give.holder === holder
    ? { kind: "not_finished", teamLabel: last.give.teamLabel }
    : null;
}

/** The give a give dialog met, shown in that dialog's place until it is closed. */
function useMetGive(holder: string): {
  readonly shown: MetGive | null;
  /** Its team's environment, once it ended unfinished while shown. */
  readonly askAgain: string | null;
  readonly meet: (give: StartedGive) => void;
  /** Shows how the give ended; false when none is shown. */
  readonly end: (ending: GiveEnding) => boolean;
  readonly close: () => void;
} {
  const [met, setMet] = useState<MetGive | null>(null);
  const shown = met?.holder === holder ? met : null;
  const close = useCallback(() => setMet(null), []);
  return {
    shown,
    askAgain: shown?.phase === "not_finished" ? shown.give.environmentId : null,
    meet: (give) => setMet({ holder, give, phase: "giving" }),
    end: (phase) => {
      if (shown === null) return false;
      setMet({ ...shown, phase });
      return true;
    },
    close,
  };
}

/**
 * Reads again what the card draws the owner from, for a give no dialog here
 * confirms: once the status says `done`, and once the give is known given by
 * another read than the card's own.
 */
function useOwnerReadAgain(facts: {
  readonly last: EndedGive | null;
  /** The followed give, once the status says it is done. */
  readonly doneGive: HeldGive | null;
  readonly ownership: OwnerRead & { readonly refetch: () => Promise<unknown> };
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
}): void {
  const { last, doneGive, ownership } = facts;
  const { refetch } = ownership;
  const directory = facts.binding?.directory ?? null;
  // A dialog that watches its give confirms the status's `done` itself.
  const doneUnwatched = doneGive !== null && doneGive.send?.watched !== true;
  useEffect(() => {
    if (doneUnwatched) void refetch();
  }, [doneUnwatched, refetch]);
  const given = last?.ending === "given";
  useEffect(() => {
    if (given) void directory?.refresh();
  }, [given, directory]);
  const ownerBehind = given && ownership.data?.owner.kind !== "team";
  useEffect(() => {
    if (ownerBehind) void refetch();
  }, [ownerBehind, refetch]);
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

interface OwnerRead {
  readonly data: { readonly owner: HostOwnerPrincipal } | undefined;
  readonly dataUpdatedAt: number;
}

/** An owner read answered since the give started names its team. */
function ownerReadNamesTeam(ownership: OwnerRead, give: HeldGive): boolean {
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
  /** Null for a give this window only saw under way: no dialog here to say its end for. */
  readonly send: GiveSend | null;
}

type GiveEnding = "given" | "not_finished";

/** The last give this section followed to its end. */
interface EndedGive {
  readonly give: HeldGive;
  readonly ending: GiveEnding;
  /** No dialog here shows an unfinished end: it is said once. */
  readonly say: boolean;
}

interface MetGive {
  readonly holder: string;
  readonly give: StartedGive;
  readonly phase: "giving" | GiveEnding;
}

/**
 * A give still open when the card unmounts goes to the app-wide watcher,
 * which says an unfinished ending once, unless this window only saw it under
 * way, which says nothing; a card for the same computer and sign-in takes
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
      if (give === null || give.send === null) return;
      if (hostId === null || userId === null) return;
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
