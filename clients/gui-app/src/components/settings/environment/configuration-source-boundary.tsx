import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { EnvironmentInvitation } from "@traycer/protocol/host/environment/contracts";
import {
  ConfigurationSourceContext,
  canManageTeamProviderAccounts,
  configurationRoleOf,
  mayChangeConfiguration,
  personalReadOnlyOnTeamComputer,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { seeButNotChangeLine } from "@/components/settings/members/copy";
import { InviteAcceptDialog } from "@/components/settings/members/invite-accept-dialog";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { Button } from "@/components/ui/button";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  cancelEnvironmentInvitationReads,
  useEnvironmentInvitationsEntryHash,
  useEnvironmentInvitationsQuery,
} from "@/hooks/environment/use-environment-invitations";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { TeamReadFailed } from "./team-read-failed";
import { useConfigurationRevision } from "@/hooks/environment/use-configuration-revision";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  usePhysicalHostOwnership,
  useWindowHostOwnership,
} from "@/hooks/environment/use-window-host-is-team-computer";

/**
 * The team isn't in the person's memberships. One this window never read the
 * name of, such as a link's, may be a team they were never in.
 */
function notInLine(teamName: string | null): string {
  return teamName === null
    ? "You're not in that environment."
    : `You're no longer in ${teamName}.`;
}

/**
 * One toast per team the person is removed from. The removal unmounts the page
 * it happened on — the selection moves, and the frame is keyed by it — so the
 * id is the team's rather than the page's: a remount, another window's render
 * or a re-read of the same removal raises it once. A later removal from the
 * same team is a new one, and the list carries the team again in between.
 */
function leftToastId(environmentId: string): string {
  return `environment-left:${environmentId}`;
}

/**
 * A question the invitations read has answered: which membership answer it was
 * asked for, and which cache ENTRY answered it. Both have to still hold for the
 * answer to be evidence about what the page is rendering now.
 *
 * The entry and not the read as a whole, because the read holds one entry per
 * sign-in and viewer: a question certified while one entry served would
 * otherwise survive a move to another, and that entry's stale list would be
 * read as the answer to a question it predates.
 */
interface AnsweredQuestion {
  readonly listedAt: number;
  readonly entryHash: string;
}

/**
 * The team invited them instead, so its settings are an Accept away. A
 * viewer's invitation promises reading them and nothing more.
 */
function invitedInsteadLine(invitation: EnvironmentInvitation): string {
  const lead = `You're invited to ${invitation.teamName}. Accept to see`;
  return invitation.role === "admin" || invitation.role === "editor"
    ? `${lead} and change its settings.`
    : `${lead} its settings.`;
}

/**
 * A configuration this window cannot name: a pick made on another computer, or
 * Personal's own id gone from the list. Nothing is claimed about a removal
 * from a team the app never saw the person in.
 */
const CONFIGURATION_UNAVAILABLE = "These settings are no longer available.";

/** The configuration a cloud-read page shows: a team's, or Personal. */
export type CloudConfigurationTarget =
  | { readonly kind: "team"; readonly environmentId: string }
  | { readonly kind: "personal" };

function useConfigurationTarget(target: CloudConfigurationTarget) {
  const list = useEnvironmentListQuery(
    target.kind === "personal" ? "personal" : true,
  );
  const descriptor = environmentReadData(list)?.environments.find((entry) =>
    target.kind === "team"
      ? entry.environmentId === target.environmentId &&
        entry.ownerKind === "organization"
      : entry.ownerKind === "user",
  );
  return { list, descriptor };
}

/**
 * Pages read `target` from the cloud. Nothing mounts with the host source
 * while its descriptor loads, so a team or Personal page never falls through
 * to the window host's own values.
 *
 * The boundary is also the one place that knows the picked configuration is
 * gone — a removal takes the team out of `environment.list` — and the one
 * place every cloud-read page passes through, so the removal line, the
 * invitation line and a viewer's standing line are said here once rather than
 * on each page.
 */
export function ConfigurationSourceBoundary(props: {
  readonly target: CloudConfigurationTarget;
  /**
   * The page this boundary wraps; Providers adds its account controls.
   * `null` where the caller is not a page of the Environment group.
   */
  readonly section: SettingsSectionId | null;
  readonly children: ReactNode;
}): ReactNode {
  const { target } = props;
  const viewerId = useCloudChatViewerId();
  // Until the registry answers, Personal stays read-only as on a team's
  // computer.
  const windowOwnership = useWindowHostOwnership();
  const physicalOwnership = usePhysicalHostOwnership();
  const ownership =
    props.section === "permissions" || props.section === "fallback"
      ? physicalOwnership
      : windowOwnership;
  const onTeamComputer = ownership !== "not-team";
  const registryPending = useRegisteredHosts().isPending;
  const ownershipPending = ownership === "unknown" && registryPending;
  const { list, descriptor } = useConfigurationTarget(target);
  const listFailed = list.isError;
  const source = useMemo<ConfigurationSource>(() => {
    if (descriptor === undefined) return { kind: "host" };
    const configuration = descriptor.ownerKind === "user" ? "personal" : "team";
    return {
      kind: "pool",
      configuration,
      environmentId: descriptor.environmentId,
      roomId: descriptor.roomId,
      providerHandle: descriptor.providerHandle,
      // A failed re-read makes a team role unknown, whatever an earlier answer said.
      effectiveRole:
        listFailed && configuration === "team"
          ? null
          : configurationRoleOf(descriptor),
      transportReadOnly: personalReadOnlyOnTeamComputer(
        configuration,
        onTeamComputer,
      ),
    };
  }, [descriptor, listFailed, onTeamComputer]);
  useConfigurationRevision(descriptor?.environmentId ?? null, target.kind);
  const gone = useGoneConfiguration({
    target,
    listed:
      target.kind === "team" && descriptor !== undefined
        ? descriptor.label
        : null,
    settled: !list.isPending && !list.isError,
    // The answer that raises the question, so the answer that settles it can
    // be held to being no older.
    listedAt: list.dataUpdatedAt,
  });

  if (descriptor === undefined) {
    if (list.isPending) {
      return <SettingsPageLoading />;
    }
    if (list.isError) {
      return (
        <div className="p-5">
          <TeamReadFailed
            message="Couldn't read these settings."
            onRetry={() => void list.refetch()}
          />
        </div>
      );
    }
    if (gone.invitation !== null) {
      return (
        <div className="p-5">
          <InvitedInstead invitation={gone.invitation} />
        </div>
      );
    }
    // The named removal is said as a toast, because the selection moves and
    // this page goes with it; what is left to say is that this page cannot be
    // read, for the frame it still owns.
    return (
      <div className="p-5">
        <p role="status" className="text-ui-sm text-muted-foreground">
          {CONFIGURATION_UNAVAILABLE}
        </p>
      </div>
    );
  }
  const lines = authorityLinesOf(
    source,
    props.section,
    { failed: listFailed, ownershipPending },
    descriptor.label,
  );
  return (
    <ConfigurationSourceContext.Provider
      key={JSON.stringify([viewerId, descriptor.environmentId])}
      value={source}
    >
      {/* A page as tall as the pane gives up the line's height, not its foot. */}
      <div className="flex h-full flex-col">
        {lines.readFailed ? (
          <div className="shrink-0 px-5 pt-5">
            <TeamReadFailed
              message="Couldn't read these settings."
              onRetry={() => void list.refetch()}
            />
          </div>
        ) : null}
        {lines.above === null ? null : (
          <p className="shrink-0 px-5 pt-5 text-ui-sm text-muted-foreground">
            {lines.above}
          </p>
        )}
        <div className="min-h-0 flex-1">{props.children}</div>
      </div>
    </ConfigurationSourceContext.Provider>
  );
}

/**
 * What the boundary says about a configuration the person may not change.
 * `readFailed`: a failed re-read made a team role unknown, which is said with
 * its Retry, not as a claim that the person can only see; writes stay fenced
 * until the role is read again. Otherwise the read-only line is drawn above
 * pages whose controls follow the configuration role. Skills uses the store's
 * authority instead.
 */
interface AuthorityLines {
  readonly readFailed: boolean;
  readonly above: string | null;
}

function authorityLinesOf(
  source: ConfigurationSource,
  section: SettingsSectionId | null,
  read: {
    /** The configuration list's last re-read failed. */
    readonly failed: boolean;
    /** Whether this computer is a team's is still being read. */
    readonly ownershipPending: boolean;
  },
  label: string,
): AuthorityLines {
  const none = { readFailed: false, above: null };
  if (source.kind !== "pool") return none;
  if (section === "providers" && canManageTeamProviderAccounts(source))
    return none;
  if (mayChangeConfiguration(source.effectiveRole) && !source.transportReadOnly)
    return none;
  if (read.failed && source.configuration === "team")
    return { ...none, readFailed: true };
  if (section === "skills") return none;
  // Personal is read-only until that is known, but nobody has said it is.
  if (read.ownershipPending && source.configuration === "personal") return none;
  return { ...none, above: seeButNotChangeLine(label) };
}

/** The invitation a picked team has, where it is a team and has one. */
function invitationFor(
  environmentId: string | null,
  invitations: readonly EnvironmentInvitation[],
): EnvironmentInvitation | null {
  if (environmentId === null) return null;
  return (
    invitations.find((entry) => entry.environmentId === environmentId) ?? null
  );
}

/** A label the page read, and the configuration it named. */
type ReadLabel = {
  readonly environmentId: string;
  readonly label: string;
};

/** The remembered label, where it still names the configuration on screen. */
function labelOf(
  remembered: ReadLabel | null,
  environmentId: string | null,
): string | null {
  if (remembered === null || environmentId === null) return null;
  return remembered.environmentId === environmentId ? remembered.label : null;
}

/**
 * The label to remember from this render, or `null` to keep the one held. It
 * carries the configuration it names, so a label read for one team can never
 * be spoken about another.
 */
function labelToRemember(
  remembered: ReadLabel | null,
  environmentId: string | null,
  listed: string | null,
): ReadLabel | null {
  if (listed === null || environmentId === null) return null;
  if (
    remembered !== null &&
    remembered.environmentId === environmentId &&
    remembered.label === listed
  )
    return null;
  return { environmentId, label: listed };
}

/**
 * The gone-team rule for a team pick on a page that mounts no configuration
 * boundary (outside the Environment group): the same removal, invitation and
 * toast, so a pick restored onto a team the person has left does not wait
 * for an Environment page to turn into Personal.
 */
export function GoneTeamPickUpkeep(props: {
  readonly environmentId: string;
}): ReactNode {
  const { environmentId } = props;
  const list = useEnvironmentListQuery(true);
  const descriptor = environmentReadData(list)?.environments.find(
    (entry) =>
      entry.environmentId === environmentId &&
      entry.ownerKind === "organization",
  );
  const target = useMemo<CloudConfigurationTarget>(
    () => ({ kind: "team", environmentId }),
    [environmentId],
  );
  useGoneConfiguration({
    target,
    listed: descriptor?.label ?? null,
    settled: !list.isPending && !list.isError,
    listedAt: list.dataUpdatedAt,
  });
  return null;
}

/**
 * The team the page was showing, once the list no longer carries it. A removal
 * moves the selection to Personal, because a dead team leaves every page and
 * the picker's trigger reading an id nothing can name — and that move unmounts
 * this page, since the frame is keyed by the selection. So the removal is said
 * as a toast, which outlives the page it happened on, and nothing here is
 * carried across the move. An invitation is not a membership: the selection
 * stays, so the trigger and the Review go on naming the same team.
 */
function useGoneConfiguration(input: {
  readonly target: CloudConfigurationTarget;
  /** The picked configuration's label while the list carries it. */
  readonly listed: string | null;
  readonly settled: boolean;
  /** When the membership list that no longer carries it was answered. */
  readonly listedAt: number;
}): { readonly invitation: EnvironmentInvitation | null } {
  const { target, listed, settled, listedAt } = input;
  const invitations = useEnvironmentInvitationsQuery();
  const entryHash = useEnvironmentInvitationsEntryHash();
  const setPickUnprompted = useSettingsEnvironmentPickStore(
    (state) => state.setPickUnprompted,
  );
  // A removed team is in no list, so the label this page read a moment ago is
  // the only thing left that can name it.
  const [read, setRead] = useState<ReadLabel | null>(null);
  const environmentId = target.kind === "team" ? target.environmentId : null;
  const invitation = invitationFor(
    environmentId,
    invitations.data?.invitations ?? [],
  );
  const queryClient = useQueryClient();
  const { refetch: readInvitations } = invitations;
  const absent = settled && listed === null && environmentId !== null;

  // The membership answer this page has to ask about, or `null` where it has
  // none: one question per answer, and only once the list stops carrying the
  // team. The read is account-wide and nothing else has reason to refresh it.
  const question = absent ? listedAt : null;
  // The question that has been answered, once one has — named by the
  // membership answer it was asked for AND the entry that answered it, because
  // an answer is only evidence about the entry it landed in.
  const [answeredQuestion, setAnsweredQuestion] =
    useState<AnsweredQuestion | null>(null);

  // Asks, and watches for the answer. Three plausible ways of recognising that
  // answer are wrong, and the fourth looks like overkill until you know why.
  //
  // NOT the promise `readInvitations` hands back. It resolves with the
  // OBSERVER's state, not with this request's outcome: `QueryObserver.fetch`
  // swallows the rejection and returns `#currentResult`, so a request killed by
  // anything else with a REVERTING cancel — another page asking its own
  // question, a sweep, anything through `cancelQueries` — resolves it with the
  // answer already in cache and `isSuccess` true. That is the answer from
  // before the question. (A caller cancelling through
  // `refetch({ cancelRefetch: true })` cancels silently and is handed the
  // replacement's result, so it is not the hazard.)
  //
  // NOT `dataUpdatedAt` moving. It is `Date.now()` stamped on every success, so
  // an ask and its reply inside one millisecond are indistinguishable on it and
  // the comparison reads a confirmed answer as no answer — which a warm answer
  // produces, and nothing recovers from, because a page that cannot be read
  // writes nothing and so has no next membership answer to ask again on.
  //
  // NOT a count across every invitations entry. That credits an answer the
  // page is not reading at all, because the read holds one entry per sign-in
  // and viewer: the question stays certified while the data under it changes,
  // and the entry moved TO has a cached list predating the question entirely.
  //
  // It is the answer count of the one entry the page is reading, held against
  // that ENTRY's identity — which comes from the same options the read is made
  // with, so the identity and the data it names move in the same render. The
  // count cannot tie and a failure does not raise it; the identity is what keeps
  // the evidence and the data the same read, and it has to be checked where the
  // removal is decided — during the render — because no write from inside an
  // effect can reach a decision already made.
  useEffect(() => {
    if (question === null) return;
    // Cancelled and asked in one step, with nothing awaited in between: the
    // cancel marks every retryer rejected before the read below looks at
    // them, so the read starts a request of its own instead of JOINING one
    // whose reply can carry a snapshot from before the membership answer —
    // and no observer is left sitting between a cancelled read and its
    // replacement.
    //
    // The baseline is sampled HERE, between the two, and that is the only
    // place it is true: the cancel is synchronous, so at this instant nothing
    // is in flight. A read already in flight that resolves between the render
    // and this line increments the count BEFORE the sample, which moves the
    // baseline instead of clearing it — and a cancel could not have undone it,
    // which is why the sample cannot be taken during the render that asks.
    //
    // The answer is watched for rather than read off a render, because the
    // cache is an external system and the answer is an event in it.
    cancelEnvironmentInvitationReads(queryClient);
    const cache = queryClient.getQueryCache();
    const asked = cache.get(entryHash)?.state.dataUpdateCount ?? 0;
    // Built once per run rather than per event, so a second qualifying event
    // sets the value already held and React stops there. The deps below are
    // exactly what it names, so one object per run is one per distinct answer.
    const answer: AnsweredQuestion = { listedAt: question, entryHash };
    // One comparison per cache event, and the cache notifies on every action of
    // every query in the app. Nothing is re-resolved here: when the entry this
    // page reads changes, `entryHash` changes with it, so this effect is torn
    // down and asks the new entry its own question — and `answered` below has
    // already stopped holding, during the render, which is where it matters.
    const watching = cache.subscribe((event) => {
      if (event.query.queryHash !== entryHash) return;
      if (event.query.state.dataUpdateCount > asked)
        setAnsweredQuestion(answer);
    });
    void readInvitations({ cancelRefetch: true });
    return watching;
  }, [question, entryHash, queryClient, readInvitations]);

  // Answered once the read has answered AGAIN since the question went out.
  // With nothing in flight at the sample, a later answer can only come from a
  // request made after the membership answer — the provenance no stamp carries
  // on its own, and the reason the cancel above is load-bearing rather than
  // tidiness. A read that fails does not count as an answer, so a failing read
  // ends the asking rather than confirming a removal.
  //
  // The question is named by the membership answer it was asked for, so one
  // answered for an EARLIER membership answer says nothing about this one —
  // and by the ENTRY that answered it, so an answer stops being evidence the
  // moment the page starts rendering a different entry's data.
  const answered =
    answeredQuestion !== null &&
    answeredQuestion.listedAt === listedAt &&
    answeredQuestion.entryHash === entryHash;

  // The team that is gone, where one is. Nothing is gone until the read asked
  // for this answer has answered: an invitation the page could not read is
  // not "no longer in", and neither is one it has not asked about yet. A
  // removal claimed on either would move the selection off a team the person
  // is about to be told they can rejoin. The page says it cannot be read
  // meanwhile, and the selection stays where the person put it.
  //
  // What that leaves is an invitation the server had not written when it
  // answered this question — one that lands after the request went out. It
  // cannot be in the reply, so a re-invitation inside that window reads as a
  // plain removal: the toast names the team, the selection moves to Personal,
  // and the Accept this page would have offered is not offered. The offer
  // returns without a reload, from the environment picker, bounded by that
  // read's own staleness: the invitations read sets no `staleTime`, so it
  // takes the app's 60s default, and `TeamRows` lives in
  // the picker's dropdown content, which mounts afresh on each open. An open
  // within 60s of the racing reply is served that reply from cache and shows
  // the same list; the first open after that reads invitations again, and the
  // team is a row there, marked `invited`, carrying the same Review that opens
  // `InviteAcceptDialog`.
  const goneId =
    absent && answered && invitation === null ? environmentId : null;

  // Captured while rendering, as the members page captures its settled read,
  // so the name is already in hand on the render that finds the team gone.
  const remembered = labelToRemember(read, environmentId, listed);
  if (remembered !== null) setRead(remembered);
  const label = labelOf(remembered ?? read, environmentId);

  useEffect(() => {
    if (goneId === null) return;
    // Said before the selection moves.
    toast(notInLine(label), { id: leftToastId(goneId) });
    // The selection is a store every page and the picker's trigger read, so
    // it moves after the render that found the team gone, never during it. It
    // moves whether or not the team can be named: no page can read it. The
    // surface stays where the person is; its page answers for Personal. Only
    // while the gone team is still the pick: a newer pick is left alone.
    const current = useSettingsEnvironmentPickStore.getState().pick;
    if (current?.kind === "team" && current.environmentId === goneId) {
      setPickUnprompted(PERSONAL_PICK);
    }
  }, [goneId, label, setPickUnprompted]);

  return { invitation };
}

/** The team invited the person back: its grant and Accept are one press away. */
function InvitedInstead(props: {
  readonly invitation: EnvironmentInvitation;
}): ReactNode {
  const [reviewing, setReviewing] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="status" className="text-ui-sm text-muted-foreground">
        {invitedInsteadLine(props.invitation)}
      </p>
      <Button
        type="button"
        variant="link"
        size="inline"
        onClick={() => setReviewing(true)}
      >
        Review
      </Button>
      <InviteAcceptDialog
        invitation={reviewing ? props.invitation : null}
        onClose={() => setReviewing(false)}
        onAccepted={() => setReviewing(false)}
      />
    </div>
  );
}
