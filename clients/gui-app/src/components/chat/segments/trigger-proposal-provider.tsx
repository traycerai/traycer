import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import {
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  TriggerProposalContext,
  ProposalEditContext,
  ProposalDismissConnectContext,
  ProposalWriteContext,
  type ConnectRequest,
  type ProposalConfirmation,
} from "./trigger-proposal-context";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { sendBotConnectorRead } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { connectorSettingsIntent } from "@/lib/settings-navigation";
import type { WaitingTriggers } from "@/stores/chats/waiting-triggers";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";

const ConnectorSettingsVisit = lazy(
  () => import("@/components/settings/environment/connector-settings-visit"),
);

interface Visit extends ConnectRequest {
  readonly intent: ConnectorSettingsIntent;
  readonly address: string;
  readonly bot: ConnectorBotKey;
}

interface Confirmation {
  readonly visit: Visit;
  readonly choice: ProposalConfirmation;
}

/** Keep Settings and its return target above the virtualized message rows. */
export function TriggerProposalProvider(props: {
  readonly bot: ConnectorBotKey | null;
  readonly hostId: string;
  readonly canEdit: boolean;
  /** The chat takes messages: it is not archived, moving or shut. */
  readonly canWrite: boolean;
  readonly canDismissConnect: boolean;
  readonly waitingTriggers?: WaitingTriggers | undefined;
  readonly surfaceId?: string;
  readonly children: ReactNode;
}) {
  const { bot, hostId, canEdit, children } = props;
  const { waitingTriggers, surfaceId } = props;
  const ownerUserId = bot?.botOwnerKey;
  const epicId = bot?.taskId;
  const chatId = bot?.botChatId;
  useLayoutEffect(() => {
    if (
      !canEdit ||
      !waitingTriggers ||
      surfaceId === undefined ||
      epicId === undefined ||
      chatId === undefined ||
      ownerUserId === undefined
    )
      return;
    waitingTriggers.setEditor(surfaceId, {
      hostId,
      epicId,
      chatId,
      ownerUserId,
    });
    return () => waitingTriggers.setEditor(surfaceId, null);
  }, [
    canEdit,
    waitingTriggers,
    surfaceId,
    hostId,
    epicId,
    chatId,
    ownerUserId,
  ]);

  const address = JSON.stringify([
    hostId,
    bot?.taskId,
    bot?.botOwnerKey,
    bot?.botChatId,
  ]);
  const active = useRef<Visit | null>(null);
  const [visit, setVisit] = useState<Visit | null>(null);
  const [confirmed, setConfirmed] = useState<ReadonlyMap<string, Confirmation>>(
    () => new Map(),
  );
  const [subject, setSubject] = useState(address);
  if (
    subject !== address ||
    (!canEdit && (visit !== null || confirmed.size > 0))
  ) {
    setSubject(address);
    setVisit(null);
    setConfirmed(new Map());
  }
  useLayoutEffect(
    () => () => {
      active.current = null;
    },
    [address, canEdit],
  );

  function connect(request: ConnectRequest) {
    if (
      !canEdit ||
      bot === null ||
      active.current !== null ||
      liveSignIn(request.viewer.client, request.viewer.signIn) === null
    )
      return;
    const intent = connectorSettingsIntent(request.provider, {
      kind: "chat",
      environmentId: request.environmentId,
      taskId: bot.taskId,
      chatId: bot.botChatId,
      hostId,
    });
    const next = { ...request, address, intent, bot };
    setConfirmed((previous) => {
      const remaining = new Map(previous);
      remaining.delete(request.blockId);
      return remaining;
    });
    active.current = next;
    setVisit(next);
  }

  function confirmation(request: ConnectRequest) {
    const result = confirmed.get(request.blockId);
    if (result === undefined) return null;
    const previous = result.visit;
    return previous.address === address &&
      previous.environmentId === request.environmentId &&
      previous.provider === request.provider &&
      previous.viewer.client === request.viewer.client &&
      previous.viewer.signIn?.identity === request.viewer.signIn?.identity &&
      previous.viewer.signIn?.session === request.viewer.signIn?.session
      ? result.choice
      : null;
  }

  const current = visit?.address === address && canEdit ? visit : null;
  const session =
    bot === null
      ? null
      : {
          bot,
          hostId,
          tabId: surfaceId,
          canEdit,
          publishedCopy: false,
          connect,
          confirmation,
          waitingTriggers,
          connecting: current !== null,
        };
  return (
    <TriggerProposalContext value={session}>
      <ProposalWriteContext value={props.canWrite}>
        <ProposalDismissConnectContext value={props.canDismissConnect}>
          <ProposalEditContext value={canEdit}>{children}</ProposalEditContext>
        </ProposalDismissConnectContext>
      </ProposalWriteContext>
      {current !== null ? (
        <Suspense fallback={null}>
          <ConnectVisit
            visit={current}
            onReturn={(choice) => {
              if (active.current !== current) return;
              active.current = null;
              setVisit(null);
              if (choice !== null) {
                setConfirmed((previous) =>
                  new Map(previous).set(current.blockId, {
                    visit: current,
                    choice,
                  }),
                );
              }
            }}
          />
        </Suspense>
      ) : null}
    </TriggerProposalContext>
  );
}

function ConnectVisit({
  visit,
  onReturn,
}: {
  readonly visit: Visit;
  readonly onReturn: (choice: ProposalConfirmation | null) => void;
}) {
  const client = useQueryClient();
  const { viewer, bot, intent, provider } = visit;
  // This visit outlives the Settings row. Refresh or a remount can report
  // another installation while the first account is still being checked.
  const phase = useRef<"open" | "refreshing" | "cancelled">("open");
  function cancel() {
    phase.current = "cancelled";
    onReturn(null);
  }
  function finish(
    eventsInstallKey: string | null,
    github: GithubChoice | null,
  ) {
    if (phase.current !== "open") return;
    phase.current = "refreshing";
    void verify(eventsInstallKey, github).then((choice) => {
      if (phase.current === "refreshing") onReturn(choice);
    }, cancel);
  }
  async function verify(
    eventsInstallKey: string | null,
    github: GithubChoice | null,
  ) {
    if (
      eventsInstallKey === null ||
      (provider === "github" && github?.installKey !== eventsInstallKey)
    )
      return null;
    if (liveSignIn(viewer.client, viewer.signIn) === null) return null;
    await invalidateBotConnectorSettings(client);
    if (phase.current !== "refreshing") return null;
    const answer = await client.fetchQuery(
      queryOptions({
        queryKey: botConnectorQueryKeys.descriptors(viewer, bot),
        meta: signInReadMeta(viewer.userId, null),
        queryFn: async () =>
          (
            await sendBotConnectorRead(viewer, {
              op: "descriptors.list",
              bot,
            })
          ).descriptors,
        staleTime: 0,
        retry: false,
      }),
    );
    const row = answer.providers.find((entry) => entry.provider === provider);
    if (liveSignIn(viewer.client, viewer.signIn) === null) return null;
    const offered = row?.installs.some(
      (install) => install.installKey === eventsInstallKey,
    );
    return {
      installKey: offered ? eventsInstallKey : null,
      github: offered ? github : null,
      environmentId: visit.environmentId,
    };
  }
  return (
    <ConnectorSettingsVisit
      intent={intent}
      onConnected={finish}
      onReturn={cancel}
    />
  );
}
