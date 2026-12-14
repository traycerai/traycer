import { pendingTasks } from "@/stores/home/pending-task";
import { useMemo } from "react";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { LandingOwnerTeam } from "@/components/home/composer/landing-owner-model";
import {
  computerGroupName,
  type TaskListBadgeColor,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import { readComposerHostIdSnapshot } from "@/lib/composer/composer-host-snapshot";
import { isMobileApp } from "@/lib/mobile-app";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import {
  draftTabIntent,
  newMarkedDraftTabIntent,
} from "@/lib/tab-navigation/intents";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  landingDraftIntroShown,
  sameLandingDraftIntro,
  type LandingDraftIntro,
} from "@/stores/home/landing-draft-intro";
import {
  isLandingDraftEmpty,
  isOpenLandingDraft,
  landingDraftLeftToMirror,
  landingDraftMayTakeMarker,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { recordChatGreeting } from "@/stores/task-bots/chat-greeting-store";
import { landFactory, whenSandboxFirstChat } from "./factory-landing";
import { introChoiceSent } from "./intro-scripts";
import { listedFactoryBadgeColor } from "./new-conversation-actions";

export type IntroDraftKind = LandingDraftIntro["kind"];

/** The list environment a draft was started under. */
export type IntroDraftEnvironment = LandingDraftIntro["environment"];

/** What a new task or factory starts with, before its first message. */
export interface IntroDraftSpec {
  readonly kind: IntroDraftKind;
  readonly environment: IntroDraftEnvironment;
  /** The colour the factory takes once it exists; `null` for a task. */
  readonly badgeColor: TaskListBadgeColor | null;
}

/**
 * A Start Page draft opened from the list's New task or New factory, under
 * the environment it was opened for; a new factory opens with the bot's
 * greeting above its composer. Its marker rides
 * on the draft's own row (`LandingDraftTab.intro`), so it is stored, restored
 * and moved with the text, and stays on this device.
 */
export interface IntroDraft extends LandingDraftIntro {
  readonly draftId: string;
}

/** How long a new draft may take to appear before it is not marked. */
const DRAFT_CLAIM_WAIT_MS = 5_000;

const EMPTY_INTRO_DRAFTS: readonly IntroDraft[] = [];

function signedInUserId(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

/** The marker on draft `draftId`'s row, shown to this account or not. */
function markerOf(
  drafts: ReadonlyArray<LandingDraftTab>,
  draftId: string | null,
): LandingDraftIntro | undefined {
  if (draftId === null) return undefined;
  return drafts.find((draft) => draft.id === draftId)?.intro;
}

/** Draft `draftId` as a marked draft this account is shown; `null` otherwise. */
function introDraftNow(draftId: string | null): IntroDraft | null {
  const intro = markerOf(useLandingDraftStore.getState().drafts, draftId);
  if (
    draftId === null ||
    intro === undefined ||
    !landingDraftIntroShown(intro, signedInUserId())
  ) {
    return null;
  }
  return { ...intro, draftId };
}

function useIntroDraft(draftId: string | null): IntroDraft | null {
  const intro = useLandingDraftStore((state) =>
    markerOf(state.drafts, draftId),
  );
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  return useMemo(
    () =>
      draftId === null ||
      intro === undefined ||
      !landingDraftIntroShown(intro, userId)
        ? null
        : { ...intro, draftId },
    [draftId, intro, userId],
  );
}

/**
 * Draft `draftId` as a new factory this account is shown, the one kind that
 * opens on a greeting; `null` for any other draft.
 */
export function useNewFactoryDraft(draftId: string | null): IntroDraft | null {
  const intro = useIntroDraft(draftId);
  return intro?.kind === "factory" ? intro : null;
}

/** Marked drafts that are open and shown to this account, oldest first. */
export function useOpenIntroDrafts(): readonly IntroDraft[] {
  const drafts = useLandingDraftStore((state) => state.drafts);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  return useMemo(() => {
    const marked = drafts
      .flatMap((draft) =>
        draft.intro !== undefined &&
        isOpenLandingDraft(draft) &&
        landingDraftIntroShown(draft.intro, userId)
          ? [{ ...draft.intro, draftId: draft.id }]
          : [],
      )
      .sort((left, right) => left.openedAt - right.openedAt);
    return marked.length === 0 ? EMPTY_INTRO_DRAFTS : marked;
  }, [drafts, userId]);
}

/**
 * Open the person's new task or factory: the open draft of that kind when
 * there is one, else a fresh draft marked with `spec`: `provisional` when
 * `spec` is the window's default read before the environment directory
 * answered. An open draft moves to `spec`'s environment only while it is
 * untouched: nothing in it, stored or still being written, and nothing on
 * its way into it (an upload, a dictation, a send). Otherwise it keeps its
 * environment and opens as it is. One picked for its environment stays there,
 * however the directory answers.
 */
export function openIntroDraft(
  navigate: UseNavigateResult<string>,
  spec: IntroDraftSpec,
  options: { readonly replace: boolean } | undefined,
  provisional: boolean,
): void {
  const existing = openIntroDraftId(spec.kind);
  if (existing !== null) {
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((candidate) => candidate.id === existing);
    const intro = draft?.intro;
    if (draft !== undefined && intro !== undefined) {
      if (intro.environment.id !== spec.environment.id) {
        markUntouchedDraft(existing, spec, provisional);
      } else if (intro.provisional === true && !provisional) {
        const { provisional: _provisional, ...picked } = intro;
        useLandingDraftStore.getState().setDraftIntro(existing, picked);
      }
    }
    navigateToTabIntent(navigate, draftTabIntent(existing), options);
    return;
  }
  const before = new Set(
    useLandingDraftStore.getState().drafts.map((draft) => draft.id),
  );
  navigateToTabIntent(navigate, newMarkedDraftTabIntent(), options);
  claimOpenedDraft(before, spec, provisional);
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

const ANOTHER_ACCOUNTS_DRAFT =
  "This draft was started in another account. Sign in to it to send it.";

/** Whether `draftId` is marked at all, whichever account marked it. */
export function isIntroDraft(draftId: string | null): boolean {
  return (
    markerOf(useLandingDraftStore.getState().drafts, draftId) !== undefined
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
  const marker = markerOf(
    useLandingDraftStore.getState().drafts,
    input.draftId,
  );
  if (marker === undefined) return null;
  const intro = introDraftNow(input.draftId);
  if (intro === null) return ANOTHER_ACCOUNTS_DRAFT;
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
 * group names it. A group with no computer recorded is this computer's. A
 * team's computer makes every task it creates the team's, so a computer-only
 * task can't be kept there; the person is sent to the team instead.
 */
function localAdmission(
  groupHostId: string | null,
  host: IntroAdmissionHost | null,
  sandbox: IntroAdmissionSandbox | null,
): string | null {
  const keeper =
    groupHostId === null
      ? "this computer"
      : computerGroupName(
          readHostDirectoryEntry(groupHostId)?.label ?? null,
          groupHostId,
        );
  if (sandbox !== null) {
    return `This task is kept on ${keeper}, so it can't run on a sandbox.`;
  }
  if (host === null) return null;
  const elsewhere =
    groupHostId === null ? !host.isThisComputer : host.hostId !== groupHostId;
  if (elsewhere) return `This task is kept on ${keeper}. Pick ${keeper}.`;
  if (host.owner.kind === "unknown") return COMPUTER_OWNER_UNKNOWN;
  if (host.owner.kind === "team") {
    const subject = groupHostId === null ? "This computer" : keeper;
    return `${subject} belongs to ${host.owner.name}. Start this task under ${host.owner.name} instead.`;
  }
  return null;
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
 * sends it as it is rather than asking the computer for one. Every marked
 * draft's is: its environment names it.
 */
export function introDraftPinsOwner(draftId: string | null): boolean {
  return introDraftNow(draftId) !== null;
}

/**
 * The owner a marked draft's create sends, the one place it is decided from
 * the draft's environment: the person's for a Personal draft and for a
 * computer-only one (whose computer is checked to be no team's before it is
 * sent), the environment's team for a team draft. A team the person has
 * left is refused before it is sent.
 */
export function useIntroDraftOwner(
  draftId: string | null,
  composerOwner: LandingOwnerTeam | null,
): LandingOwnerTeam | null {
  const intro = useIntroDraft(draftId);
  const teams = useAuthStore((state) => state.shareableTeams);
  return introDraftOwner(intro, teams, composerOwner);
}

/**
 * {@link useIntroDraftOwner} read now, for a send: a draft's environment can
 * be confirmed between the last render and the send (a send held for the
 * environment directory), and the send goes under the environment it has.
 */
export function introDraftOwnerNow(
  draftId: string | null,
  composerOwner: LandingOwnerTeam | null,
): LandingOwnerTeam | null {
  return introDraftOwner(
    introDraftNow(draftId),
    useAuthStore.getState().shareableTeams,
    composerOwner,
  );
}

function introDraftOwner(
  intro: LandingDraftIntro | null,
  teams: ReadonlyArray<{ readonly teamId: string; readonly slug: string }>,
  composerOwner: LandingOwnerTeam | null,
): LandingOwnerTeam | null {
  if (intro === null) return composerOwner;
  const environment = intro.environment;
  if (environment.bucket === "personal" || environment.bucket === "local") {
    return null;
  }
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
 * The names new factory draft `draftId`'s task and its first bot are created
 * with when it is sent with one of its greeting's choices, `text`. Untitled
 * for any other draft or message (a new task offers no choices): those are
 * named by the generated titles, which a name given at create leaves alone.
 */
export function introDraftNames(
  draftId: string | null,
  text: string,
): IntroDraftNames {
  const intro = introDraftNow(draftId);
  const choice =
    intro?.kind === "factory" ? introChoiceSent(intro.kind, text) : null;
  return { task: choice?.task ?? "", bot: choice?.bot ?? "" };
}

/**
 * The task a marked draft was sent as now exists. `intro` is the marker the
 * draft had when its text was sent: a factory draft makes it a factory, and
 * its first chat keeps the factory's greeting above its first message,
 * whatever the draft has become since. A new task opened on no greeting, so
 * its chat keeps none. The draft itself is left as it is, marker and all:
 * the landing removes it while it still holds what was sent, so it never
 * stands unmarked with that text (which would put it in the shared drafts),
 * and keeps it, still a new task or factory, when it has changed since.
 */
export function landIntroDraft(input: {
  readonly intro: LandingDraftIntro | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): void {
  const { intro } = input;
  if (intro?.kind !== "factory") return;
  recordChatGreeting({
    chatId: input.chatId,
    taskId: input.epicId,
    script: intro.kind,
    // A new factory's draft greeted before the task existed.
    mode: "fixed",
    at: intro.openedAt,
    opensInTabId: null,
  });
  landFactory({
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: landedBadgeColor(intro),
  });
}

/**
 * A marked draft's marker as it stands now, to carry with its text: a send
 * takes this as it goes, and lands from it.
 */
export function introDraftMarker(
  draftId: string | null,
): LandingDraftIntro | null {
  return markerOf(useLandingDraftStore.getState().drafts, draftId) ?? null;
}

/**
 * Whether draft `draftId` is marked now as it was when its text was sent
 * under `intro`: that very marker, or none as then. A provisional marker
 * confirmed since (`confirmProvisionalNewTasks`) is still the marker it was
 * sent under: nobody marked the draft anew.
 */
export function introDraftMarkedAs(
  draftId: string,
  intro: LandingDraftIntro | null,
): boolean {
  const held = introDraftMarker(draftId);
  if (held === null || intro === null) return held === intro;
  if (sameLandingDraftIntro(held, intro)) return true;
  if (intro.provisional !== true || held.provisional === true) return false;
  const { provisional: _provisional, ...sent } = intro;
  return sameLandingDraftIntro(held, {
    ...sent,
    environment: held.environment,
  });
}

/**
 * The task a marked draft was sent as now exists with no chat yet: its first
 * agent starts later, on a sandbox. `intro` is the marker taken as the text
 * was handed over, which took the draft's row with it, so nothing is left to
 * clear. A factory draft makes it a factory at once, so it is one even if it
 * is closed before the agent arrives, and that agent's chat keeps the
 * factory's greeting once the sandbox has it.
 */
export function landIntroDraftWithoutChat(input: {
  readonly intro: LandingDraftIntro | null;
  readonly epicId: string;
  readonly hostId: string;
}): void {
  const { intro } = input;
  if (intro?.kind !== "factory") return;
  whenSandboxFirstChat(input.epicId, (chatId) => {
    if (chatId === null) return;
    recordChatGreeting({
      chatId,
      taskId: input.epicId,
      script: intro.kind,
      mode: "fixed",
      at: intro.openedAt,
      opensInTabId: null,
    });
  });
  landFactory({
    hostId: input.hostId,
    epicId: input.epicId,
    badgeColor: landedBadgeColor(intro),
  });
}

/**
 * The factory's colour, chosen as it is created so a factory made since the
 * draft opened, here or elsewhere, is counted.
 */
function landedBadgeColor(intro: LandingDraftIntro): TaskListBadgeColor | null {
  return listedFactoryBadgeColor(intro.environment.id) ?? intro.badgeColor;
}

/**
 * The open draft of `kind` a press of that kind opens again, `null` for none.
 * Not one the mirror holds with nothing in it (`landingDraftLeftToMirror`, a
 * marked draft an older version saved after syncing it): it cannot take the
 * press's environment, so the press opens a fresh draft instead, as a press
 * of the other kind does, and the mirror keeps that one.
 */
function openIntroDraftId(kind: IntroDraftKind): string | null {
  const userId = signedInUserId();
  for (const draft of useLandingDraftStore.getState().drafts) {
    if (!isOpenLandingDraft(draft) || draft.intro?.kind !== kind) continue;
    if (
      pendingTasks.getState().has(draft.id) ||
      landingDraftLeftToMirror(draft)
    )
      continue;
    if (landingDraftIntroShown(draft.intro, userId)) return draft.id;
  }
  return null;
}

/**
 * Whether a draft has nothing of the person's in it or on its way, and may
 * carry a marker at all: its stored row is empty, its editor has nothing
 * waiting to be written there (`workInFlight`, which also holds an upload, a
 * dictation and a send), and the mirror never took it
 * (`landingDraftMayTakeMarker`), whose next copy from the host would replace
 * the row, marker and all.
 */
function untouched(draft: LandingDraftTab): boolean {
  return (
    isLandingDraftEmpty(draft) &&
    !draftRuntimeRegistry.workInFlight(draft.id) &&
    landingDraftMayTakeMarker(draft)
  );
}

/**
 * The only way a draft is made a new task or factory, or moved to another
 * environment or kind, a draft just opened as well: only while it is
 * untouched, so nothing the person wrote or is adding goes somewhere they did
 * not put it. A draft just minted holds nothing and passes; one restored with
 * something in it does not. Marks in one write, with the account signed in
 * and the composer's host now. Returns whether it was marked; a draft that
 * was not is left exactly as it is.
 */
function markUntouchedDraft(
  draftId: string,
  spec: IntroDraftSpec,
  provisional: boolean,
): boolean {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  if (draft === undefined || !untouched(draft)) return false;
  useLandingDraftStore.getState().setDraftIntro(draftId, {
    kind: spec.kind,
    environment: spec.environment,
    badgeColor: spec.badgeColor,
    openedAt: Date.now(),
    accountId: signedInUserId(),
    hostId: readComposerHostIdSnapshot(),
    ...(provisional ? { provisional: true as const } : {}),
  });
  return true;
}

/**
 * Mark draft `draftId`, just opened as a new draft, as a new task under
 * `spec`: only while it is unmarked and untouched, so a draft resumed with
 * something in it (the installed mobile app resumes its one draft) is left as
 * it is.
 */
export function markOpenedDraftAsNewTask(
  draftId: string,
  spec: IntroDraftSpec,
  provisional: boolean,
): boolean {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  if (draft === undefined || draft.intro !== undefined) return false;
  return markUntouchedDraft(draftId, spec, provisional);
}

/**
 * Give every open new task whose environment the opener set provisionally
 * (before the environment directory answered) the answered `spec`'s
 * environment, and confirm it. A draft sent, closed, no longer a new task,
 * or whose environment is not provisional is left as it is.
 */
export function confirmProvisionalNewTasks(spec: IntroDraftSpec): void {
  const store = useLandingDraftStore.getState();
  for (const draft of store.drafts) {
    const intro = draft.intro;
    if (
      intro?.kind !== "task" ||
      intro.provisional !== true ||
      !isOpenLandingDraft(draft)
    ) {
      continue;
    }
    const { provisional: _provisional, ...confirmed } = intro;
    store.setDraftIntro(draft.id, {
      ...confirmed,
      environment: spec.environment,
    });
  }
}

/**
 * Mark the draft the new-draft navigation opened, only while it is untouched
 * (`markUntouchedDraft`): one minted for it, or the one the installed mobile
 * app resumed, which may hold the person's work, restored or not. The draft is
 * created when the navigation commits, which may be after this returns. The
 * first draft it opens ends the claim, marked or not, so no later draft is
 * taken for it.
 */
function claimOpenedDraft(
  before: ReadonlySet<string>,
  spec: IntroDraftSpec,
  provisional: boolean,
): void {
  const opened = openedDraftId(before);
  if (opened !== null) {
    markUntouchedDraft(opened, spec, provisional);
    return;
  }
  let unsubscribe: () => void = () => undefined;
  let timer: number | null = null;
  const stop = (): void => {
    unsubscribe();
    if (timer !== null) window.clearTimeout(timer);
  };
  // Stops before it marks: the mark is itself a change of the drafts.
  unsubscribe = useLandingDraftStore.subscribe(() => {
    const later = openedDraftId(before);
    if (later === null) return;
    stop();
    markUntouchedDraft(later, spec, provisional);
  });
  timer = window.setTimeout(stop, DRAFT_CLAIM_WAIT_MS);
}

/**
 * The draft a new-draft navigation made active. The installed mobile app
 * resumes its one draft instead of minting, so there the draft already open
 * counts, unless it is one the navigation mints over instead
 * (`landingDraftLeftToMirror`): the claim waits for the fresh draft then.
 */
function openedDraftId(before: ReadonlySet<string>): string | null {
  const state = useLandingDraftStore.getState();
  const active = state.activeDraftId;
  if (active === null) return null;
  const draft = state.drafts.find((candidate) => candidate.id === active);
  if (draft === undefined || !isOpenLandingDraft(draft)) return null;
  if (!before.has(active)) return active;
  return isMobileApp() && !landingDraftLeftToMirror(draft) ? active : null;
}
