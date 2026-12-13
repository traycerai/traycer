import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ChevronDown, Plus } from "lucide-react";
import { toast } from "sonner";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND,
  type SandboxCatalogue,
  type SandboxListResponse,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConnectComputerAction } from "@/components/host/connect-computer-action";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useMakeActiveHost } from "@/components/settings/host-scope/use-host-scope";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { cn } from "@/lib/utils";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import { useTeamBundleBalances } from "@/hooks/sandboxes/use-team-bundle-balances";
import { teamEnvironmentQueryOptions } from "@/hooks/sandboxes/use-team-environment-query";
import { sandboxCreateFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useEpicAttachEnvironment } from "@/hooks/epic/use-epic-attach-environment-mutation";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { sandboxStateAllowsPoolActions } from "@/lib/sandboxes/chat-sandbox-state";
import {
  stageConfigurationCopy,
  stageConfigurationKey,
  stageProviderFor,
  type StageConfiguration,
  type StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  COULDNT_VERIFY_BALANCE,
  SANDBOXES_CANT_BE_CREATED,
  SANDBOXES_UNAVAILABLE,
  SANDBOX_SIZES_NOT_LOADED,
  sandboxCreditShortLine,
  sandboxShapeLabel,
  shapeNotOfferedLine,
} from "@/lib/sandboxes/sandbox-strings";
import { createFailure } from "@/lib/sandboxes/staged-sandbox-run";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import { finishPoolSandboxStart } from "@/lib/sandboxes/pool-sandbox-start";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { toastWakeFailed } from "@/lib/sandboxes/sandbox-wake";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HandoffOwnerWatch } from "@/stores/composer/staged-sandbox-store";
import {
  catalogueStateOf,
  newRowFacts,
  newRowPresentation,
  type NewRowFacts,
} from "@/components/composer/new-sandbox-rows";

/**
 * Where a sandbox started from a message box lands: that composer's surface.
 * The two-button group without one (Settings, the tour) starts a Personal
 * sandbox and makes it the app's computer.
 */
export interface ComposerSandboxPlacement {
  readonly epicId: string | null;
  readonly surfaceKey: string;
  readonly place: (hostId: string) => void;
  readonly watchPlacement: HandoffOwnerWatch | null;
  readonly originatingChatHostId?: string;
  /**
   * Releases a caller-named placement as a sandbox start claims this surface,
   * only when that start can act.
   */
  readonly releaseNamedHost?: () => boolean;
  /**
   * Runs as "Connect a computer" opens Add a computer; `false` leaves it
   * closed. A caller-named placement released here lets the computer that
   * connects take the surface.
   */
  readonly releaseNamedHostOnConnect: (() => boolean) | null;
  /**
   * Runs once a sandbox started here serves: the app's for a Personal start,
   * or placed here for a team's.
   */
  readonly afterSandboxReady: (() => void) | null;
}

type PoolSandboxAuth = HostRuntimeBinding<HostRpcRegistry>["auth"];

/** A row of the signed-in person's sandbox list, as it was last read. */
function listedSandbox(
  queryClient: QueryClient,
  auth: PoolSandboxAuth,
  match: (row: SandboxSummary) => boolean,
): SandboxSummary | undefined {
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  return queryClient
    .getQueryData<SandboxListResponse>(sandboxQueryKeys.list(auth, userId))
    ?.sandboxes.find(match);
}

function chatCreateAllowed(
  hostId: string | undefined,
  queryClient: QueryClient,
  auth: PoolSandboxAuth,
): boolean {
  if (hostId === undefined) return true;
  // The list can publish before React commits the new composer slot.
  const sandbox = listedSandbox(
    queryClient,
    auth,
    (row) => row.hostId === hostId,
  );
  return sandboxStateAllowsPoolActions(sandbox?.state);
}

interface PressGuard {
  readonly operation: EnvironmentCloud;
  /** The press's sign-in and account preferences are both still the live ones. */
  readonly current: () => boolean;
}

interface SandboxFlight {
  readonly isCurrent: () => boolean;
}

// An accepted start can outlive its composer. Only the run that took this
// slot can release it, and a sign-in change or a Clear leaves the slot free.
const flights = new WeakMap<PoolSandboxAuth, Map<string, SandboxFlight>>();
const flightListeners = new Set<() => void>();

function subscribeFlights(onChange: () => void): () => void {
  flightListeners.add(onChange);
  const unsubscribeAuth = useAuthStore.subscribe(onChange);
  return () => {
    flightListeners.delete(onChange);
    unsubscribeAuth();
  };
}

function notifyFlights(): void {
  for (const listener of flightListeners) listener();
}

function claimSandboxFlight(
  auth: PoolSandboxAuth,
  surfaceKey: string,
  current: () => boolean,
  releaseNamedHost: (() => boolean) | undefined,
): (() => void) | null {
  if (!current()) return null;
  const active = flights.get(auth) ?? new Map<string, SandboxFlight>();
  if (active.get(surfaceKey)?.isCurrent()) return null;
  if (releaseNamedHost?.() === false) return null;
  const flight = { isCurrent: current };
  flights.set(auth, active);
  active.set(surfaceKey, flight);
  notifyFlights();
  return () => {
    if (active.get(surfaceKey) !== flight) return;
    active.delete(surfaceKey);
    notifyFlights();
  };
}

function watchTeamPlacement(
  personal: boolean,
  place: (hostId: string) => void,
  watch: HandoffOwnerWatch | null,
) {
  if (personal || watch === null) return { place, stop: null };
  let current = true;
  const stop = watch(() => {
    current = false;
  });
  return {
    place: (hostId: string) => {
      if (current) place(hostId);
    },
    stop,
  };
}

const UNPLACED: ComposerSandboxPlacement = {
  epicId: null,
  surfaceKey: "computer-needed",
  place: () => undefined,
  watchPlacement: null,
  releaseNamedHostOnConnect: null,
  afterSandboxReady: null,
};

/**
 * "Start a sandbox" and "Connect a computer": what stands where Traycer cloud
 * serves and the work needs a computer. A message box passes its placement; a
 * page with no composer passes `null`, and offers the Personal sandbox alone,
 * since a team's sandbox can only be placed on a composer's surface.
 */
export function ComputerNeededActions(props: {
  readonly placement: ComposerSandboxPlacement | null;
}): ReactNode {
  const binding = useHostBinding();
  const placement = props.placement ?? UNPLACED;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {binding !== null ? (
        <StartSandbox
          {...placement}
          binding={binding}
          teamRows={props.placement !== null}
        />
      ) : null}
      <ConnectComputerAction
        beforeOpen={placement.releaseNamedHostOnConnect}
        size="default"
      />
    </div>
  );
}

function StartSandbox(
  props: ComposerSandboxPlacement & {
    readonly binding: HostRuntimeBinding<HostRpcRegistry>;
    /** The chevron with every configuration's row, or Personal alone. */
    readonly teamRows: boolean;
  },
): ReactNode {
  const {
    binding,
    epicId,
    originatingChatHostId,
    releaseNamedHost,
    place,
    surfaceKey,
    watchPlacement,
  } = props;
  const { auth, directory } = binding;
  const queryClient = useQueryClient();
  const user = useAuthUser().data ?? null;
  const teamBalanceMc = useTeamBundleBalances();
  const catalogueQuery = useSandboxCatalogue(true);
  const catalogue = catalogueQuery.data ?? null;
  const catalogueState = catalogueStateOf(catalogueQuery);
  const defaults = useSandboxDefaultsLookup(true);
  const attach = useEpicAttachEnvironment(null, "pool-sandbox");
  const { makeActiveWithWakeNotice } = useMakeActiveHost([]);
  const openTransport = useDurableStreamTransportFactory();
  const pending = useSyncExternalStore(
    subscribeFlights,
    () => flights.get(auth)?.get(surfaceKey)?.isCurrent() === true,
  );
  const rows = newRowFacts({ user, teamBalanceMc, catalogue, defaults });
  const personal = rows[0];

  const teamEnvironmentForCreate = async (
    teamId: string,
    operation: EnvironmentCloud,
  ): Promise<string | undefined> => {
    if (epicId !== null) {
      const attached = await attach
        .mutateAsync({ epicId, teamId, operation })
        .catch(() => null);
      return attached !== null && "environmentId" in attached
        ? attached.environmentId
        : undefined;
    }
    const userId = useAuthStore.getState().profile?.userId ?? null;
    const environment = await queryClient
      .fetchQuery(teamEnvironmentQueryOptions(auth, userId, teamId, true))
      .catch(() => null);
    if (!operation.onOriginSignIn()) return undefined;
    if (environment?.kind === "ok") return environment.environmentId;
    toast.error("Couldn't complete the sandbox action.");
    return undefined;
  };

  // Taken when the press lands, before anything is awaited: the start belongs
  // to the sign-in and the preferences of the click, not of whatever answers.
  const pressGuard = (): PressGuard => {
    const operation = auth.environmentCloud();
    const lifetime = captureAccountWriteLifetime();
    return {
      operation,
      current: () =>
        operation.onOriginSignIn() && accountWriteLifetimeCurrent(lifetime),
    };
  };

  const start = async (
    row: NewRowFacts,
    offer: SandboxCatalogue,
    guard: PressGuard,
  ): Promise<void> => {
    const { configuration, shape } = row;
    if (shape === null) return;
    const { operation, current } = guard;
    const release = claimSandboxFlight(
      auth,
      surfaceKey,
      current,
      releaseNamedHost,
    );
    if (release === null) return;
    const personal = configuration.kind === "personal";
    const placement = watchTeamPlacement(personal, place, watchPlacement);
    try {
      const environmentId =
        configuration.kind === "team"
          ? await teamEnvironmentForCreate(configuration.teamId, operation)
          : null;
      if (environmentId === undefined) return;
      if (!current()) return;
      if (!chatCreateAllowed(originatingChatHostId, queryClient, auth)) return;
      const result = await auth
        .createSandbox({
          ...shape,
          displayName: stagedSandboxName(""),
          burst: false,
          destroyAfterRestingMinutes: shape.destroyAfterRestingMinutes ?? 0,
          createdByHostId: null,
          createdByAgentId: null,
          createdByTaskId: null,
          clientRequestId: null,
          environmentId,
        })
        .catch((): SandboxCreateFetchResult => ({
          kind: "network-error",
          detail: "",
        }));
      // A Clear drops the placement but not the account's sandbox lists.
      if (!operation.onOriginSignIn()) return;
      if (!current()) {
        refreshSandboxCreateLists(queryClient, directory, result);
        return;
      }

      const finishing =
        result.kind === "ok"
          ? finishPoolSandboxStart({
              accepted: result.accepted,
              current,
              directory,
              personal,
              activate: makeActiveWithWakeNotice,
              openTransport,
              place: placement.place,
              served: props.afterSandboxReady,
              row: () =>
                listedSandbox(
                  queryClient,
                  auth,
                  (row) => row.id === result.accepted.sandboxId,
                ),
              onRowRead: (check) =>
                queryClient.getQueryCache().subscribe(check),
            })
          : null;
      refreshSandboxCreateLists(queryClient, directory, result);
      if (result.kind === "ok") {
        await finishing;
      } else {
        toast.error(createFailureLine(result, { configuration, shape }, offer));
      }
    } catch {
      if (current()) toastWakeFailed();
    } finally {
      placement.stop?.();
      release();
    }
  };

  // After a failed read, the press reads the catalogue again and starts on
  // what it answers; presses while that read runs join it.
  const startAfterRead = async (row: NewRowFacts): Promise<void> => {
    const guard = pressGuard();
    if (catalogue !== null) return start(row, catalogue, guard);
    const read = await catalogueQuery.refetch({ cancelRefetch: false });
    if (!guard.current()) return;
    if (read.data === undefined) {
      toastFromAuthError(read.error, SANDBOX_SIZES_NOT_LOADED);
      return;
    }
    const key = stageConfigurationKey(row.configuration);
    const fresh = newRowFacts({
      user,
      teamBalanceMc,
      catalogue: read.data,
      defaults,
    }).find(
      (candidate) => stageConfigurationKey(candidate.configuration) === key,
    );
    if (fresh !== undefined) await start(fresh, read.data, guard);
  };

  const rereading = catalogueState === "error" && catalogueQuery.isFetching;
  const startButton = (
    <Button
      type="button"
      className={cn(props.teamRows && "rounded-r-none")}
      disabled={pending || catalogueState === "loading" || personal.uncreatable}
      aria-busy={rereading}
      onClick={() => void startAfterRead(personal)}
    >
      {catalogueState === "loading" || rereading ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      Start a sandbox
    </Button>
  );

  const personalButton = personal.uncreatable ? (
    // A disabled button takes no pointer events: the tooltip sits on an
    // enabled wrapper around it.
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{startButton}</span>
      </TooltipTrigger>
      <TooltipContent>{SANDBOXES_CANT_BE_CREATED}</TooltipContent>
    </Tooltip>
  ) : (
    startButton
  );
  if (!props.teamRows) return personalButton;

  return (
    <div className="inline-flex">
      {personalButton}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            className="rounded-l-none"
            aria-label="Host: none selected"
            disabled={pending}
          >
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-max min-w-0 max-w-[var(--radix-dropdown-menu-content-available-width)]"
        >
          {rows.map((row) => {
            const presentation = newRowPresentation(row, catalogueState);
            return (
              <DropdownMenuItem
                key={presentation.configurationKey}
                disabled={presentation.disabled}
                onSelect={() => void startAfterRead(row)}
              >
                <Plus aria-hidden />
                <span className="flex min-w-0 flex-col whitespace-normal">
                  <span>{presentation.label}</span>
                  <span className="text-ui-xs text-muted-foreground">
                    {presentation.subLine}
                  </span>
                </span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function refreshSandboxCreateLists(
  queryClient: QueryClient,
  directory: HostDirectoryService,
  result: SandboxCreateFetchResult,
): void {
  void directory.refresh();
  void queryClient.invalidateQueries({
    queryKey: authQueryKeys.registeredHostsAll(),
  });
  if (
    result.kind === "refused" &&
    result.code === SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND
  ) {
    void queryClient.invalidateQueries({
      queryKey: sandboxQueryKeys.teamEnvironmentAll(),
    });
  }
}

function createFailureLine(
  result: Exclude<SandboxCreateFetchResult, { readonly kind: "ok" }>,
  row: {
    readonly configuration: StageConfiguration;
    readonly shape: StageShape;
  },
  catalogue: SandboxCatalogue,
): string {
  const { configuration, shape } = row;
  const teamName =
    configuration.kind === "team" ? configuration.teamName : null;
  const failure = createFailure(result, teamName);
  switch (failure.kind) {
    case "unconfirmed":
    case "unverified":
      return COULDNT_VERIFY_BALANCE;
    case "credits":
      return sandboxCreditShortLine(
        stageConfigurationCopy(configuration),
        failure.creditSource ?? null,
        failure.shortfallMc,
        { waking: false, context: "sentence" },
      );
    case "shape": {
      const region = stageProviderFor(catalogue, shape.os)?.regions.find(
        (candidate) => candidate.id === shape.region,
      );
      return shapeNotOfferedLine(
        region?.label ?? "",
        sandboxShapeLabel(shape.cpus, shape.memoryMb),
      );
    }
    case "unavailable":
      return SANDBOXES_UNAVAILABLE;
    case "refused":
      return failure.message;
    default:
      return sandboxCreateFailureMessage(result, teamName);
  }
}
