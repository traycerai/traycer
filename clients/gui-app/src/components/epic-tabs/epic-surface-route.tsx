import { epicPathname } from "@/lib/routes";
import { useMatch, useRouterState } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import {
  EpicSurfaceActiveContext,
  EpicSurfaceArrivingContext,
  EpicSurfaceAddressContext,
  useEpicSurfaceActive,
} from "@/components/epic-tabs/epic-surface-route-context";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import {
  retireAdoptedTaskReservation,
  useTaskReservationForTab,
} from "@/stores/home/pending-task";

/**
 * Reads the page address for one task surface and hands down what it says of
 * that surface. Every kept task has one of these, so both reads answer about
 * this task only: an address that moves between other tasks draws none of the
 * kept ones, and one that moves to or from a draft draws this component alone,
 * never what it holds.
 */
export function EpicSurfaceRoute(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, tabId } = props;
  const { focused } = useTabSurfaceActivity();
  const address =
    useMatch({
      from: "/epics/$epicId/$tabId",
      shouldThrow: false,
      select: (match) =>
        match.params.epicId === epicId && match.params.tabId === tabId
          ? match.search
          : undefined,
      structuralSharing: true,
    }) ?? null;
  const onOwnRoute = address !== null;
  const arriving = useRouterState({
    select: (state) =>
      focused &&
      !onOwnRoute &&
      state.status === "pending" &&
      state.location.pathname === epicPathname({ epicId, tabId }),
  });
  // From its Send until the route moves to the task, the draft's route shows
  // this tab, and the surface takes focus as it would on its own route.
  const reservedDraftId = useTaskReservationForTab(tabId)?.draftId ?? null;
  const onSendingDraft =
    useMatch({
      from: "/draft/$draftId",
      shouldThrow: false,
      select: (match) =>
        match.params.draftId === reservedDraftId ? true : undefined,
    }) === true;
  useEffect(() => {
    if (onOwnRoute) retireAdoptedTaskReservation(tabId);
  }, [onOwnRoute, tabId]);
  const active = focused && (onOwnRoute || onSendingDraft);
  return (
    <EpicSurfaceAddressContext value={address}>
      <EpicSurfaceActiveContext value={active}>
        <EpicSurfaceArrivingContext value={arriving}>
          {props.children}
        </EpicSurfaceArrivingContext>
      </EpicSurfaceActiveContext>
    </EpicSurfaceAddressContext>
  );
}

/** Mounts its children only while the surface around it is the active one. */
export function OnActiveEpicSurface(props: {
  readonly children: ReactNode;
}): ReactNode {
  return useEpicSurfaceActive() ? props.children : null;
}
