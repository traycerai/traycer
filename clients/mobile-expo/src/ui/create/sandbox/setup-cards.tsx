import { isSandboxSetupOn } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { SandboxSetupTaskCard } from "@traycer/protocol/host/sandbox-setup";
import { type ReactNode, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  type SandboxSetupOs,
  type SandboxSetupRepository,
  sandboxSetupRepositoryKey,
  type SandboxSetupSettings,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import { sandboxSetupCardBlockId } from "@/components/sandbox-setup/sandbox-setup-transcript-model";
import type { ComputerClient } from "../../../client";
import { tasksById } from "../../../live/directory/tasks-by-id";
import { useReadable } from "../../../live/directory/use-readable";
import { SetupProposalCard } from "../../chat/segments/cards";
import {
  Alert,
  Ask,
  Buttons,
  CardButton,
  commit,
  OpenCard,
  refused,
  Why,
} from "../../chat/segments/cards/kit";
import { useChatState, useSession } from "../../chat/segments/cards/session";
import { useTranscriptState } from "../../chat/segments/context";
import { useCell } from "../../settings/machine/cell";
import { sandboxServiceOf } from "../../settings/machine/sandboxes/service";
import { useSetupDraft } from "../../settings/machine/sandboxes/setup/agent";
import {
  type SetupStore,
  setupStoreOf,
} from "../../settings/machine/sandboxes/setup/store";
import { useNavigator } from "../../shell/navigator";
import { useHosts } from "../computers/placement";
import { setupCardsOf } from "./setup-task";

const LABEL = "Sandbox setup";

interface Chat {
  readonly computer: ComputerClient;
  /** The computer the chat runs on. */
  readonly hostId: string;
  readonly taskId: string;
  readonly chatId: string;
}

/**
 * What a chat on a sandbox says about setting up its environment: an offer
 * for a repository, the task doing it, or a version to review.
 */
export function SetupCards(chat: Chat): ReactNode {
  const { computer, hostId } = chat;
  const { hosts } = useHosts(computer);
  const sandbox = hosts.find((host) => host.hostId === hostId)?.sandbox;
  const environmentId = sandbox?.summary?.environmentId ?? null;
  const os = sandbox?.summary?.os ?? null;
  const store =
    environmentId === null
      ? null
      : setupStoreOf(sandboxServiceOf(computer), environmentId);
  return store === null || os === null ? null : (
    <TaskCards {...chat} store={store} os={os} />
  );
}

interface Place extends Chat {
  readonly store: SetupStore;
  readonly os: SandboxSetupOs;
}

function TaskCards(place: Place) {
  const { computer, taskId, chatId, store, os } = place;
  const { canAct } = useTranscriptState();
  const all = useReadable(setupCardsOf(computer, taskId));
  const cards = all.filter((card) => {
    if (card.kind === "review") return canAct;
    if (card.originChatId !== undefined && card.originChatId !== chatId)
      return false;
    return canAct || card.setupEpicIds !== undefined;
  });
  const reading = useCell(cards.length > 0 ? store.settings[os] : null);
  const settings = reading.data?.value ?? null;
  const on = isSandboxSetupOn(settings);
  const built = useCell(on ? store.builds : null);
  const builds = built.data?.value ?? null;
  if (cards.length === 0 || settings === null || !on || builds === null)
    return null;
  return (
    <View style={styles.cards}>
      {(reading.failed || built.failed) && <Alert>{setupErrorText.load}</Alert>}
      {cards.map((card) => (
        <TaskCard
          key={`${card.kind} ${sandboxSetupRepositoryKey(card.repository)}`}
          place={place}
          card={card}
          settings={settings}
          builds={builds}
          canAct={canAct}
        />
      ))}
    </View>
  );
}

interface CardProps {
  readonly place: Place;
  readonly card: SandboxSetupTaskCard;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
  readonly canAct: boolean;
}

function TaskCard(props: CardProps) {
  const { card, canAct, place } = props;
  if (card.kind === "offer" && card.setupEpicIds !== undefined)
    return (
      <TaskLink
        computer={place.computer}
        setupEpicIds={card.setupEpicIds}
        repository={card.repository}
      >
        {canAct ? <Asked {...props} /> : null}
      </TaskLink>
    );
  return <Asked {...props} />;
}

/** The task that sets the repository up, or `children` when none is left. */
function TaskLink({
  computer,
  setupEpicIds,
  repository,
  children,
}: {
  computer: ComputerClient;
  setupEpicIds: readonly string[];
  repository: SandboxSetupRepository;
  children: ReactNode;
}) {
  const navigator = useNavigator();
  const key = setupEpicIds.join(" ");
  const lookups = useReadable(
    useMemo(() => tasksById(computer, key.split(" ")), [computer, key]),
  );
  const id = setupEpicIds.findLast(
    (taskId) => lookups.get(taskId)?.state === "found",
  );
  const found = id === undefined ? undefined : lookups.get(id);
  if (id === undefined || found?.state !== "found") return children;
  return (
    <OpenCard
      label={LABEL}
      kind={LABEL}
      waiting={false}
      at={null}
      aside={null}
      footer={
        <CardButton
          label="Open task"
          look="secondary"
          symbol={null}
          busy={false}
          disabled={false}
          press={() =>
            navigator.openTask({ id: found.row.id, title: found.row.title })
          }
        />
      }
    >
      <Ask>{`Setting up ${repository.owner}/${repository.repo}`}</Ask>
    </OpenCard>
  );
}

function Asked({ place, card, settings, builds }: CardProps) {
  const { repository } = card;
  const { store, os } = place;
  const key = sandboxSetupRepositoryKey(repository);
  const names = (repositories: readonly SandboxSetupRepository[]) =>
    repositories.some((entry) => sandboxSetupRepositoryKey(entry) === key);
  const versionId =
    card.kind === "review"
      ? card.versionId
      : settings.waiting.find((entry) => names(entry.repositories))?.versionId;
  if (versionId !== undefined)
    return (
      <Version
        environmentId={store.environmentId}
        versionId={versionId}
        repository={repository}
      />
    );
  if (names(settings.waitingRepositories ?? []))
    return (
      <OpenCard
        label={LABEL}
        kind={LABEL}
        waiting={false}
        at={null}
        aside={null}
        footer={null}
      >
        <Ask>{`Setup for ${repository.owner}/${repository.repo}`}</Ask>
        <Why>Waiting for review</Why>
      </OpenCard>
    );
  const { approved, running, setup } = settings;
  const building =
    approved !== null &&
    approved.versionId !== running?.versionId &&
    names(approved.repositories) &&
    builds.some(
      (build) =>
        build.os === os &&
        build.turnOnCount === setup.turnOnCount &&
        build.versionId === approved.versionId &&
        (build.state === "queued" || build.state === "running"),
    );
  return building ? null : (
    <Offer
      key={setup.turnOnCount}
      place={place}
      repository={repository}
      turnOnCount={setup.turnOnCount}
    />
  );
}

/** A version to review, unless the chat's own rows already hold its card. */
function Version({
  environmentId,
  versionId,
  repository,
}: {
  environmentId: string;
  versionId: string;
  repository: SandboxSetupRepository;
}) {
  const held = useChatState(
    useSession(),
    (state) => sandboxSetupCardBlockId(state, versionId) !== null,
    false,
  );
  return held ? null : (
    <SetupProposalCard
      stamp={{ environmentId, versionId, repositories: [repository] }}
    />
  );
}

/** Setting this repository up, while nobody declined it on this turn-on. */
function Offer({
  place,
  repository,
  turnOnCount,
}: {
  place: Place;
  repository: SandboxSetupRepository;
  turnOnCount: number;
}) {
  const { computer, hostId, taskId, store, os } = place;
  const open = useSetupDraft(computer, store.environmentId)(os);
  const reading = useCell(store.offer(os, repository, turnOnCount));
  const [declining, setDeclining] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const unread = reading.failed && <Alert>{setupErrorText.load}</Alert>;
  if (reading.data === null) return unread || null;
  const offer = reading.data.value;
  if (
    open === null ||
    offer === null ||
    offer.declined ||
    !isSandboxSetupOn(offer) ||
    offer.setup.turnOnCount !== turnOnCount
  )
    return null;
  const { owner, repo } = repository;
  const decline = async () => {
    commit();
    setDeclining(true);
    setUnsaved(false);
    const taken = await store.decline(repository, turnOnCount);
    setDeclining(false);
    setUnsaved(!taken);
    if (!taken) refused();
  };
  return (
    <OpenCard
      label={LABEL}
      kind={LABEL}
      waiting={false}
      at={null}
      aside={null}
      footer={
        <Buttons
          main={
            <CardButton
              label="Set up"
              look="primary"
              symbol={null}
              busy={false}
              disabled={declining}
              press={() => {
                commit();
                open(
                  `Set up ${owner}/${repo} for this environment.`,
                  { hostId, epicId: taskId, repository },
                  null,
                );
              }}
            />
          }
          others={
            <CardButton
              label="Not now"
              look="secondary"
              symbol={null}
              busy={declining}
              disabled={false}
              press={() => void decline()}
            />
          }
        />
      }
    >
      <Ask>{`Set up ${owner}/${repo}`}</Ask>
      <Why>New sandboxes start with its tools installed.</Why>
      {unread}
      {unsaved && <Alert>{setupErrorText.save}</Alert>}
    </OpenCard>
  );
}

const styles = StyleSheet.create({ cards: { gap: 12 } });
