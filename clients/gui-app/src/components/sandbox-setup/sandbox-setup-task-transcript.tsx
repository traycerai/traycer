import { useCallback, useMemo, type ReactNode } from "react";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import type { SandboxSetupTaskCard } from "@traycer/protocol/host/sandbox-setup";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import type { SandboxSetupDraftOrigin } from "@/stores/home/landing-draft-store";
import {
  shownSandboxSetupAnswer,
  useChatSandboxTarget,
  useSandboxSetupData,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSandboxSetupSubscription } from "@/hooks/sandbox-setup/use-sandbox-setup-subscription";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupSettings,
  type SandboxSetupTarget,
} from "./sandbox-setup-account";
import {
  SandboxSetupError,
  SandboxSetupWaitingNotice,
} from "./sandbox-setup-cards";
import { SandboxSetupOffer } from "./sandbox-setup-offer";
import { SandboxSetupProposalCard } from "./sandbox-setup-proposal-card";
import { SandboxSetupTaskLink } from "./sandbox-setup-task-link";
import { SandboxSetupTranscriptContext } from "./sandbox-setup-transcript-context";

type TaskCard = Extract<SandboxSetupTaskCard, { kind: "offer" | "review" }>;
type Origin = Pick<SandboxSetupDraftOrigin, "hostId" | "epicId">;

export function SandboxSetupTaskTranscript(
  props: Origin & {
    readonly chatId: string;
    readonly visible: boolean;
    readonly canAct: boolean;
    readonly worktreeBinding: WorktreeBinding | null;
    readonly children: ReactNode;
  },
) {
  const { hostId, epicId, chatId, children, worktreeBinding, canAct } = props;
  const readingWidth = useReadingWidthStyle();
  const target = useChatSandboxTarget(hostId, props.visible);
  const subscription = useSandboxSetupSubscription(
    hostId,
    epicId,
    target !== null,
  );
  const task = subscription.lastEvent?.state;
  const data = useSandboxSetupData(
    task === undefined || task === null ? null : target,
  );
  // A failed check keeps the last answer's cards, with the error beside them.
  const answer = shownSandboxSetupAnswer(data);
  const failed = data.kind === "error";
  const cards = useMemo(
    () =>
      task?.cards.filter((card) => {
        if (card.kind === "review") return canAct;
        if (card.originChatId !== undefined && card.originChatId !== chatId)
          return false;
        return canAct || card.setupEpicIds !== undefined;
      }) ?? [],
    [canAct, chatId, task],
  );
  const renderCards = useCallback(
    (failedRepositories: ReadonlySet<string>) => {
      if (answer === null) return null;
      return (
        <div
          className={cn(
            CHAT_TRANSCRIPT_COLUMN_CLASS,
            "flex flex-col gap-3 py-2",
            readingWidth.className,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          {failed ? <SandboxSetupError operation="load" /> : null}
          {cards.map((card) => (
            <TaskSetupCard
              key={sandboxSetupRepositoryKey(card.repository)}
              card={card}
              origin={{ hostId, epicId }}
              target={answer.target}
              settings={answer.settings}
              builds={answer.builds}
              canAct={canAct}
              showDescription={
                !failedRepositories.has(
                  sandboxSetupRepositoryKey(card.repository),
                )
              }
            />
          ))}
        </div>
      );
    },
    [
      answer,
      canAct,
      cards,
      epicId,
      failed,
      hostId,
      readingWidth.className,
      readingWidth.maxWidth,
    ],
  );
  const transcript = useMemo(() => {
    const toolSwitches = answer === null ? [] : (task?.toolSwitches ?? []);
    const showCards = cards.length > 0 && answer !== null;
    return showCards || toolSwitches.length > 0
      ? {
          cards: showCards ? renderCards : null,
          binding: worktreeBinding,
          toolSwitches,
        }
      : null;
  }, [answer, cards.length, renderCards, task, worktreeBinding]);
  return (
    <SandboxSetupTranscriptContext value={transcript}>
      {children}
    </SandboxSetupTranscriptContext>
  );
}

function TaskSetupCard(props: {
  readonly card: TaskCard;
  readonly origin: Origin;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
  readonly canAct: boolean;
  readonly showDescription: boolean;
}) {
  const { card, canAct } = props;
  if (card.kind === "offer" && card.setupEpicIds !== undefined)
    return (
      <SandboxSetupTaskLink
        setupEpicIds={card.setupEpicIds}
        repository={card.repository}
      >
        {canAct ? <TaskSetupOffer {...props} /> : null}
      </SandboxSetupTaskLink>
    );
  return <TaskSetupOffer {...props} />;
}

function TaskSetupOffer(props: {
  readonly card: TaskCard;
  readonly origin: Origin;
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
  readonly showDescription: boolean;
}) {
  const { card, origin, target, settings, builds, showDescription } = props;
  const key = sandboxSetupRepositoryKey(card.repository);
  const waiting = settings.waiting.find((entry) =>
    entry.repositories.some((repo) => sandboxSetupRepositoryKey(repo) === key),
  );
  const isWaiting =
    settings.waitingRepositories?.some(
      (repo) => sandboxSetupRepositoryKey(repo) === key,
    ) === true;
  const versionId =
    card.kind === "review" ? card.versionId : waiting?.versionId;
  if (versionId !== undefined) {
    return (
      <SandboxSetupProposalCard
        environmentId={target.environmentId}
        repositories={[card.repository]}
        versionId={versionId}
        source={{
          kind: "review",
          settings,
          onDecided: undefined,
        }}
      />
    );
  }
  return (
    <SandboxSetupOffer
      repository={card.repository}
      origin={origin}
      target={target}
      settings={settings}
      builds={builds}
      review={
        isWaiting ? (
          <SandboxSetupWaitingNotice repository={card.repository} />
        ) : null
      }
      showDescription={showDescription}
    />
  );
}
