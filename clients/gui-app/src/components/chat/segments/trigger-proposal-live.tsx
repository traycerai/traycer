import {
  setupApprovalFailure,
  setupApprovalLabel,
} from "./setup-approval-label";
import { AskTriggerAgain } from "./ask-again";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { githubChoiceMatches } from "@/hooks/environment/use-github-connect";
import { use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CONNECTOR_SET_UP_ACTION,
  setUpIsPerAccount,
  type ConnectorBindingDetails,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import {
  openBotTriggers,
  type ProposedStart,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useCanOpenBotSettings } from "@/components/task-bots/chat-rows";
import { useBotConnectorRight } from "@/components/task-bots/bot-channels/use-bot-mentions";
import { AskAdminLine } from "@/components/task-bots/bot-triggers/ask-admin-line";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  refreshBotConnectorReads,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { triggerServiceUnread } from "@/hooks/bot-triggers/bindings-cache";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import { useBotStanding } from "@/hooks/bot-triggers/use-bot-standing";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { cn } from "@/lib/utils";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
  isConnectorServiceRead,
} from "@/lib/query-keys";
import { OFFER_BY_RIGHT, offerOfBoth, type Offer } from "./answer-offer";
import { OfferedButton } from "./offered-button";
import { REQUEST_PROPOSAL_TARGET } from "./request-look";
import type { RenderProposalRequest } from "./request-shell";
import { editedTriggerText, proposalFindUnitId } from "./proposal-card-text";
import {
  TriggerFrame,
  TriggerProposalCard,
  DeclineProposal,
  type TriggerProposalCardProps,
} from "./trigger-proposal-card";
import {
  NEW_PROPOSAL_NEEDED,
  proposedEventLabel,
  REPLACED,
  resumesTrigger,
  SCOPE_UNAVAILABLE,
  triggerProposalView,
  type ProposalView,
  type ProposedAccount,
} from "./trigger-proposal-policy";
import {
  TriggerProposalContext,
  useCanEditProposals,
  type TriggerProposalSession,
  type ProposalConfirmation,
} from "./trigger-proposal-context";
import {
  proposedPlaces,
  proposedRow,
  proposedRowWords,
  replacedWhenAsked,
  rowProvider,
  type TriggerRow,
} from "./trigger-row-words";
import { TriggerWatchCard, type WatchedRow } from "./trigger-watch-card";
import { useTriggerRowWords } from "./use-trigger-row-words";

interface CardProps {
  readonly renderRequest?: RenderProposalRequest | undefined;
  readonly blockId: string;
  readonly proposal: TriggerProposalStamp;
}

export function TriggerProposalLive(props: CardProps) {
  const session = use(TriggerProposalContext);
  const canEdit = useCanEditProposals();
  if (props.proposal.dismissed || session === null || !canEdit) {
    return (
      <ProposalCard
        bot={session?.threadBot?.key ?? session?.bot ?? null}
        installKey={soleInstallKey(props.proposal)}
        replaced={replacedWhenAsked(props.proposal)}
        blockId={props.blockId}
        renderRequest={props.renderRequest}
        proposal={props.proposal}
        reopen={
          canEdit && session !== null ? (
            <AskTriggerAgain blockId={props.blockId} />
          ) : null
        }
        eventLabel={proposedEventLabel(props.proposal, undefined)}
        disconnected={false}
        status={null}
        actions={null}
      />
    );
  }
  return <ViewerCard key={session.hostId} {...props} session={session} />;
}

interface ProposalCardProps extends TriggerProposalCardProps {
  readonly proposal: TriggerProposalStamp;
  /** Whose reads a row's words may use. */
  readonly bot: ConnectorBotKey | null;
  readonly installKey: string | null;
  /** The trigger it takes the place of; its other events stay. */
  readonly replaced: TriggerRow | null;
}

/** The card, with live words for a service whose triggers read as one row. */
function ProposalCard({
  bot,
  installKey,
  replaced,
  ...card
}: ProposalCardProps) {
  const provider = rowProvider(card.proposal.catalogueId);
  return provider === null || bot === null ? (
    <TriggerProposalCard {...card} />
  ) : (
    <RowProposalCard
      {...card}
      bot={bot}
      provider={provider}
      installKey={installKey}
      replaced={replaced}
    />
  );
}

function RowProposalCard({
  bot,
  provider,
  installKey,
  replaced,
  ...card
}: ProposalCardProps & {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
}) {
  const { proposal } = card;
  const row = proposedRow(proposal, replaced);
  const source = { bot, provider, installKey, named: proposedPlaces(proposal) };
  const words = useTriggerRowWords({
    ...source,
    row,
    counted: !resumesTrigger(proposal),
  });
  const old = useTriggerRowWords({
    ...source,
    row: replaced ?? row,
    counted: false,
  });
  return (
    <TriggerProposalCard
      {...card}
      words={
        words
          ? {
              ...words,
              replaces: replaced === null ? null : (old?.line ?? null),
            }
          : null
      }
    />
  );
}

/** The connection a proposal was made for, where it had only one to choose. */
function soleInstallKey({
  installSnapshot,
}: TriggerProposalStamp): string | null {
  return installSnapshot.state === "connected" &&
    installSnapshot.installKeys.length === 1
    ? installSnapshot.installKeys[0]
    : null;
}

interface SessionProps extends CardProps {
  readonly session: TriggerProposalSession;
}

function ViewerCard(props: SessionProps) {
  const viewer = useBotConnectorViewer();
  // The trigger belongs to the bot. Dismissal still goes to the chat
  // that contains the proposal, on that chat's computer.
  const bot = props.session.threadBot?.key ?? props.session.bot;
  const key = botConnectorQueryKeys.proposal(viewer, bot, props.blockId);
  return (
    <EditableCard
      key={hashAppQueryKey(key)}
      {...props}
      bot={bot}
      viewer={viewer}
    />
  );
}

interface EditableProps extends SessionProps {
  readonly bot: ConnectorBotKey;
  readonly viewer: BotConnectorViewer;
}

function useConnection({ session, proposal, viewer, blockId }: EditableProps) {
  const { hostId } = session;
  const client = useHostClientForHostId(hostId);
  const placement = useHostOwnEnvironment(client, hostId, viewer.ready);
  const provider = connectorCatalogueProvider(proposal.catalogueId);
  const environmentId =
    placement.resolved && !placement.failed && !placement.local
      ? placement.environmentId
      : null;
  const connect =
    provider === null || environmentId === null
      ? null
      : { blockId, viewer, provider, environmentId };
  const confirmed = connect === null ? null : session.confirmation(connect);

  return { placement, connect, confirmed, client };
}

function useProposalRead(
  props: EditableProps,
  confirmed: ProposalConfirmation | null,
  duplicateId: string | null,
) {
  const { bot, proposal, viewer, blockId } = props;
  const provider = connectorCatalogueProvider(proposal.catalogueId);
  const list = useQuery(
    queryOptions({
      queryKey: botConnectorQueryKeys.proposal(viewer, bot, blockId),
      meta: signInReadMeta(viewer.userId, null),
      queryFn: () =>
        sendBotConnectorRead(viewer, {
          op: "bindings.list",
          bot: { ...bot, proposalRef: blockId },
        }),
      enabled: viewer.ready,
      retry: false,
      refetchOnMount: "always",
    }),
  );
  const descriptors = useBotTriggerDescriptorsQuery(bot, viewer.ready);
  const service = descriptors.data?.providers.find(
    (row) => row.provider === provider,
  );
  const view = triggerProposalView({
    blockId,
    proposal,
    confirmed,
    list: list.isError || !list.isFetchedAfterMount ? undefined : list.data,
    descriptors:
      descriptors.isError || descriptors.isFetching
        ? undefined
        : descriptors.data,
    duplicateId,
  });
  const loading = list.isFetching || descriptors.isFetching;

  return {
    view,
    loading,
    retryDescriptors:
      provider !== null &&
      serviceUnread(descriptors.data, provider) &&
      !list.isError
        ? descriptors.refetch
        : null,
    // Only a card that offers Allow is about the trigger there is now.
    replaces:
      view.action === "allow"
        ? list.data?.bindings.find(({ id }) => id === proposal.replaces)
        : undefined,
    edited: editedTriggerText(proposal, view, descriptors.data),
    label: proposedEventLabel(proposal, descriptors.data),
    disconnected: view.action === "connect" && service?.installs.length === 0,
  };
}

class ConnectionChanged extends Error {
  constructor(readonly confirmation: ProposalConfirmation) {
    super("Connection changed");
  }
}

async function checkGithub(
  confirmed: ProposalConfirmation | null,
  cloud: EnvironmentCloud | null | undefined,
  installKey: string,
) {
  if (confirmed?.github) {
    if (!cloud?.onOriginSignIn() || confirmed.github.installKey !== installKey)
      throw new ConnectionChanged(confirmed);
    const listed = await listConfigurationConnectors(
      cloud,
      confirmed.environmentId,
    ).catch(() => {
      throw new BotConnectorSettingsError({ kind: "unavailable" });
    });
    const row = listed.connectors.find((item) => item.catalogueId === "github");
    if (
      !cloud.onOriginSignIn() ||
      !row ||
      !("github" in row) ||
      !githubChoiceMatches(row, confirmed.github)
    )
      throw new ConnectionChanged(confirmed);
  }
}

/** Omitting the receiver on Resume preserves the trigger's existing destination. */
function proposedReceiver(
  { to }: TriggerProposalStamp,
  bot: ConnectorBotKey,
): { readonly chatId: string } | undefined {
  if (to === undefined) return undefined;
  return { chatId: to === "bot" ? bot.botChatId : to.chatId };
}

interface AllowPress {
  readonly installKey: string;
  /** The trigger the card named when it was pressed, for the server to match. */
  readonly replaces: ProposedStart["proposal"]["replaces"];
}

function versionOf(
  replaces: ConnectorBindingDetails | undefined,
): AllowPress["replaces"] {
  return replaces && { bindingId: replaces.id, updatedAt: replaces.updatedAt };
}

function useProposalWrites(
  props: EditableProps,
  client: HostClient<HostRpcRegistry> | null,
  confirmed: ProposalConfirmation | null,
) {
  const { session, bot, proposal, blockId, viewer } = props;
  const { hostId } = session;
  const queries = useQueryClient();
  const reference = { ...bot, proposalRef: blockId };
  const mutationKey = botConnectorMutationKeys.proposal(viewer, bot, blockId);
  const slot = useWriteSlot<"allow" | "dismiss">();
  const busy =
    useIsMutatingOf({ mutationKey }) > 0 ||
    slot.holder !== null ||
    session.connecting;
  const dismissSupported = useHostSupportsMethod(
    hostId,
    "chat.triggerProposal",
  );
  const dismiss = useHostMutation({
    client,
    method: "chat.triggerProposal",
    mapVariables: (request: ChatTriggerProposalRequest) => request,
    options: { mutationKey },
  });
  const mayWrite = useLiveFlag(
    viewer.ready && session.canEdit && !session.connecting,
  );
  // The card's buttons wait for this, so not for a service that is slow.
  const refresh = () =>
    refreshBotConnectorReads(queries, {
      predicate: ({ queryKey }) =>
        isBotConnectorRead(queryKey, viewer, bot) &&
        !isConnectorServiceRead(queryKey),
    });
  const environmentCloud = useEnvironmentCloud();
  // A placement change or a later Settings visit retires an in-flight Allow.
  const confirmationLife = useRef(0);
  useLayoutEffect(
    () => () => {
      confirmationLife.current += 1;
    },
    [confirmed],
  );
  const allow = usePressCapturedMutation(
    ({ installKey, replaces }: AllowPress) => ({
      installKey,
      replaces,
      confirmed,
      life: confirmationLife.current,
      cloud: confirmed?.github ? environmentCloud?.() : null,
    }),
    {
      mutationKey,
      retry: false,
      mutationFn: async (_variables, pressed) => {
        const { installKey, confirmed } = pressed;
        if (!mayWrite() || confirmationLife.current !== pressed.life)
          return null;
        const [freshList, fresh] = await Promise.all([
          sendBotConnectorRead(viewer, { op: "bindings.list", bot: reference }),
          sendBotConnectorRead(viewer, { op: "descriptors.list", bot }),
        ]).catch(() => {
          // Only a missing scope on the Allow route has that meaning.
          // An older or unavailable read endpoint cannot decide this.
          throw new BotConnectorSettingsError({ kind: "unavailable" });
        });
        const provider = connectorCatalogueProvider(proposal.catalogueId);
        if (provider === null || serviceUnread(fresh.descriptors, provider))
          throw new BotConnectorSettingsError({ kind: "unavailable" });
        const current = triggerProposalView({
          blockId,
          proposal,
          list: freshList,
          descriptors: fresh.descriptors,
          confirmed,
          duplicateId: null,
        });
        await checkGithub(confirmed, pressed.cloud, installKey);
        if (triggerServiceUnread(queries, viewer, bot, provider))
          throw new BotConnectorSettingsError({ kind: "unavailable" });
        const origin = liveSignIn(viewer.client, viewer.signIn);
        if (
          origin === null ||
          confirmationLife.current !== pressed.life ||
          !mayWrite()
        )
          return null;
        if (
          current.action !== "allow" ||
          !current.accounts.some((row) => row.installKey === installKey)
        ) {
          if (confirmed?.github) throw new ConnectionChanged(confirmed);
          return null;
        }
        const {
          catalogueId,
          scopeKey,
          eventKind,
          filters,
          instruction,
          installSnapshot,
        } = proposal;
        return sendBotConnectorCall(
          viewer.client,
          {
            op: "bindings.allow",
            write: {
              ...reference,
              installKey,
              installSnapshot,
              catalogueId,
              scopeKey,
              eventKind,
              filters,
              instruction,
              to: proposedReceiver(proposal, bot),
              replaces: pressed.replaces,
            },
          },
          origin,
        );
      },
      // A lost answer may still have committed. Ask for the receipt before
      // showing any action, including a retry.
      onSettled: refresh,
    },
  );

  return {
    allow,
    allowFailed: allow.isError && !(allow.error instanceof ConnectionChanged),
    dismiss,
    busy,
    mayWrite,
    refresh,
    slot,
    duplicate: allow.data?.alreadyAdded ? allow.data.binding.id : null,
    scopeGone:
      allow.error instanceof BotConnectorSettingsError &&
      allow.error.failure.kind === "not_found",
    dismissFailed: dismiss.isError || dismiss.data?.kind === "error",
    canDismiss: client !== null && dismissSupported,
    inFlight: () => queries.isMutating({ mutationKey }) > 0,
    /** Whether the trigger is there, whoever added it. */
    isAdded: async () => {
      const list = await sendBotConnectorRead(viewer, {
        op: "bindings.list",
        bot: reference,
      });
      return list.proposalDecision?.state === "bound";
    },
  };
}

interface AlwaysAllow {
  /** Set where Allow on the card is this yes too, so nothing offers it apart. */
  readonly withAllow: (() => Promise<void>) | null;
  /** Set where it has a button of its own. */
  readonly apart: {
    readonly offer: Offer;
    readonly allow: () => Promise<void>;
  } | null;
}

/**
 * Lets the bot set up triggers of this service without asking. Both null where
 * that isn't what the bot waits for. Not offered where it may already, where
 * that can't be read, and on a server that keeps no such list. In PagerDuty it
 * is a yes for the account the card is for, and a yes for another one doesn't
 * hide it. A yes to a trigger of the person's own notifications covers the
 * bot's later ones, whatever this one was held for.
 */
function useAlwaysAllow(
  bot: ConnectorBotKey,
  proposal: TriggerProposalStamp,
  chosen: ProposedAccount | undefined,
): AlwaysAllow {
  const service = connectorCatalogueProvider(proposal.catalogueId);
  const provider =
    service === "traycer" || proposal.heldBecause === "allow" ? service : null;
  const standing = useBotStanding(provider === null ? null : bot);
  if (provider === null) return { withAllow: null, apart: null };
  const installKey = setUpIsPerAccount(provider)
    ? chosen?.installKey
    : undefined;
  const action = CONNECTOR_SET_UP_ACTION;
  const allow = () => standing.allow({ provider, action, installKey });
  if (provider === "traycer") return { withAllow: allow, apart: null };
  const already = standing.rows.some(
    (row) =>
      row.provider === provider &&
      row.action === action &&
      row.installKey === installKey,
  );
  const answered: Offer =
    standing.status === "ready" && !already ? "ready" : "gone";
  const offer = standing.status === "loading" ? "waiting" : answered;
  return { withAllow: null, apart: { offer, allow } };
}

function proposalStatus(
  view: ProposalView,
  flags: {
    readonly loading: boolean;
    readonly dismissFailed: boolean;
    readonly allowFailed: boolean;
    readonly scopeGone: boolean;
    readonly resumes: boolean;
  },
) {
  const { loading, dismissFailed, allowFailed, scopeGone, resumes } = flags;
  const pending = view.action === "allow" || view.action === "connect";
  let status = view.status;
  if (status === "Unavailable" && loading) status = "Checking…";
  if (pending && dismissFailed) status = "Couldn’t dismiss";
  if (view.action === "allow" && allowFailed) {
    const failed = resumes ? "Couldn’t resume trigger" : "Couldn’t add trigger";
    status = scopeGone ? SCOPE_UNAVAILABLE : failed;
  }

  return status;
}

function proposalVerdict(view: ProposalView) {
  return view.action === "manage" ||
    view.status === "Removed" ||
    view.status === REPLACED ||
    view.status === "Disconnected"
    ? view.status
    : null;
}

/** Whether the request's own button would add the trigger, or lead to it. */
function adds(view: ProposalView) {
  return view.action === "allow" || view.action === "connect";
}

function dismissible(view: ProposalView) {
  return (
    view.action === "allow" ||
    view.action === "connect" ||
    view.status === NEW_PROPOSAL_NEEDED
  );
}

function selectedAccount(view: ProposalView, selection: string) {
  if (view.action !== "allow") return undefined;
  return view.accounts.length === 1 && !view.requireChoice
    ? view.accounts[0]
    : view.accounts.find((row) => row.installKey === selection);
}

/** Draws a running trigger's row in the frame its proposal had. */
function watchCardIn(renderRequest: RenderProposalRequest | undefined) {
  return ({ text, content }: WatchedRow): ReactNode =>
    renderRequest === undefined ? (
      <TriggerFrame label="Trigger">{content}</TriggerFrame>
    ) : (
      renderRequest({
        kind: "Trigger",
        readOnly: true,
        subject: text,
        verdict: null,
        body: content,
        footer: null,
      })
    );
}

/** What was confirmed, without an account that has changed since. */
function stillConfirmed(
  confirmed: ProposalConfirmation | null,
  error: unknown,
): ProposalConfirmation | null {
  return error instanceof ConnectionChanged && error.confirmation === confirmed
    ? { ...confirmed, installKey: null, github: null }
    : confirmed;
}

/**
 * The words of such a proposal stay where they were. The trigger that took its
 * place has the buttons now.
 */
function isReplaced(proposal: TriggerProposalStamp, view: ProposalView) {
  return rowProvider(proposal.catalogueId) !== null && view.status === REPLACED;
}

function retryable(
  view: ProposalView,
  status: string | null,
  placementFailed: boolean,
) {
  return (
    status === "Unavailable" || (view.action === "connect" && placementFailed)
  );
}

function askedInstallKey(
  proposal: TriggerProposalStamp,
  chosen: ProposedAccount | undefined,
): string | null {
  return chosen?.installKey ?? soleInstallKey(proposal);
}

function allowLabel(proposal: TriggerProposalStamp): "Allow" | "Resume" {
  return rowProvider(proposal.catalogueId) !== null && resumesTrigger(proposal)
    ? "Resume"
    : "Allow";
}

/**
 * Opens the trigger's form on what the bot proposes. `null` where it can't: no
 * account chosen, a trigger to turn on again, or a service without such a form.
 */
function editsProposed(
  { bot, proposal, blockId }: EditableProps,
  chosen: ProposedAccount | undefined,
  replaces: ConnectorBindingDetails | undefined,
): ((opener: HTMLElement) => void) | null {
  const provider = rowProvider(proposal.catalogueId);
  if (provider === null || chosen === undefined || resumesTrigger(proposal))
    return null;
  const { installKey } = chosen;
  return (opener) =>
    openBotTriggers(bot, opener, {
      kind: "new",
      provider,
      installKey,
      start: {
        ...proposedRow(proposal, replaces ?? null),
        proposal: {
          proposalRef: blockId,
          installSnapshot: proposal.installSnapshot,
          to: proposedReceiver(proposal, bot),
          replaces: versionOf(replaces),
        },
      },
    });
}

/** What Allow replaces now, or what it would have when the bot asked. */
function replacedOnCard(
  view: ProposalView,
  proposal: TriggerProposalStamp,
  replaces: ConnectorBindingDetails | undefined,
) {
  return view.action === "allow"
    ? (replaces ?? null)
    : replacedWhenAsked(proposal);
}

/** A proposal once its trigger is there: the trigger's own row. */
function AddedCard({
  card: { proposal, blockId, renderRequest },
  provider,
  binding,
}: {
  readonly card: EditableProps;
  readonly provider: ConnectorProviderId;
  readonly binding: ConnectorBindingDetails;
}) {
  return (
    <TriggerWatchCard
      provider={provider}
      bindingId={binding.id}
      originRef={binding.originRef ?? null}
      line={proposedRowWords(proposal)?.line ?? ""}
      found={binding}
      findUnitId={proposalFindUnitId(blockId)}
      draw={watchCardIn(renderRequest)}
    />
  );
}

function EditableCard(props: EditableProps) {
  const { session, bot, proposal, blockId, viewer } = props;
  const { placement, connect, confirmed, client } = useConnection(props);
  const {
    allow,
    allowFailed,
    dismiss,
    busy,
    mayWrite,
    refresh,
    slot,
    duplicate,
    scopeGone,
    dismissFailed,
    canDismiss,
    inFlight,
    isAdded,
  } = useProposalWrites(props, client, confirmed);
  const {
    view,
    loading,
    replaces,
    edited,
    label,
    disconnected,
    retryDescriptors,
  } = useProposalRead(props, stillConfirmed(confirmed, allow.error), duplicate);
  const [selection, select] = useState("");
  const right = useBotConnectorRight(bot);
  const canOpen = useCanOpenBotSettings(bot);
  const chosen = selectedAccount(view, selection);
  const { withAllow, apart } = useAlwaysAllow(bot, proposal, chosen);
  const row = rowProvider(proposal.catalogueId);
  if (row !== null && view.action === "manage") {
    return <AddedCard card={props} provider={row} binding={view.binding} />;
  }
  if (isReplaced(proposal, view)) {
    return (
      <ProposalCard
        bot={bot}
        installKey={soleInstallKey(proposal)}
        replaced={replacedWhenAsked(proposal)}
        blockId={props.blockId}
        renderRequest={props.renderRequest}
        proposal={proposal}
        eventLabel={label}
        disconnected={false}
        status={null}
        actions={null}
      />
    );
  }
  const canPress = !busy && viewer.ready && !loading;
  function approve(always: (() => Promise<void>) | null) {
    if (!canPress || !mayWrite() || !chosen || scopeGone || inFlight()) return;
    if (right !== "may") return;
    const release = slot.take("allow");
    if (release)
      void add(
        { installKey: chosen.installKey, replaces: versionOf(replaces) },
        always,
      ).finally(release);
  }
  async function add(
    press: AllowPress,
    always: (() => Promise<void>) | null,
  ): Promise<void> {
    // The card says itself that a trigger wasn't added.
    const answered = await allow.mutateAsync(press).then(
      (added) => added !== null,
      () => false,
    );
    if (always === null) return;
    try {
      // It is there too when the answer was lost or someone else was first.
      if (answered || (await isAdded())) await always();
    } catch {
      toast.error(setupApprovalFailure(proposal.catalogueId));
    }
  }
  function decline() {
    if (!canPress || !mayWrite() || !canDismiss || inFlight()) return;
    const release = slot.take("dismiss");
    if (release)
      void dismiss
        .mutateAsync({
          epicId: bot.taskId,
          chatId: session.bot.botChatId,
          blockId,
          action: "dismiss",
        })
        .catch(() => undefined)
        .finally(release);
  }

  const status = proposalStatus(view, {
    loading,
    dismissFailed,
    allowFailed,
    scopeGone,
    resumes: resumesTrigger(proposal),
  });
  const retry = retryable(view, status, placement.failed);
  return (
    <ProposalCard
      bot={bot}
      // The decision may already be a live trigger, with no proposal counts
      // or priorities to read.
      installKey={loading ? null : askedInstallKey(proposal, chosen)}
      replaced={replacedOnCard(view, proposal, replaces)}
      blockId={props.blockId}
      renderRequest={props.renderRequest}
      proposal={proposal}
      eventLabel={label}
      disconnected={disconnected}
      status={status}
      edited={edited}
      verdict={proposalVerdict(view)}
      retry={
        retry ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canPress}
            onClick={() => {
              if (placement.failed) placement.retry();
              if (retryDescriptors !== null) void retryDescriptors();
              else void refresh();
            }}
          >
            Retry
          </Button>
        ) : null
      }
      actions={
        <ProposalActions
          focused={props.renderRequest !== undefined}
          view={view}
          offer={OFFER_BY_RIGHT[right]}
          chosen={chosen?.installKey}
          select={select}
          canPress={canPress}
          manage={
            canOpen ? (opener) => openBotTriggers(bot, opener, null) : null
          }
          decline={canDismiss && dismissible(view) ? decline : null}
          connect={
            connect === null
              ? null
              : () => {
                  if (!canPress || !mayWrite()) return;
                  select("");
                  session.connect(connect);
                }
          }
          edit={canOpen ? editsProposed(props, chosen, replaces) : null}
          allowLabel={allowLabel(proposal)}
          approve={scopeGone ? null : () => approve(withAllow)}
          coversLater={withAllow !== null}
          always={
            apart === null
              ? null
              : {
                  offer: apart.offer,
                  label: setupApprovalLabel(proposal.catalogueId),
                  press: () => approve(apart.allow),
                }
          }
          retrying={retry}
        />
      }
    />
  );
}

/** Allows this trigger, and the bot's later ones of the service with it. */
interface AlwaysAnswer {
  readonly label: string;
  readonly offer: Offer;
  readonly press: () => void;
}

function AllowButtons(props: {
  readonly className: string | undefined;
  readonly offer: Offer;
  readonly disabled: boolean;
  readonly label: "Allow" | "Resume";
  readonly edit: ((opener: HTMLElement) => void) | null;
  readonly approve: (() => void) | undefined;
  readonly always: AlwaysAnswer | null;
}) {
  const { className, offer, disabled, label, edit, approve, always } = props;
  return (
    <>
      {edit === null ? null : (
        <OfferedButton
          offer={offer}
          size="sm"
          variant="outline"
          disabled={disabled}
          className={className}
          onClick={(press) => edit(press.currentTarget)}
        >
          Edit
        </OfferedButton>
      )}
      {always === null ? null : (
        <OfferedButton
          offer={offerOfBoth(offer, always.offer)}
          size="two-line"
          variant="outline"
          className={cn(className, "max-w-full whitespace-normal")}
          disabled={disabled}
          onClick={always.press}
        >
          {always.label}
        </OfferedButton>
      )}
      <OfferedButton
        offer={offer}
        size="sm"
        className={className}
        disabled={disabled}
        onClick={approve}
      >
        {label}
      </OfferedButton>
    </>
  );
}

function ProposalActions({
  focused,
  view,
  offer,
  chosen,
  select,
  canPress,
  manage,
  decline,
  connect,
  edit,
  allowLabel,
  approve,
  coversLater,
  always,
  retrying,
}: {
  readonly focused: boolean;
  readonly view: ProposalView;
  /** By whether the person may add at all. */
  readonly offer: Offer;
  readonly chosen: string | undefined;
  readonly select: (key: string) => void;
  readonly canPress: boolean;
  readonly manage: ((opener: HTMLElement) => void) | null;
  readonly decline: (() => void) | null;
  readonly connect: (() => void) | null;
  /** Opens the trigger's form on what the bot proposes. */
  readonly edit: ((opener: HTMLElement) => void) | null;
  readonly allowLabel: "Allow" | "Resume";
  readonly approve: (() => void) | null;
  /** Whether Allow also lets the bot set up later ones without asking. */
  readonly coversLater: boolean;
  readonly always: AlwaysAnswer | null;
  readonly retrying: boolean;
}) {
  const target = REQUEST_PROPOSAL_TARGET;
  const askAdmin = offer === "gone" && adds(view);
  return (
    <>
      {coversLater && view.action === "allow" ? (
        <p className="basis-full text-ui-xs text-muted-foreground">
          Allow also lets Tracy add and change these triggers without asking
          again.
        </p>
      ) : null}
      <ProposalAccount
        view={view}
        offer={offer}
        chosen={chosen}
        select={select}
        canPress={canPress}
      />
      {view.action === "manage" && manage !== null ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canPress}
          onClick={(event) => manage(event.currentTarget)}
        >
          Manage
        </Button>
      ) : null}
      {/* One group: beside a status they wrap to a new row together. The line
          beside them wraps under them, so it moves none. */}
      <div
        className={cn(
          "ml-auto flex min-w-0 flex-row-reverse flex-wrap items-center gap-2 @max-md:w-full",
          askAdmin && "grow",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 @max-md:w-full">
          {decline === null ? null : (
            <DeclineProposal
              focused={focused}
              canPress={canPress}
              decline={decline}
            />
          )}
          {view.action === "connect" ? (
            <OfferedButton
              offer={retrying ? "gone" : offer}
              size="sm"
              className={target}
              disabled={!canPress || connect === null}
              onClick={connect ?? undefined}
            >
              Connect
            </OfferedButton>
          ) : null}
          {view.action === "allow" ? (
            <AllowButtons
              label={allowLabel}
              className={target}
              offer={approve === null ? "gone" : offer}
              disabled={!canPress || chosen === undefined}
              edit={edit}
              approve={approve ?? undefined}
              always={always}
            />
          ) : null}
        </div>
        <AskAdminLine shown={askAdmin} className="mr-auto" />
      </div>
    </>
  );
}

/** The choice among accounts. Like the answers, it goes without moving them. */
function ProposalAccount({
  view,
  offer,
  chosen,
  select,
  canPress,
}: {
  readonly view: ProposalView;
  readonly offer: Offer;
  readonly chosen: string | undefined;
  readonly select: (key: string) => void;
  readonly canPress: boolean;
}) {
  if (view.action !== "allow" || !view.requireChoice) return null;
  const gone = offer === "gone";
  return (
    <Select
      value={chosen ?? ""}
      onValueChange={select}
      disabled={!canPress || offer !== "ready"}
    >
      <SelectTrigger
        size="sm"
        className={cn("w-full min-w-0", gone && "invisible")}
        aria-label="Account"
        aria-hidden={gone ? true : undefined}
      >
        <SelectValue placeholder="Choose account" />
      </SelectTrigger>
      <SelectContent>
        {view.accounts.map((row) => (
          <SelectItem key={row.installKey} value={row.installKey}>
            {row.accountDisplayName ?? "1 account"}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
