import { useLayoutEffect, useMemo, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { readHostOptions } from "@/components/settings/host-scope/read-host-options";
import { useQueryClient } from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  requestMacSetupSheet,
  dismissMacSetupSheet,
} from "@/stores/sandboxes/sandboxes-page-store";
import type { MacSetupTask } from "@/components/sandbox-setup/sandbox-setup-script-box";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { openLandingDraft } from "@/lib/drafts/open-landing-draft";
import { useSampledNowWhen } from "@/lib/relative-time";
import {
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

function sameChoice(previous: MacSetupTarget, current: MacSetupTarget | null) {
  if (previous.kind === "book") return current?.kind === "book";
  if (previous.kind === "reuse")
    return (
      current?.kind === "reuse" &&
      previous.offer.bookingId === current.offer.bookingId &&
      previous.offer.generation === current.offer.generation
    );
  return current?.kind === "sandbox" && sameMac(previous.row, current.row);
}

export function useMacSetupTask(
  environmentId: string | null,
  shown: boolean,
  beforeOpen: () => void,
): MacSetupTask | null {
  const navigate = useNavigate();
  const { userId } = useSandboxSetupIdentity();
  const active = shown && environmentId !== null && userId !== null;
  const environments = useEnvironmentListQuery(active ? "while-open" : false);
  const environment = environments.data?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const sheet = useRef<MacSetupSheetRequest | null>(null);
  useLayoutEffect(
    () => () => {
      if (sheet.current) dismissMacSetupSheet(sheet.current);
      sheet.current = null;
    },
    [environmentId, userId, active],
  );
  // The list tab remains mounted while Setup is open and owns its refreshes.
  const list = useSandboxList(false);
  const catalogue = useSandboxCatalogue(active);
  const now = useSampledNowWhen(active);
  const offers = catalogue.isSuccess ? catalogue.data.termOffers : undefined;
  const input = useMemo(() => {
    if (
      !active ||
      !environments.isSuccess ||
      !environment ||
      !list.isSuccess ||
      !list.data
    )
      return null;
    const kind =
      environment.ownerKind === "organization"
        ? ("team" as const)
        : ("user" as const);
    return {
      environmentId: environment.environmentId,
      payer: { kind, id: environment.ownerId },
      list: list.data,
      offers,
    };
  }, [
    active,
    environment,
    environments.isSuccess,
    list.isSuccess,
    list.data,
    offers,
  ]);
  const latest = useRef(input);
  useLayoutEffect(() => {
    latest.current = input;
    return () => {
      latest.current = null;
    };
  }, [input]);
  if (!input) return null;
  const target = macSetupTarget({ ...input, now });
  if (target === null) return null;
  return {
    target,
    open: function open() {
      const auth = useAuthStore.getState();
      const current = latest.current;
      if (
        !current ||
        auth.status !== "signed-in" ||
        auth.contextMetadata?.userId !== userId
      )
        return;
      if (deferDraftUntilBound(open)) return;
      if (
        current.environmentId !== input.environmentId ||
        current.payer.kind !== input.payer.kind ||
        current.payer.id !== input.payer.id
      )
        return;
      if (!sameChoice(target, macSetupTarget({ ...current, now: Date.now() })))
        return;
      openMacSetupTask({
        environmentId: current.environmentId,
        payer: current.payer,
        target,
        readHosts: () =>
          readHostOptions({
            binding,
            queryClient,
            runnerHost,
            nowMs: Date.now(),
          }),
        openSheet(request) {
          sheet.current = request;
          requestMacSetupSheet(request);
        },
        openDraft(id) {
          beforeOpen();
          openLandingDraft(navigate, id);
        },
      });
    },
  };
}
