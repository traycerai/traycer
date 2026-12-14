import { use, useLayoutEffect, useMemo, useState } from "react";
import type {
  BrowserViewTileKey,
  BrowserViewStatus,
} from "@traycer-clients/shared/platform/browser-view";
import type {
  GuestFrameOpening,
  GuestFrameStatus,
} from "@/lib/browser-view/guest/guest-frame-presentation";
import type { ElectronTabBinding } from "@/lib/browser-view/sessions/electron-tab-directory";
import { useMaybeBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  TaskPresentationContext,
  type TaskPresentation,
} from "@/lib/registries/task-presentation";
import { openingPaneStage } from "@/lib/perf/task-open";
import { useBrowserViewerId } from "./use-browser-viewer-id";
import { viewportOwnership } from "./use-browser-viewport";

export function useGuestAttempt(location: string) {
  const task = use(TaskPresentationContext);
  const [visit, setVisit] = useState(() => crypto.randomUUID());
  return {
    task,
    bindingId:
      task === undefined
        ? location
        : JSON.stringify([
            location,
            task?.task.opening.binding?.attemptId,
            visit,
          ]),
    retry: () => setVisit(crypto.randomUUID()),
  };
}

interface Input {
  readonly epicId: string | null;
  readonly task: TaskPresentation | null | undefined;
  readonly binding: ElectronTabBinding;
  readonly bindingId: string;
  readonly surface: BrowserViewTileKey;
  readonly instanceId: string;
  readonly navigationAttempt: number;
  readonly attached: boolean;
  readonly status: BrowserViewStatus;
  readonly visible: boolean;
  readonly showStartPage: boolean;
}

interface Receipt {
  readonly opening: GuestFrameOpening;
  readonly status: GuestFrameStatus;
}

function taskAllowsAction(task: TaskPresentation | null | undefined): boolean {
  if (task === undefined) return true;
  return (
    task !== null &&
    task.ready &&
    !task.task.signal.aborted &&
    task.task.opening.permits() &&
    task.task.opening.canAct()
  );
}

function currentStatus(
  opening: GuestFrameOpening | undefined,
  receipt: Receipt | null,
) {
  if (
    !opening ||
    receipt?.opening !== opening ||
    opening.signal.aborted ||
    !opening.permitted()
  )
    return "waiting";
  return receipt.status;
}

export function useTaskGuestFrame(input: Input) {
  const {
    epicId,
    task,
    binding,
    bindingId,
    surface,
    instanceId,
    navigationAttempt,
    attached,
    status,
    showStartPage,
  } = input;
  const { hostId, sessionId, tabId, registrationId } = binding;
  const sessions = useMaybeBrowserSessionsContext();
  const viewerId = useBrowserViewerId(instanceId, undefined);
  const { watchOnly } = viewportOwnership(sessions, sessionId, tabId, viewerId);
  const ready = attached && status === "ready";
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const opening = useMemo<GuestFrameOpening | undefined>(() => {
    if (task === undefined) return undefined;
    const value: GuestFrameOpening = {
      signal: task?.task.signal ?? AbortSignal.abort(),
      permitted: () => task?.ready === true && task.task.opening.permits(),
      request: ready
        ? {
            hostId,
            sessionId,
            tabId,
            registrationId,
            bindingId,
            surface,
            navigationAttempt,
          }
        : null,
      report: (status) => setReceipt({ opening: value, status }),
    };
    return value;
  }, [
    task,
    hostId,
    sessionId,
    tabId,
    registrationId,
    bindingId,
    surface,
    navigationAttempt,
    ready,
  ]);
  const current = currentStatus(opening, receipt);
  const painted = current === "painted" || current === "ready";
  const readOnly = !taskAllowsAction(task);
  useLayoutEffect(() => {
    if (!painted || !task || !epicId) return;
    const pane = {
      epicId,
      viewTabId: surface.viewTabId,
      node: {
        type: "browser-session" as const,
        id: surface.pageSessionId,
        instanceId: surface.tileInstanceId,
      },
    };
    openingPaneStage(pane, "live-frame");
    openingPaneStage(pane, "live-paint");
    if (current === "ready" && !watchOnly && !readOnly)
      openingPaneStage(pane, "actions");
  }, [painted, current, task, epicId, surface, watchOnly, readOnly]);
  const blocked =
    !showStartPage && opening !== undefined && current !== "ready";
  return {
    opening,
    blocked,
    locked: blocked || readOnly,
    canAct: () => !blocked && taskAllowsAction(task),
    shortcuts: input.visible && !blocked && !readOnly,
    hold: watchOnly || readOnly,
    failed: current === "failed",
  };
}
