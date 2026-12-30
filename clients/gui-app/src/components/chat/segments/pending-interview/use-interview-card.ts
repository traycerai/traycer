import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  InterviewAnswer,
  InterviewQuestion,
} from "@traycer/protocol/persistence/epic/schemas";
import { registerComposerFocus } from "@/lib/composer/composer-focus-registry";
import {
  cancelPrimaryFocusIntent,
  requestPrimaryFocusIfEligible,
} from "@/lib/focus/primary-focus-coordinator";
import { questionAllowsCustomAnswer } from "@/components/chat/segments/interview-custom-answer";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import { chatTileCatalogActivity } from "@/components/epic-canvas/renderers/chat-tile-surface-activity";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  usePaneFocused,
  usePaneFocusProbe,
} from "@/components/epic-tabs/pane-visibility-context";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";
import {
  discardInterviewDraft,
  readInterviewDraftSnapshot,
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  bindInterviewDraftHost,
  unbindInterviewDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  draftsFromStoredAnswers,
  draftHasContent,
  draftHasState,
  draftToAnswerValues,
  draftToStoredAnswer,
  emptyDraft,
  replaceDraftAt,
  type DraftAnswer,
} from "./interview-draft";

// Brief window where the just-picked single-select option stays highlighted
// before the card auto-advances, so the choice visibly registers. The page
// transition runs at the same speed so the two motions read as one.
export const ADVANCE_DELAY_MS = 110;
export const QUESTION_TRANSITION = {
  duration: ADVANCE_DELAY_MS / 1000,
  ease: "easeOut",
} as const;

// Only a multi-line textarea needs Enter for newlines; the single-line Other
// input lets Enter proceed/submit.
function isMultilineField(target: EventTarget | null): boolean {
  return (
    (target instanceof HTMLElement && target.tagName === "TEXTAREA") ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

// Buttons self-activate on Enter natively (options, Skip, the pager, Submit),
// so the card-level Enter handler defers to whichever button has focus.
function isButtonTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLButtonElement;
}

// Maps a bare "1".."9" key to its number; everything else is null.
function digitFromEventKey(key: string): number | null {
  if (key.length !== 1 || key < "1" || key > "9") return null;
  return Number.parseInt(key, 10);
}

interface UseInterviewCardArgs {
  chatId: string;
  blockId: string;
  // The task the chat is in: the stored answers are kept under it.
  epicId: string;
  hostId?: string | null;
  questions: ReadonlyArray<InterviewQuestion>;
  // Whether this card's chat tab is the active one in its pane. Gates focus so
  // a pending interview in a background pane never steals focus, and the card
  // refocuses when its tab/pane becomes active - the same contract the Tiptap
  // composer follows.
  isActive: boolean;
  // True while a Submit/Skip this card sent is still in flight or accepted but
  // not yet resolved by the host (derived from the chat session's pending /
  // accepted actions, scoped to this block). Gates every affordance so the same
  // action cannot be double-sent; it clears on a rejected/failed ack, leaving
  // the retained draft for retry.
  isBusy: boolean;
  onSubmit:
    | ((
        blockId: string,
        answers: ReadonlyArray<InterviewAnswer>,
      ) => string | null)
    | null;
  onSkip:
    | ((
        blockId: string,
        reason: string,
        draftAnswers: ReadonlyArray<InterviewAnswer> | undefined,
      ) => string | null)
    | null;
}

// The single-select advance timer's fire-time inputs: everything it must take
// from the CURRENT render rather than the one that armed it, because each is
// derived from `questions` and a repeated `interview.requested` rewrites those
// in place. Filled every render; see the ref that holds it.
interface InterviewAdvanceInputs {
  readonly readCanonicalState: () => {
    readonly pageIndex: number;
    readonly drafts: ReadonlyArray<DraftAnswer>;
  };
  readonly total: number;
  readonly submitDrafts: (answerDrafts: ReadonlyArray<DraftAnswer>) => void;
  readonly navigate: (
    direction: 1 | -1,
    answerDrafts: ReadonlyArray<DraftAnswer>,
  ) => void;
}

// Owns every behavior of the pending interview card - draft state, paging,
// the highlight-then-advance timer, dispatch locking, and the keyboard
// shortcuts - so the components stay purely presentational. Attach
// `containerRef` to the focusable card element.
export function useInterviewCard(args: UseInterviewCardArgs) {
  const {
    chatId,
    blockId,
    questions,
    isActive,
    isBusy,
    onSubmit,
    onSkip,
    epicId,
    hostId,
  } = args;
  const composerSurfaceId = useId();
  const total = questions.length;
  const paneActivationFocusIntent = usePaneActivationFocusIntent();
  // The card stands in for the Tiptap composer, so it owns focus on exactly
  // the composer's own terms - the tile's `isActive` AND pane focus AND tab
  // selection (`chatComposerFocused` -> `chatTileCatalogActivity`). The tile
  // flag alone deliberately excludes top-level tab focus, so a hosted body in
  // a BACKGROUND top-level tab still reports `isActive`, and a card trusting
  // it registers as an active composer from behind whatever the user is
  // actually looking at.
  const paneFocused = usePaneFocused();
  const tabSelected = useTabBodySelected();
  const isPaneFocusedNow = usePaneFocusProbe();
  const focusActive = chatTileCatalogActivity(
    paneFocused,
    tabSelected,
    isActive,
  );

  // The persisted row for THIS (chat, block) is the canonical draft state.
  // Subscribing (rather than reading it once) keeps duplicate live views of the
  // same chat in lockstep and means a write always merges against the latest
  // answers, so one view can never overwrite another's progress with a stale
  // full snapshot. The row is a stable reference between unrelated store writes,
  // so this selector never churns renders. `selectInterviewDraft` reads through
  // own-property checks so a `"__proto__"` id resolves to null, not the
  // prototype.
  const draftAddress = useMemo(() => ({ epicId, chatId }), [epicId, chatId]);
  const storedDraft = useInterviewDraftStore((state) =>
    selectInterviewDraft(state.draftsByAddress, draftAddress, blockId),
  );
  const saveStoredDraft = useInterviewDraftStore((state) => state.saveDraft);

  useEffect(() => {
    if (hostId === null || hostId === undefined) return;
    bindInterviewDraftHost(draftAddress, blockId, hostId);
    return () => {
      unbindInterviewDraftHost(draftAddress, blockId, hostId);
    };
  }, [blockId, draftAddress, hostId]);

  // The pager INDEX is canonical (persisted with the row); `step` is per-view
  // ephemeral animation direction and never persists.
  const [step, setStep] = useState<1 | -1>(1);
  // The just-picked single-select option, highlighted until auto-advance.
  // Keep its interaction-time index because labels can repeat.
  const [pendingOptionIndex, setPendingOptionIndex] = useState<number | null>(
    null,
  );

  const containerRef = useRef<HTMLElement | null>(null);
  const advanceTimerRef = useRef<number | null>(null);
  // The single-select advance timer (~110ms) closes over `submitDrafts`/
  // `navigate` from the render that scheduled it, which in turn closed over
  // that render's `isBusy`. If another live view sends an action before the
  // timer fires, this render's `isBusy` guard inside those functions is
  // already stale. Track the latest value in a ref so the timer can re-check
  // it at fire time instead of trusting its own scheduling-time snapshot.
  const latestIsBusyRef = useRef(isBusy);
  useEffect(() => {
    latestIsBusyRef.current = isBusy;
  }, [isBusy]);
  // The same staleness one level up, and why `isBusy` alone is not enough:
  // everything else that timer reads is derived from its render's QUESTIONS,
  // and a repeated `interview.requested` for this block updates questions IN
  // PLACE (the card is keyed by chat and block, so it does not remount). Each
  // of these was wrong in its own way against the shape that replaced them:
  //
  // - `readCanonicalState` maps the stored row onto option INDICES for the
  //   questions it was given. Reordered options are repaired by label there
  //   (`draftFromStoredAnswer`), so reading with the old list and submitting
  //   with the new one silently answers with a DIFFERENT option - pick
  //   `Alpha` from `[Alpha, Beta]`, receive `[Beta, Alpha]`, send `Beta`.
  // - `total`, and so `isLast`, decides submit-versus-advance from a question
  //   COUNT that a repeated request can change.
  // - `submitDrafts` guards on questions through `hasUnanswerableQuestion` and
  //   `answersFromDrafts`'s per-question free-text test, so a channel
  //   withdrawn during the highlight window would still be submitted from.
  // - `navigate` looked innocent and is not: it persists through
  //   `persistDraft`, which pairs each draft with `questions.at(index)` to
  //   write labels. Fresh drafts against a stale question list mislabels the
  //   stored row exactly as the submit path would.
  //
  // So the ref carries the whole fire-time surface rather than one member of
  // it - the previous revision held only `submitDrafts` and left the three
  // beside it stale. What stays captured is deliberate: `safeIndex` and
  // `optionIndex` are the page and option this timer was ARMED on, and the
  // guards below exist to compare them against canonical state.
  const latestFireTimeRef = useRef<InterviewAdvanceInputs | null>(null);

  const drafts = useMemo(
    () => draftsFromStoredAnswers(storedDraft?.answers, questions),
    [questions, storedDraft],
  );

  const safeIndex = Math.min(
    Math.max(storedDraft?.pageIndex ?? 0, 0),
    Math.max(total - 1, 0),
  );
  const question = total > 0 ? questions[safeIndex] : null;
  const draft = drafts[safeIndex] ?? emptyDraft();
  // Every text field this card can render belongs to the custom-answer
  // channel - the standalone free-text textarea when there are no options, the
  // Other row's input when there are. So a withdrawn channel means NO field,
  // and both focus predicates below hang off this one fact rather than
  // re-deriving it.
  const allowsCustomAnswer =
    question !== null && questionAllowsCustomAnswer(question);
  // "This question renders a text field the card should yield focus to."
  // Withdrawing free text from an OPTIONLESS question renders no field at all
  // (`QuestionPage` returns null), so yielding to one would leave nothing
  // focused: the card's native key handler owns Escape/Skip and the pager, and
  // it never receives them until the user clicks. The predicate has to name the
  // rendered field, not merely the absence of options.
  const freeTextQuestion =
    question !== null && question.options.length === 0 && allowsCustomAnswer;

  const isLast = safeIndex >= total - 1;
  const answeredCount = drafts.filter(draftHasContent).length;
  // `isBusy` is the ack-aware gate: an interview action this card sent is in
  // flight or accepted-but-unresolved. It blocks re-sends, edits, paging,
  // keyboard actions, and forks. It clears on a rejected/failed ack (the
  // interview stays pending), so the retained draft is retryable then - but not
  // an immediate double-submit while the first send is still live.
  const canAdvance = total > 0 && safeIndex < total - 1 && !isBusy;
  // A question with no options AND no free text has no answer channel at all.
  // The raiser is not supposed to emit that pair (see `allowsCustomAnswer` in
  // `content-blocks.ts`), and every producer refuses or downgrades it, but the
  // schema tolerates it deliberately - rejecting there would drop a whole
  // content block rather than one bad question - so the renderer is the
  // documented fail-safe and has to actually be one.
  //
  // `question-page` already renders no input for such a question. Without this
  // the card still offered an ENABLED Submit beside it, and Enter would send
  // `values: []` down a channel that requires a listed option. Skip is the
  // only honest exit, which is exactly what the schema comment promises.
  //
  // Scoped to the WHOLE interview, not the current page: one submission
  // carries every question's answer, so an unanswerable question anywhere
  // invalidates the submit rather than just its own page.
  const hasUnanswerableQuestion = questions.some(
    (q) => q.options.length === 0 && !questionAllowsCustomAnswer(q),
  );
  const canSubmit =
    total > 0 && onSubmit !== null && !isBusy && !hasUnanswerableQuestion;
  const canSkip = onSkip !== null && !isBusy;

  // Read the LATEST canonical row at call time rather than trusting a
  // render-time closure. A delayed single-select callback (see `toggleOption`)
  // fires ~110ms later, by which point a duplicate view may have edited the
  // answers or navigated to another page; replaying a captured snapshot would
  // clobber it. The page index is clamped exactly like `safeIndex` so the two
  // are comparable.
  const readCanonicalState = () => {
    const latest = readInterviewDraftSnapshot(draftAddress, blockId);
    return {
      pageIndex: Math.min(
        Math.max(latest?.pageIndex ?? 0, 0),
        Math.max(total - 1, 0),
      ),
      drafts: draftsFromStoredAnswers(latest?.answers, questions),
    };
  };

  // Write with the originating action so a tab switch cannot unmount the card
  // before an effect flushes. Untouched interviews never create stored rows.
  const persistDraft = (
    nextPageIndex: number,
    nextDrafts: ReadonlyArray<DraftAnswer>,
  ) => {
    if (nextPageIndex === 0 && !nextDrafts.some(draftHasState)) {
      discardInterviewDraft(draftAddress, blockId);
      return;
    }
    saveStoredDraft(draftAddress, blockId, {
      pageIndex: nextPageIndex,
      answers: nextDrafts.map((draft, index) => {
        const question = questions.at(index);
        if (question === undefined) {
          return {
            selected: [],
            selectedOptionIndices: [],
            otherText: draft.otherText,
            otherSelected: draft.otherSelected,
          };
        }
        return draftToStoredAnswer(draft, question);
      }),
    });
  };

  const updateDraft = (next: DraftAnswer): ReadonlyArray<DraftAnswer> => {
    const nextDrafts = replaceDraftAt(drafts, safeIndex, next);
    // Persisting is the only write: the store subscription re-derives `drafts`
    // and re-renders, so there is no separate local copy to drift out of sync.
    persistDraft(safeIndex, nextDrafts);
    return nextDrafts;
  };

  const clearAdvanceTimer = () => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  };

  const navigate = (
    direction: 1 | -1,
    answerDrafts: ReadonlyArray<DraftAnswer>,
  ) => {
    if (isBusy) return;
    clearAdvanceTimer();
    setPendingOptionIndex(null);
    const nextIndex = Math.min(
      Math.max(safeIndex + direction, 0),
      Math.max(total - 1, 0),
    );
    // At the first or last question the page does not move: writing the
    // unchanged draft would make it outrank the host's later delete.
    if (nextIndex === safeIndex) return;
    setStep(direction);
    // The index is canonical: persist it so the subscription moves this view
    // (and any duplicate view) to the new page.
    persistDraft(nextIndex, answerDrafts);
  };

  const goNext = () => navigate(1, drafts);
  const goPrevious = () => navigate(-1, drafts);

  const answersFromDrafts = (answerDrafts: ReadonlyArray<DraftAnswer>) =>
    questions.map((q, i) => {
      const source = answerDrafts[i] ?? emptyDraft();
      // Evidence must agree with the values beside it: `draftToAnswerValues`
      // drops a withdrawn Other, so recording `customText` here would attach
      // evidence of a custom answer to an answer that carries none.
      const otherSelected =
        source.otherSelected && questionAllowsCustomAnswer(q);
      const optionIndices = [...source.selected].filter(
        (index) => index >= 0 && index < q.options.length,
      );
      const optionLabels = optionIndices.flatMap((index) => {
        const option = q.options.at(index);
        return option === undefined ? [] : [option.label];
      });
      return {
        questionId: q.questionId,
        question: q.question,
        values: [...draftToAnswerValues(source, q)],
        notes: null,
        selection:
          !source.selectionEvidenceExact ||
          (optionIndices.length === 0 && !otherSelected)
            ? null
            : {
                questionIndex: i,
                optionIndices,
                optionLabels,
                customText: otherSelected
                  ? source.otherText.trim() || null
                  : null,
              },
      };
    });

  const submitDrafts = (answerDrafts: ReadonlyArray<DraftAnswer>) => {
    if (onSubmit === null || isBusy) return;
    // Here rather than only on the button's `disabled`: `proceed()` reaches
    // submit from Enter on the last page, and it checks `isBusy` alone - so a
    // gate applied to `canSubmit` at the call site would leave the keyboard
    // path open. This is the one choke point every submit passes through.
    if (hasUnanswerableQuestion) return;
    clearAdvanceTimer();
    // Submit is unconditional OTHERWISE: unanswered questions go through with
    // empty values (draftToAnswerValues returns [] for an empty draft). The
    // exception above is a question with no answer channel at all, which is
    // not "unanswered" but unanswerABLE - see `hasUnanswerableQuestion`.
    const answers: InterviewAnswer[] = answersFromDrafts(answerDrafts);
    setPendingOptionIndex(null);
    // Fire and keep the draft: a returned client action id only proves the
    // renderer sent the action, not that the host accepted it. The draft is
    // cleared authoritatively when the interviewAnswered lifecycle frame lands
    // (chat-session-store); a rejection keeps it for retry.
    onSubmit(blockId, answers);
  };

  // No dependency array on purpose: these are rebuilt every render, and the
  // point of the ref is to hold the CURRENT ones.
  //
  // `useLayoutEffect`, not `useEffect`, and that is the whole guarantee: a
  // passive effect is scheduled separately from the commit and React may run
  // it after a timer that a concurrent render's commit has already made stale.
  // This one runs synchronously at commit, so "the ref holds the render the
  // user is looking at" is true by construction rather than by the store
  // updates that happen to flush effects today. Four property writes.
  useLayoutEffect(() => {
    latestFireTimeRef.current = {
      readCanonicalState,
      total,
      submitDrafts,
      navigate,
    };
  });

  const submit = () => {
    submitDrafts(drafts);
  };

  const proceed = () => {
    if (isBusy) return;
    if (isLast) submit();
    else goNext();
  };

  const skip = () => {
    if (!canSkip) return;
    clearAdvanceTimer();
    setPendingOptionIndex(null);
    // Same lifecycle contract as submit: keep the draft until the authoritative
    // interviewErrored frame clears it, so a rejected skip stays retryable.
    // Skip saves only completed/non-empty pages. Unvisited empty pages are not
    // drafts and must not inflate the durable saved-draft count.
    const savedDrafts = answersFromDrafts(drafts).filter(
      (answer) => answer.values.length > 0,
    );
    onSkip(
      blockId,
      "Skipped by user",
      // An explicit 1.7 Skip always carries its settlement envelope, even
      // when no page was completed. `undefined` is reserved for legacy/error
      // paths that cannot assert a user-chosen Skip outcome.
      savedDrafts,
    );
  };

  const toggleOption = (optionIndex: number) => {
    if (question === null || isBusy) return;
    if (question.multiSelect) {
      const next = new Set(draft.selected);
      if (next.has(optionIndex)) next.delete(optionIndex);
      else next.add(optionIndex);
      updateDraft({
        ...draft,
        selected: next,
        selectionEvidenceExact: true,
      });
      return;
    }
    // Single-select: commit the choice, hold a brief highlight, then advance.
    // Re-picking during the highlight window replaces the choice and restarts
    // the timer, so a quick correction is never swallowed.
    updateDraft({
      ...draft,
      selected: new Set([optionIndex]),
      selectionEvidenceExact: true,
      otherSelected: false,
    });
    setPendingOptionIndex(optionIndex);
    clearAdvanceTimer();
    advanceTimerRef.current = window.setTimeout(() => {
      advanceTimerRef.current = null;
      // Re-check busy state at fire time: another live view may have sent an
      // action during the highlight window, making this scheduling-time
      // snapshot stale. Submitting or advancing now would mutate state (or
      // double-dispatch) while busy.
      if (latestIsBusyRef.current) {
        setPendingOptionIndex(null);
        return;
      }
      // Everything below reads the CURRENT render's surface, not this timer's.
      // The `??` is for the type: the effect that fills the ref runs on mount,
      // long before a click could arm this timer.
      const fresh = latestFireTimeRef.current;
      // Re-derive from the LATEST canonical row at fire time, and against the
      // LATEST questions. A duplicate view may have changed this answer or the
      // page during the highlight window, and the host may have re-raised the
      // questions themselves.
      const latest = (fresh?.readCanonicalState ?? readCanonicalState)();
      // No-op when the canonical page moved off the question this timer was
      // armed on: a duplicate view explicitly navigated (Previous/Next), and
      // submitting or advancing from here would override that navigation -
      // e.g. stale-submitting the last question the other view just left, or
      // rewinding a view that advanced further ahead.
      if (latest.pageIndex !== safeIndex) {
        setPendingOptionIndex(null);
        return;
      }
      const currentAnswer = latest.drafts[safeIndex] ?? emptyDraft();
      // No-op when this single-select choice was superseded (another view
      // picked Other, a different option, or cleared it): that view drives its
      // own advance, and replaying our stale choice would clobber it.
      const stillOurChoice =
        !currentAnswer.otherSelected &&
        currentAnswer.selected.size === 1 &&
        currentAnswer.selected.has(optionIndex);
      if (!stillOurChoice) {
        setPendingOptionIndex(null);
        return;
      }
      // Submit / page-advance against the LATEST canonical answers, never the
      // captured snapshot - and through the LATEST submit and navigate, so the
      // drafts just derived and the questions they are written against are one
      // shape rather than two.
      //
      // `isLast` is re-derived here for the same reason: it is a claim about
      // the current question COUNT, while `safeIndex` stays the armed page the
      // guard above just matched against canonical state.
      const totalNow = fresh?.total ?? total;
      if (safeIndex >= totalNow - 1) {
        (fresh?.submitDrafts ?? submitDrafts)(latest.drafts);
      } else {
        (fresh?.navigate ?? navigate)(1, latest.drafts);
      }
    }, ADVANCE_DELAY_MS);
  };

  const toggleOther = () => {
    if (question === null || isBusy) return;
    // A withdrawn channel has no Other to toggle. The row is not rendered, so
    // this closes the paths that reach the toggle without it - the digit
    // shortcut below being the live one. Without this, a single-select press
    // would clear the visible choice (`selected: new Set()`) and leave an
    // invisible custom selection the user cannot see or undo.
    if (!questionAllowsCustomAnswer(question)) return;
    // Diverting to a custom answer cancels any pending single-select advance.
    clearAdvanceTimer();
    setPendingOptionIndex(null);
    if (question.multiSelect) {
      updateDraft({
        ...draft,
        selectionEvidenceExact: true,
        otherSelected: !draft.otherSelected,
      });
      return;
    }
    updateDraft({
      ...draft,
      selected: new Set<number>(),
      selectionEvidenceExact: true,
      otherSelected: !draft.otherSelected,
    });
  };

  const setOtherText = (text: string) => {
    if (isBusy) return;
    updateDraft({ ...draft, selectionEvidenceExact: true, otherText: text });
  };

  const setFreeText = (text: string) => {
    if (isBusy || !question || !allowsCustomAnswer) return;
    updateDraft({
      ...draft,
      selected: question.multiSelect ? draft.selected : new Set<number>(),
      selectionEvidenceExact: true,
      otherText: text,
      otherSelected: true,
    });
  };

  // Pick the option/Other bound to a bare digit; returns false when the key is
  // not a usable digit so the caller leaves the event untouched.
  const selectByDigit = (key: string): boolean => {
    if (question === null) return false;
    const digit = digitFromEventKey(key);
    if (digit === null) return false;
    const optionCount = question.options.length;
    if (optionCount === 0) return false;
    if (digit >= 1 && digit <= optionCount) {
      toggleOption(digit - 1);
      return true;
    }
    // `optionCount + 1` is the Other row's digit. When the channel cannot
    // carry free text that row is not rendered, so the digit addresses
    // nothing: fall through and leave the key to the page rather than
    // silently mutating a selection the user cannot see.
    if (digit === optionCount + 1 && questionAllowsCustomAnswer(question)) {
      toggleOther();
      return true;
    }
    return false;
  };

  // mod+Enter always proceeds. Plain Enter proceeds too, unless focus is in a
  // multi-line textarea (newline) or on any button (it self-activates). The
  // single-line Other input lets plain Enter proceed/submit.
  const handleEnter = (event: KeyboardEvent): boolean => {
    const modKey = event.metaKey || event.ctrlKey;
    if (
      !modKey &&
      (isMultilineField(event.target) ||
        event.shiftKey ||
        isButtonTarget(event.target))
    )
      return false;
    proceed();
    return true;
  };

  // Two-stage Escape: a focused text field blurs back to the card first; a
  // second Escape on the card then skips the interview.
  const handleEscape = (editable: boolean): boolean => {
    if (editable) containerRef.current?.focus({ preventScroll: true });
    else skip();
    return true;
  };

  const handleDigitKey = (event: KeyboardEvent, editable: boolean): boolean => {
    const modKey = event.metaKey || event.ctrlKey;
    if (editable || modKey || event.shiftKey || event.altKey) return false;
    return selectByDigit(event.key);
  };

  // The card-level key handler owns the number / Enter / Arrow / Escape
  // shortcuts while the inner option buttons keep native focus order and
  // Enter/Space activation. It is a native listener (not JSX onKeyDown)
  // because no honest ARIA widget role fits this container, and
  // jsx-a11y/no-noninteractive-element-interactions correctly rejects JSX key
  // handlers on non-widget elements; useEffectEvent keeps it on fresh state.
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (isBusy) return;
    const editable = isEditableEventTarget(event.target);
    let handled = false;
    if (event.key === "Enter") handled = handleEnter(event);
    else if (event.key === "Escape") handled = handleEscape(editable);
    else if (event.key === "ArrowLeft" && !editable) {
      goPrevious();
      handled = true;
    } else if (event.key === "ArrowRight" && !editable) {
      // Forward scan: advance to the next question without answering (capped at
      // the last; it never submits, unlike Enter).
      goNext();
      handled = true;
    } else handled = handleDigitKey(event, editable);
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  });

  useEffect(() => {
    const node = containerRef.current;
    if (node === null) return;
    const listener = (event: KeyboardEvent) => handleKey(event);
    node.addEventListener("keydown", listener);
    return () => node.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    const timerRef = advanceTimerRef;
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // Auto-focus the card when active, on appear and on every question change, so
  // number keys work with zero clicks. Skipped while inactive so a pending
  // interview in a background pane or top-level tab never steals focus;
  // refocuses when the tab becomes active (`focusActive` is a dependency).
  // Free-text and Other inputs focus themselves via their callback ref, so the
  // card yields to them.
  // The Other half needs the same gate as the free-text half above, for the
  // same reason: the row is not rendered when the channel is withdrawn
  // (`QuestionPage`), so yielding to its input would focus nothing.
  //
  // This is defense in depth, not a live bug - every writer of
  // `otherSelected` is already gated (`draftFromStoredAnswer` scrubs a
  // restored one, `toggleOther` and `selectByDigit` refuse, `setFreeText`
  // checks the question permits it). What it buys is locality: this
  // predicate now decides from the question in front of it instead of
  // trusting an invariant maintained by four other functions, so a fifth
  // writer cannot silently reopen a focus black hole that presents as "the
  // card's number keys stopped working".
  const wantsFieldFocus =
    freeTextQuestion || (allowsCustomAnswer && draft.otherSelected);
  useEffect(() => {
    if (!focusActive || wantsFieldFocus) return;
    if (!isPaneFocusedNow()) return;
    if (paneActivationFocusIntent.shouldYieldAutoFocus()) return;
    requestPrimaryFocusIfEligible({
      kind: "composer",
      surfaceId: composerSurfaceId,
    });
  }, [
    composerSurfaceId,
    safeIndex,
    focusActive,
    isPaneFocusedNow,
    paneActivationFocusIntent,
    wantsFieldFocus,
  ]);

  useEffect(
    () => () => {
      cancelPrimaryFocusIntent(
        (target) =>
          target.kind === "composer" && target.surfaceId === composerSurfaceId,
      );
    },
    [composerSurfaceId],
  );

  // Join the composer focus registry so the active-pane focus flow and the
  // "focus editor" shortcut reach this card - it stands in for the Tiptap
  // composer it replaced. Prefer the open text field, else the card itself.
  // The live pane probe rides along because this registration is a render-time
  // value: a surface that becomes focused restores focus before a backgrounded
  // card has re-rendered, so selection has to be able to re-ask.
  useLayoutEffect(() => {
    return registerComposerFocus(
      composerSurfaceId,
      {
        focus: () => {
          const node = containerRef.current;
          if (node === null) return;
          const field = node.querySelector<HTMLElement>("textarea, input");
          (field ?? node).focus({ preventScroll: true });
        },
        containsActiveElement: (activeElement) =>
          activeElement !== null &&
          containerRef.current?.contains(activeElement) === true,
        isEligible: () => containerRef.current?.isConnected === true,
      },
      focusActive,
      isPaneFocusedNow,
    );
  }, [composerSurfaceId, focusActive, isPaneFocusedNow]);

  return {
    containerRef,
    // The one focus-ownership answer for this card, for the field-level
    // autofocus in `QuestionPage` as much as for the card itself - never a
    // second boolean that means something slightly different.
    focusActive,
    total,
    safeIndex,
    question,
    draft,
    direction: step,
    pendingOptionIndex,
    isLast,
    answeredCount,
    canAdvance,
    canSubmit,
    allowsCustomAnswer,
    canSkip,
    goNext,
    goPrevious,
    skip,
    submit,
    toggleOption,
    toggleOther,
    setOtherText,
    setFreeText,
  };
}
