import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { LOCAL_SIGN_IN_LABEL } from "@traycer/protocol/host/agent/gui/profile-label";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { guiHarnessIdSchema } from "@traycer/protocol/host/agent/shared";
import {
  buildFallbackProfileLabels,
  resolveFallbackProfileLabel,
  type FallbackIdentityResolvers,
} from "@/components/chat/fallback/fallback-identity";
import { effortLabel } from "@/components/settings/model-routing/routing-copy";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { modelLabelForDisplay } from "@/lib/model-label";
import { queryClient } from "@/lib/query-client";
import {
  harnessesQuery,
  modelsQuery,
  providersQuery,
} from "../../pickers/catalog";
import { useTranscript } from "../context";

/** One provider account, whose model list names the models run on it. */
export interface Account {
  readonly harnessId: string | null;
  readonly profileId: string | null;
}

export interface Names extends FallbackIdentityResolvers {
  readonly modelFor: (
    harnessId: string,
    model: string,
  ) => GuiAgentModelOption | null;
}

const NO_LABELS: ReadonlyMap<string, string> = new Map();

/** What the accounts, models and efforts of a chat's runs are called. */
export function useNames(accounts: readonly Account[]): Names {
  const { remote } = useTranscript().computer;
  const providers = useQuery(providersQuery(remote), queryClient).data;
  const harnesses = useQuery(harnessesQuery(remote), queryClient).data
    ?.harnesses;
  const stable = useStableValue(accounts, sameAccounts);
  const read = useMemo(
    () =>
      stable.flatMap(({ harnessId, profileId }) => {
        const known = guiHarnessIdSchema.safeParse(harnessId);
        return known.success &&
          harnesses?.some(
            (row) => row.id === known.data && row.available && row.enabled,
          )
          ? [{ harnessId: known.data, profileId }]
          : [];
      }),
    [harnesses, stable],
  );
  const lists = useQueries(
    {
      queries: read.map(({ harnessId, profileId }) =>
        modelsQuery(remote, harnessId, profileId),
      ),
      combine: modelsOf,
    },
    queryClient,
  );
  return useMemo(() => {
    const labels =
      providers === undefined
        ? NO_LABELS
        : buildFallbackProfileLabels(providers);
    const models = new Map(
      read.flatMap(({ harnessId }, index) =>
        (lists[index] ?? []).map(
          (model) => [keyOf(harnessId, model.slug), model] as const,
        ),
      ),
    );
    const modelFor = (harnessId: string, model: string) =>
      models.get(keyOf(harnessId, model)) ?? null;
    return {
      modelFor,
      labelFor: (profileId) =>
        profileId === null
          ? LOCAL_SIGN_IN_LABEL
          : resolveFallbackProfileLabel(labels, profileId),
      modelLabelFor: (harnessId, model) => {
        const row = modelFor(harnessId, model);
        return row === null ? model : modelLabelForDisplay(row);
      },
      effortLabelFor: (harnessId, model, effort) =>
        effortLabel(effort, modelFor(harnessId, model)),
    };
  }, [lists, providers, read]);
}

function sameAccounts(a: readonly Account[], b: readonly Account[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      ({ harnessId, profileId }, index) =>
        harnessId === b[index].harnessId && profileId === b[index].profileId,
    )
  );
}

function keyOf(harnessId: string, model: string): string {
  return harnessId + "\n" + model.toLowerCase();
}

function modelsOf(
  results: readonly {
    readonly data: { readonly models: GuiAgentModelOption[] } | undefined;
  }[],
) {
  return results.map((result) => result.data?.models);
}
