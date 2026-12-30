import type { ScopedProviderLocation } from "@/stores/settings/settings-scope-store";
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import type { SettingsSectionId } from "@/lib/settings-sections";
import type { BotPick } from "@/lib/skill-store/skills-pick";
import type {
  OpenSettingsModalOpts,
  SettingsRuleDraft,
} from "@/stores/tabs/system-overlay-types";

/**
 * What an `openSettings` call asked for beyond the section: a tab inside it,
 * and a prepared rule.
 *
 * A store rather than a route param because only one of Settings' two forms
 * is a route. The phone navigates to `/settings/<section>`, and the modal (the
 * only form on a wider window) is not a route at all (its section lives in
 * `useSettingsSectionStore`). `openSettings` arms this before either
 * navigates, so whichever surface mounts the section reads the same intent.
 * It is the `useProvidersFocusStore` shape, one level up.
 *
 * ONE-SHOT, and that is the page's half of the contract: the page applies the
 * intent once (selects the tab, appends the draft) and calls
 * {@link acknowledgeSettingsOpenIntent} with its `id`. Without that, a draft
 * would be appended again every time the page remounted. `id` increases on
 * every arm, so the same tab and draft opened twice are two intents, and an
 * acknowledgement of an older one never clears a newer one.
 *
 * Not persisted: a prepared rule is only ever a proposal, and one that
 * outlived a reload would appear in a section the user did not just ask for.
 */
export interface SettingsOpenIntent {
  readonly hostField?: ScopedProviderLocation;
  readonly id: number;
  readonly section: SettingsSectionId;
  readonly tab: string | null;
  readonly draft: SettingsRuleDraft | null;
  /** The machine to scope Settings to first ({@link OpenSettingsModalOpts}). */
  readonly hostId: string | null;
  /**
   * The open's act, counted by the Environment pick store when it names a
   * machine or a review: either steers the page only while no later act
   * happened ({@link settingsOpenIntentHostId}, {@link useSkillReviewAsked}).
   */
  readonly act: number;
  /** A skill the Skills page opens: itself, its History at a version, or a waiting change's review ({@link armSkillReviewOpenIntent}). */
  readonly review: SkillReviewAsked | null;
  /** An environment whose Skills page opens at a place in it ({@link armSkillPageOpenIntent}). */
  readonly page: SkillPageAsked | null;
}

/**
 * A place in an environment's Skills page: Activity, for the bell's
 * changed-without-approval line; the Needs approval list, for the bell's row
 * of several skills waiting there; and a bot's own skills, for Browse in the
 * bot's settings and Skills in its menu.
 */
export interface SkillPageAsked {
  readonly environmentId: string;
  readonly opens:
    | "activity"
    | "needs approval"
    | { readonly skillsOf: BotPick; readonly hostId: string | null };
}

/**
 * What the Skills page opens on a skill: the skill itself, the review of its
 * waiting change `version`, or its History with the entry for `version`
 * chosen, the version itself or the waiting change it accepted.
 */
export type SkillOpened =
  | { readonly kind: "skill" }
  | { readonly kind: "review"; readonly version: string }
  | { readonly kind: "history"; readonly version: string };

/**
 * What the bell's Review or a chat's skill card asks the Skills page of
 * `environmentId` to open on the skill `skillId`.
 */
export interface SkillReviewAsked {
  readonly environmentId: string;
  readonly skillId: string;
  readonly opens: SkillOpened;
}

interface SettingsOpenIntentState {
  readonly intent: SettingsOpenIntent | null;
  readonly lastId: number;
}

export const useSettingsOpenIntentStore = create<SettingsOpenIntentState>(
  () => ({ intent: null, lastId: 0 }),
);

/**
 * Records what an `openSettings` call asked for, replacing whatever an earlier
 * call left unconsumed.
 *
 * A call with no tab, no draft and no host CLEARS the pending intent rather
 * than leaving it: the user has since asked for Settings without one, and a
 * draft from an earlier card must not surface under a later, unrelated open.
 * So does a call with no section, which names no page to deliver to.
 */
export function armSettingsOpenIntent(opts: OpenSettingsModalOpts): void {
  const { section, tab, draft } = opts;
  // An open names a computer or none. Traycer cloud is no computer: a tab it
  // serves opens Settings on the page alone, never on a Local row for it.
  const hostId = opts.hostId === POOL_HOST_ID ? null : opts.hostId;
  if (section === null || (tab === null && draft === null && hostId === null)) {
    useSettingsOpenIntentStore.setState({ intent: null });
    return;
  }
  const id = useSettingsOpenIntentStore.getState().lastId + 1;
  const act =
    hostId === null
      ? 0
      : useSettingsEnvironmentPickStore.getState().startFollow();
  useSettingsOpenIntentStore.setState({
    intent: {
      id,
      section,
      ...(opts.hostField === undefined ? {} : { hostField: opts.hostField }),
      tab,
      draft,
      hostId,
      act,
      review: null,
      page: null,
    },
    lastId: id,
  });
}

/**
 * Records a skill or a review for the Skills page to open, replacing whatever an earlier
 * open left. Armed after the open that moves Settings to the page, which
 * clears an intent it did not ask for itself. Counted as the person's act, so
 * a later pick or another account drops it before the page opens it.
 */
export function armSkillReviewOpenIntent(review: SkillReviewAsked): void {
  const id = useSettingsOpenIntentStore.getState().lastId + 1;
  const act = useSettingsEnvironmentPickStore.getState().startFollow();
  useSettingsOpenIntentStore.setState({
    intent: {
      id,
      section: "skills",
      tab: null,
      draft: null,
      hostId: null,
      act,
      review,
      page: null,
    },
    lastId: id,
  });
}

/**
 * Records that the Skills page of `page`'s environment opens where `page`
 * says, replacing whatever an earlier open left. Armed and counted as a
 * review is ({@link armSkillReviewOpenIntent}).
 */
export function armSkillPageOpenIntent(page: SkillPageAsked): void {
  const id = useSettingsOpenIntentStore.getState().lastId + 1;
  const act = useSettingsEnvironmentPickStore.getState().startFollow();
  useSettingsOpenIntentStore.setState({
    intent: {
      id,
      section: "skills",
      tab: null,
      draft: null,
      hostId: null,
      act,
      review: null,
      page,
    },
    lastId: id,
  });
}

/** An open of the Skills page at a place in it, with the id of the intent that asked. */
export interface SkillPageOpen {
  readonly id: number;
  readonly opens: SkillPageAsked["opens"];
}

/**
 * The open asked of the Skills page showing `environmentId`, while it is
 * still the person's newest act.
 */
export function useSkillPageAsked(environmentId: string): SkillPageOpen | null {
  const intent = useSettingsOpenIntent("skills");
  const acts = useSettingsEnvironmentPickStore((state) => state.acts);
  if (
    intent === null ||
    intent.page === null ||
    intent.page.environmentId !== environmentId ||
    intent.act !== acts
  )
    return null;
  return { id: intent.id, opens: intent.page.opens };
}

/** A skill or review the bell or a skill card asked the Skills page to open, with the act that asked. */
export interface SkillReviewIntent {
  readonly id: number;
  readonly act: number;
  readonly review: SkillReviewAsked;
}

/**
 * The skill or review asked of the Skills page showing `environmentId`, while
 * that ask is still the person's newest act: a pick or another account since
 * then drops it before it moves the page.
 */
export function useSkillReviewAsked(
  environmentId: string,
): SkillReviewIntent | null {
  const intent = useSettingsOpenIntent("skills");
  const acts = useSettingsEnvironmentPickStore((state) => state.acts);
  if (
    intent === null ||
    intent.review === null ||
    intent.review.environmentId !== environmentId ||
    intent.act !== acts
  )
    return null;
  return { id: intent.id, act: intent.act, review: intent.review };
}

/** Whether no act has happened since the ask that recorded `intent`. */
export function skillReviewStillAsked(intent: SkillReviewIntent): boolean {
  return useSettingsEnvironmentPickStore.getState().acts === intent.act;
}

/**
 * A skill, a review or a page open asked of the Skills page belongs to
 * the Settings visit that went to Skills for it. Moving that visit to another
 * section, or on a phone back to the list of sections (`null`), ends it,
 * before a configuration still being read could hand its Skills page the ask:
 * a later return to Skills opens nothing. Arriving at Skills, the ask's own
 * move, keeps it. Called by each Settings surface, which stays mounted while
 * its section changes.
 */
export function useSkillReviewEndsWithSkills(
  section: SettingsSectionId | null,
): void {
  const previous = useRef(section);
  useEffect(() => {
    if (previous.current === "skills" && section !== "skills") {
      const { intent } = useSettingsOpenIntentStore.getState();
      if (intent !== null && (intent.review !== null || intent.page !== null))
        acknowledgeSettingsOpenIntent(intent.id);
    }
    previous.current = section;
  }, [section]);
}

/**
 * The machine the intent asked for, while the open is still the newest act:
 * a pick made since then is the person's later choice, and the open no
 * longer steers the page to another machine.
 */
export function settingsOpenIntentHostId(
  intent: SettingsOpenIntent,
): string | null {
  if (intent.hostId === null) return null;
  return useSettingsEnvironmentPickStore.getState().acts === intent.act
    ? intent.hostId
    : null;
}

/** Clears the intent the page applied, and only that one. */
export function acknowledgeSettingsOpenIntent(id: number): void {
  const { intent } = useSettingsOpenIntentStore.getState();
  if (intent === null || intent.id !== id) return;
  useSettingsOpenIntentStore.setState({ intent: null });
}

/**
 * The pending intent for `section`, or `null` when there is none or it names
 * another section.
 */
export function useSettingsOpenIntent(
  section: SettingsSectionId,
): SettingsOpenIntent | null {
  return useSettingsOpenIntentStore((state) =>
    state.intent !== null && state.intent.section === section
      ? state.intent
      : null,
  );
}

/** Test-only: drops any pending intent and restarts the id sequence. */
export function resetSettingsOpenIntentForTests(): void {
  useSettingsOpenIntentStore.setState({ intent: null, lastId: 0 });
}

/**
 * A Connect visit belongs to its mounted caller. Opening it on top of the
 * task keeps even a phone's unsaved fields and the chat's scroll position.
 * Only that opening can receive its return.
 */
export interface ConnectorSettingsIntent {
  readonly catalogueId: string;
  readonly returnTo:
    | {
        readonly kind: "bot";
        readonly opening: number;
        readonly hostId: string;
      }
    | {
        readonly kind: "chat";
        readonly environmentId: string;
        readonly taskId: string;
        readonly chatId: string;
        readonly hostId: string;
      };
}
