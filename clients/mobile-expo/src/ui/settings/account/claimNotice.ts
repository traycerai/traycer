import { useEffect } from "react";
import { fetchClaimedComputers } from "@traycer-clients/shared/auth/claimed-computers";
import {
  readyRemoteSessionHostIds,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  claimedComputerSentence,
  claimNoticeKey,
  departedTeams,
  noticeTeamsOf,
  splitOwnClaims,
  teamComputersOf,
  type NoticeTeam,
} from "@/hooks/teams/claimed-computer-notice-model";
import {
  settleOwnClaims,
  takeClaimNotice,
  useClaimNoticesToldStore,
  useOwnClaimsStore,
} from "@/stores/hosts/claimed-computer-notice-store";
import type { ComputerClient } from "../../../client";
import { taskEnvironments } from "../../../live/directory/environments";
import { whileForeground } from "../../../live/directory/foreground";
import { hostDirectory } from "../../../live/directory/hosts";
import { onAccountLeft } from "../../auth/account-scope";
import { toast } from "../../shell/toast";

const RETRY_MS = 60_000;
/** A message stays 3 seconds, and the next one would replace it. */
const NEXT_MS = 3_500;

const waiting: string[] = [];
let saying: ReturnType<typeof setTimeout> | null = null;

function sayNext() {
  saying = null;
  const message = waiting.shift();
  if (message === undefined) return;
  toast({ message, symbol: "desktopcomputer" });
  saying = setTimeout(sayNext, NEXT_MS);
}

onAccountLeft(() => {
  waiting.length = 0;
});

/** Which computers each team has, and which of them this phone is reaching. */
interface Look {
  readonly listed: ReadonlyMap<string, string>;
  readonly connected: ReadonlySet<string>;
}

/** The teams whose claims are worth reading after `before` became `now`. */
export function teamsToAsk(
  before: Look,
  now: Look,
  teams: ReadonlyMap<string, NoticeTeam>,
): ReadonlySet<string> {
  const asked = new Set(departedTeams(before.listed, now.listed, teams));
  for (const [hostId, teamId] of [...before.listed, ...now.listed])
    if (before.connected.has(hostId) && !now.connected.has(hostId))
      asked.add(teamId);
  return asked;
}

/** Sign-ins whose teams have each been read once. */
const greeted = new WeakSet<AbortSignal>();

/**
 * Says when a teammate claims one of the teams' computers. A team's claims are
 * read at sign-in, and again when one of its computers leaves the list or
 * drops its connection, which is what a claim looks like from here.
 */
function watchClaims(computer: ComputerClient): () => void {
  const { accountReads: account, remote } = computer;
  if (account === undefined || remote === null) return () => undefined;
  const viewerId = remote.userId;
  const environments = taskEnvironments(computer);
  const hosts = hostDirectory(computer);
  const failed = new Set<string>();
  const newest = new Map<string, number>();
  let teams: ReadonlyMap<string, NoticeTeam> = new Map();
  let last: Look | null = null;
  let stopped = false;

  async function ask(teamId: string) {
    const team = teams.get(teamId);
    const bearer = account?.bearer() ?? null;
    if (account === undefined || team === undefined || bearer === null) return;
    const run = (newest.get(teamId) ?? 0) + 1;
    newest.set(teamId, run);
    failed.delete(teamId);
    const result = await fetchClaimedComputers(
      account.authnBaseUrl,
      bearer,
      team.environmentId,
      account.signal,
    );
    if (stopped || account.signal.aborted || newest.get(teamId) !== run) return;
    if (result.kind === "ok") {
      const mine = (useOwnClaimsStore.getState().byViewer[viewerId] ?? [])
        .filter((claim) => claim.environmentId === team.environmentId)
        .map((claim) => claim.hostId);
      const { own, teammates } = splitOwnClaims(result.claims, new Set(mine));
      for (const claim of own)
        useClaimNoticesToldStore
          .getState()
          .markSeen(viewerId, claimNoticeKey(claim));
      settleOwnClaims(viewerId, team.environmentId);
      for (const claim of teammates)
        if (takeClaimNotice(viewerId, claimNoticeKey(claim)))
          waiting.push(
            claimedComputerSentence(claim.claimantName, team.teamName),
          );
      if (saying === null) sayNext();
    } else if (result.kind !== "not-found") failed.add(teamId);
  }

  function readTeams() {
    const { answered, directory } = environments.get();
    if (!answered || account === undefined) return;
    teams = noticeTeamsOf({ environments: [...directory] });
    if (greeted.has(account.signal)) return;
    greeted.add(account.signal);
    for (const teamId of teams.keys()) void ask(teamId);
  }

  function look() {
    const { hosts: rows, status } = hosts.getSnapshot();
    if (status !== "ready") return;
    const now: Look = {
      listed: teamComputersOf({
        hosts: rows.flatMap(({ item }) => (item === null ? [] : [item])),
      }),
      connected: readyRemoteSessionHostIds(),
    };
    const before = last;
    last = now;
    if (before === null) return;
    for (const teamId of teamsToAsk(before, now, teams)) void ask(teamId);
  }

  const stops = [
    environments.subscribe(readTeams),
    hosts.subscribe(look),
    subscribeRemoteSessionReadiness(look),
    // The person's own claim is no news: reading its team marks it as told.
    useOwnClaimsStore.subscribe(({ byViewer }, { byViewer: before }) => {
      const mine = byViewer[viewerId] ?? [];
      if (mine.length <= (before[viewerId]?.length ?? 0)) return;
      for (const [teamId, { environmentId }] of teams)
        if (mine.some((claim) => claim.environmentId === environmentId))
          void ask(teamId);
    }),
    whileForeground(() => {
      for (const teamId of failed) void ask(teamId);
    }, RETRY_MS),
  ];
  readTeams();
  look();
  return () => {
    stopped = true;
    for (const stop of stops) stop();
  };
}

/** Mounted once while someone is signed in. */
export function ClaimNotices({ computer }: { computer: ComputerClient }) {
  useEffect(() => watchClaims(computer), [computer]);
  return null;
}
