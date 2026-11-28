import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import {
  useCallback,
  useMemo,
  type ComponentProps,
  type ReactNode,
} from "react";
import type {
  SandboxSetupPanel,
  SandboxSetupSubscribeServerFrame,
  SandboxSetupStartResponse,
  SandboxSetupVersionActionRequest,
  SandboxSetupTaskCard,
} from "@traycer/protocol/host/sandbox-setup";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { SandboxSetupTranscriptContext } from "./sandbox-setup-transcript-context";

import {
  useOpenSandboxSetupChat,
  useSandboxSetupVersionAction,
  useStartSandboxSetup,
  type SandboxSetupChatRef,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import {
  useChatSandboxTarget,
  useSandboxSetupData,
  useSandboxSetupIdentity,
  useSandboxSetupVersion,
  type SandboxSetupData,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import {
  useSandboxSetupSubscription,
  type OriginatingVersionCard,
} from "@/hooks/sandbox-setup/use-sandbox-setup-subscription";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupSettings,
  type SandboxSetupVersion,
  type SandboxSetupTarget,
} from "./sandbox-setup-account";
import {
  SandboxSetupError,
  SandboxSetupPanels,
  SandboxSetupProgressCard,
  SandboxSetupWaitingNotice,
} from "./sandbox-setup-cards";
import { SandboxSetupOffer } from "./sandbox-setup-offer";
import { Button } from "@/components/ui/button";
import { SandboxSetupVersionCard } from "./sandbox-setup-version-card";
import { setupReviewPatch } from "./sandbox-setup-script-patch";

interface SandboxSetupChatProps {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly visible: boolean;
  readonly live: boolean;
  readonly isOwner: boolean;
  readonly worktreeBinding: WorktreeBinding | null;
  readonly children: ReactNode;
}

export function SandboxSetupChat(props: SandboxSetupChatProps) {
  const { hostId, epicId, chatId, children, worktreeBinding } = props;
  const target = useChatSandboxTarget(
    hostId,
    props.visible && props.live && props.isOwner,
  );
  const data = useSandboxSetupData(target);
  const active = data.kind === "active";
  const observeSetup = active || (target !== null && data.kind === "error");
  const task = useSandboxSetupSubscription(hostId, epicId, null, observeSetup);
  const setup = useSandboxSetupSubscription(
    hostId,
    epicId,
    chatId,
    observeSetup,
  );
  const taskFrame =
    task.lastEvent?.kind === "task" ? task.lastEvent.state : null;
  const panel =
    setup.lastEvent?.kind === "setup" ? setup.lastEvent.state : null;
  const originatingVersion = setup.originatingVersion;
  const transcript = useSetupTranscript({
    hostId,
    epicId,
    chatId,
    data,
    panel,
    originatingVersion,
    taskFrame,
    refresh: task.sendRefresh,
    worktreeBinding,
  });
  const setupPanel = active ? panel : null;

  return (
    <SandboxSetupTranscriptContext value={transcript}>
      <div
        className={
          setupPanel === null
            ? "contents"
            : "grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,2fr)_minmax(0,1fr)] @2xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] @2xl:grid-rows-1"
        }
      >
        <div
          className={
            setupPanel === null ? "contents" : "flex min-h-0 min-w-0 flex-col"
          }
        >
          {children}
        </div>
        {setupPanel === null || data.kind !== "active" ? null : (
          <aside className="min-w-0 overflow-auto p-2">
            <SandboxSetupPanels
              panel={setupPanel}
              save={
                <SandboxSetupPanelSave
                  hostId={hostId}
                  panel={setupPanel}
                  settings={data.settings}
                  target={data.target}
                />
              }
            />
          </aside>
        )}
      </div>
    </SandboxSetupTranscriptContext>
  );
}

type TaskFrame = Extract<
  SandboxSetupSubscribeServerFrame,
  { kind: "task" }
>["state"];

function useSetupTranscript(props: {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly data: SandboxSetupData;
  readonly panel: SandboxSetupPanel | null;
  readonly originatingVersion: OriginatingVersionCard | null;
  readonly taskFrame: TaskFrame;
  readonly refresh: () => void;
  readonly worktreeBinding: WorktreeBinding | null;
}) {
  const {
    hostId,
    epicId,
    chatId,
    data,
    panel,
    originatingVersion,
    taskFrame,
    refresh,
    worktreeBinding,
  } = props;
  const active = data.kind === "active";
  const hasCards =
    originatingVersion !== null ||
    (panel === null &&
      (taskFrame?.cards.some((card) => isTaskCardHere(card, chatId)) ?? false));
  const hasErrorSurface = hasCards || panel?.card?.kind === "running";
  const renderCards = useCallback(
    (failedRepositories: ReadonlySet<string>) => {
      if (data.kind === "error")
        return hasErrorSurface ? <SandboxSetupError operation="load" /> : null;
      if (data.kind !== "active") return null;
      return (
        <SetupChatCards
          hostId={hostId}
          epicId={epicId}
          chatId={chatId}
          data={data}
          taskFrame={taskFrame}
          originatingVersion={originatingVersion}
          failedRepositories={failedRepositories}
          refresh={refresh}
        />
      );
    },
    [
      chatId,
      data,
      epicId,
      hasErrorSurface,
      hostId,
      originatingVersion,
      refresh,
      taskFrame,
    ],
  );
  return useMemo(() => {
    const toolSwitches = active ? (taskFrame?.toolSwitches ?? []) : [];
    const showCards =
      data.kind === "error" ? hasErrorSurface : active && hasCards;
    return showCards || toolSwitches.length > 0
      ? {
          cards: showCards ? renderCards : null,
          atTail: originatingVersion !== null || panel !== null,
          toolSwitches,
          binding: worktreeBinding,
        }
      : null;
  }, [
    active,
    data.kind,
    hasCards,
    hasErrorSurface,
    originatingVersion,
    panel,
    renderCards,
    taskFrame,
    worktreeBinding,
  ]);
}

function isTaskCardHere(card: SandboxSetupTaskCard, chatId: string): boolean {
  return (
    card.kind !== "offer" ||
    card.originChatId === undefined ||
    card.originChatId === chatId
  );
}

function SandboxSetupPanelSave(props: {
  readonly panel: SandboxSetupPanel;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly hostId: string;
}) {
  const { panel, target, settings, hostId } = props;
  const card = panel.card?.kind === "ready" ? panel.card : null;
  const { data } = useSandboxSetupVersion(
    target.environmentId,
    card?.versionId ?? null,
  );
  const action = useSandboxSetupVersionAction(
    hostId,
    target.environmentId,
    card?.versionId ?? null,
    settings.setup.turnOnCount,
  );
  const ready =
    card !== null &&
    data?.version.state === "ready" &&
    data.version.current &&
    action.data === undefined;
  if (panel.card?.kind !== "running" && !ready) return null;
  return (
    <>
      <Button
        type="button"
        size="sm"
        disabled={!ready || action.isPending}
        onClick={() => {
          if (card === null) return;
          action.mutate({
            action: settings.canEdit ? "approve" : "send",
            versionId: card.versionId,
            setupChat: card.setupChat,
            turnOnCount: settings.setup.turnOnCount,
          });
        }}
      >
        Save setup
      </Button>
      {action.isError ? <SandboxSetupError operation="save" /> : null}
    </>
  );
}

function SetupChatCards(props: {
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly data: {
    readonly target: SandboxSetupTarget;
    readonly settings: SandboxSetupSettings;
    readonly builds: readonly SandboxSetupBuild[];
  };
  readonly taskFrame: TaskFrame;
  readonly originatingVersion: OriginatingVersionCard | null;
  readonly failedRepositories: ReadonlySet<string>;
  readonly refresh: () => void;
}) {
  const { data, originatingVersion, taskFrame, hostId, epicId, chatId } = props;
  if (originatingVersion !== null) {
    return (
      <div className="mx-auto w-full max-w-prose px-3 py-2">
        <ConnectedVersionCard
          card={originatingVersion.card}
          hostId={hostId}
          target={data.target}
          settings={data.settings}
          inSetupChat
          patch={originatingVersion.patch}
          wasWaiting={originatingVersion.wasWaiting}
        />
      </div>
    );
  }
  const cards =
    taskFrame?.cards.filter((card) => isTaskCardHere(card, chatId)) ?? [];
  if (cards.length === 0) return null;
  return (
    <div className="mx-auto flex w-full max-w-prose flex-col gap-3 px-3 py-2">
      {cards.map((card) => (
        <TaskCard
          key={`${card.repository.owner}/${card.repository.repo}`}
          card={card}
          hostId={hostId}
          epicId={epicId}
          target={data.target}
          settings={data.settings}
          setupChat={taskFrame?.setupChat ?? null}
          builds={data.builds}
          refresh={props.refresh}
          failedRepositories={props.failedRepositories}
        />
      ))}
    </div>
  );
}

function TaskCard(props: {
  readonly card: SandboxSetupTaskCard;
  readonly hostId: string;
  readonly epicId: string;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
  readonly setupChat: SandboxSetupChatRef | null;
  readonly refresh: () => void;
  readonly failedRepositories: ReadonlySet<string>;
}) {
  const { card, hostId, target, settings } = props;
  const openChat = useOpenSandboxSetupChat(hostId);
  if (card.kind === "offer") {
    const repositoryKey = sandboxSetupRepositoryKey(card.repository);
    const waiting = settings.waiting.find((entry) =>
      entry.repositories.some(
        (repo) => sandboxSetupRepositoryKey(repo) === repositoryKey,
      ),
    );
    let review: ReactNode = null;
    if (memberRepositoryIsWaiting(settings, card.repository)) {
      review = <SandboxSetupWaitingNotice repository={card.repository} />;
    } else if (settings.canEdit && waiting !== undefined) {
      review = (
        <ConnectedVersionCard
          card={{
            kind: "review",
            repository: card.repository,
            versionId: waiting.versionId,
          }}
          hostId={hostId}
          target={target}
          settings={settings}
          inSetupChat={false}
          patch={undefined}
        />
      );
    }
    return (
      <SandboxSetupOffer
        {...props}
        card={card}
        review={review}
        showDescription={
          !props.failedRepositories.has(
            sandboxSetupRepositoryKey(card.repository),
          )
        }
      />
    );
  }
  if (card.kind === "running") {
    return (
      <SandboxSetupProgressCard
        card={card}
        onOpen={() => openChat(card.setupChat)}
      />
    );
  }
  if (card.kind === "review") {
    return (
      <ConnectedVersionCard
        card={card}
        hostId={hostId}
        target={target}
        settings={settings}
        inSetupChat={false}
        patch={undefined}
      />
    );
  }
  return (
    <TaskVersionCard
      card={card}
      hostId={hostId}
      target={target}
      settings={settings}
    />
  );
}

function memberRepositoryIsWaiting(
  settings: SandboxSetupSettings,
  repository: SandboxSetupTaskCard["repository"],
): boolean {
  const key = sandboxSetupRepositoryKey(repository);
  return (
    !settings.canEdit &&
    settings.waitingRepositories?.some(
      (entry) => sandboxSetupRepositoryKey(entry) === key,
    ) === true
  );
}

type ChatVersionCard = Exclude<
  SandboxSetupTaskCard,
  { kind: "offer" | "running" | "review" }
>;
type ReviewCard = Extract<SandboxSetupTaskCard, { kind: "review" }>;

function TaskVersionCard(props: {
  readonly card: ChatVersionCard;
  readonly hostId: string;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
}) {
  const { hostId, card } = props;
  const { lastEvent } = useSandboxSetupSubscription(
    hostId,
    card.setupChat.epicId,
    card.setupChat.chatId,
    true,
  );
  const change =
    lastEvent?.kind === "setup" ? lastEvent.state?.scriptChange : undefined;
  return (
    <ConnectedVersionCard
      {...props}
      inSetupChat={false}
      patch={change?.versionId === card.versionId ? change.patch : undefined}
    />
  );
}

interface ConnectedVersionCardProps {
  readonly card: ChatVersionCard | ReviewCard;
  readonly hostId: string;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly inSetupChat: boolean;
  readonly patch: string | undefined;
  readonly wasWaiting?: boolean;
}

function ConnectedVersionCard(props: ConnectedVersionCardProps) {
  const query = useSandboxSetupVersion(
    props.target.environmentId,
    props.card.versionId,
  );
  const { userId } = useSandboxSetupIdentity();
  const version = query.data?.version;
  const waitingNotice =
    props.card.kind === "review" &&
    memberRepositoryIsWaiting(props.settings, props.card.repository) ? (
      <SandboxSetupWaitingNotice repository={props.card.repository} />
    ) : null;
  if (query.isError) return <SandboxSetupError operation="load" />;
  if (version === undefined) return waitingNotice;
  if (query.data?.setup.enabled !== true) return null;
  if (query.data.setup.turnOnCount !== props.settings.setup.turnOnCount)
    return null;
  if (version.state === "discarded") return null;
  const author = version.author.userId === userId;
  if (
    !author &&
    (props.card.kind !== "review" ||
      version.state !== "sent" ||
      !props.settings.canEdit)
  )
    return waitingNotice;
  if (props.card.kind === "review" && !author) {
    return <ChatVersionReview {...props} version={version} />;
  }
  return <SetupVersionDecision {...props} version={version} author={author} />;
}

function ChatVersionReview(
  props: ConnectedVersionCardProps & { readonly version: SandboxSetupVersion },
) {
  const { version, target } = props;
  const base = useSandboxSetupVersion(
    target.environmentId,
    version.baseVersionId,
  );
  if (base.isError) return <SandboxSetupError operation="load" />;
  const patch = setupReviewPatch(version, base.data?.version.content.script);
  return <SetupVersionDecision {...props} patch={patch} author={false} />;
}

type SetupVersionDecisionProps = ConnectedVersionCardProps & {
  readonly version: SandboxSetupVersion;
  readonly author: boolean;
};

function SetupVersionDecision(props: SetupVersionDecisionProps) {
  const { card, hostId, target, settings, inSetupChat, version } = props;
  const turnOnCount = settings.setup.turnOnCount;
  const actions = useSandboxSetupVersionAction(
    hostId,
    target.environmentId,
    version.versionId,
    turnOnCount,
  );
  const start = useStartSandboxSetup(
    hostId,
    target.environmentId,
    card.repository,
    turnOnCount,
  );
  const openChat = useOpenSandboxSetupChat(hostId);
  const setupChat = card.kind === "review" ? null : card.setupChat;
  const { saved, view, updateRefused } = setupDecisionView(
    props,
    actions.data,
    start.data,
  );
  if (actions.data?.kind === "discarded") return null;
  const controls = versionDecisionControls(view, saved, inSetupChat, setupChat);
  const perform = (action: "approve" | "send" | "discard") =>
    actions.mutate({
      action,
      versionId: version.versionId,
      turnOnCount,
      setupChat,
    });
  const update = () => {
    if (setupChat === null) return;
    start.mutate(
      {
        epicId: setupChat.epicId,
        repository: card.repository,
        turnOnCount,
        agent: null,
        source: { kind: "update", versionId: version.versionId },
      },
      {
        onSuccess: (result) => {
          if (result.kind === "accepted") openChat(result.setupChat);
        },
      },
    );
  };
  const open = () => {
    if (setupChat !== null) openChat(setupChat);
  };
  const fromReadyCard = inSetupChat && version.state === "ready";
  const updateFailed = start.isError || updateRefused;
  return (
    <SetupVersionDecisionCard
      card={card}
      version={version}
      view={view}
      fromReadyCard={fromReadyCard}
      patch={props.patch}
      pending={actions.isPending || start.isPending}
      onSave={
        controls.save
          ? () => perform(settings.canEdit ? "approve" : "send")
          : undefined
      }
      onUpdate={controls.update ? update : undefined}
      onOpen={controls.open ? open : undefined}
      onDiscard={controls.discard ? () => perform("discard") : undefined}
      saveFailed={actions.isError}
      updateFailed={updateFailed}
    />
  );
}

function setupDecisionView(
  props: SetupVersionDecisionProps,
  action: SandboxSetupVersionActionRequest["outcome"] | undefined,
  start: SandboxSetupStartResponse | undefined,
): {
  saved: boolean;
  view: "ready" | "waiting" | "changed";
  updateRefused: boolean;
} {
  const { version, card } = props;
  const startRefusal = start?.kind === "refused" ? start.code : null;
  const updateRefused =
    startRefusal !== null && startRefusal !== "setup_waiting";
  const saved =
    card.kind === "approved" ||
    version.state === "approved" ||
    action?.kind === "approved";
  if (saved) {
    return { saved, view: retainedVersionView(props), updateRefused: false };
  }
  if (action?.kind === "sent" && version.current)
    return { saved, view: "waiting", updateRefused };
  const actionRefusal = action?.kind === "refused" ? action.code : null;
  const refusal =
    startRefusal === "setup_waiting" ? startRefusal : actionRefusal;
  return {
    saved,
    view: versionCardView(version, props.author, card.kind, refusal),
    updateRefused,
  };
}

function retainedVersionView(
  props: SetupVersionDecisionProps,
): "waiting" | "ready" {
  return props.card.kind === "waiting" ||
    props.wasWaiting === true ||
    !props.settings.canEdit
    ? "waiting"
    : "ready";
}

function versionDecisionControls(
  view: "ready" | "waiting" | "changed",
  saved: boolean,
  inSetupChat: boolean,
  setupChat: SandboxSetupChatRef | null,
) {
  return {
    save: !saved && view === "ready",
    update: !saved && view === "changed" && setupChat !== null,
    open: !inSetupChat && view !== "ready" && setupChat !== null,
    discard: !saved && view !== "waiting",
  };
}

function SetupVersionDecisionCard(
  props: Omit<
    ComponentProps<typeof SandboxSetupVersionCard>,
    "repositories"
  > & {
    readonly card: ConnectedVersionCardProps["card"];
    readonly saveFailed: boolean;
    readonly updateFailed: boolean;
  },
) {
  const { card, saveFailed, updateFailed, ...view } = props;
  return (
    <>
      <SandboxSetupVersionCard {...view} repositories={[card.repository]} />
      {saveFailed ? <SandboxSetupError operation="save" /> : null}
      {updateFailed ? <SandboxSetupError operation="start" /> : null}
    </>
  );
}

function versionCardView(
  version: SandboxSetupVersion,
  isAuthor: boolean,
  cardKind: ChatVersionCard["kind"] | "review",
  refused: "setup_waiting" | "setup_out_of_date" | null,
): "ready" | "changed" | "waiting" {
  if (refused === "setup_waiting") return "waiting";
  if (
    !version.current ||
    cardKind === "out-of-date" ||
    refused === "setup_out_of_date"
  )
    return "changed";
  if (cardKind === "waiting" || (version.state === "sent" && isAuthor))
    return "waiting";
  return "ready";
}
