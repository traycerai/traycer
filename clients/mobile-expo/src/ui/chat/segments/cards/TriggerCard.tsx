import { type ReactNode, useEffect, useId, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useStore } from "zustand";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  DeferredTriggerProposalStamp,
  TriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import { triggerProposalText } from "@/components/chat/segments/proposal-card-text";
import type { ProposalConfirmation } from "@/components/chat/segments/trigger-proposal-context";
import {
  NEW_PROPOSAL_NEEDED,
  proposedEventLabel,
  SCOPE_UNAVAILABLE,
  triggerProposalView,
  type ProposalView,
} from "@/components/chat/segments/trigger-proposal-policy";
import {
  githubChoiceMatches,
  type GithubChoice,
} from "@/components/settings/environment/connector-selection";
import type { WaitingTriggers } from "@/stores/chats/waiting-triggers";
import { call } from "../../../../live/directory/rpc";
import { MenuButton } from "../../../parts";
import type { AccountReads } from "../../../settings/accountReads";
import { connectConnector } from "../../../settings/agents/signin";
import { useCell } from "../../../settings/machine/cell";
import { useNavigator, useStage } from "../../../shell/navigator";
import { useScreenActive } from "../../../shell/stack";
import { openBotSettings } from "../../../task/settings";
import { Glyph } from "../../Chrome";
import { useTranscript, useTranscriptState } from "../context";
import {
  Alert,
  Buttons,
  CardButton,
  commit,
  refused,
  useCardColors,
  Why,
} from "./kit";
import { useViewerId } from "./people";
import { mayConfigure, useComputerPlace, usePlacement } from "./place";
import { Proposal } from "./Proposal";
import {
  askBotSettings,
  BotSettingsRefused,
  descriptorsOf,
  proposalListOf,
  useProposalEditor,
} from "./proposals";
import { useSession } from "./session";

interface Props {
  readonly blockId: string;
  readonly proposal: TriggerProposalStamp;
  readonly askedAt: number | null;
}

/** An event the agent asks to be told about. */
export function TriggerCard(props: Props) {
  const { bot, canEdit } = useProposalEditor();
  const { accountReads } = useTranscript().computer;
  const [dismissed, setDismissed] = useState(false);
  const { proposal } = props;
  if (
    proposal.dismissed ||
    dismissed ||
    !canEdit ||
    bot === null ||
    accountReads === undefined
  )
    return (
      <Drawn
        proposal={proposal}
        askedAt={props.askedAt}
        dismissed={proposal.dismissed || dismissed}
        event={proposedEventLabel(proposal, undefined)}
        connected
        verdict={null}
        status={null}
        problem={false}
        footer={null}
      />
    );
  return (
    <LiveTrigger
      {...props}
      bot={bot}
      account={accountReads}
      onDismissed={() => setDismissed(true)}
    />
  );
}

const settledStatuses: ReadonlySet<string> = new Set([
  "Removed",
  "Disconnected",
]);

function LiveTrigger({
  blockId,
  proposal,
  askedAt,
  bot,
  account,
  onDismissed,
}: Props & {
  bot: ConnectorBotKey;
  account: AccountReads;
  onDismissed: () => void;
}) {
  const { computer, taskId, chat } = useTranscript();
  const { remote } = computer;
  const navigator = useNavigator();
  const { task } = useStage();
  const placement = usePlacement(true);
  const listCell = proposalListOf(account, bot, blockId);
  const descriptorCell = descriptorsOf(account, bot);
  const list = useCell(listCell);
  const descriptors = useCell(descriptorCell);
  const [connection, setConnection] = useState<ProposalConfirmation | null>(
    null,
  );
  const [chosenKey, choose] = useState<string | null>(null);
  const [busy, setBusy] = useState<"allow" | "connect" | "dismiss" | null>(
    null,
  );
  const [duplicateId, setDuplicate] = useState<string | null>(null);
  const [failure, setFailure] = useState<
    "allow" | "scope-gone" | "dismiss" | null
  >(null);

  const provider = connectorCatalogueProvider(proposal.catalogueId);
  const installs = descriptors.data?.providers.find(
    (row) => row.provider === provider,
  )?.installs;
  const environmentId = placement.own?.environmentId ?? null;
  const confirmed =
    connection?.environmentId === environmentId ? connection : null;

  const view = triggerProposalView({
    blockId,
    proposal,
    confirmed,
    list: list.failed ? undefined : (list.data ?? undefined),
    descriptors: descriptors.failed
      ? undefined
      : (descriptors.data ?? undefined),
    duplicateId,
  });
  const connects = view.action === "connect";
  const place = useComputerPlace(connects ? "live" : null);
  const loading = list.loading || descriptors.loading;
  const canPress = busy === null && !loading;
  const picked = chosenAccount(view, chosenKey);
  const refresh = () =>
    Promise.all([listCell.reread(), descriptorCell.reread()]);

  const connect = async (into: string) => {
    const made = await connectConnector({
      computer,
      navigator,
      environmentId: into,
      catalogueId: proposal.catalogueId,
      reconnect: false,
    });
    const installKey = made?.installKey ?? null;
    if (
      made === null ||
      installKey === null ||
      (provider === "github" && made.github?.installKey !== installKey)
    )
      return;
    const fresh = await askBotSettings(account, {
      op: "descriptors.list",
      bot,
    });
    const offered = fresh.descriptors.providers
      .find((row) => row.provider === provider)
      ?.installs.some((row) => row.installKey === installKey);
    setConnection({
      installKey: offered === true ? installKey : null,
      github: offered === true ? made.github : null,
      environmentId: into,
    });
  };
  const pressConnect = () => {
    if (environmentId === null) return;
    commit();
    choose(null);
    setConnection(null);
    setBusy("connect");
    connect(environmentId)
      .catch(() => undefined)
      .then(refresh)
      .finally(() => setBusy(null));
  };

  const allow = async (installKey: string) => {
    const [freshList, fresh] = await Promise.all([
      askBotSettings(account, {
        op: "bindings.list",
        bot: { ...bot, proposalRef: blockId },
      }),
      askBotSettings(account, { op: "descriptors.list", bot }),
    ]).catch(() => {
      throw new BotSettingsRefused({ kind: "unavailable" });
    });
    const current = triggerProposalView({
      blockId,
      proposal,
      confirmed,
      list: freshList,
      descriptors: fresh.descriptors,
      duplicateId: null,
    });
    const offered =
      current.action === "allow" &&
      current.accounts.some((row) => row.installKey === installKey);
    if (
      confirmed?.github &&
      !(
        offered &&
        (await stillConnected(
          account,
          confirmed.environmentId,
          confirmed.github,
          installKey,
        ))
      )
    ) {
      setConnection({ ...confirmed, installKey: null, github: null });
      return;
    }
    if (!offered) return;
    const { catalogueId, scopeKey, eventKind, filters, installSnapshot } =
      proposal;
    const answer = await askBotSettings(account, {
      op: "bindings.allow",
      write: {
        ...bot,
        proposalRef: blockId,
        installKey,
        installSnapshot,
        catalogueId,
        scopeKey,
        eventKind,
        filters,
      },
    });
    if (answer.alreadyAdded) setDuplicate(answer.binding.id);
  };
  const pressAllow = () => {
    if (picked === undefined) return;
    commit();
    setBusy("allow");
    setFailure(null);
    allow(picked.installKey)
      .catch((error: unknown) => {
        refused();
        setFailure(
          error instanceof BotSettingsRefused &&
            error.failure.kind === "not_found"
            ? "scope-gone"
            : "allow",
        );
      })
      // An answer that was lost may still have been carried out.
      .then(refresh)
      .finally(() => setBusy(null));
  };
  const pressDismiss = () => {
    if (remote === null) return;
    commit();
    setBusy("dismiss");
    setFailure(null);
    call(
      remote,
      "chat.triggerProposal",
      { epicId: taskId, chatId: chat.id, blockId, action: "dismiss" },
      null,
    )
      .then((answer) => {
        if (answer.kind === "proposal" && answer.proposal.dismissed)
          onDismissed();
        else throw new Error(answer.kind);
      })
      .catch(() => {
        refused();
        setFailure("dismiss");
      })
      .finally(() => setBusy(null));
  };

  const pending = view.action === "allow" || view.action === "connect";
  const problem =
    (pending && failure === "dismiss") ||
    (view.action === "allow" && failure !== null);
  const status = ((): string | null => {
    if (view.action === "allow" && failure === "scope-gone")
      return SCOPE_UNAVAILABLE;
    if (view.action === "allow" && failure === "allow")
      return "Couldn’t add trigger";
    if (pending && failure === "dismiss") return "Couldn’t dismiss";
    return view.status === "Unavailable" && loading ? "Checking…" : view.status;
  })();
  const verdict =
    view.action === "manage" || settledStatuses.has(view.status ?? "")
      ? view.status
      : null;
  const retry = status === "Unavailable" || (connects && place.failed);
  const mayConnect =
    place.environment !== null && mayConfigure(place.environment);
  const mayDismiss =
    remote !== null &&
    remote.unaryVersion("chat.triggerProposal") !== null &&
    (pending || view.status === NEW_PROPOSAL_NEEDED);
  const main =
    view.action === "manage" ? (
      <CardButton
        label="Manage"
        look="secondary"
        busy={false}
        disabled={!canPress || task === null}
        symbol={null}
        press={() => {
          if (task !== null)
            openBotSettings(navigator, computer, task, chat.id, "triggers");
        }}
      />
    ) : retry ? (
      <CardButton
        label="Retry"
        look="secondary"
        busy={loading}
        disabled={!canPress}
        symbol={null}
        press={() => {
          placement.retry();
          place.retry();
          void refresh();
        }}
      />
    ) : view.action === "connect" ? (
      <CardButton
        label="Connect"
        look="primary"
        busy={false}
        disabled={!canPress || !mayConnect}
        symbol={null}
        press={pressConnect}
      />
    ) : view.action === "allow" && failure !== "scope-gone" ? (
      <CardButton
        label="Allow"
        look="primary"
        busy={busy === "allow"}
        disabled={!canPress || picked === undefined}
        symbol={null}
        press={pressAllow}
      />
    ) : null;
  return (
    <Drawn
      proposal={proposal}
      askedAt={askedAt}
      dismissed={false}
      event={proposedEventLabel(proposal, descriptors.data ?? undefined)}
      connected={view.action !== "connect" || installs?.length !== 0}
      verdict={verdict}
      status={status}
      problem={problem}
      footer={
        <View style={styles.footer}>
          <Accounts
            view={view}
            chosen={picked?.installKey ?? null}
            choose={choose}
          />
          <Buttons
            main={main}
            others={
              mayDismiss ? (
                <CardButton
                  label="Dismiss"
                  look="secondary"
                  busy={busy === "dismiss"}
                  disabled={!canPress}
                  symbol={null}
                  press={pressDismiss}
                />
              ) : null
            }
          />
        </View>
      }
    />
  );
}

/** The GitHub account that was just connected is still the one connected. */
async function stillConnected(
  { cloud }: AccountReads,
  environmentId: string,
  github: GithubChoice,
  installKey: string,
): Promise<boolean> {
  if (github.installKey !== installKey) return false;
  const listed = await listConfigurationConnectors(cloud, environmentId).catch(
    () => {
      throw new BotSettingsRefused({ kind: "unavailable" });
    },
  );
  const row = listed.connectors.find((item) => item.catalogueId === "github");
  return (
    row !== undefined && "github" in row && githubChoiceMatches(row, github)
  );
}

function chosenAccount(view: ProposalView, key: string | null) {
  if (view.action !== "allow") return undefined;
  return view.accounts.length === 1 && !view.requireChoice
    ? view.accounts[0]
    : view.accounts.find((row) => row.installKey === key);
}

function Accounts({
  view,
  chosen,
  choose,
}: {
  view: ProposalView;
  chosen: string | null;
  choose: (key: string) => void;
}) {
  const colors = useCardColors();
  if (view.action !== "allow" || !view.requireChoice) return null;
  const named = view.accounts.find((row) => row.installKey === chosen);
  return (
    <MenuButton
      items={view.accounts.map((row) => ({
        title: row.accountDisplayName ?? row.installKey,
        selected: row.installKey === chosen,
        onPress: () => choose(row.installKey),
      }))}
    >
      <View
        accessibilityRole="button"
        accessibilityLabel="Account"
        style={[styles.account, { backgroundColor: colors.raised }]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.accountName,
            { color: named === undefined ? colors.muted : colors.text },
          ]}
        >
          {named === undefined
            ? "Choose account"
            : (named.accountDisplayName ?? named.installKey)}
        </Text>
        <Glyph
          name="chevron.up.chevron.down"
          fallback="chevron-down"
          size={13}
          color={colors.muted}
        />
      </View>
    </MenuButton>
  );
}

function Drawn({
  proposal,
  askedAt,
  dismissed,
  event,
  connected,
  verdict,
  status,
  problem,
  footer,
}: {
  proposal: TriggerProposalStamp | DeferredTriggerProposalStamp;
  askedAt: number | null;
  dismissed: boolean;
  event: string;
  connected: boolean;
  verdict: string | null;
  status: string | null;
  /** The status says something failed. */
  problem: boolean;
  /** `null` where the person can do nothing here. */
  footer: ReactNode;
}) {
  const colors = useCardColors();
  const { focused } = useTranscriptState();
  if (dismissed && !focused) return null;
  const { filters, name, scope } = triggerProposalText(proposal);
  const line =
    status === null ? null : status === "Disconnected" ? (
      <Why>{`${name} is disconnected. Reconnect it in Connectors.`}</Why>
    ) : problem ? (
      <Alert>{status}</Alert>
    ) : (
      <Why>{status}</Why>
    );
  const ended = dismissed ? "Dismissed" : verdict;
  const deferred = "state" in proposal && proposal.state === "waiting";
  return (
    <Proposal
      kind="Trigger"
      waiting={footer !== null && !deferred}
      askedAt={askedAt}
      verdict={ended}
      subject={[name, scope, event].join(" · ")}
      notice={
        ended === "Disconnected" ? (
          <View style={styles.notice}>{line}</View>
        ) : null
      }
      footer={
        ended === null ? (
          <View style={styles.footer}>
            {line}
            {footer}
          </View>
        ) : (
          footer
        )
      }
    >
      <View style={styles.head}>
        <View style={styles.names}>
          <Text style={[styles.name, { color: colors.text }]}>{name}</Text>
          <Text selectable style={[styles.scope, { color: colors.muted }]}>
            {scope}
          </Text>
        </View>
        {connected ? null : <Why>Not connected</Why>}
      </View>
      <View style={styles.chips}>
        {[event, ...filters].map((words) => (
          <Text
            key={words}
            style={[
              styles.chip,
              { color: colors.text, backgroundColor: colors.raised },
            ]}
          >
            {words}
          </Text>
        ))}
      </View>
    </Proposal>
  );
}

/** A trigger that waits for someone who may allow it. */
export function DeferredTriggerCard({
  blockId,
  proposal,
  askedAt,
}: {
  blockId: string;
  proposal: DeferredTriggerProposalStamp;
  askedAt: number | null;
}) {
  const { bot, canEdit, here } = useProposalEditor();
  const session = useSession();
  const viewerId = useViewerId();
  // A bot of a team is that team's to change, whoever talks to it.
  const personal = bot !== null && bot.botOwnerKey === viewerId;
  const open = canEdit && here && proposal.state !== "dismissed";
  const { environments } = useComputerPlace(open && !personal ? "live" : null);
  const team = environments?.find(
    (row) => row.ownerId === bot?.botOwnerKey && row.kind === "team",
  );
  const mayAllow = personal || (team !== undefined && mayConfigure(team));
  const waiting = open && mayAllow ? session?.waitingTriggers : undefined;
  const common = {
    proposal,
    askedAt,
    dismissed: proposal.state === "dismissed",
    event: proposedEventLabel(proposal, undefined),
    connected: true,
    verdict: null,
  };
  if (bot === null || waiting === undefined || session === null)
    return (
      <Drawn
        {...common}
        status={deferredLine(proposal, undefined, false)}
        problem={false}
        footer={null}
      />
    );
  return (
    <WaitingTrigger
      blockId={blockId}
      proposal={proposal}
      waiting={waiting}
      bot={bot}
      draw={(status, problem, footer) => (
        <Drawn {...common} status={status} problem={problem} footer={footer} />
      )}
    />
  );
}

function WaitingTrigger({
  blockId,
  proposal,
  waiting,
  bot,
  draw,
}: {
  blockId: string;
  proposal: DeferredTriggerProposalStamp;
  waiting: WaitingTriggers;
  bot: ConnectorBotKey;
  draw: (
    status: string | null,
    problem: boolean,
    footer: ReactNode,
  ) => ReactNode;
}) {
  const surfaceId = useId();
  const session = useSession();
  const hostId = useTranscript().computer.remote?.hostId ?? null;
  const active = useStore(waiting.view, (state) => state.active);
  const status = useStore(waiting.view, (state) => state.statuses.get(blockId));
  const dismissal = useStore(waiting.view, (state) =>
    state.dismissals.get(blockId),
  );
  const looking = useScreenActive();
  useEffect(() => {
    if (hostId === null) return;
    waiting.setEditor(surfaceId, {
      hostId,
      epicId: bot.taskId,
      chatId: bot.botChatId,
      ownerUserId: bot.botOwnerKey,
    });
    return () => waiting.setEditor(surfaceId, null);
  }, [bot, hostId, surfaceId, waiting]);
  useEffect(() => {
    if (session === null || !looking) return;
    session.setSurfaceAttending(surfaceId, true);
    return () => session.setSurfaceAttending(surfaceId, false);
  }, [looking, session, surfaceId]);
  const failed = dismissal === null;
  return draw(
    deferredLine(proposal, status, failed),
    failed,
    <Buttons
      main={null}
      others={
        <CardButton
          label="Dismiss"
          look="secondary"
          busy={typeof dismissal === "string"}
          disabled={!active}
          symbol={null}
          press={() => {
            commit();
            waiting.dismiss(blockId);
          }}
        />
      }
    />,
  );
}

function deferredLine(
  proposal: DeferredTriggerProposalStamp,
  status: string | undefined,
  dismissFailed: boolean,
): string | null {
  if (dismissFailed) return "Couldn’t dismiss";
  switch (proposal.state) {
    case "disconnected":
      return "Disconnected";
    case "unavailable":
      return SCOPE_UNAVAILABLE;
    case "dismissed":
      return null;
    case "waiting":
      if (status === "checking") return "Checking…";
      return status === "failed"
        ? "Couldn't check this trigger. Reopen the chat to try again."
        : "Waiting for someone who can approve.";
  }
}

const styles = StyleSheet.create({
  footer: { gap: 10 },
  notice: { paddingBottom: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  names: { flex: 1, gap: 2 },
  name: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  scope: { fontSize: 15, lineHeight: 20 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: {
    fontSize: 13,
    lineHeight: 18,
    borderRadius: 9,
    borderCurve: "continuous",
    overflow: "hidden",
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  account: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingHorizontal: 14,
  },
  accountName: { flex: 1, fontSize: 17, lineHeight: 22 },
});
