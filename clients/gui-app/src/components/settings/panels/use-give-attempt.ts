import { useState } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentMoveTarget,
  EnvironmentStatusResponseV13,
} from "@traycer/protocol/host/environment-schemas";
import {
  answerCount,
  useAnswerCount,
} from "@/components/settings/move/answered-this-opening";
import {
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import type { HostRpcRegistry } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";

/** The team a give hands the computer to. */
export interface GiveTeam {
  readonly environmentId: string;
  readonly teamId: string;
}

/**
 * A give being followed: its attempt, the status answers taken before its
 * start's own re-read, and the sign-in it began under, which an owner read is
 * asked on. `attemptId` is null when the start's answer was lost: the attempt
 * the status names as a give to `team` is then this one, and until it names
 * one the give may never have begun.
 */
export interface FollowedGive {
  readonly attemptId: string | null;
  readonly answersBefore: number;
  readonly team: GiveTeam;
  readonly auth: AuthService | null;
  readonly userId: string | null;
  readonly hostId: string | null;
}

/** What one owner read says of the give; `unread` decides nothing. */
type GiveOwnerVerdict = "team" | "other" | "unread";

type StatusMove = EnvironmentStatusResponseV13["move"];

export function givesToTeam(
  target: EnvironmentMoveTarget | null,
  team: GiveTeam,
): boolean {
  return (
    target?.kind === "team" &&
    target.environmentId === team.environmentId &&
    target.teamId === team.teamId
  );
}

async function readGiveOwner(
  give: FollowedGive | null,
): Promise<GiveOwnerVerdict> {
  if (give === null) return "unread";
  const { auth, userId, hostId, team } = give;
  if (auth === null || userId === null || hostId === null) return "unread";
  try {
    const era = auth.currentAuthEra();
    if (era.identity !== userId) return "unread";
    const result = await auth.readHostOwnership(hostId, era);
    if (result.kind !== "ok") return "unread";
    if (
      result.host.owner.kind === "team" &&
      result.host.owner.id === team.teamId
    )
      return "team";
    return "other";
  } catch {
    return "unread";
  }
}

/**
 * The status's own attempt of `give`. A lost start's attempt is the give to
 * this team a status asked since names, never one an earlier answer showed.
 */
function ownAttempt(
  give: FollowedGive | null,
  move: StatusMove,
  answeredSince: boolean,
): StatusMove {
  if (give === null || move === null) return null;
  const own =
    give.attemptId === null
      ? answeredSince && givesToTeam(move.target, give.team)
      : move.attemptId === give.attemptId;
  return own ? move : null;
}

/**
 * `give` with the attempt it is followed by, and the status's own record of
 * it. Once a status has shown a lost start's attempt, the give did begin, and
 * it is followed by that attempt from then on.
 */
function useFollowedAttempt(
  give: FollowedGive | null,
  move: StatusMove,
  answeredSince: boolean,
): { readonly followed: FollowedGive | null; readonly own: StatusMove } {
  const [shown, setShown] = useState<{
    readonly start: string;
    readonly attemptId: string;
  } | null>(null);
  const start = startKey(give);
  const followed =
    give !== null && give.attemptId === null && shown?.start === start
      ? { ...give, attemptId: shown.attemptId }
      : give;
  const own = ownAttempt(followed, move, answeredSince);
  if (followed !== null && followed.attemptId === null && own !== null)
    setShown({ start, attemptId: own.attemptId });
  return { followed, own };
}

/** One start: a give pressed again after it is another. */
function startKey(give: FollowedGive | null): string {
  return JSON.stringify([give?.attemptId ?? null, give?.answersBefore ?? null]);
}

function statusEntry(client: HostClient<HostRpcRegistry> | null) {
  return {
    cacheKeyIdentity: undefined,
    client,
    method: "environment.status",
    params: {},
  } as const;
}

/**
 * The status answers this computer's read had taken when the caller first
 * rendered: a give taken over from elsewhere counts its answers from here.
 */
export function useStatusAnswersAtMount(
  client: HostClient<HostRpcRegistry> | null,
): number {
  const queryClient = useQueryClient();
  const hash = useHostQueryEntryHash<HostRpcRegistry, "environment.status">(
    statusEntry(client),
  );
  const [start, setStart] = useState(() => ({
    hash,
    count: answerCount(queryClient, hash),
  }));
  if (start.hash !== hash)
    setStart({ hash, count: answerCount(queryClient, hash) });
  return start.hash === hash ? start.count : answerCount(queryClient, hash);
}

/**
 * The owner read asked once a status answer `overAt` no longer shows the
 * give's attempt. The first answer that names someone decides; a later status
 * answer asks again only while none has.
 */
function useOwnerAfterAttempt(
  give: FollowedGive | null,
  overAt: number | null,
): "team" | "other" | null {
  const attemptKey = startKey(give);
  const [decided, setDecided] = useState<{
    readonly attemptKey: string;
    readonly owner: "team" | "other";
  } | null>(null);
  const decidedHere = give !== null && decided?.attemptKey === attemptKey;
  const verdict = useQuery(
    queryOptions<GiveOwnerVerdict>({
      queryKey: authQueryKeys.hostOwnershipAfterGiveStatus({
        give,
        attemptKey,
        statusAnsweredAt: overAt,
      }),
      queryFn: () => readGiveOwner(give),
      // An owner read that could not answer is held as "unread"; it is read
      // again when the sign-in moves.
      meta: signInReadMeta<GiveOwnerVerdict>(
        give?.userId ?? null,
        (answer) => answer === "unread",
      ),
      enabled: overAt !== null && !decidedHere,
      retry: false,
      staleTime: Infinity,
      gcTime: 0,
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }),
  );
  const answered = overAt === null ? undefined : verdict.data;
  const named = answered === "team" || answered === "other" ? answered : null;
  if (give !== null && !decidedHere && named !== null)
    setDecided({ attemptKey, owner: named });
  return decidedHere ? decided.owner : named;
}

/** What the computer's records and the owner read say of a followed give. */
export interface GiveAttemptRecord {
  readonly given: boolean;
  /** An owner read begun after the attempt's record was gone named the team. */
  readonly confirmed: boolean;
  readonly ended: boolean;
  /** The start's answer was lost, no status has shown its attempt, and an owner read names someone else. */
  readonly notBegun: boolean;
  /** The start's answer was lost, and a status asked since shows no attempt of it. */
  readonly unseen: boolean;
  /** The give's attempt: the start's answer, or the one a status has shown. */
  readonly attemptId: string | null;
  /** Reads the status again, dropping a read sent before; returns the answers it had taken before. */
  reread: () => number;
}

/** The ending the status's record of the attempt and the owner read give it. */
function giveEnding(
  own: StatusMove,
  named: "team" | "other" | null,
  seen: boolean,
): Pick<GiveAttemptRecord, "given" | "confirmed" | "ended" | "notBegun"> {
  return {
    given: own?.state === "done" || named === "team",
    confirmed: named === "team",
    ended: own?.state === "needs_person" || (seen && named === "other"),
    notBegun: !seen && named === "other",
  };
}

/**
 * The give's attempt as the computer's own records say, for the give dialog,
 * the Overview's receipt and the app-wide watcher alike. Only a recorded
 * ending ends it:
 *
 * - the status shows the attempt `done`: given; `needs_person`: not finished;
 * - a status answered since the start that shows no attempt of this give (the
 *   computer cleared it at its change of hands, or another one replaced it)
 *   says the attempt is over, not how: an owner read begun after that answer
 *   decides. It names the team: given; anyone else: not finished, unless the
 *   start's answer was lost and no status has shown its attempt, when the
 *   give never began (`notBegun`).
 *
 * An unreadable status, a computer no longer listed, and an owner read that
 * does not answer conclude nothing; the next status answer asks again.
 *
 * `given` is the status's word, which the dialog confirms with its own owner
 * read; `confirmed` is an owner read's, which a surface without that read
 * shows the receipt on.
 */
export function useGiveAttempt(
  client: HostClient<HostRpcRegistry> | null,
  give: FollowedGive | null,
): GiveAttemptRecord {
  const entry = statusEntry(client);
  const status = useHostQuery<HostRpcRegistry, "environment.status">({
    ...entry,
    options: { enabled: give !== null, poll: true },
  });
  const queryClient = useQueryClient();
  const hash = useHostQueryEntryHash<HostRpcRegistry, "environment.status">(
    entry,
  );
  const answers = useAnswerCount(queryClient, hash);
  const answeredSince = give !== null && answers > give.answersBefore;
  const { followed, own } = useFollowedAttempt(
    give,
    status.data?.move ?? null,
    answeredSince,
  );
  const overAt =
    answeredSince && own === null && status.data !== undefined
      ? status.dataUpdatedAt
      : null;
  const named = useOwnerAfterAttempt(followed, overAt);
  const seen = followed?.attemptId !== null;
  return {
    ...giveEnding(own, named, seen),
    unseen: !seen && overAt !== null,
    attemptId: followed?.attemptId ?? null,
    reread: () => {
      const before = answerCount(queryClient, hash);
      void status.refetch().catch(ignoreError);
      return before;
    },
  };
}
