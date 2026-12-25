import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { githubChoiceMatches } from "@/hooks/environment/use-github-connect";
import { use, useLayoutEffect, useRef, useState } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CONNECTOR_SET_UP_ACTION,
  type ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { openBotTriggers } from "@/components/task-bots/bot-settings-dialog-store";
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
  botConnectorReadsOf,
  refreshBotConnectorReads,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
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
} from "@/lib/query-keys";
import { OFFER_BY_RIGHT, offerOfBoth, type Offer } from "./answer-offer";
import { OfferedButton } from "./offered-button";
import { REQUEST_PROPOSAL_TARGET } from "./request-look";
import type { RenderProposalRequest } from "./request-shell";
import { TriggerProposalCard, DeclineProposal } from "./trigger-proposal-card";
import {
  NEW_PROPOSAL_NEEDED,
  proposedEventLabel,
  resumesTrigger,
  SCOPE_UNAVAILABLE,
  triggerProposalView,
  type ProposalView,
} from "./trigger-proposal-policy";
import {
  TriggerProposalContext,
  useCanEditProposals,
  type TriggerProposalSession,
  type ProposalConfirmation,
} from "./trigger-proposal-context";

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
      <TriggerProposalCard
        blockId={props.blockId}
        renderRequest={props.renderRequest}
        proposal={props.proposal}
        eventLabel={proposedEventLabel(props.proposal, undefined)}
        disconnected={false}
        status={null}
        actions={null}
      />
    );
  }
  return <ViewerCard key={session.hostId} {...props} session={session} />;
}

interface SessionProps extends CardProps {
  readonly session: TriggerProposalSession;
}

function ViewerCard(props: SessionProps) {
  const viewer = useBotConnectorViewer();
  const key = botConnectorQueryKeys.proposal(
    viewer,
    props.session.bot,
    props.blockId,
  );
  return <EditableCard key={hashAppQueryKey(key)} {...props} viewer={viewer} />;
}

interface EditableProps extends SessionProps {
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
  const {
    session: { bot },
    proposal,
    viewer,
    blockId,
  } = props;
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

function useProposalWrites(
  props: EditableProps,
  client: HostClient<HostRpcRegistry> | null,
  confirmed: ProposalConfirmation | null,
) {
  const { session, proposal, blockId, viewer } = props;
  const { bot, hostId } = session;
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
  const refresh = () =>
    refreshBotConnectorReads(queries, botConnectorReadsOf(viewer, bot));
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
    (installKey: string) => ({
      installKey,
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
        const current = triggerProposalView({
          blockId,
          proposal,
          list: freshList,
          descriptors: fresh.descriptors,
          confirmed,
          duplicateId: null,
        });
        await checkGithub(confirmed, pressed.cloud, installKey);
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
        const { catalogueId, scopeKey, eventKind, filters, installSnapshot } =
          proposal;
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
              to:
                proposal.to === undefined || proposal.to === "bot"
                  ? undefined
                  : { chatId: proposal.to.chatId },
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
    dismiss,
    busy,
    mayWrite,
    refresh,
    slot,
    duplicate: allow.data?.alreadyAdded ? allow.data.binding.id : null,
    scopeGone:
      allow.error instanceof BotConnectorSettingsError &&
      allow.error.failure.kind === "not_found",
    dismissed:
      dismiss.data?.kind === "proposal" && dismiss.data.proposal.dismissed,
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
  readonly offer: Offer;
  readonly allow: () => Promise<void>;
}

/**
 * Lets the bot set up triggers of this service without asking. `null` where
 * that isn't what the bot waits for. Not offered where it may already, where
 * that can't be read, and on a server that keeps no such list.
 */
function useAlwaysAllow(
  bot: ConnectorBotKey,
  proposal: TriggerProposalStamp,
): AlwaysAllow | null {
  const provider =
    proposal.heldBecause === "allow"
      ? connectorCatalogueProvider(proposal.catalogueId)
      : null;
  const standing = useBotStanding(provider === null ? null : bot);
  if (provider === null) return null;
  const already = standing.rows.some(
    (row) =>
      row.provider === provider && row.action === CONNECTOR_SET_UP_ACTION,
  );
  const answered: Offer =
    standing.status === "ready" && !already ? "ready" : "gone";
  return {
    offer: standing.status === "loading" ? "waiting" : answered,
    allow: () => standing.allow({ provider, action: CONNECTOR_SET_UP_ACTION }),
  };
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

function EditableCard(props: EditableProps) {
  const { session, proposal, blockId, viewer } = props;
  const { bot } = session;
  const { placement, connect, confirmed, client } = useConnection(props);
  const {
    allow,
    dismiss,
    busy,
    mayWrite,
    refresh,
    slot,
    duplicate,
    scopeGone,
    dismissed,
    dismissFailed,
    canDismiss,
    inFlight,
    isAdded,
  } = useProposalWrites(props, client, confirmed);
  const changed =
    allow.error instanceof ConnectionChanged &&
    allow.error.confirmation === confirmed;
  const { view, loading, label, disconnected } = useProposalRead(
    props,
    changed ? { ...confirmed, installKey: null, github: null } : confirmed,
    duplicate,
  );
  const allowLater = useAlwaysAllow(bot, proposal);
  const [selection, select] = useState("");
  const right = useBotConnectorRight(bot);
  if (dismissed) {
    return (
      <TriggerProposalCard
        blockId={props.blockId}
        renderRequest={props.renderRequest}
        proposal={{ ...proposal, dismissed: true }}
        eventLabel={label}
        disconnected={false}
        status={null}
        actions={null}
      />
    );
  }
  const canPress = !busy && viewer.ready && !loading;
  const chosen = selectedAccount(view, selection);
  function approve(always: (() => Promise<void>) | null) {
    if (!canPress || !mayWrite() || !chosen || scopeGone || inFlight()) return;
    if (right !== "may") return;
    const release = slot.take("allow");
    if (release) void add(chosen.installKey, always).finally(release);
  }
  async function add(
    installKey: string,
    always: (() => Promise<void>) | null,
  ): Promise<void> {
    // The card says itself that a trigger wasn't added.
    const answered = await allow.mutateAsync(installKey).then(
      (added) => added !== null,
      () => false,
    );
    if (always === null) return;
    try {
      // It is there too when the answer was lost or someone else was first.
      if (answered || (await isAdded())) await always();
    } catch {
      toast.error("Couldn’t save Always allow");
    }
  }
  function decline() {
    if (!canPress || !mayWrite() || !canDismiss || inFlight()) return;
    const release = slot.take("dismiss");
    if (release)
      void dismiss
        .mutateAsync({
          epicId: bot.taskId,
          chatId: bot.botChatId,
          blockId,
          action: "dismiss",
        })
        .catch(() => undefined)
        .finally(release);
  }

  const status = proposalStatus(view, {
    loading,
    dismissFailed,
    allowFailed: allow.isError && !(allow.error instanceof ConnectionChanged),
    scopeGone,
    resumes: resumesTrigger(proposal),
  });
  const retry =
    status === "Unavailable" || (view.action === "connect" && placement.failed);
  const showDismiss = canDismiss && dismissible(view);
  return (
    <TriggerProposalCard
      blockId={props.blockId}
      renderRequest={props.renderRequest}
      proposal={proposal}
      eventLabel={label}
      disconnected={disconnected}
      status={status}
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
              void refresh();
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
          manage={(opener) =>
            openBotTriggers(bot.taskId, bot.botChatId, opener, null)
          }
          decline={showDismiss ? decline : null}
          connect={
            connect === null
              ? null
              : () => {
                  if (!canPress || !mayWrite()) return;
                  select("");
                  session.connect(connect);
                }
          }
          approve={scopeGone ? null : () => approve(null)}
          always={
            allowLater === null
              ? null
              : {
                  offer: allowLater.offer,
                  press: () => approve(allowLater.allow),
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
  readonly offer: Offer;
  readonly press: () => void;
}

function AllowButtons(props: {
  readonly className: string | undefined;
  readonly offer: Offer;
  readonly disabled: boolean;
  readonly approve: (() => void) | undefined;
  readonly always: AlwaysAnswer | null;
}) {
  const { className, offer, disabled, approve, always } = props;
  return (
    <>
      {always === null ? null : (
        <OfferedButton
          offer={offerOfBoth(offer, always.offer)}
          size="sm"
          variant="outline"
          className={className}
          disabled={disabled}
          onClick={always.press}
        >
          Always allow
        </OfferedButton>
      )}
      <OfferedButton
        offer={offer}
        size="sm"
        className={className}
        disabled={disabled}
        onClick={approve}
      >
        Allow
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
  approve,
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
  readonly manage: (opener: HTMLElement) => void;
  readonly decline: (() => void) | null;
  readonly connect: (() => void) | null;
  readonly approve: (() => void) | null;
  readonly always: AlwaysAnswer | null;
  readonly retrying: boolean;
}) {
  const target = focused ? REQUEST_PROPOSAL_TARGET : undefined;
  const askAdmin = offer === "gone" && adds(view);
  return (
    <>
      <ProposalAccount
        view={view}
        offer={offer}
        chosen={chosen}
        select={select}
        canPress={canPress}
      />
      {view.action === "manage" ? (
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
          "ml-auto flex min-w-0 flex-row-reverse flex-wrap items-center gap-2",
          askAdmin && "grow",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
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
              className={target}
              offer={approve === null ? "gone" : offer}
              disabled={!canPress || chosen === undefined}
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
