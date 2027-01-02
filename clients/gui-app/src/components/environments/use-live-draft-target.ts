import { use, useLayoutEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { queryOptions, useQuery } from "@tanstack/react-query";
import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import { useHostOwnership } from "@/hooks/auth/use-host-ownership";
import {
  scopedIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import {
  environmentBindings,
  onlyPersonalDefault,
} from "@/hooks/environment/computer-placement";
import {
  previewRefreshDelay,
  readDraftPreview,
  type DraftRoute,
  showDraftPreview,
} from "@/hooks/environment/draft-preview";
import type { LandingComposerPlacement } from "@/hooks/host/use-composer-placement";
import { useHostBinding } from "@/lib/host";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { sandboxShapeForPreview } from "@/lib/sandboxes/scoped-sandbox";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  draftChoice,
  saveDraftChoice,
  readDraftEnvironment,
  reconcileLandingDraftEnvironment,
} from "@/stores/home/landing-draft-environment";
import { usePhoneEnvironmentReady } from "@/stores/home/phone-environment-return";
import {
  TaskEnvironmentContext,
  type TaskHome,
} from "./task-environment-context";
import type { DraftDestination, DraftTarget } from "./draft-destination";

const suggestions = new Map<string, { account: string; id: string }>();
export function suggestDraftHome(draftId: string, home: TaskHome) {
  const account = useAuthStore.getState().contextMetadata?.userId;
  if (!account) return;
  const live = new Set(
    useLandingDraftStore.getState().drafts.map((draft) => draft.id),
  );
  for (const [id, value] of suggestions) {
    if (value.account !== account || !live.has(id)) suggestions.delete(id);
  }
  suggestions.set(draftId, { account, id: home.id });
}

function readers(preview: SendPreview) {
  if (preview.audience === "personal") return "self";
  if (preview.audience === "everyone") return "everyone";
  return preview.readerCount;
}
function display(
  home: TaskHome,
  preview: SendPreview,
  previous: TaskHome | null,
): DraftDestination {
  const { quote, totals } = preview;
  return {
    home,
    readers: readers(preview),
    payer: home.personal ? null : preview.payerName,
    computer: preview.hostName,
    refusal: null,
    previous,
    sandbox: quote
      ? {
          name: preview.hostName,
          used: Number(totals.total) / 1_000_000,
          limit:
            totals.limit === null ? null : Number(totals.limit) / 1_000_000,
          price: quote.pricePerHour,
          remaining:
            preview.remaining === null
              ? null
              : Number(preview.remaining) / 1_000_000,
        }
      : null,
  };
}

interface Input {
  draftId: string | null;
  placement: {
    target: Pick<LandingComposerPlacement["target"], "resolvedHostId">;
    pin: Pick<LandingComposerPlacement["pin"], "setSelection">;
  };
  staged: StagedSandbox | null;
}

type Stage = StagedSandbox["target"];
interface Selection {
  draft: string | null;
  account: string;
  home: string;
  host: string | null;
}
function selectedHost(stage: Stage | undefined, placement: Input["placement"]) {
  if (!stage) return placement.target.resolvedHostId;
  return stage.kind === "existing" ? stage.hostId : null;
}
function defaultFor(stage: Stage | undefined, choices: readonly TaskHome[]) {
  const config = stage?.configuration;
  if (!config) return;
  return choices.find(
    (row) =>
      row.isDefault &&
      (config.kind === "personal"
        ? row.personal
        : !row.personal && row.ownerId === config.teamId),
  )?.id;
}
function preference(
  draft: string | null,
  identity: DirectoryIdentity | null,
  stage: Stage | undefined,
  chosen: Selection | null,
) {
  if (stage?.kind === "new" && stage.environmentId) return stage.environmentId;
  if (chosen) return chosen.home;
  if (!identity || !draft) return;
  const saved = readDraftEnvironment(identity.userId, draft);
  if (saved) return saved.operation.target.environmentId;
  const explicit = draftChoice(identity.userId, draft);
  if (explicit) return explicit;
  const suggestion = suggestions.get(draft);
  if (suggestion?.account !== identity.userId) return;
  if (onlyPersonalDefault(identity)) return;
  return suggestion.id;
}
function currentChoice(
  selection: Selection | null,
  draft: string | null,
  identity: DirectoryIdentity | null,
) {
  return selection &&
    selection.draft === draft &&
    selection.account === identity?.userId
    ? selection
    : null;
}
function useChoices(input: Input, host: string | null) {
  const { draftId, staged } = input;
  const directory = use(TaskEnvironmentContext);
  const metadata = useAuthStore((s) =>
    s.status === "signed-in" ? s.contextMetadata : null,
  );
  const identity = useMemo(() => scopedIdentity(metadata), [metadata]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const chosen = currentChoice(selection, draftId, identity);
  const choose = (home: string) => {
    if (!identity) return;
    if (draftId) {
      try {
        saveDraftChoice(identity.userId, draftId, home);
      } catch {
        toast.error("Your message couldn't be saved. Try again.");
        return;
      }
    }
    setSelection({ draft: draftId, account: identity.userId, home, host });
  };
  const stage = staged?.target;
  const preferred = preference(draftId, identity, stage, chosen);
  const active =
    !!(metadata?.directory || metadata?.directoryIncomplete) &&
    (!identity ||
      stage?.kind === "new" ||
      !!preferred ||
      identity.directory.owners.some((row) => row.total > 1));
  const choices =
    directory?.joined.filter((row) =>
      row.capabilities.includes("createWork"),
    ) ?? [];
  return { identity, choices, choose, chosen, preferred, active };
}
function useMatchedHome(input: {
  choices: readonly TaskHome[];
  stage: Stage | undefined;
  preferred: string | undefined;
  chosen: Selection | null;
  hostId: string | null;
  active: boolean;
}) {
  const { choices, stage, preferred, chosen, hostId, active } = input;
  const ownership = useHostOwnership(hostId, active && hostId !== null);
  const actual = ownership.data?.environmentId;
  const byId = (id: string | undefined) => choices.find((row) => row.id === id);
  const previous = byId(preferred ?? defaultFor(stage, choices));
  let implied = byId(actual ?? undefined);
  if (!implied && ownership.data?.owner.kind === "user" && !actual)
    implied = choices.find((row) => row.personal && row.isDefault);
  const changed = !!chosen && hostId !== chosen.host;
  const home = changed && implied ? implied : (previous ?? implied);
  return { home, previous, changed, actual: actual ?? implied?.id };
}
function useRoute(input: Input) {
  const stage = input.staged?.target;
  const hostId = selectedHost(stage, input.placement);
  const { identity, choices, choose, chosen, preferred, active } = useChoices(
    input,
    hostId,
  );
  const { home, previous, changed, actual } = useMatchedHome({
    choices,
    stage,
    preferred,
    chosen,
    hostId,
    active,
  });
  const ready = usePhoneEnvironmentReady();
  const route = useDraftRoute({
    identity,
    home,
    stage,
    hostId,
    enabled: active && ready && (!preferred || !!previous),
  });
  const legacy = preferred === undefined ? input.draftId : null;
  return {
    active,
    route,
    choices,
    choose,
    ready,
    home,
    legacy,
    previous: changed && previous?.id !== home?.id ? previous : null,
    actual,
  };
}
function useDraftRoute({
  identity,
  home,
  stage,
  hostId,
  enabled,
}: {
  identity: DirectoryIdentity | null;
  home: TaskHome | undefined;
  stage: Stage | undefined;
  hostId: string | null;
  enabled: boolean;
}): DraftRoute | null {
  const auth = useHostBinding()?.auth;
  if (!enabled || !auth || !identity || !home) return null;
  const entry = identity.directory.authorized.find(
    (row) => row.environmentId === home.id,
  );
  if (!entry) return null;
  const sandboxShape =
    stage?.kind === "new" ? sandboxShapeForPreview(stage.shape) : null;
  return { identity, entry, auth, hostId, sandboxShape };
}
function checkOriginal(
  draftId: string | null,
  identity: DirectoryIdentity,
  preview: SendPreview,
) {
  if (!draftId) return;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((row) => row.id === draftId);
  if (
    !draft ||
    !(
      draft.intro?.environment ||
      draft.sandboxSetupOrigin ||
      draft.returnedSandbox
    )
  )
    return;
  const resolved = reconcileLandingDraftEnvironment(
    draft,
    identity.userId,
    identity.directory,
    preview.execution,
  );
  if (
    resolved.kind !== "default" ||
    resolved.home.environmentId !== preview.selected.environmentId
  )
    throw new Error("Choose the environment for this draft.");
}
async function quoteDraft(
  route: DraftRoute | null,
  mismatch: boolean,
  legacy: string | null,
) {
  if (!route) throw new Error("Check the task destination.");
  const rows = route.sandboxShape
    ? []
    : await environmentBindings(
        route.auth.environmentCloud(),
        route.identity,
        route.entry.environmentId,
      );
  const candidateHostIds = route.sandboxShape
    ? null
    : new Set(rows.map((row) => row.hostId));
  if (
    mismatch ||
    (candidateHostIds && (!route.hostId || !candidateHostIds.has(route.hostId)))
  ) {
    const candidates = rows.filter((row) => row.kind === "personal");
    return {
      kind: "choices" as const,
      candidateHostIds,
      option: candidates.length === 1 ? candidates[0] : null,
    };
  }
  const result = await readDraftPreview(route, rows);
  if ("kind" in result)
    return {
      kind: "limit" as const,
      candidateHostIds,
      contacts: result.contacts.join(", "),
    };
  checkOriginal(legacy, route.identity, result);
  return { kind: "preview" as const, candidateHostIds, preview: result };
}
function useQuote(
  route: DraftRoute | null,
  actual: string | undefined,
  draftId: string | null,
  legacy: string | null,
) {
  const [scope] = useState(() => crypto.randomUUID());
  const mismatch = !!route?.hostId && actual !== route.entry.environmentId;
  const queryFn = () => quoteDraft(route, mismatch, legacy);
  return useQuery(
    queryOptions({
      queryKey: [
        "draft-preview",
        scope,
        draftId,
        legacy,
        route?.identity.userId,
        route?.identity.actingEnvironmentId,
        route?.entry,
        route?.hostId,
        route?.sandboxShape,
        actual,
      ],
      enabled: !!route,
      meta: signInReadMeta(route?.identity.userId ?? null, null),
      gcTime: 0,
      retry: false,
      queryFn,
      refetchInterval: (q) => {
        const data = q.state.data;
        return data?.kind === "preview"
          ? previewRefreshDelay(data.preview)
          : false;
      },
    }),
  );
}
function useConfirmation(
  input: Input,
  route: DraftRoute | null,
  actual: string | undefined,
  legacy: string | null,
) {
  const { draftId, placement } = input;
  const quote = useQuote(route, actual, draftId, legacy);
  const data = route && !quote.isFetching && !quote.isError ? quote.data : null;
  const pin = placement.pin.setSelection;
  const option = data?.kind === "choices" ? data.option : null;
  const computer = route?.hostId;
  useLayoutEffect(() => {
    if (legacy === null && option && option.hostId !== computer)
      pin(option.hostId);
  }, [option, computer, pin, legacy]);
  const preview = data?.kind === "preview" ? data.preview : null;
  const identity = route?.identity;
  useLayoutEffect(() => {
    if (!preview || !identity || !draftId) return;
    return showDraftPreview(draftId, { identity, preview });
  }, [draftId, identity, preview]);
  return {
    preview,
    data,
    failed: quote.isError || !route || data?.kind === "choices",
  };
}
export function useLiveDraftTarget(input: Input): {
  target: DraftTarget | null;
  blocked: boolean;
  scoped: boolean;
} {
  const {
    active,
    route,
    home,
    choices,
    choose,
    previous,
    ready,
    actual,
    legacy,
  } = useRoute(input);
  const { preview, data, failed } = useConfirmation(
    input,
    route,
    actual,
    legacy,
  );
  const blocked = !ready || (active && (!preview || !input.draftId));
  const label = home ?? choices.at(0);
  if (!label || !active) return { target: null, blocked, scoped: active };
  const refusal = data?.kind === "limit" ? { contacts: data.contacts } : null;
  const wording: DraftDestination = preview
    ? display(label, preview, previous ?? null)
    : {
        home: label,
        refusal,
        payer: null,
        computer: "",
        readers: 0,
        previous: null,
        sandbox: null,
      };
  return {
    target: {
      candidateHostIds: data ? data.candidateHostIds : new Set<string>(),
      preview: wording,
      missingHome: !home || !route,
      choices,
      choose,
      waiting: !preview && !refusal,
      failed,
    },
    blocked,
    scoped: active,
  };
}
