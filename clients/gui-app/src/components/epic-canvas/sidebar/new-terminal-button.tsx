import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Plus } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  mintNewEpicTerminalTile,
  type TerminalLaunchTarget,
} from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useNewTerminalPickerDisabled } from "@/components/epic-canvas/sidebar/use-new-terminal-picker-disabled";
import { useNewTerminalTarget } from "@/components/epic-canvas/sidebar/use-new-terminal-target";
import { useTabSurfaceKey } from "@/hooks/host/use-surface-host-pin";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { readTerminalRequest } from "@/lib/sandboxes/pending-stage-storage";
import { stageTakingTerminal } from "@/lib/sandboxes/staged-terminal-target";
import { useAuthStore } from "@/stores/auth/auth-store";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";
import { useTaskAwaitingFirstSession } from "@/stores/epics/use-new-task-handoff";

/**
 * Opens a terminal where the picker would by default. When there is no such
 * place, or it is a sandbox that has yet to start, the picker opens instead:
 * a sandbox costs money, which the picker says first. One press opens one
 * terminal, and none once the person has left the pane it was made in.
 */
export function NewTerminalButton(props: {
  readonly epicId: string;
  readonly tabId: string;
  /** The empty panel's button, which says its name. */
  readonly inline: boolean;
}): ReactNode {
  const { epicId, tabId } = props;
  const opening = useTaskAwaitingFirstSession(epicId);
  const { disabled, readDisabled } = useNewTerminalPickerDisabled(tabId);
  const awaitingSession = opening && !disabled;
  const pickerOpen = usePanelHeaderMenuOpen(tabId, "terminals", "create");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const { openTile } = useEpicTileNavigation();
  const [pressed, setPressed] = useState(false);
  // The picker answers the same question, so opening it ends the wait.
  const launching = pressed && !pickerOpen;
  if (pressed && pickerOpen) setPressed(false);
  const paneFocused = usePaneFocused();
  const [focusedLastRender, setFocusedLastRender] = useState(paneFocused);
  if (paneFocused !== focusedLastRender) {
    setFocusedLastRender(paneFocused);
    if (!paneFocused) setPressed(false);
  }
  const onTarget = useCallback(
    (target: TerminalLaunchTarget) => {
      setPressed(false);
      if (showHostUpdateNeededForGesture(target.hostId)) return;
      openTile(
        tileIntent(
          mintNewEpicTerminalTile({ ...target, epicId }),
          { tabId },
          "explicit",
          "direct_ui",
        ),
        "user",
      );
    },
    [epicId, openTile, tabId],
  );
  const onNoTarget = useCallback(() => {
    setMenuOpen(tabId, "terminals", "create", true);
  }, [setMenuOpen, tabId]);
  return (
    <>
      <Button
        type="button"
        variant="muted"
        size={props.inline ? "sm" : "icon-sm"}
        disabled={opening || disabled}
        // Not disabled, which would drop the keyboard's focus.
        aria-disabled={launching}
        retainEnabledAppearance={awaitingSession}
        aria-label="New terminal"
        data-testid={
          props.inline ? "epic-terminals-empty-add" : "epic-terminals-panel-add"
        }
        onKeyDown={(event) => {
          // A held key is one press.
          if (event.repeat) event.preventDefault();
        }}
        onClick={(event) => {
          // So is a double click, whose second half reads `detail` 2.
          if (event.detail > 1 || launching || readDisabled()) return;
          setPressed(true);
        }}
      >
        {launching ? (
          <AgentSpinningDots
            className="size-4"
            testId="new-terminal-launching"
            variant={undefined}
            tone="muted"
          />
        ) : (
          <Plus className="size-4" />
        )}
        {props.inline ? "New terminal" : null}
      </Button>
      {launching ? (
        <DefaultTerminalLaunch
          epicId={epicId}
          tabId={tabId}
          onTarget={onTarget}
          onNoTarget={onNoTarget}
        />
      ) : null}
    </>
  );
}

/** Mounted for one press: finds the default place, answers once, draws nothing. */
function DefaultTerminalLaunch(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onTarget: (target: TerminalLaunchTarget) => void;
  readonly onNoTarget: () => void;
}): ReactNode {
  const { onTarget, onNoTarget } = props;
  const surfaceKey = useTabSurfaceKey("new-terminal", props.tabId);
  const { pin, bindingsQuery, launchTarget } = useNewTerminalTarget(
    props.epicId,
    surfaceKey,
    null,
  );
  // The computer the press was for. Another one is the person's to choose.
  const [pressedHostId] = useState(pin.resolvedHostId);
  const hostChanged = pin.resolvedHostId !== pressedHostId;
  const waiting =
    !hostChanged && pin.resolvedHostId !== null && bindingsQuery.isFetching;
  const answered = useRef(false);
  useEffect(() => {
    if (answered.current || waiting) return;
    answered.current = true;
    // Read here, not in render: a resting sandbox is staged as this mounts.
    const sandboxFirst =
      stageTakingTerminal(readStagedSandbox(surfaceKey)) !== null ||
      readTerminalRequest(
        useAuthStore.getState().contextMetadata?.userId ?? null,
        surfaceKey,
      ) !== null;
    if (hostChanged || sandboxFirst || launchTarget === null) onNoTarget();
    else onTarget(launchTarget);
  }, [hostChanged, launchTarget, onNoTarget, onTarget, surfaceKey, waiting]);
  return null;
}
