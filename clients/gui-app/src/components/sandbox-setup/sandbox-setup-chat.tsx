import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import { useCallback, useMemo, type ReactNode } from "react";
import { createTwoFilesPatch } from "diff";
import type {
  SandboxSetupPanel,
  SandboxSetupSubscribeServerFrame,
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
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSandboxSetupSubscription } from "@/hooks/sandbox-setup/use-sandbox-setup-subscription";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupSettings,
  type SandboxSetupVersion,
  type SandboxSetupTarget,
} from "./sandbox-setup-account";
import {
  SandboxSetupPanels,
  SandboxSetupProgressCard,
} from "./sandbox-setup-cards";
import { SandboxSetupOffer } from "./sandbox-setup-offer";
import { Button } from "@/components/ui/button";
import { SandboxSetupVersionCard } from "./sandbox-setup-version-card";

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
  const task = useSandboxSetupSubscription(hostId, epicId, null, active);
  const setup = useSandboxSetupSubscription(hostId, epicId, chatId, active);
  const taskFrame =
    task.lastEvent?.kind === "task" ? task.lastEvent.state : null;
  const panel =
    setup.lastEvent?.kind === "setup" ? setup.lastEvent.state : null;
  const renderCards = useCallback(
    (failedRepositories: ReadonlySet<string>) => {
      if (data.kind === "error") return <SetupReadError />;
      if (data.kind !== "active") return null;
      return (
        <SetupChatCards
          hostId={hostId}
          epicId={epicId}
          chatId={chatId}
          data={data}
          taskFrame={taskFrame}
          panel={panel}
          failedRepositories={failedRepositories}
          refresh={task.sendRefresh}
        />
      );
    },
    [chatId, data, epicId, hostId, panel, task.sendRefresh, taskFrame],
  );
  const transcript = useMemo(() => {
    const toolSwitches = active ? (taskFrame?.toolSwitches ?? []) : [];
    const hasCards = data.kind === "error" || hasSetupCards(panel, taskFrame);
    return hasCards || toolSwitches.length > 0
      ? {
          cards: hasCards ? renderCards : null,
          atTail: panel !== null,
          toolSwitches,
          binding: worktreeBinding,
        }
      : null;
  }, [active, data.kind, panel, renderCards, taskFrame, worktreeBinding]);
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

function hasSetupCards(
  panel: SandboxSetupPanel | null,
  taskFrame: TaskFrame,
): boolean {
  if (panel !== null)
    return panel.card !== null && panel.card.kind !== "running";
  return (taskFrame?.cards.length ?? 0) > 0;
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
  const action = useSandboxSetupVersionAction(hostId, target.environmentId);
  const ready =
    card !== null && data?.version.state === "ready" && data.version.current;
  if (panel.card?.kind !== "running" && !ready) return null;
  return (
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
  readonly panel: SandboxSetupPanel | null;
  readonly failedRepositories: ReadonlySet<string>;
  readonly refresh: () => void;
}) {
  const { data, panel, taskFrame, hostId, epicId, chatId } = props;
  if (panel !== null) {
    if (panel.card === null || panel.card.kind === "running") return null;
    return (
      <div className="mx-auto w-full max-w-prose px-3 py-2">
        <ConnectedVersionCard
          card={panel.card}
          hostId={hostId}
          target={data.target}
          settings={data.settings}
          inSetupChat
          patch={panel.scriptChange?.patch}
        />
      </div>
    );
  }
  const cards =
    taskFrame?.cards.filter(
      (card) =>
        card.kind !== "offer" ||
        card.originChatId === undefined ||
        card.originChatId === chatId,
    ) ?? [];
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
    const waiting = settings.waiting.find((entry) =>
      entry.repositories.some(
        ({ owner, repo }) =>
          owner === card.repository.owner && repo === card.repository.repo,
      ),
    );
    const review =
      waiting === undefined ? null : (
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
    return settings.canEdit ? (
      <ConnectedVersionCard
        card={card}
        hostId={hostId}
        target={target}
        settings={settings}
        inSetupChat={false}
        patch={undefined}
      />
    ) : null;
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
}

function ConnectedVersionCard(props: ConnectedVersionCardProps) {
  const query = useSandboxSetupVersion(
    props.target.environmentId,
    props.card.versionId,
  );
  const { userId } = useSandboxSetupIdentity();
  const version = query.data?.version;
  if (query.isError) return <SetupReadError />;
  if (version === undefined || query.data?.setup.enabled !== true) return null;
  if (query.data.setup.turnOnCount !== props.settings.setup.turnOnCount)
    return null;
  if (version.state === "discarded" || version.state === "approved")
    return null;
  const author = version.author.userId === userId;
  if (
    !author &&
    (props.card.kind !== "review" ||
      version.state !== "sent" ||
      !props.settings.canEdit)
  )
    return null;
  if (props.card.kind === "review") {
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
  if (base.isError) return <SetupReadError />;
  const baseScript =
    version.baseVersionId === null ? "" : base.data?.version.content.script;
  const patch =
    baseScript === undefined
      ? undefined
      : createTwoFilesPatch(
          "setup",
          "setup",
          baseScript,
          version.content.script,
          "",
          "",
          { context: 0 },
        );
  return <SetupVersionDecision {...props} patch={patch} author={false} />;
}

function SetupVersionDecision(
  props: ConnectedVersionCardProps & {
    readonly version: SandboxSetupVersion;
    readonly author: boolean;
  },
) {
  const { card, hostId, target, settings, inSetupChat, version } = props;
  const fromReadyCard = inSetupChat && version.state === "ready";
  const actions = useSandboxSetupVersionAction(hostId, target.environmentId);
  const start = useStartSandboxSetup(hostId, target.environmentId);
  const openChat = useOpenSandboxSetupChat(hostId);
  const setupChat = card.kind === "review" ? null : card.setupChat;
  const refused = actions.data?.kind === "refused" ? actions.data.code : null;
  const view = versionCardView(version, props.author, card.kind, refused);
  const turnOnCount = settings.setup.turnOnCount;
  const perform = (action: "approve" | "send" | "discard") =>
    actions.mutate({
      action,
      versionId: version.versionId,
      turnOnCount,
      setupChat,
    });
  const onOpen =
    setupChat !== null && !inSetupChat && view !== "ready"
      ? () => openChat(setupChat)
      : undefined;
  const onUpdate =
    setupChat !== null && view === "changed"
      ? () =>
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
          )
      : undefined;

  return (
    <>
      <SandboxSetupVersionCard
        repository={card.repository}
        version={version}
        view={view}
        fromReadyCard={fromReadyCard}
        patch={props.patch}
        pending={actions.isPending || start.isPending}
        onSave={
          view === "ready"
            ? () => perform(settings.canEdit ? "approve" : "send")
            : undefined
        }
        onUpdate={onUpdate}
        onOpen={onOpen}
        onDiscard={view !== "waiting" ? () => perform("discard") : undefined}
      />
      {actions.isError || start.isError ? <SetupReadError /> : null}
    </>
  );
}

function versionCardView(
  version: SandboxSetupVersion,
  isAuthor: boolean,
  cardKind: ChatVersionCard["kind"] | "review",
  refused: "setup_waiting" | "setup_out_of_date" | null,
): "ready" | "changed" | "waiting" {
  if (
    !version.current ||
    cardKind === "out-of-date" ||
    refused === "setup_out_of_date"
  )
    return "changed";
  if (
    refused === "setup_waiting" ||
    cardKind === "waiting" ||
    (version.state === "sent" && isAuthor)
  )
    return "waiting";
  return "ready";
}

function SetupReadError() {
  return (
    <p
      role="alert"
      className="mx-auto w-full max-w-prose px-3 py-2 text-destructive"
    >
      Could not load setup.
    </p>
  );
}
