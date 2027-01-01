import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  hasPlatformModKey,
  isBareModifierEvent,
  resolveMatchingChord,
} from "@/lib/keybindings/chord";
import {
  dispatchAction,
  findActionMatchForChord,
  type DigitActionMatch,
  hasDynamicActionHandler,
  isExternallyHandled,
  isRepeatSensitiveAction,
  matchDigitAction,
  registerBaseLeaderScope,
  resolveLeaderOwner,
} from "@/lib/keybindings/dispatch";
import { subscribeLeaderScopes } from "@/lib/keybindings/leader-scope";
import { historyNavChromeAvailable } from "@/lib/history-navigation";
import type { ActionId } from "@/lib/keybindings/actions";
import type { ChordString } from "@/lib/keybindings/chord";
import { ACTION_META, type TerminalPolicy } from "@/lib/keybindings/actions";
import { isMac } from "@/lib/keybindings/platform";
import { isWebApp } from "@/lib/mobile-app";
import { installDeleteToLineEnd } from "@/lib/keybindings/delete-to-line-end";
import {
  routerAdapterFor,
  type KeybindingRouterSource,
} from "@/lib/keybindings/router-adapter";
import {
  LeaderHeldContext,
  type LeaderModifier,
  type LeaderState,
} from "@/providers/keybinding-context";
import {
  isDiffsEditorEvent,
  isEditableEventTarget,
} from "@/lib/keybindings/editable-target";
import {
  armedScreencastInputOwner,
  useScreencastArmedStore,
} from "@/stores/screencast-armed-store";
import {
  isNativeOnlyBrowserAction,
  streamedBrowserChordsFor,
} from "@/lib/browser-view/reserved-chords-registration";
import { selectLandingTerminalSurfaceActive } from "@/components/home/terminal-panel/landing-terminal-surface-binding";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useTileFindStore } from "@/stores/tile-find";
import { isTextHistoryShortcut } from "@traycer-clients/shared/keybindings/text-history-shortcut";
import { focusBrowserAddressForShortcut } from "@/lib/browser-view/tiles/browser-address-shortcut";
import { openDialogSurfaces } from "@/components/ui/dialog-surfaces";

interface KeybindingProviderProps {
  readonly router: KeybindingRouterSource;
  readonly children: ReactNode;
}

const INITIAL_LEADER: LeaderState = {
  modHeld: false,
  altHeld: false,
  modShiftHeld: false,
  modOwnerScopeId: null,
  altOwnerScopeId: null,
  modShiftOwnerScopeId: null,
};
const LEADER_HINT_DELAY_MS = 300;
const DIGIT_SEQUENCE_COMMIT_MS = 450;

type LeaderHintSession =
  | { readonly status: "idle" }
  | { readonly status: "pending"; readonly modifier: LeaderModifier }
  | { readonly status: "visible"; readonly modifier: LeaderModifier }
  | { readonly status: "spent" };

interface DigitSequenceSession {
  readonly actionId: ActionId;
  readonly digits: ReadonlyArray<number>;
  readonly dispatchSequence: (digits: ReadonlyArray<number>) => boolean;
}

interface RefBox<T> {
  current: T;
}

/**
 * Leader hints follow the held modifier. The route-aware dispatcher matches
 * digits on keydown independently of the hint delay. Ambiguous sequences can
 * wait for more digits or the commit timer.
 */
export function KeybindingProvider(props: KeybindingProviderProps) {
  const { router, children } = props;
  const [leaderState, setLeaderState] = useState<LeaderState>(INITIAL_LEADER);
  const leaderStateRef = useRef<LeaderState>(INITIAL_LEADER);
  const hintSessionRef = useRef<LeaderHintSession>({ status: "idle" });
  const hintTimerRef = useRef<number | null>(null);
  const digitSequenceRef = useRef<DigitSequenceSession | null>(null);
  const digitSequenceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const adapter = routerAdapterFor(router);

    /**
     * Share the streamed browser policy with native delivery. Forward only
     * app chords with no command. Native-only Find stays page-owned, and
     * the tile handles mod+t/w/l/r, including address focus before the gate.
     *
     * Read bindings and landing state at event time while armed. Cache by
     * both inputs to avoid reinstalling listeners or rebuilding the set on
     * unrelated tab writes.
     */
    let forwardedChords: {
      readonly bindings: Readonly<Record<ActionId, ChordString | null>>;
      readonly landingSurfaceActive: boolean;
      readonly tokens: ReadonlySet<ChordString>;
    } | null = null;
    const readForwardedChords = (): ReadonlySet<ChordString> => {
      const bindings = useKeybindingStore.getState().bindings;
      const landingSurfaceActive = selectLandingTerminalSurfaceActive(
        useTabsStore.getState(),
      );
      const cached = forwardedChords;
      if (
        cached !== null &&
        cached.bindings === bindings &&
        cached.landingSurfaceActive === landingSurfaceActive
      ) {
        return cached.tokens;
      }
      const tokens = new Set(
        streamedBrowserChordsFor(bindings, { landingSurfaceActive })
          .filter((row) => row.command === null)
          .map((row) => row.token),
      );
      forwardedChords = { bindings, landingSurfaceActive, tokens };
      return tokens;
    };

    const clearHintTimer = () => {
      if (hintTimerRef.current === null) return;
      window.clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    };

    const applyLeaderState = (next: LeaderState) => {
      const prev = leaderStateRef.current;
      if (
        prev.modHeld === next.modHeld &&
        prev.altHeld === next.altHeld &&
        prev.modShiftHeld === next.modShiftHeld &&
        prev.modOwnerScopeId === next.modOwnerScopeId &&
        prev.altOwnerScopeId === next.altOwnerScopeId &&
        prev.modShiftOwnerScopeId === next.modShiftOwnerScopeId
      ) {
        return;
      }
      leaderStateRef.current = next;
      setLeaderState(next);
    };

    // Show the other ordinary modifier only for a distinct sibling owner.
    // A scope owning several tiers shows just the matching one. Shifted
    // holds require their exact owner and never fall back to ordinary hints.
    const resolveVisibleLeaderState = (
      heldModifier: LeaderModifier,
    ): LeaderState => {
      const modOwner = resolveLeaderOwner("mod");
      const altOwner = resolveLeaderOwner("alt");
      const modShiftOwner = resolveLeaderOwner("modShift");
      if (heldModifier === "modShift") {
        return {
          modHeld: false,
          altHeld: false,
          modShiftHeld: modShiftOwner !== null,
          modOwnerScopeId: null,
          altOwnerScopeId: null,
          modShiftOwnerScopeId: modShiftOwner,
        };
      }
      const showMod =
        heldModifier === "mod" ||
        (modOwner !== null &&
          modOwner !== altOwner &&
          modOwner !== modShiftOwner);
      const showAlt =
        heldModifier === "alt" ||
        (altOwner !== null &&
          altOwner !== modOwner &&
          altOwner !== modShiftOwner);
      return {
        modHeld: showMod && modOwner !== null,
        altHeld: showAlt && altOwner !== null,
        modShiftHeld: false,
        modOwnerScopeId: showMod ? modOwner : null,
        altOwnerScopeId: showAlt ? altOwner : null,
        modShiftOwnerScopeId: null,
      };
    };

    const hasLeaderOwner = (modifier: LeaderModifier): boolean => {
      if (modifier === "modShift") {
        return resolveLeaderOwner("modShift") !== null;
      }
      // An ordinary hold can reveal the sibling even with no owner of its own.
      return (
        resolveLeaderOwner("mod") !== null || resolveLeaderOwner("alt") !== null
      );
    };

    const showLeaderHints = (heldModifier: LeaderModifier) => {
      applyLeaderState(resolveVisibleLeaderState(heldModifier));
    };

    const hideLeaderHints = () => {
      applyLeaderState({
        modHeld: false,
        altHeld: false,
        modShiftHeld: false,
        modOwnerScopeId: null,
        altOwnerScopeId: null,
        modShiftOwnerScopeId: null,
      });
    };

    const resetHintSession = () => {
      clearHintTimer();
      resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
      hintSessionRef.current = { status: "idle" };
      hideLeaderHints();
    };

    const spendHintSession = () => {
      clearHintTimer();
      hintSessionRef.current = { status: "spent" };
      hideLeaderHints();
    };

    const revealPendingSession = (modifier: LeaderModifier) => {
      const session = hintSessionRef.current;
      if (session.status !== "pending" || session.modifier !== modifier) {
        return;
      }
      if (!hasLeaderOwner(modifier)) {
        spendHintSession();
        return;
      }
      hintTimerRef.current = null;
      hintSessionRef.current = { status: "visible", modifier };
      showLeaderHints(modifier);
    };

    // During a continuous hold, switch visible hints instantly to avoid
    // flicker. Restart a pending delay only when the combination changes.
    // A spent session ignores transitions until reset.
    const transitionLeaderSession = (modifier: LeaderModifier) => {
      const session = hintSessionRef.current;
      if (session.status === "spent") return;
      if (session.status === "visible") {
        clearHintTimer();
        hintSessionRef.current = { status: "visible", modifier };
        showLeaderHints(modifier);
        return;
      }
      if (session.status === "pending" && session.modifier === modifier) {
        hideLeaderHints();
        return;
      }
      clearHintTimer();
      hintSessionRef.current = { status: "pending", modifier };
      hideLeaderHints();
      hintTimerRef.current = window.setTimeout(() => {
        revealPendingSession(modifier);
      }, LEADER_HINT_DELAY_MS);
    };

    const cleanLeaderModifierFromEvent = (
      event: KeyboardEvent,
    ): LeaderModifier | null => {
      if (isMac() && event.ctrlKey) return null;
      const modKeyHeld = hasPlatformModKey(event);
      const cleanMod = modKeyHeld && !event.altKey && !event.shiftKey;
      const cleanAlt = event.altKey && !modKeyHeld && !event.shiftKey;
      const cleanModShift = modKeyHeld && event.shiftKey && !event.altKey;
      if (cleanMod && hasLeaderOwner("mod")) return "mod";
      if (cleanAlt && hasLeaderOwner("alt")) return "alt";
      if (cleanModShift && hasLeaderOwner("modShift")) return "modShift";
      return null;
    };

    const allLeaderModifiersReleased = (event: KeyboardEvent): boolean => {
      return !event.metaKey && !event.ctrlKey && !event.altKey;
    };

    const hasLeaderModifier = (event: KeyboardEvent): boolean => {
      return event.metaKey || event.ctrlKey || event.altKey;
    };

    const handleRouteChange = () => {
      const session = hintSessionRef.current;
      if (session.status === "pending" || session.status === "visible") {
        if (!hasLeaderOwner(session.modifier)) {
          spendHintSession();
          return;
        }
        if (session.status === "visible") {
          showLeaderHints(session.modifier);
          return;
        }
      }
      hideLeaderHints();
    };

    const skipAppActions = (event: KeyboardEvent): boolean => {
      if (isAnyDialogOpen() && !findsInExpandedPage(event)) {
        if (hasLeaderModifier(event)) spendHintSession();
        else resetHintSession();
        return true;
      }
      // The start page has no guest, and returning to it can leave an armed
      // stream with focus on the body. Address focus belongs to the tile's
      // chrome in either case, before mod+l can become an editor action.
      if (
        !event.defaultPrevented &&
        !isTextHistoryShortcut(event, isMac()) &&
        focusBrowserAddressForShortcut(event)
      ) {
        spendHintSession();
        resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      const armedOwner = armedScreencastInputOwner(event.target);
      if (armedOwner === null) return false;
      // Native tiles get app chords replayed by main. Streamed tiles need
      // this exemption because main is outside their input path. Check the
      // actual winner before releasing held page keys. Moving focus from
      // the tile's IME input can otherwise lose their keyup events.
      //
      // Forwarded landing digits need an active leader scope. On the active
      // Start Page the panel must be open with a tab and no system tab overlay.
      const chord = resolveMatchingChord(event);
      if (
        !isTextHistoryShortcut(event, isMac()) &&
        chord !== null &&
        readForwardedChords().has(chord)
      ) {
        // A native-only action rebound onto a shared token still belongs to
        // the page while streamed. Active digit actions retain their priority
        // over chord actions, as in handleKeyDown below.
        const match = findActionMatchForChord(chord);
        if (
          match === null ||
          !isNativeOnlyBrowserAction(match.actionId) ||
          matchDigitAction(event) !== null
        ) {
          useScreencastArmedStore.getState().owners.get(armedOwner)?.();
          return false;
        }
      }
      if (hasLeaderModifier(event)) spendHintSession();
      else resetHintSession();
      resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
      return true;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (allLeaderModifiersReleased(event)) {
        resetHintSession();
      }

      if (skipAppActions(event)) return;

      const cleanModifier = cleanLeaderModifierFromEvent(event);
      if (isBareModifierEvent(event)) {
        if (cleanModifier === null) {
          if (hasLeaderModifier(event)) spendHintSession();
          return;
        }
        transitionLeaderSession(cleanModifier);
        return;
      }

      if (hasLeaderModifier(event)) spendHintSession();
      if (event.defaultPrevented) return;
      // AltGr is Ctrl+Alt to the event on Windows and Linux, and it types a
      // character (AltGr+N is ń on a Polish layout, AltGr+2 is @ on a German
      // one). The key is the text's, so no chord or digit action sees it,
      // whatever the binding - a user's rebind included.
      if (event.getModifierState("AltGraph")) return;
      // A Diffs editor boundary claims bare typing plus its native history
      // commands. Other modified chords (⌘1, a reserved shortcut, ...) still
      // resolve as app actions below. Undo/redo are different: Diffs owns a
      // custom edit stack, so even a persisted user binding must not reserve
      // Cmd/Ctrl-Z or Shift-Cmd/Ctrl-Z before the editor sees them.
      if (isDiffsEditorOwnedKey(event, hasLeaderModifier(event))) return;
      if (isArtifactEditorLinkShortcut(event)) return;

      // Match modified digits first so a full chord rebound to mod+1 cannot
      // shadow selection by number or a sequence like alt+1,0.
      const digitMatch = matchDigitAction(event);
      if (
        handleDigitKeyDown(
          event,
          digitMatch,
          digitSequenceRef,
          digitSequenceTimerRef,
        )
      )
        return;

      resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);

      const actionId = resolveReservedAction(event);
      if (actionId === null) return;
      if (
        shouldPassCtrlChordToFocusedTerminal(event, actionId.terminalPolicy)
      ) {
        return;
      }

      // Toggles (e.g. the model picker) must act once per physical press. Still
      // reserve the chord on OS key-repeat so the browser default can't run,
      // but skip re-dispatch so a held chord doesn't flip the toggle rapidly.
      if (event.repeat && isRepeatSensitiveAction(actionId.actionId)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // Reserve any chord bound to a centrally-handled action - even when
      // dispatch can't act (e.g. `group.focus.right` with no right neighbour).
      // This stops the browser from running its own default for the same chord
      // (Cmd+Alt+Left/Right = history back/forward on Chrome+Safari).
      event.preventDefault();
      event.stopPropagation();
      dispatchAction(actionId.actionId, adapter);
    };

    // Gate mouse back/forward on desktop navigation chrome because mobile
    // shares the controller brand. Prevent native navigation only for
    // handled buttons. Windows may deliver a main-process `app-command`
    // instead (`browser-backward` or `browser-forward`).
    const handleMouseNav = (event: MouseEvent) => {
      if (!historyNavChromeAvailable(router.history)) return;
      if (event.button === 3) {
        event.preventDefault();
        adapter.goBack();
      } else if (event.button === 4) {
        event.preventDefault();
        adapter.goForward();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (allLeaderModifiersReleased(event)) {
        commitDigitSequence(digitSequenceRef, digitSequenceTimerRef);
        resetHintSession();
        return;
      }
      const cleanModifier = cleanLeaderModifierFromEvent(event);
      if (cleanModifier === null) {
        if (hasLeaderModifier(event)) spendHintSession();
        return;
      }
      // Releasing Shift can leave an ordinary leader held. Retarget pending
      // and visible hints so the released tier cannot appear or stay lit.
      const session = hintSessionRef.current;
      if (
        (session.status === "pending" || session.status === "visible") &&
        session.modifier !== cleanModifier
      ) {
        transitionLeaderSession(cleanModifier);
      }
    };

    const handleBlur = () => {
      resetHintSession();
    };

    // A scope registering/unregistering (e.g. the model picker opening or
    // closing) can change who owns visible leader badges. Re-resolve a pending
    // or visible session immediately; if its owner disappears, spend the
    // session so a transient owner loss cannot be repaired by a stale timer.
    const handleScopeChange = () => {
      const session = hintSessionRef.current;
      if (session.status !== "pending" && session.status !== "visible") return;
      if (!hasLeaderOwner(session.modifier)) {
        spendHintSession();
        return;
      }
      if (session.status !== "visible") return;
      showLeaderHints(session.modifier);
    };

    const unregisterBaseScope = registerBaseLeaderScope(adapter);
    const unsubscribeScopes = subscribeLeaderScopes(handleScopeChange);
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("keyup", handleKeyUp, { capture: true });
    window.addEventListener("blur", handleBlur);
    // Capture-phase to match keydown/keyup: app history nav should win before a
    // descendant (editor, xterm) can swallow mouse buttons 3/4.
    window.addEventListener("auxclick", handleMouseNav, { capture: true });
    // Cmd+Fn+Delete is a Mac text-editing key.
    const uninstallDeleteToLineEnd = isMac()
      ? installDeleteToLineEnd(window)
      : () => {};
    const unsubscribeHistory = router.history.subscribe(handleRouteChange);
    return () => {
      clearHintTimer();
      resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
      unsubscribeHistory();
      unsubscribeScopes();
      unregisterBaseScope();
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
      window.removeEventListener("keyup", handleKeyUp, { capture: true });
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("auxclick", handleMouseNav, { capture: true });
      uninstallDeleteToLineEnd();
    };
  }, [router]);

  return (
    <LeaderHeldContext.Provider value={leaderState}>
      {children}
    </LeaderHeldContext.Provider>
  );
}

const ZOOM_ACTIONS: ReadonlySet<ActionId> = new Set([
  "app.zoom.in",
  "app.zoom.out",
  "app.zoom.reset",
]);

/**
 * Resolve the chord to an action the provider should RESERVE (preventDefault +
 * dispatch). Uses `resolveMatchingChord` for the Control-specific precedence
 * (macOS ⌃, distinct from ⌘): when the ctrl-aware chord differs, the event is
 * reserved only by an explicit `ctrl+…` binding, so a bare macOS Control chord
 * can't fall through to a plain key binding. Returns null for an action handled
 * OUTSIDE this dispatcher (e.g. dictation, owned by a capture-phase hook) -
 * reserving those would swallow the key when the owner is inactive.
 */
interface ReservedAction {
  readonly actionId: ActionId;
  readonly terminalPolicy: TerminalPolicy;
}

function resolveReservedAction(event: KeyboardEvent): ReservedAction | null {
  const chord = resolveMatchingChord(event);
  if (chord === null) return null;
  const match = findActionMatchForChord(chord);
  if (match === null) return null;
  // Cmd+Left/Right is browser history on macOS, but it is also the native
  // beginning/end-of-line command in text fields. Keep the familiar global
  // navigation binding without breaking editing. The same safeguard applies
  // if a non-Mac user explicitly remaps history to Ctrl+Left/Right.
  if (
    (match.actionId === "nav.back" || match.actionId === "nav.forward") &&
    (chord === "mod+arrowleft" || chord === "mod+arrowright") &&
    (isEditableEventTarget(event.target) || isDiffsEditorEvent(event))
  ) {
    return null;
  }
  if (isExternallyHandled(match.actionId)) return null;
  // Only a desktop bridge zooms the app. In a tab the browser zooms the page.
  if (
    isWebApp() &&
    ZOOM_ACTIONS.has(match.actionId) &&
    !hasDynamicActionHandler(match.actionId)
  ) {
    return null;
  }
  return match;
}

function shouldPassCtrlChordToFocusedTerminal(
  event: KeyboardEvent,
  terminalPolicy: TerminalPolicy,
): boolean {
  return (
    !isMac() &&
    event.ctrlKey &&
    terminalPolicy === "shell" &&
    isTerminalEventTarget(event.target)
  );
}

function isTerminalEventTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest("[data-terminal-host]") !== null
  );
}

function isDiffsHistoryShortcut(event: KeyboardEvent): boolean {
  return (
    hasPlatformModKey(event) && !event.altKey && event.key.toLowerCase() === "z"
  );
}

function isDiffsEditorOwnedKey(
  event: KeyboardEvent,
  hasLeaderModifier: boolean,
): boolean {
  return (
    isDiffsEditorEvent(event) &&
    (!hasLeaderModifier || isDiffsHistoryShortcut(event))
  );
}

function isArtifactEditorLinkShortcut(event: KeyboardEvent): boolean {
  const target = event.target;
  return (
    event.key.toLowerCase() === "k" &&
    (event.metaKey || event.ctrlKey) &&
    target instanceof Element &&
    target.closest("[data-artifact-editor]") !== null
  );
}

function clearDigitSequenceTimer(timerRef: RefBox<number | null>): void {
  if (timerRef.current === null) return;
  window.clearTimeout(timerRef.current);
  timerRef.current = null;
}

function resetDigitSequence(
  sequenceRef: RefBox<DigitSequenceSession | null>,
  timerRef: RefBox<number | null>,
): void {
  clearDigitSequenceTimer(timerRef);
  sequenceRef.current = null;
}

function commitDigitSequence(
  sequenceRef: RefBox<DigitSequenceSession | null>,
  timerRef: RefBox<number | null>,
): void {
  clearDigitSequenceTimer(timerRef);
  const session = sequenceRef.current;
  if (session === null) return;
  sequenceRef.current = null;
  session.dispatchSequence(session.digits);
}

function scheduleDigitSequenceCommit(
  sequenceRef: RefBox<DigitSequenceSession | null>,
  timerRef: RefBox<number | null>,
): void {
  clearDigitSequenceTimer(timerRef);
  timerRef.current = window.setTimeout(() => {
    commitDigitSequence(sequenceRef, timerRef);
  }, DIGIT_SEQUENCE_COMMIT_MS);
}

function handleDigitMatch(
  match: DigitActionMatch,
  sequenceRef: RefBox<DigitSequenceSession | null>,
  timerRef: RefBox<number | null>,
): boolean {
  if (match.dispatchSequence === null || match.sequenceState === null) {
    resetDigitSequence(sequenceRef, timerRef);
    return match.run();
  }

  const current = sequenceRef.current;
  const digits =
    current !== null && current.actionId === match.actionId
      ? [...current.digits, match.digit]
      : [match.digit];
  const state = match.sequenceState(digits);
  if (state === "invalid") {
    resetDigitSequence(sequenceRef, timerRef);
    return false;
  }

  sequenceRef.current = {
    actionId: match.actionId,
    digits,
    dispatchSequence: match.dispatchSequence,
  };
  if (state === "exact") {
    commitDigitSequence(sequenceRef, timerRef);
    return true;
  }

  scheduleDigitSequenceCommit(sequenceRef, timerRef);
  return true;
}

function handleDigitKeyDown(
  event: KeyboardEvent,
  match: DigitActionMatch | null,
  sequenceRef: RefBox<DigitSequenceSession | null>,
  timerRef: RefBox<number | null>,
): boolean {
  if (match === null) return false;
  if (
    shouldPassCtrlChordToFocusedTerminal(
      event,
      ACTION_META[match.actionId].terminalPolicy,
    )
  )
    return true;

  event.preventDefault();
  event.stopPropagation();
  handleDigitMatch(match, sequenceRef, timerRef);
  return true;
}

/**
 * Asks the dialog surfaces the overlay primitives registered
 * (`components/ui/dialog-surfaces.ts`), never the document: this runs on
 * every keydown, typing included.
 */
function isAnyDialogOpen(): boolean {
  const dialogs = openDialogSurfaces();
  // A dialog that hosts a leader scope (the system-tab modal, the model picker
  // popover, …) opts out of the block via `data-leader-scope`: it's the
  // intended target of the leader shortcuts, so treat it as transparent to
  // chord dispatch. Any other open dialog still blocks, so chords don't fire
  // behind an unrelated modal.
  for (const node of dialogs) {
    if (!(node instanceof HTMLElement)) return true;
    if (node.dataset.leaderScope === undefined) return true;
  }
  return false;
}

/**
 * An expanded page or canvas is a modal dialog, and it is still its tile's own
 * content with the tile's find bar drawn in it. So the find keys pass that
 * dialog; any other dialog takes the find bar's owner away.
 */
function findsInExpandedPage(event: KeyboardEvent): boolean {
  const kind = useTileFindStore.getState().activeOwner?.tileKind;
  if (kind !== "html" && kind !== "canvas") return false;
  const chord = resolveMatchingChord(event);
  const actionId =
    chord === null ? undefined : findActionMatchForChord(chord)?.actionId;
  return actionId === "tile.find.open" || actionId === "tile.find.next";
}
