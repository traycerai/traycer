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
  browserScopedCommandForChord,
  isNativeOnlyBrowserAction,
  reservedBrowserChordsFor,
  streamedBrowserChordsFor,
} from "@/lib/browser-view/reserved-chords-registration";
import { selectLandingTerminalSurfaceActive } from "@/components/home/terminal-panel/landing-terminal-surface-binding";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useTabsStore } from "@/stores/tabs/store";
import { browserZoomStepForKey } from "@traycer-clients/shared/platform/browser-view";
import { isGuestKeyCatcher } from "@/lib/browser-view/guest/guest-key-catcher";
import { isTextHistoryShortcut } from "@traycer-clients/shared/keybindings/text-history-shortcut";
import { focusBrowserAddressForShortcut } from "@/lib/browser-view/tiles/browser-address-shortcut";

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
  pathname: "/",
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
 * Tracks clean leader-hold sessions and publishes leader owners relative to the
 * modifier combo actually held (`mod`, `alt`, or `modShift`). Holding either
 * ordinary leader reveals that modifier's owner and the other ordinary
 * modifier's owner when a DIFFERENT scope owns it - so two sibling app scopes
 * (canvas tabs own `mod`, header tabs own `alt`) still show `⌘` and `⌥` badges
 * together. The shifted leader is an exact-owner-only tier: an unowned Cmd+Shift
 * hold must never fall through to the ordinary leaders. The dispatcher's chord
 * matching still owns route-aware action selection and fires digit shortcuts
 * from the actual key event immediately.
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
     * The chords a focused browser tile hands BACK to the app, as tokens.
     *
     * The shared policy's streamed rows (`streamedBrowserChordsFor`), filtered
     * to app-forwarded rows whose `command` is null. Native-only Find actions
     * remain page-owned. Browser-scoped rows are deliberately
     * absent: `mod+t` / `mod+w` / `mod+l` / `mod+r` belong to the tile, and
     * the tile claims them (address focus is routed to its chrome before the
     * armed gate below). Both delivery paths derive their shared actions from
     * the same declarations.
     *
     * Read at event time rather than subscribed to, and memoised on the two
     * inputs' identities. A subscription would either re-register the window
     * listeners on every rebind or rebuild this on every tabs-store write;
     * this rebuilds only when the bindings object or the surface flag
     * actually changes, and costs two `getState()` calls otherwise. It is
     * consulted only while a tile is armed.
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

    /** A chord the app runs even when a local guest's page has the keyboard. */
    const isGuestForwardedChord = (event: KeyboardEvent): boolean => {
      const chord = resolveMatchingChord(event);
      if (chord === null || isTextHistoryShortcut(event, isMac())) return false;
      return reservedBrowserChordsFor(useKeybindingStore.getState().bindings, {
        landingSurfaceActive: selectLandingTerminalSurfaceActive(
          useTabsStore.getState(),
        ),
      }).some((row) => row.command === null && row.token === chord);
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
        prev.modShiftOwnerScopeId === next.modShiftOwnerScopeId &&
        prev.pathname === next.pathname
      ) {
        return;
      }
      leaderStateRef.current = next;
      setLeaderState(next);
    };

    // Publish the held ordinary modifier's owner and the OTHER ordinary
    // modifier's owner only when a DIFFERENT scope owns it. Two sibling app
    // scopes (canvas tabs own `mod`, header tabs own `alt`) still light both
    // badge sets on a single hold - the #3966 "show both task tabs" behavior.
    // The shifted leader is exact-owner-only: Cmd+Shift must not light ordinary
    // Cmd/Option badges when no scope owns the `modShift` mask. A lone overlay
    // scope binding all three dimensions (the model picker: ⌘ rail, ⌥
    // reasoning, ⌘⇧ profile) therefore lights only the matching tier.
    const resolveVisibleLeaderState = (
      heldModifier: LeaderModifier,
      pathname: string,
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
          pathname,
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
        pathname,
      };
    };

    const hasLeaderOwner = (modifier: LeaderModifier): boolean => {
      if (modifier === "modShift") {
        return resolveLeaderOwner("modShift") !== null;
      }
      // Ordinary Cmd/Option sessions intentionally retain the sibling-owner
      // behavior: holding one ordinary modifier can still reveal the other
      // ordinary scope when only that scope is active.
      return (
        resolveLeaderOwner("mod") !== null || resolveLeaderOwner("alt") !== null
      );
    };

    const showLeaderHints = (
      heldModifier: LeaderModifier,
      pathname: string,
    ) => {
      applyLeaderState(resolveVisibleLeaderState(heldModifier, pathname));
    };

    const hideLeaderHints = (pathname: string) => {
      applyLeaderState({
        modHeld: false,
        altHeld: false,
        modShiftHeld: false,
        modOwnerScopeId: null,
        altOwnerScopeId: null,
        modShiftOwnerScopeId: null,
        pathname,
      });
    };

    const resetHintSession = (pathname: string) => {
      clearHintTimer();
      resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
      hintSessionRef.current = { status: "idle" };
      hideLeaderHints(pathname);
    };

    const spendHintSession = (pathname: string) => {
      clearHintTimer();
      hintSessionRef.current = { status: "spent" };
      hideLeaderHints(pathname);
    };

    const revealPendingSession = (modifier: LeaderModifier) => {
      const session = hintSessionRef.current;
      if (session.status !== "pending" || session.modifier !== modifier) {
        return;
      }
      const pathname = adapter.getPathname();
      if (!hasLeaderOwner(modifier)) {
        spendHintSession(pathname);
        return;
      }
      hintTimerRef.current = null;
      hintSessionRef.current = { status: "visible", modifier };
      showLeaderHints(modifier, pathname);
    };

    // Moves the hint session onto `modifier` - called both when a fresh bare
    // modifier keydown starts a hold, AND when the physically-held combo
    // changes while a leader is CONTINUOUSLY held (e.g. releasing Shift while
    // Cmd stays down: modShift -> mod, or the reverse, pressing Shift while
    // Cmd is already down). A VISIBLE session swaps to the new modifier
    // instantly - the hold delay was already cleared once for this
    // continuous hold, so re-imposing it on every combo change would make
    // hints flicker off and back on for no reason. A PENDING (or idle/spent)
    // session (re)starts the delay for the new modifier, same as a fresh hold.
    const transitionLeaderSession = (
      modifier: LeaderModifier,
      pathname: string,
    ) => {
      const session = hintSessionRef.current;
      if (session.status === "spent") return;
      if (session.status === "visible") {
        clearHintTimer();
        hintSessionRef.current = { status: "visible", modifier };
        showLeaderHints(modifier, pathname);
        return;
      }
      if (session.status === "pending" && session.modifier === modifier) {
        hideLeaderHints(pathname);
        return;
      }
      clearHintTimer();
      hintSessionRef.current = { status: "pending", modifier };
      hideLeaderHints(pathname);
      hintTimerRef.current = window.setTimeout(() => {
        revealPendingSession(modifier);
      }, LEADER_HINT_DELAY_MS);
    };

    const cleanLeaderModifierFromEvent = (
      event: KeyboardEvent,
    ): LeaderModifier | null => {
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
      const pathname = adapter.getPathname();
      const session = hintSessionRef.current;
      if (session.status === "pending" || session.status === "visible") {
        if (!hasLeaderOwner(session.modifier)) {
          spendHintSession(pathname);
          return;
        }
        if (session.status === "visible") {
          showLeaderHints(session.modifier, pathname);
          return;
        }
      }
      hideLeaderHints(pathname);
    };

    /**
     * A key typed at a page that gets none. As with a focused guest, the app
     * runs the chords it forwards, and desktop main runs the browser's own.
     */
    const skipGuestPageKey = (
      event: KeyboardEvent,
      pathname: string,
    ): boolean => {
      if (isGuestForwardedChord(event)) return false;
      if (hasLeaderModifier(event)) spendHintSession(pathname);
      else resetHintSession(pathname);
      resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
      if (isGuestPageKey(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return true;
    };

    const skipAppActions = (
      event: KeyboardEvent,
      pathname: string,
    ): boolean => {
      if (isAnyDialogOpen()) {
        if (hasLeaderModifier(event)) spendHintSession(pathname);
        else resetHintSession(pathname);
        return true;
      }
      if (isGuestKeyCatcher(event.target)) {
        return skipGuestPageKey(event, pathname);
      }
      // The start page has no guest, and returning to it can leave an armed
      // stream with focus on the body. Address focus belongs to the tile's
      // chrome in either case, before mod+l can become an editor action.
      if (
        !event.defaultPrevented &&
        !isTextHistoryShortcut(event, isMac()) &&
        focusBrowserAddressForShortcut(event)
      ) {
        spendHintSession(pathname);
        resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
        event.preventDefault();
        event.stopPropagation();
        return true;
      }
      const armedOwner = armedScreencastInputOwner(event.target);
      if (armedOwner === null) return false;
      // The one exemption, and it is the streamed half of the reserved-chord
      // policy rather than a new rule: a native tile's app-forwarded chords
      // reach these handlers because main replays them into this renderer,
      // and a STREAMED tile has no main process in its input path at all - so
      // without this the same chords are simply lost while a tile is armed.
      //
      // Release held page keys before an app action takes focus away from the
      // tile's IME input, where the matching keyup would otherwise never arrive.
      // Check the actual chord winner before granting that exemption.
      //
      // A LEADER's digit tokens (⌘1-⌘9, expanded in
      // `streamedBrowserChordsFor`) reach `matchDigitAction` below instead,
      // which needs an ACTIVE leader scope on top of the mask - so for those
      // the guarantee is narrower: dispatch, or the digit is spent on nothing.
      // It holds where it has to. The only leader rows here are the landing
      // ones, gated on the Start Page surface, and their scope is active
      // whenever the panel is open with a tab - which a focused panel browser
      // guest, the state this exemption exists for, IS.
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
      if (hasLeaderModifier(event)) spendHintSession(pathname);
      else resetHintSession(pathname);
      resetDigitSequence(digitSequenceRef, digitSequenceTimerRef);
      return true;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const pathname = adapter.getPathname();
      if (allLeaderModifiersReleased(event)) {
        resetHintSession(pathname);
      }

      if (skipAppActions(event, pathname)) return;

      const cleanModifier = cleanLeaderModifierFromEvent(event);
      if (isBareModifierEvent(event)) {
        if (cleanModifier === null) {
          if (hasLeaderModifier(event)) spendHintSession(pathname);
          return;
        }
        transitionLeaderSession(cleanModifier, pathname);
        return;
      }

      if (hasLeaderModifier(event)) spendHintSession(pathname);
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

      // Digit actions (e.g. ⌘1 or header tab sequences like ⌥1,0) must match
      // before full chords -
      // otherwise a rebinding like `mod+1 → something` would shadow the
      // digit-by-number flow. `matchDigitAction` only succeeds when a digit
      // is the primary key + at least one modifier is held.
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

    // Mouse back/forward (buttons 3/4). Desktop-only, on the shared chrome
    // predicate rather than the controller brand alone: the mobile app carries
    // the brand too, and these buttons are chrome for a device that has them.
    // `preventDefault()` runs only when handled, so the shell's native
    // back/forward stays intact everywhere else.
    // NOTE: Windows may instead surface these as a main-process `app-command`
    // (`browser-backward`/`browser-forward`); that path is a verify-and-extend
    // follow-up.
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
      const pathname = adapter.getPathname();
      if (allLeaderModifiersReleased(event)) {
        commitDigitSequence(digitSequenceRef, digitSequenceTimerRef);
        resetHintSession(pathname);
        return;
      }
      const cleanModifier = cleanLeaderModifierFromEvent(event);
      if (cleanModifier === null) {
        if (hasLeaderModifier(event)) spendHintSession(pathname);
        return;
      }
      // A modifier was released (e.g. Shift, while Cmd/Ctrl stays down) but
      // what remains held is STILL a clean, tracked combo - just a different
      // one (modShift -> mod). Without this, an active pending/visible
      // session would keep pointing at the released combo: visible hints for
      // the wrong tier stay lit, and a pending session's timer can reveal the
      // wrong tier's hints after the user already let go of it.
      const session = hintSessionRef.current;
      if (
        (session.status === "pending" || session.status === "visible") &&
        session.modifier !== cleanModifier
      ) {
        transitionLeaderSession(cleanModifier, pathname);
      }
    };

    const handleBlur = () => {
      resetHintSession(adapter.getPathname());
    };

    // A scope registering/unregistering (e.g. the model picker opening or
    // closing) can change who owns visible leader badges. Re-resolve a pending
    // or visible session immediately; if its owner disappears, spend the
    // session so a transient owner loss cannot be repaired by a stale timer.
    const handleScopeChange = () => {
      const session = hintSessionRef.current;
      if (session.status !== "pending" && session.status !== "visible") return;
      const pathname = adapter.getPathname();
      if (!hasLeaderOwner(session.modifier)) {
        spendHintSession(pathname);
        return;
      }
      if (session.status !== "visible") return;
      showLeaderHints(session.modifier, pathname);
    };

    const unregisterBaseScope = registerBaseLeaderScope(adapter);
    const unsubscribeScopes = subscribeLeaderScopes(handleScopeChange);
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    window.addEventListener("keyup", handleKeyUp, { capture: true });
    window.addEventListener("blur", handleBlur);
    // Capture-phase to match keydown/keyup: app history nav should win before a
    // descendant (editor, xterm) can swallow mouse buttons 3/4.
    window.addEventListener("auxclick", handleMouseNav, { capture: true });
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
    };
  }, [router]);

  return (
    <LeaderHeldContext.Provider value={leaderState}>
      {children}
    </LeaderHeldContext.Provider>
  );
}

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

/** A key at a guest's page that means nothing to the app or its menus. */
function isGuestPageKey(event: KeyboardEvent): boolean {
  if (!event.metaKey && !event.ctrlKey && !event.altKey) return true;
  if (browserZoomStepForKey(event.key) !== null) return true;
  const chord = resolveMatchingChord(event);
  return chord !== null && browserScopedCommandForChord(chord) !== null;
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

function isAnyDialogOpen(): boolean {
  if (typeof document === "undefined") return false;
  const dialogs = document.querySelectorAll(
    // A NATIVE modal `<dialog>` is the second kind, and it carries no `role`
    // for this to match - the element's own semantics are the dialog
    // (`components/artifacts/artifact-expansion.tsx`). It is asked for by the
    // same `data-state` the selector beside it uses, which is what excludes a
    // surface that stays open while collapsed so it can lay out in place; and
    // `:modal`, the browser's own answer, is not in jsdom, where the barrier's
    // regression has to run.
    '[role="dialog"][data-state="open"], dialog[data-state="open"]',
  );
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
