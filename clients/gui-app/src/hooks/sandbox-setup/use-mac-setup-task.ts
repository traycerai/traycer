import { useLayoutEffect, useRef, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { canStartHostDraft } from "@/hooks/host/use-start-host-landing-draft";
import { restingTargetFor } from "@/hooks/sandboxes/use-task-sandbox-placement";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type {
  SandboxBooking,
  SandboxTermOffer,
} from "@traycer/protocol/host/sandbox-booking";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { useSandboxBookings } from "@/hooks/sandboxes/use-sandbox-bookings";
import {
  requestMacSetupSheet,
  dismissMacSetupSheet,
} from "@/stores/sandboxes/sandboxes-page-store";
import type { MacSetupTask } from "@/components/sandbox-setup/sandbox-setup-script-box";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { useSampledNowWhen } from "@/lib/relative-time";
import {
  assignedBooking,
  macSetupTarget,
  type MacSetupTarget,
} from "@/lib/sandboxes/mac-setup-task";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  sameMac,
  openMacSetupTask,
  type MacSetupSheetRequest,
} from "./open-mac-setup-task";
import { useSandboxSetupIdentity } from "./use-sandbox-setup-reads";

interface Scope {
  environmentId: string;
  payer: SandboxBooking["payer"];
}

interface AvailableMacs {
  bookings: readonly SandboxBooking[];
  offers: readonly SandboxTermOffer[] | undefined;
}
function destination(
  scope: Scope,
  source: { list: SandboxListResponse; availability: AvailableMacs },
  hosts: readonly HostScopeOption[],
  now: number,
) {
  const { list, availability } = source;
  const { attached, leases } = useSelectionAuthorityStore.getState();
  const sandboxes: SandboxSummary[] = [];
  const eligible: HostScopeOption[] = [];
  for (const row of list.sandboxes) {
    if (row.os !== "macos" || row.environmentId !== scope.environmentId)
      continue;
    const booking = assignedBooking(row, availability.bookings);
    const host = hosts.find((option) => option.hostId === row.hostId);
    const sandbox = host?.sandbox;
    if (
      !booking ||
      !host ||
      !sandbox ||
      sandbox.summary?.id !== row.id ||
      sandbox.frozen ||
      host.health.state === "removed" ||
      sandbox.state !== row.state
    )
      continue;
    if (
      row.state === "stopped"
        ? restingTargetFor(host)?.verb !== "start"
        : !canStartHostDraft(host.hostId, attached, leases, true)
    )
      continue;
    const summary = { ...row, booking };
    sandboxes.push(summary);
    eligible.push({ ...host, sandbox: { ...sandbox, summary } });
  }
  return {
    hosts: eligible,
    target: macSetupTarget({
      ...scope,
      now,
      list: { sandboxes, bookings: availability.bookings },
      offers: availability.offers,
    }),
  };
}

function sameChoice(previous: MacSetupTarget, current: MacSetupTarget) {
  if (previous.kind !== "sandbox") return current.kind === previous.kind;
  return (
    current.kind === "sandbox" &&
    previous.row.state === current.row.state &&
    sameMac(previous.row, current.row)
  );
}

export function useMacSetupTask(
  environmentId: string | null,
  shown: boolean,
  beforeOpen: () => void,
): MacSetupTask | null {
  const navigate = useNavigate();
  const { userId, auth } = useSandboxSetupIdentity();
  const active = shown && environmentId !== null && userId !== null;
  const environments = useEnvironmentListQuery(active ? "while-open" : false);
  const environment = environments.data?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const { hosts, readHosts } = useHostOptions();
  const scope = useMemo<Scope | null>(
    () =>
      active && environment && environments.isSuccess
        ? {
            environmentId: environment.environmentId,
            payer: {
              kind: environment.ownerKind === "organization" ? "team" : "user",
              id: environment.ownerId,
            },
          }
        : null,
    [active, environment, environments.isSuccess],
  );
  const { list, rows } = useSandboxBookings(
    scope?.environmentId ?? null,
    scope?.payer ?? null,
  );
  const now = useSampledNowWhen(active);
  const pressed = useRef(false);
  const latest = useRef(scope);
  useLayoutEffect(() => {
    latest.current = scope;
    return () => {
      latest.current = null;
    };
  }, [scope]);
  const sheet = useRef<MacSetupSheetRequest | null>(null);
  useLayoutEffect(
    () => () => {
      if (sheet.current) dismissMacSetupSheet(sheet.current);
      sheet.current = null;
    },
    [environmentId, userId, active],
  );
  if (
    !scope ||
    !auth ||
    !list.isSuccess ||
    !list.data ||
    !rows.isSuccess ||
    !rows.data
  )
    return null;
  const { target } = destination(
    scope,
    { list: list.data, availability: rows.data },
    hosts,
    now,
  );
  if (!target) return null;
  const stillHere = () => {
    const state = useAuthStore.getState();
    const current = latest.current;
    return (
      state.status === "signed-in" &&
      state.contextMetadata?.userId === userId &&
      current?.environmentId === scope.environmentId &&
      current.payer.id === scope.payer.id &&
      current.payer.kind === scope.payer.kind
    );
  };
  async function refreshAndOpen(previous: MacSetupTarget, selection: Scope) {
    if (!auth) return;
    const chosen = auth.chosenSignIn();
    pressed.current = true;
    try {
      const freshList = await list.refetch();
      if (
        !freshList.isSuccess ||
        !freshList.data ||
        !stillHere() ||
        !auth.signInCurrent(chosen)
      )
        return;
      const fresh = await rows.refetch();
      if (
        !fresh.isSuccess ||
        !fresh.data ||
        !stillHere() ||
        !auth.signInCurrent(chosen)
      )
        return;
      const current = destination(
        selection,
        { list: freshList.data, availability: fresh.data },
        readHosts(),
        Date.now(),
      );
      if (!current.target || !sameChoice(previous, current.target)) return;
      openMacSetupTask({
        ...selection,
        target: current.target,
        readHosts: () => current.hosts,
        openSheet(request) {
          sheet.current = request;
          requestMacSetupSheet(request);
        },
        openDraft(id) {
          beforeOpen();
          openLandingDraft(navigate, id);
        },
      });
    } finally {
      pressed.current = false;
    }
  }
  return {
    target,
    open: function open() {
      if (pressed.current || !stillHere() || deferDraftUntilBound(open)) return;
      void refreshAndOpen(target, scope);
    },
  };
}
