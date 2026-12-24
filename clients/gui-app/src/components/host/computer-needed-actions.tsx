import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useSyncExternalStore, type ReactNode } from "react";
import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import { ChevronDown, Plus } from "lucide-react";
import { toast } from "sonner";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  SANDBOX_REFUSAL_CODE_ENVIRONMENT_NOT_FOUND,
  type SandboxCatalogue,
  type SandboxCreateRequest,
  type SandboxListResponse,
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
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { cn } from "@/lib/utils";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { sandboxListReadBoundary } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import { useTeamBundleBalances } from "@/hooks/sandboxes/use-team-bundle-balances";
import { teamEnvironmentQueryOptions } from "@/hooks/sandboxes/use-team-environment-query";
import { sandboxCreateFailureMessage } from "@/hooks/sandboxes/sandbox-failure-copy";
import { useEpicAttachEnvironment } from "@/hooks/epic/use-epic-attach-environment-mutation";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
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
import {
  followPressedWake,
  readListedRow,
  toastWakeFailed,
} from "@/lib/sandboxes/sandbox-wake";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useStagedSandboxStore,
  type HandoffOwnerWatch,
} from "@/stores/composer/staged-sandbox-store";
import { suggestionIsEditable } from "@/components/composer/use-pool-sandbox-default";
import {
  composerSurfaceKey,
  newConversationSurfaceKey,
  stagedSandboxPinSurfaceKey,
  subscribeSurfaceHostSelection,
} from "@/stores/host/surface-host-selection-store";
import { browserTabId } from "@/lib/browser-tab-identity";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import {
  catalogueStateOf,
  newRowFacts,
  newRowPresentation,
  type NewRowFacts,
} from "@/components/composer/new-sandbox-rows";

/** The composer that requested the sandbox owns its placement. */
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
  /** Runs when the ready sandbox is placed on this surface. */
  readonly afterSandboxReady: (() => void) | null;
}

type PoolSandboxAuth = HostRuntimeBinding<HostRpcRegistry>["auth"];

function chatCreateAllowed(
  hostId: string | undefined,
  queryClient: QueryClient,
  auth: PoolSandboxAuth,
): boolean {
  if (hostId === undefined) return true;
  // The list can publish before React commits the new composer slot.
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const sandbox = queryClient
    .getQueryData<SandboxListResponse>(sandboxQueryKeys.list(auth, userId))
    ?.sandboxes.find((row) => row.hostId === hostId);
  return sandboxStateAllowsPoolActions(sandbox?.state);
}

interface PlacementWatch {
  readonly canPlace: () => boolean;
  readonly stop: () => void;
}

// The flight belongs to the button, but an unavailable chat places its
// sandbox in New bot. A named landing draft also shares the window's pin.
function watchSandboxPlacement(
  placement: ComposerSandboxPlacement,
  windowId: string | undefined,
): PlacementWatch {
  const stageKey =
    placement.epicId === null
      ? placement.surfaceKey
      : newConversationSurfaceKey(placement.epicId);
  const pinKey =
    placement.epicId === null
      ? stagedSandboxPinSurfaceKey(
          stageKey,
          composerSurfaceKey(windowId ?? browserTabId()),
        )
      : stageKey;
  let superseded = false;
  const supersede = (): void => {
    superseded = true;
  };
  const stopOwner = placement.watchPlacement?.(supersede);
  const stopPin = subscribeSurfaceHostSelection(pinKey, supersede);
  // Catalogue suggestions may appear while the start is pending. Recheck
  // at completion too, since confirming a suggestion keeps its target.
  const keys = stageKey === pinKey ? [stageKey] : [stageKey, pinKey];
  const choice = (key: string) => {
    const stage = useStagedSandboxStore.getState().bySurface[key];
    return stage && !suggestionIsEditable(stage) ? stage : null;
  };
  const initial = keys.map(choice);
  const changed = () =>
    keys.some((key, index) => choice(key) !== initial[index]);
  const stopStage = useStagedSandboxStore.subscribe(() => {
    if (changed()) superseded = true;
  });
  return {
    canPlace: () => !superseded && !changed(),
    stop: () => {
      stopOwner?.();
      stopPin();
      stopStage();
    },
  };
}

interface PressGuard {
  readonly destination: PlacementWatch | null;
  readonly clientRequestId: string;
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

export function ComputerNeededActions(props: {
  readonly placement: ComposerSandboxPlacement | null;
}): ReactNode {
  const binding = useHostBinding();
  const { placement } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {binding !== null ? (
        <StartSandbox binding={binding} placement={placement} />
      ) : null}
      <ConnectComputerAction
        beforeOpen={placement?.releaseNamedHostOnConnect ?? null}
        size="default"
      />
    </div>
  );
}

function StartSandbox(props: {
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly placement: ComposerSandboxPlacement | null;
}): ReactNode {
  const { binding, placement } = props;
  const windowId = useWindowsBridge()?.windowId;
  const surfaceKey = placement?.surfaceKey ?? "computer-needed";
  const epicId = placement?.epicId ?? null;
  const { auth, directory } = binding;
  const queryClient = useQueryClient();
  const user = useAuthUser().data ?? null;
  const teamBalanceMc = useTeamBundleBalances();
  const catalogueQuery = useSandboxCatalogue(true);
  const catalogue = catalogueQuery.data ?? null;
  const catalogueState = catalogueStateOf(catalogueQuery);
  const defaults = useSandboxDefaultsLookup(true);
  const attach = useEpicAttachEnvironment(null, "pool-sandbox");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const create = useMutation({
    mutationKey: sandboxMutationKeys.create(userId),
    mutationFn: async (input: {
      readonly request: SandboxCreateRequest;
      readonly canStart: () => boolean;
    }) => {
      if (!input.canStart()) return null;
      return auth.createSandbox(input.request);
    },
  });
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
      placement?.releaseNamedHost,
    );
    if (release === null) return;
    try {
      const environmentId =
        configuration.kind === "team"
          ? await teamEnvironmentForCreate(configuration.teamId, operation)
          : null;
      if (environmentId === undefined) return;
      if (!current()) return;
      const request = stagedSandboxCreateRequest(
        shape,
        stagedSandboxName(""),
        environmentId,
        null,
        guard.clientRequestId,
      );
      const result = await create
        .mutateAsync({
          request,
          canStart: () =>
            current() &&
            chatCreateAllowed(
              placement?.originatingChatHostId,
              queryClient,
              auth,
            ),
        })
        .catch((): SandboxCreateFetchResult => ({
          kind: "network-error",
          detail: "",
        }));
      // A Clear drops the placement but not the account's sandbox lists.
      if (result === null || !operation.onOriginSignIn()) return;
      const listBoundary = sandboxListReadBoundary();
      refreshSandboxCreateLists(queryClient, directory, result);
      if (!current()) return;
      if (result.kind !== "ok") {
        toast.error(createFailureLine(result, { configuration, shape }, offer));
        return;
      }

      await finishPoolSandboxStart({
        accepted: result.accepted,
        readRow: () =>
          readListedRow(auth, result.accepted.hostId, {
            client: queryClient,
            userId,
            current,
          }),
        onCreated: (row) => {
          followPressedWake({
            client: queryClient,
            binding: { auth, directory },
            row,
          });
        },
        current,
        directory,
        openTransport,
        onReady: () => {
          if (guard.destination?.canPlace() === false) return;
          if (placement === null) {
            // The tour goes on by itself: Settings cannot open over it.
            if (getSystemTabModalApi() === null) return;
            requestSandboxPage(
              { summary: result.accepted.sandbox, listBoundary },
              null,
            );
            return;
          }
          placement.place(result.accepted.hostId);
          placement.afterSandboxReady?.();
        },
      });
    } catch {
      if (current()) toastWakeFailed();
    } finally {
      release();
    }
  };

  // After a failed read, the press reads the catalogue again and starts on
  // what it answers; presses while that read runs join it.
  const startAfterRead = async (
    row: NewRowFacts,
    guard: PressGuard,
  ): Promise<void> => {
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

  // Start watching at the press, including while the catalogue reloads.
  const pressStart = (row: NewRowFacts): Promise<void> => {
    const operation = auth.environmentCloud();
    const lifetime = captureAccountWriteLifetime();
    const destination =
      placement === null ? null : watchSandboxPlacement(placement, windowId);
    return startAfterRead(row, {
      destination,
      clientRequestId: uuidv4(),
      operation,
      current: () =>
        operation.onOriginSignIn() && accountWriteLifetimeCurrent(lifetime),
    }).finally(destination?.stop);
  };

  const rereading = catalogueState === "error" && catalogueQuery.isFetching;
  const startButton = (
    <Button
      type="button"
      className={cn(placement !== null && "rounded-r-none")}
      disabled={pending || catalogueState === "loading" || personal.uncreatable}
      aria-busy={rereading}
      onClick={() => void pressStart(personal)}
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
  if (placement === null) return personalButton;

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
                onSelect={() => void pressStart(row)}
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
