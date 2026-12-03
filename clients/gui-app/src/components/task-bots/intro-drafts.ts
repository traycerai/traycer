import { useMemo } from "react";
import { create } from "zustand";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { LandingOwnerTeam } from "@/components/home/composer/landing-owner-model";
import type {
  TaskListBadgeColor,
  TaskListBucket,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { hostNameFromLabel } from "@/lib/host/host-name";
import { isMobileApp } from "@/lib/mobile-app";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import {
  draftTabIntent,
  newDraftTabIntent,
} from "@/lib/tab-navigation/intents";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  isLandingDraftEmpty,
  isOpenLandingDraft,
  markLandingDraftWindowOnly,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { recordChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { landFactory, whenSandboxFirstChat } from "./factory-landing";
import { introChoiceSent } from "./intro-scripts";
import { listedFactoryBadgeColor } from "./new-conversation-actions";

export type IntroDraftKind = "task" | "factory";

/** The list environment a draft was started under. */
export interface IntroDraftEnvironment {
  /**
   * The task list's id for it: `personal`, a computer's `local:<hostId>` or a
   * team's directory id.
   */
  readonly id: string;
  readonly bucket: TaskListBucket;
  /** The team that owns it, for a team environment. */
  readonly ownerId: string | null;
  /** The computer, for a group of computer-only tasks. */
  readonly hostId: string | null;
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
 * window's life only, and the drafts they mark are this window's own: a
 * reload discards them, and no other window shows them.
 */
const useIntroDraftStore = create<IntroDraftState>()(() => ({
  byDraftId: {},
}));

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

/** Who owns a computer, or `unknown` while that has not been read. */
export type IntroHostOwner = HostOwnerPrincipal | { readonly kind: "unknown" };

/** The computer a marked draft's task would be created on. */
export interface IntroAdmissionHost {
  readonly hostId: string;
  readonly owner: IntroHostOwner;
  /** Whether it is this device's own computer. */
  readonly isThisComputer: boolean;
  /** Whether it can make a task a factory; `null` before it has said. */
  readonly makesFactories: boolean | null;
}

/** A staged sandbox, by the team its configuration belongs to. */
export interface IntroAdmissionSandbox {
  /** `null` for a personal sandbox. */
  readonly teamId: string | null;
}

const COMPUTER_OWNER_UNKNOWN =
  "Couldn't check who this computer belongs to. Try again in a moment.";

const COMPUTER_CONNECTING =
  "Still connecting to this computer. Try again in a moment.";

export function isIntroDraft(draftId: string | null): boolean {
  return (
    introDraftIn(useIntroDraftStore.getState().byDraftId, draftId) !== null
  );
}

/**
 * Why marked draft `draftId` cannot be sent, or `null`. Checked at dispatch,
 * for every send of its text: the computer the task is created on and any
 * sandbox it runs on must belong to the draft's environment, and the owner is
 * never changed to fit them. `host` is `null` while no computer here can take
 * the task: the sandbox is checked now, the computer when the send comes back
 * to one.
 */
export function introDraftAdmission(input: {
  readonly draftId: string | null;
  readonly host: IntroAdmissionHost | null;
  readonly sandbox: IntroAdmissionSandbox | null;
}): string | null {
  const intro = introDraftIn(
    useIntroDraftStore.getState().byDraftId,
    input.draftId,
  );
  if (intro === null) return null;
  const auth = useAuthStore.getState();
  const { host, sandbox } = input;
  if (intro.kind === "factory") {
    const refused = factoryAdmission(
      host,
      authorizesCloudCapability(auth.status),
    );
    if (refused !== null) return refused;
  }
  const environment = intro.environment;
  if (environment.bucket === "local") {
    return localAdmission(environment.hostId, host, sandbox);
  }
  if (host?.owner.kind === "unknown") return COMPUTER_OWNER_UNKNOWN;
  if (environment.bucket === "personal") {
    return personalAdmission(host, sandbox, auth.profile?.userId ?? null);
  }
  return teamAdmission(environment.ownerId, host, sandbox);
}

/** A factory is kept in the cloud, by a computer that can make one. */
function factoryAdmission(
  host: IntroAdmissionHost | null,
  signedIn: boolean,
): string | null {
  if (!signedIn) {
    return "Sign in to start a factory. A factory can't be kept only on this computer.";
  }
  if (host === null || host.makesFactories === true) return null;
  if (host.makesFactories === false) {
    return "This computer can't make factories. Update it, or pick another computer.";
  }
  return COMPUTER_CONNECTING;
}

/**
 * A computer-only draft's task is kept on its group's computer, `groupHostId`,
 * so it is created there and never on a sandbox. That computer is named as its
 * group names it. A group with no computer recorded is this computer's.
 */
function localAdmission(
  groupHostId: string | null,
  host: IntroAdmissionHost | null,
  sandbox: IntroAdmissionSandbox | null,
): string | null {
  const keeper =
    groupHostId === null
      ? "this computer"
      : hostNameFromLabel(
          readHostDirectoryEntry(groupHostId)?.label ?? null,
          groupHostId,
        );
  if (sandbox !== null) {
    return `This task is kept on ${keeper}, so it can't run on a sandbox.`;
  }
  if (host === null) return null;
  const elsewhere =
    groupHostId === null ? !host.isThisComputer : host.hostId !== groupHostId;
  return elsewhere ? `This task is kept on ${keeper}. Pick ${keeper}.` : null;
}

/** A Personal draft's task runs on the person's own computers and sandboxes. */
function personalAdmission(
  host: IntroAdmissionHost | null,
  sandbox: IntroAdmissionSandbox | null,
  userId: string | null,
): string | null {
  if (host?.owner.kind === "team") {
    return `This computer belongs to ${host.owner.name}. Pick one of your own computers.`;
  }
  if (host?.owner.kind === "user" && host.owner.id !== userId) {
    return "This computer isn't yours. Pick one of your own computers.";
  }
  if (sandbox !== null && sandbox.teamId !== null) {
    return "Pick one of your own sandboxes.";
  }
  return null;
}

/** A team draft's task runs on that team's computers and sandboxes. */
function teamAdmission(
  teamId: string | null,
  host: IntroAdmissionHost | null,
  sandbox: IntroAdmissionSandbox | null,
): string | null {
  const team = useAuthStore
    .getState()
    .shareableTeams.find((candidate) => candidate.teamId === teamId);
  if (team === undefined) return "You're no longer in this team.";
  if (
    host !== null &&
    (host.owner.kind !== "team" || host.owner.id !== team.teamId)
  ) {
    return `Pick one of ${team.slug}'s computers.`;
  }
  if (sandbox !== null && sandbox.teamId !== team.teamId) {
    return `Pick one of ${team.slug}'s sandboxes.`;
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

/** The names a task and its first bot are created with; `""` for untitled. */
export interface IntroDraftNames {
  readonly task: string;
  readonly bot: string;
}

/**
 * The names marked draft `draftId`'s task and its first bot are created with
 * when it is sent with one of its greeting's choices, `text`. Untitled for any
 * other draft or message: those are named by the generated titles, which a
 * name given at create leaves alone.
 */
export function introDraftNames(
  draftId: string | null,
  text: string,
): IntroDraftNames {
  const intro = introDraftIn(useIntroDraftStore.getState().byDraftId, draftId);
  const choice = intro === null ? null : introChoiceSent(intro.kind, text);
  return { task: choice?.task ?? "", bot: choice?.bot ?? "" };
}

/**
 * The task a marked draft was sent as now exists. Its first chat keeps the
 * greeting above its first message. A factory draft makes it a factory.
 */
export function landIntroDraft(input: {
  readonly draftId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): void {
  const intro = takeIntroDraft(input.draftId);
  if (intro === null) return;
  recordChatGreeting({
    chatId: input.chatId,
    taskId: input.epicId,
    script: intro.kind,
    at: intro.openedAt,
    opensInTabId: null,
  });
  if (intro.kind !== "factory") return;
  landFactory({
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: landedBadgeColor(intro),
  });
}

/**
 * The task a marked draft was sent as now exists with no chat yet: its first
 * agent starts later, on a sandbox, and that agent's chat keeps the greeting
 * once the sandbox has it. A factory draft makes it a factory at once, so it
 * is one even if it is closed before the agent arrives.
 */
export function landIntroDraftWithoutChat(input: {
  readonly draftId: string | null;
  readonly epicId: string;
  readonly hostId: string;
}): void {
  if (input.draftId === null) return;
  const intro = takeIntroDraft(input.draftId);
  if (intro === null) return;
  whenSandboxFirstChat(input.epicId, (chatId) => {
    if (chatId === null) return;
    recordChatGreeting({
      chatId,
      taskId: input.epicId,
      script: intro.kind,
      at: intro.openedAt,
      opensInTabId: null,
    });
  });
  if (intro.kind !== "factory") return;
  landFactory({
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: landedBadgeColor(intro),
  });
}

/**
 * The text of marked draft `from` is now held by draft `to` (a message given
 * back after its send could not go ahead): `to` takes the marker, so it keeps
 * its kind and owner.
 */
export function moveIntroDraft(from: string | null, to: string): void {
  if (from === null || from === to) return;
  const intro = takeIntroDraft(from);
  if (intro === null) return;
  useIntroDraftStore.setState((state) => ({
    byDraftId: { ...state.byDraftId, [to]: { ...intro, draftId: to } },
  }));
  markLandingDraftWindowOnly(to);
}

/**
 * The factory's colour, chosen as it is created so a factory made since the
 * draft opened, here or elsewhere, is counted.
 */
function landedBadgeColor(intro: IntroDraft): TaskListBadgeColor | null {
  return listedFactoryBadgeColor(intro.environment.id) ?? intro.badgeColor;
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
    markLandingDraftWindowOnly(draftId);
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
 * text in it. A message given back into Drafts arrives closed, and stays
 * until it has been opened and closed again.
 */
function watchClosedIntroDrafts(): void {
  if (watchingClosedDrafts) return;
  watchingClosedDrafts = true;
  const seenOpen = new Set<string>();
  useLandingDraftStore.subscribe((state) => {
    const byDraftId = useIntroDraftStore.getState().byDraftId;
    const marked = state.drafts.filter(
      (draft) => introDraftIn(byDraftId, draft.id) !== null,
    );
    for (const draft of marked) if (!draft.closed) seenOpen.add(draft.id);
    const closed = marked.filter(
      (draft) => draft.closed && seenOpen.has(draft.id),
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
