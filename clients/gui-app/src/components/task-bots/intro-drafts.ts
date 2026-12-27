import { pendingTasks } from "@/stores/home/pending-task";
import { useMemo } from "react";
import type { UseNavigateResult } from "@tanstack/react-router";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { firstHostForNewBot } from "@/lib/bots-in-tasks/new-bot-host";
import {
  pickComposerHost,
  readComposerHostIdSnapshot,
  readComposerPlacementSnapshot,
} from "@/lib/composer/composer-host-snapshot";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { isMobileApp } from "@/lib/mobile-app";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import {
  draftTabIntent,
  newMarkedDraftTabIntent,
} from "@/lib/tab-navigation/intents";
import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  landingDraftIntroShown,
  sameLandingDraftIntro,
  type LandingDraftIntro,
} from "@/stores/home/landing-draft-intro";
import {
  emptyLandingDraftWorkspaceSnapshot,
  isLandingDraftEmpty,
  isOpenLandingDraft,
  landingDraftLeftToMirror,
  landingDraftMayTakeMarker,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";

/**
 * A Start Page draft opened as a new task. Its marker rides on the draft's
 * own row (`LandingDraftTab.intro`), so it is stored, restored and moved with
 * the text on this device. The draft syncs like any other; the marker does not,
 * so another device shows it as a plain draft.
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
 * Open the person's new task: the open one while it is untouched (nothing in
 * it, stored or still being written, and nothing on its way into it: an
 * upload, a dictation, a send), else a fresh draft marked as a new task. A
 * new task with something in it is left exactly as it is.
 */
export function openIntroDraft(
  navigate: UseNavigateResult<string>,
  options: { readonly replace: boolean } | undefined,
): void {
  if (deferDraftUntilBound(() => openIntroDraft(navigate, options))) return;
  const existing = openNewTaskDraftId();
  if (existing !== null) {
    navigateToTabIntent(navigate, draftTabIntent(existing), options);
    return;
  }
  const before = new Set(
    useLandingDraftStore.getState().drafts.map((draft) => draft.id),
  );
  navigateToTabIntent(navigate, newMarkedDraftTabIntent(), options);
  claimOpenedDraft(before);
}

/**
 * Open a new task of its own with `text` in its box for the person to finish
 * or replace. A service may restrict it to its own computers, best first.
 * Otherwise the draft follows the Start page's normal placement.
 */
export function openIntroDraftWithText(
  navigate: UseNavigateResult<string>,
  text: string,
  hostIds: readonly string[] | null,
): void {
  if (
    deferDraftUntilBound(() => openIntroDraftWithText(navigate, text, hostIds))
  )
    return;
  const { hostId: current, byRule } = readComposerPlacementSnapshot(null);
  let hostId = current;
  if (hostIds !== null) {
    const stays = current !== null && hostIds.includes(current);
    hostId =
      firstHostForNewBot([stays ? current : null, ...hostIds]) ?? hostIds[0];
    // A computer the composer chose by itself can still change to one outside.
    if (hostId !== current || byRule) pickComposerHost(hostId);
  }
  const draftId = allocateLandingDraftId();
  const drafts = useLandingDraftStore.getState();
  try {
    drafts.installLandingDraft({
      id: draftId,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      selection: { from: 1, to: text.length + 1 },
      lastTouchedAt: Date.now(),
      settings: useComposerRunSettingsStore
        .getState()
        .getGlobalRunSettings(hostId),
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: false,
      returnedSandbox: null,
      namedHostId: null,
      intro: newTaskMarker(draftId),
      durability: "in-memory",
    });
  } catch {
    // Storage refused the row; it stays readable until the window closes.
  }
  drafts.restoreDraftWorkspaceForHost(draftId, hostId);
  openLandingDraft(navigate, draftId);
}

/** Who owns a computer, or `unknown` while that has not been read. */
export type IntroHostOwner = HostOwnerPrincipal | { readonly kind: "unknown" };

/** A staged sandbox, by the team its configuration belongs to. */
export interface IntroAdmissionSandbox {
  /** `null` for a personal sandbox. */
  readonly teamId: string | null;
}

const COMPUTER_OWNER_UNKNOWN =
  "Couldn't check who this computer belongs to. Try again in a moment.";

const ANOTHER_ACCOUNTS_DRAFT =
  "This draft was started in another account. Sign in to it to send it.";

const SOMEONE_ELSES_COMPUTER =
  "This computer isn't yours. Pick one of your own computers.";

const LEFT_THE_TEAM = "You're no longer in this team.";

const SANDBOX_NEEDS_OWN_COMPUTER =
  "To use this sandbox, pick one of your own computers.";

/** Whether `draftId` is marked at all, whichever account marked it. */
export function isIntroDraft(draftId: string | null): boolean {
  return (
    markerOf(useLandingDraftStore.getState().drafts, draftId) !== undefined
  );
}

/**
 * Why marked draft `draftId` cannot be sent, or `null`. Checked at dispatch,
 * for every send of its text. A new task belongs wherever the computer it is
 * sent on belongs, so only what cannot work at all is refused: a draft of
 * another account, a computer whose owner can't be told or that is someone
 * else's, and a computer or staged sandbox of a team the person has left.
 * `hostOwner` is `null` while no computer here can take the task: the sandbox
 * is checked now, the computer when the send comes back to one.
 */
export function introDraftAdmission(input: {
  readonly draftId: string | null;
  readonly hostOwner: IntroHostOwner | null;
  readonly sandbox: IntroAdmissionSandbox | null;
}): string | null {
  const drafts = useLandingDraftStore.getState().drafts;
  const marker = markerOf(drafts, input.draftId);
  if (marker === undefined) return null;
  if (!landingDraftIntroShown(marker, signedInUserId())) {
    return ANOTHER_ACCOUNTS_DRAFT;
  }
  const { profile, shareableTeams } = useAuthStore.getState();
  const inTeam = (teamId: string): boolean =>
    shareableTeams.some((team) => team.teamId === teamId);
  return (
    computerRefusal(input.hostOwner, profile?.userId ?? null, inTeam) ??
    sandboxRefusal(input.hostOwner, input.sandbox, inTeam)
  );
}

function computerRefusal(
  hostOwner: IntroHostOwner | null,
  userId: string | null,
  inTeam: (teamId: string) => boolean,
): string | null {
  switch (hostOwner?.kind) {
    case undefined:
      return null;
    case "unknown":
      return COMPUTER_OWNER_UNKNOWN;
    case "user":
      return hostOwner.id === userId ? null : SOMEONE_ELSES_COMPUTER;
    case "team":
      return inTeam(hostOwner.id) ? null : LEFT_THE_TEAM;
  }
}

/**
 * A staged sandbox decides too, since the task runs there. A team's computer
 * makes every task it creates the team's, so a sandbox of anyone else can't
 * take one created there. On the person's own computer the task is created
 * as theirs and joins a team sandbox's team as it starts.
 */
function sandboxRefusal(
  hostOwner: IntroHostOwner | null,
  sandbox: IntroAdmissionSandbox | null,
  inTeam: (teamId: string) => boolean,
): string | null {
  if (sandbox === null) return null;
  if (sandbox.teamId !== null && !inTeam(sandbox.teamId)) return LEFT_THE_TEAM;
  if (hostOwner?.kind === "team" && sandbox.teamId !== hostOwner.id) {
    return SANDBOX_NEEDS_OWN_COMPUTER;
  }
  return null;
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
 * under `intro`: that very marker, or none as then.
 */
export function introDraftMarkedAs(
  draftId: string,
  intro: LandingDraftIntro | null,
): boolean {
  const held = introDraftMarker(draftId);
  if (held === null || intro === null) return held === intro;
  return sameLandingDraftIntro(held, intro);
}

/**
 * The open new task a press of New task opens again, `null` for none. Where
 * drafts have tabs, only an untouched one (`untouched`): a press is for a
 * clean composer, so with something in the open one it opens a fresh draft
 * beside it, and the one with text keeps its tab. The installed mobile app
 * has one composer and keeps its open new task whatever it holds.
 */
function openNewTaskDraftId(): string | null {
  const userId = signedInUserId();
  for (const draft of useLandingDraftStore.getState().drafts) {
    if (!isOpenLandingDraft(draft) || draft.intro === undefined) continue;
    if (pendingTasks.getState().has(draft.id)) continue;
    if (!isMobileApp() && !untouched(draft)) continue;
    if (landingDraftIntroShown(draft.intro, userId)) return draft.id;
  }
  return null;
}

/**
 * Whether a draft has nothing of the person's in it or on its way, and may
 * carry a marker at all: its stored row is empty, its editor has nothing
 * waiting to be written there (`workInFlight`, which also holds an upload, a
 * dictation and a send), and it is not a synced draft of another kind
 * (`landingDraftMayTakeMarker`).
 */
function untouched(draft: LandingDraftTab): boolean {
  return (
    isLandingDraftEmpty(draft) &&
    !draftRuntimeRegistry.workInFlight(draft.id) &&
    landingDraftMayTakeMarker(draft)
  );
}

/**
 * The only way a draft is made a new task, a draft just opened as well: only
 * while it is untouched, so a draft that already holds the person's work,
 * restored or resumed, is never turned into a fresh new task. A draft just
 * minted holds nothing and passes. Marks in one write, with the account
 * signed in and the composer's host now. A draft that is not marked is left
 * exactly as it is.
 */
function markUntouchedDraft(draftId: string): void {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  if (draft === undefined || !untouched(draft)) return;
  useLandingDraftStore
    .getState()
    .setDraftIntro(draftId, newTaskMarker(draftId));
}

function newTaskMarker(draftId: string): LandingDraftIntro {
  return {
    kind: "task",
    badgeColor: null,
    openedAt: Date.now(),
    accountId: signedInUserId(),
    hostId: readComposerHostIdSnapshot(draftId),
  };
}

/**
 * Mark draft `draftId`, just opened as a new draft, as a new task: only while
 * it is unmarked and untouched, so a draft resumed with something in it (the
 * installed mobile app resumes its one draft) is left as it is.
 */
export function markOpenedDraftAsNewTask(draftId: string): void {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  if (draft === undefined || draft.intro !== undefined) return;
  markUntouchedDraft(draftId);
}

/**
 * Mark the draft the new-draft navigation opened, only while it is untouched
 * (`markUntouchedDraft`): one minted for it, or the one the installed mobile
 * app resumed, which may hold the person's work, restored or not. The draft is
 * created when the navigation commits, which may be after this returns. The
 * first draft it opens ends the claim, marked or not, so no later draft is
 * taken for it.
 */
function claimOpenedDraft(before: ReadonlySet<string>): void {
  const opened = openedDraftId(before);
  if (opened !== null) {
    markUntouchedDraft(opened);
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
    markUntouchedDraft(later);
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
