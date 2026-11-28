import { useMemo } from "react";
import { create } from "zustand";
import { toast } from "sonner";
import type { UseNavigateResult } from "@tanstack/react-router";
import { queryClient } from "@/lib/query-client";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { LandingOwnerTeam } from "@/components/home/composer/landing-owner-model";
import type {
  TaskListBadgeColor,
  TaskListBucket,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { invalidateTaskListsAfterKindChange } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  taskArtifactIds,
} from "@/lib/bots-in-tasks";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { isSilentHostError } from "@/lib/host-error-toast";
import { isMobileApp } from "@/lib/mobile-app";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import {
  draftTabIntent,
  newDraftTabIntent,
} from "@/lib/tab-navigation/intents";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  isLandingDraftEmpty,
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

export type IntroDraftKind = "task" | "factory";

/** The list environment a draft was started under. */
export interface IntroDraftEnvironment {
  /** The task list's id for it: `personal`, `local` or a team's directory id. */
  readonly id: string;
  readonly bucket: TaskListBucket;
  /** The team that owns it, for a team environment. */
  readonly ownerId: string | null;
}

/** What a new task or factory starts with, before its first message. */
export interface IntroDraftSpec {
  readonly kind: IntroDraftKind;
  readonly environment: IntroDraftEnvironment;
  /** The colour the factory takes once it exists; `null` for a task. */
  readonly badgeColor: TaskListBadgeColor | null;
}

export interface IntroDraft extends IntroDraftSpec {
  readonly draftId: string;
  /** When the bot greeted: the moment the draft was opened. */
  readonly openedAt: number;
}

interface IntroDraftState {
  readonly byDraftId: Readonly<Record<string, IntroDraft>>;
}

/**
 * Start Page drafts opened from the list's New task or New factory, which
 * open with the bot's greeting instead of the Start Page. Held for this
 * window's life only: a draft that outlives a reload is an ordinary draft.
 */
const useIntroDraftStore = create<IntroDraftState>()(() => ({
  byDraftId: {},
}));

const FACTORY_KIND_FAILED =
  "Your task was created, but it couldn't be made a factory.";

/** How long a new draft may take to appear before it is not marked. */
const DRAFT_CLAIM_WAIT_MS = 5_000;

const EMPTY_INTRO_DRAFTS: readonly IntroDraft[] = [];

export function useIntroDraft(draftId: string | null): IntroDraft | null {
  return useIntroDraftStore((state) => introDraftIn(state.byDraftId, draftId));
}

function introDraftIn(
  byDraftId: Readonly<Record<string, IntroDraft>>,
  draftId: string | null,
): IntroDraft | null {
  if (draftId === null || !Object.hasOwn(byDraftId, draftId)) return null;
  return byDraftId[draftId];
}

/** Marked drafts that are still open, oldest first. */
export function useOpenIntroDrafts(): readonly IntroDraft[] {
  const byDraftId = useIntroDraftStore((state) => state.byDraftId);
  const drafts = useLandingDraftStore((state) => state.drafts);
  return useMemo(() => {
    const open = new Set(
      drafts.filter((draft) => isOpenLandingDraft(draft)).map((d) => d.id),
    );
    const marked = Object.values(byDraftId).filter((intro) =>
      open.has(intro.draftId),
    );
    return marked.length === 0 ? EMPTY_INTRO_DRAFTS : marked;
  }, [byDraftId, drafts]);
}

/**
 * Open the person's new task or factory: the open draft of that kind when
 * there is one, else a fresh draft marked with `spec`.
 */
export function openIntroDraft(
  navigate: UseNavigateResult<string>,
  spec: IntroDraftSpec,
): void {
  const existing = openIntroDraftId(spec.kind);
  if (existing !== null) {
    navigateToTabIntent(navigate, draftTabIntent(existing), undefined);
    return;
  }
  const before = new Set(
    useLandingDraftStore.getState().drafts.map((draft) => draft.id),
  );
  navigateToTabIntent(navigate, newDraftTabIntent(null), undefined);
  claimOpenedDraft(before, spec);
}

/**
 * Why a marked draft cannot be sent from this composer, or `null`. Its owner
 * was fixed when it opened, and is never changed to fit the computer: a
 * computer that would give the task to another owner, a team the person has
 * left, or a factory that could only live on this computer is refused.
 */
export function useIntroDraftRefusal(
  draftId: string | null,
  composerOwner: LandingOwnerTeam | null,
): string | null {
  const intro = useIntroDraft(draftId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const teams = useAuthStore((state) => state.shareableTeams);
  if (intro === null) return null;
  if (intro.kind === "factory" && !cloudAuthorized) {
    return "Sign in to start a factory. A factory can't be kept only on this computer.";
  }
  const environment = intro.environment;
  if (environment.bucket === "team") {
    const team = teams.find(
      (candidate) => candidate.teamId === environment.ownerId,
    );
    if (team === undefined) return "You're no longer in this team.";
    if (composerOwner !== null && composerOwner.teamId !== team.teamId) {
      return `This computer belongs to ${composerOwner.slug}. Pick one of ${team.slug}'s computers.`;
    }
  }
  if (environment.bucket === "personal" && composerOwner !== null) {
    return `This computer belongs to ${composerOwner.slug}. Pick one of your own computers.`;
  }
  return null;
}

/**
 * Whether a marked draft's owner was fixed when it opened, so the create
 * sends it as it is rather than asking the computer for one. A Local draft
 * leaves the owner to the computer, as the Start Page does.
 */
export function introDraftPinsOwner(draftId: string | null): boolean {
  if (draftId === null) return false;
  const intro = introDraftIn(useIntroDraftStore.getState().byDraftId, draftId);
  return intro !== null && intro.environment.bucket !== "local";
}

/**
 * The owner a marked draft's create sends: Personal for a Personal draft, the
 * environment's team for a team draft. A Local draft keeps the composer's own
 * owner; a team the person has left is refused before it is sent.
 */
export function useIntroDraftOwner(
  draftId: string | null,
  composerOwner: LandingOwnerTeam | null,
): LandingOwnerTeam | null {
  const intro = useIntroDraft(draftId);
  const teams = useAuthStore((state) => state.shareableTeams);
  if (intro === null) return composerOwner;
  const environment = intro.environment;
  if (environment.bucket === "personal") return null;
  if (environment.bucket === "local") return composerOwner;
  const team = teams.find(
    (candidate) => candidate.teamId === environment.ownerId,
  );
  return team === undefined
    ? composerOwner
    : { teamId: team.teamId, slug: team.slug };
}

/**
 * The task a marked draft was sent as now exists. A factory draft makes it a
 * factory, with the chat its first message opened as the factory's contact.
 */
export function landIntroDraft(input: {
  readonly draftId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): void {
  const intro = takeIntroDraft(input.draftId);
  if (intro === null || intro.kind !== "factory") return;
  void sendFactoryKind({
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: intro.badgeColor,
    contactChatId: input.chatId,
  });
}

/**
 * The task a marked draft was sent as now exists with no chat yet: its first
 * agent starts later, on a sandbox or as a terminal agent. A factory draft
 * makes it a factory at once, so it is one even if it is closed before the
 * agent arrives, then names the first bot that appears in it as the contact,
 * while the task stays open here.
 */
export function landIntroDraftWithoutChat(input: {
  readonly draftId: string | null;
  readonly epicId: string;
  readonly hostId: string;
}): void {
  if (input.draftId === null) return;
  const intro = takeIntroDraft(input.draftId);
  if (intro === null || intro.kind !== "factory") return;
  const write = {
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: intro.badgeColor,
  };
  // The contact is written only after the kind has landed, so a kind write
  // that arrives late cannot clear it.
  void sendFactoryKind({ ...write, contactChatId: null }).then((written) => {
    if (!written) return;
    whenFirstBot(input.epicId, (chatId) => {
      void sendFactoryKind({ ...write, contactChatId: chatId });
    });
  });
}

/** Remove `draftId`'s marker and return what it marked. */
function takeIntroDraft(draftId: string): IntroDraft | null {
  const intro = introDraftIn(useIntroDraftStore.getState().byDraftId, draftId);
  if (intro === null) return null;
  useIntroDraftStore.setState((state) => ({
    byDraftId: Object.fromEntries(
      Object.entries(state.byDraftId).filter(([id]) => id !== draftId),
    ),
  }));
  return intro;
}

/**
 * Run `then` with the first bot that appears in `epicId`'s session here.
 * Stops when the session closes: the factory then keeps no contact, and
 * nothing is left watching.
 */
function whenFirstBot(epicId: string, then: (chatId: string) => void): void {
  const registry = getOpenEpicRegistry();
  let watched: OpenEpicStoreHandle | null = null;
  let unsubscribeStore: () => void = () => undefined;
  let unsubscribeRegistry: () => void = () => undefined;
  let done = false;
  const finish = (): void => {
    done = true;
    unsubscribeStore();
    unsubscribeRegistry();
  };
  const check = (): void => {
    if (done) return;
    const handle = registry.peek(epicId);
    if (handle === null) {
      finish();
      return;
    }
    if (handle !== watched) {
      unsubscribeStore();
      watched = handle;
      unsubscribeStore = handle.store.subscribe(check);
    }
    const chatId = firstBotChatId(handle.store.getState());
    if (chatId === null) return;
    finish();
    then(chatId);
  };
  unsubscribeRegistry = registry.subscribe(check);
  check();
}

function firstBotChatId(state: OpenEpicState): string | null {
  const census = censusOf({
    chatIds: state.chats.allIds,
    terminalAgentIds: state.tuiAgents.allIds,
    artifactIds: taskArtifactIds(state),
  });
  const records = state.chats.allIds
    .filter((id) => Object.hasOwn(state.chats.byId, id))
    .map((id) => classifiableChat(state.chats.byId[id]));
  return botsForPane(records, census).at(0)?.id ?? null;
}

interface FactoryKindWrite {
  readonly hostId: string;
  readonly epicId: string;
  readonly badgeColor: TaskListBadgeColor | null;
  /** `null` while the factory has no bot yet. */
  readonly contactChatId: string | null;
}

/**
 * Sent from outside any component: the task lands after the draft that sent
 * it has gone, so nothing mounted is left to own a mutation. The task and its
 * kind are two outcomes: a failed kind keeps the task, and Try again writes
 * the kind on that same task, creating and sending nothing again. Resolves
 * whether the kind was written.
 */
async function sendFactoryKind(input: FactoryKindWrite): Promise<boolean> {
  const client = resolveNamedHostClient(getHostBindingSnapshot(), input.hostId);
  if (client === null) {
    offerFactoryKindRetry(input);
    return false;
  }
  try {
    await client.request("epic.setTaskKind", {
      epicId: input.epicId,
      kind: "factory",
      badgeColor: input.badgeColor,
      contactChatId: input.contactChatId,
    });
    invalidateTaskListsAfterKindChange(queryClient);
    return true;
  } catch (caught) {
    if (isSilentHostError(toHostRpcError(caught, "epic.setTaskKind"))) {
      return false;
    }
    offerFactoryKindRetry(input);
    return false;
  }
}

function offerFactoryKindRetry(input: FactoryKindWrite): void {
  toast.error(FACTORY_KIND_FAILED, {
    id: `factory-kind:${input.epicId}`,
    action: {
      label: "Try again",
      onClick: () => {
        void sendFactoryKind(input);
      },
    },
  });
}

function openIntroDraftId(kind: IntroDraftKind): string | null {
  const byDraftId = useIntroDraftStore.getState().byDraftId;
  const drafts = useLandingDraftStore.getState().drafts;
  for (const draft of drafts) {
    if (!isOpenLandingDraft(draft)) continue;
    if (introDraftIn(byDraftId, draft.id)?.kind === kind) return draft.id;
  }
  return null;
}

/**
 * Mark the draft the new-draft navigation opened. The draft is created when
 * the navigation commits, which may be after this returns.
 */
function claimOpenedDraft(
  before: ReadonlySet<string>,
  spec: IntroDraftSpec,
): void {
  const claim = (): boolean => {
    const draftId = openedDraftId(before);
    if (draftId === null) return false;
    useIntroDraftStore.setState((state) => ({
      byDraftId: {
        ...state.byDraftId,
        [draftId]: { ...spec, draftId, openedAt: Date.now() },
      },
    }));
    watchClosedIntroDrafts();
    return true;
  };
  if (claim()) return;
  let unsubscribe: () => void = () => undefined;
  let timer: number | null = null;
  const stop = (): void => {
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
  unsubscribe = useLandingDraftStore.subscribe(() => {
    if (claim()) stop();
  });
  timer = window.setTimeout(stop, DRAFT_CLAIM_WAIT_MS);
}

let watchingClosedDrafts = false;

/**
 * A new task or factory is nothing until its first message, so closing its
 * tab discards it, where the Start Page would keep a closed draft that has
 * text in it.
 */
function watchClosedIntroDrafts(): void {
  if (watchingClosedDrafts) return;
  watchingClosedDrafts = true;
  useLandingDraftStore.subscribe((state) => {
    const byDraftId = useIntroDraftStore.getState().byDraftId;
    const closed = state.drafts.filter(
      (draft) => draft.closed && introDraftIn(byDraftId, draft.id) !== null,
    );
    if (closed.length === 0) return;
    const closedIds = new Set(closed.map((draft) => draft.id));
    useIntroDraftStore.setState((current) => ({
      byDraftId: Object.fromEntries(
        Object.entries(current.byDraftId).filter(([id]) => !closedIds.has(id)),
      ),
    }));
    for (const id of closedIds) useLandingDraftStore.getState().deleteDraft(id);
  });
}

/**
 * The draft a new-draft navigation made active. The installed mobile app
 * resumes its one draft instead of minting, so there an existing empty draft
 * counts.
 */
function openedDraftId(before: ReadonlySet<string>): string | null {
  const state = useLandingDraftStore.getState();
  const active = state.activeDraftId;
  if (active === null) return null;
  const draft = state.drafts.find((candidate) => candidate.id === active);
  if (draft === undefined || !isOpenLandingDraft(draft)) return null;
  if (!before.has(active)) return active;
  return isMobileApp() && isLandingDraftEmpty(draft) ? active : null;
}
