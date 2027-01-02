import { warnUnconfirmedCreateSettings } from "@/lib/sandboxes/created-sandbox-payer";
import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import { useSandboxReview } from "@/hooks/sandboxes/use-sandbox-review";
import {
  needsSandboxPreview,
  quotedSandboxPlacement,
  submitQuotedSandbox,
} from "@/lib/sandboxes/scoped-sandbox";
import { invalidateListAfterMutation } from "@/lib/list-reads";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { ReactNode } from "react";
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
  type SandboxCreateAccepted,
  type SandboxCreateRequest,
  type SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConnectComputerAction } from "@/components/host/connect-computer-action";
import {
  claimSandboxStart,
  useSandboxStartRunning,
  type SandboxStartAuth,
} from "@/components/host/sandbox-starts";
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
import { useAccountCredits } from "@/hooks/sandboxes/use-account-credits";
import { sandboxListReadBoundary } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import { useTaskSandboxScope } from "@/hooks/sandboxes/use-task-sandbox-scope";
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
import { readDefaultTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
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
import { suggestionIsEditable } from "@/lib/sandboxes/sandbox-suggestions";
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
  newRowPayerLine,
  newRowPresentation,
  type NewRowFacts,
} from "@/components/composer/new-sandbox-rows";

/** The composer that requested the sandbox owns its placement. */
export interface ComposerSandboxPlacement {
  readonly epicId: string | null;
  readonly surfaceKey: string;
  /** The account the chat it is for names, if that is a Traycer chat. */
  readonly chatAccount: AccountContext | null;
  readonly place: (hostId: string) => void;
  readonly watchPlacement: HandoffOwnerWatch | null;
  readonly originatingChatHostId?: string;
  /**
   * The New bot tab the sandbox is for. It is placed on that draft alone, so
   * a pick or a stage of the task's next bot supersedes nothing here.
   */
  readonly draftId?: string;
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

function chatCreateAllowed(
  hostId: string | undefined,
  queryClient: QueryClient,
  auth: SandboxStartAuth,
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
  if (placement.draftId !== undefined) {
    let gone = false;
    const stop = placement.watchPlacement?.(() => {
      gone = true;
    });
    return { canPlace: () => !gone, stop: () => stop?.() };
  }
  const stageKey =
    placement.epicId === null
      ? placement.surfaceKey
      : newConversationSurfaceKey(placement.epicId);
  const pinKey = stagedSandboxPinSurfaceKey(
    stageKey,
    composerSurfaceKey(windowId ?? browserTabId()),
  );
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
  /** Who pays for a sandbox of the person's own. */
  readonly account: AccountContext;
  readonly operation: EnvironmentCloud;
  /** The press's sign-in and account preferences are both still the live ones. */
  readonly current: () => boolean;
}

export function ComputerNeededActions(props: {
  readonly compact?: boolean;
  readonly placement: ComposerSandboxPlacement | null;
}): ReactNode {
  const binding = useHostBinding();
  const { placement } = props;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {binding !== null ? (
        <StartSandbox
          binding={binding}
          placement={placement}
          chatAccount={placement?.chatAccount ?? null}
          size={props.compact ? "sm" : "default"}
          arrowSize={props.compact ? "icon-sm" : "icon"}
        />
      ) : null}
      <ConnectComputerAction
        beforeOpen={placement?.releaseNamedHostOnConnect ?? null}
        size={props.compact ? "sm" : "default"}
      />
    </div>
  );
}

/** Starts `row`; `undefined` while the task's owner is being read. */
function StartSandboxButton(props: {
  readonly size: "sm" | "default";
  /** The arrow that opens the other sandboxes sits right beside it. */
  readonly joined: boolean;
  readonly row: NewRowFacts | undefined;
  readonly loading: boolean;
  readonly rereading: boolean;
  readonly pending: boolean;
  readonly onStart: (row: NewRowFacts) => void;
}): ReactNode {
  const { row } = props;
  const uncreatable = row?.uncreatable === true;
  const loading = props.loading || row === undefined;
  const button = (
    <Button
      type="button"
      size={props.size}
      className={cn(props.joined && "rounded-r-none")}
      disabled={props.pending || loading || uncreatable}
      aria-busy={props.rereading}
      onClick={() => {
        if (row !== undefined) props.onStart(row);
      }}
    >
      {loading || props.rereading ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      Start a sandbox
    </Button>
  );
  if (!uncreatable) return button;
  // A disabled button takes no pointer events: the tooltip sits on an
  // enabled wrapper around it.
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">{button}</span>
      </TooltipTrigger>
      <TooltipContent>{SANDBOXES_CANT_BE_CREATED}</TooltipContent>
    </Tooltip>
  );
}

function StartSandbox(props: {
  readonly size: "sm" | "default";
  readonly arrowSize: "icon-sm" | "icon";
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly placement: ComposerSandboxPlacement | null;
  readonly chatAccount: AccountContext | null;
}): ReactNode {
  const { binding, placement, chatAccount } = props;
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
  const review = useSandboxReview(epicId);
  const attach = useEpicAttachEnvironment(null, "pool-sandbox");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const create = useMutation({
    mutationKey: sandboxMutationKeys.create(userId),
    mutationFn: (input: {
      readonly request: SandboxCreateRequest;
      readonly preview: SendPreview | null;
      readonly canStart: () => boolean;
    }): Promise<SandboxCreateFetchResult | null> => {
      if (!input.canStart()) return Promise.resolve(null);
      if (input.preview) {
        if (input.preview.expiresAtMs <= Date.now())
          return Promise.resolve(null);
        return submitQuotedSandbox(auth, input.preview, input.request);
      }
      if (needsSandboxPreview()) return Promise.resolve(null);
      return auth.createSandbox(input.request);
    },
  });
  const openTransport = useDurableStreamTransportFactory();
  const pending = useSandboxStartRunning(auth, surfaceKey, epicId);
  const scope = useTaskSandboxScope(epicId);
  const accountCredits = useAccountCredits(chatAccount);
  const rows = newRowFacts({
    user,
    teamBalanceMc,
    catalogue,
    defaults,
    scope,
    accountCredits,
    kept: null,
  });
  // Personal, or the team's own in a team's task.
  const primary = rows.at(0);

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

  const requestForStart = async (
    configuration: StageConfiguration,
    shape: StageShape,
    guard: PressGuard,
    preview: SendPreview | null,
  ) => {
    let environmentId: string | null | undefined =
      preview?.operation.target.environmentId ?? null;
    if (!preview && configuration.kind === "team")
      environmentId = await teamEnvironmentForCreate(
        configuration.teamId,
        guard.operation,
      );
    if (environmentId === undefined || !guard.current()) return null;
    return stagedSandboxCreateRequest(
      shape,
      stagedSandboxName(""),
      environmentId,
      preview ? epicId : null,
      preview?.operation.operationId ?? guard.clientRequestId,
      configuration.kind === "personal" ? guard.account : undefined,
    );
  };

  const placeWhenReady = async (
    accepted: SandboxCreateAccepted,
    preview: SendPreview | null,
    guard: PressGuard,
    listBoundary: number,
  ) => {
    const { current } = guard;
    const placementResult = { ready: false };
    await finishPoolSandboxStart({
      accepted,
      readRow: () =>
        readListedRow(auth, accepted.hostId, {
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
        placementResult.ready = true;
      },
    });
    if (!placementResult.ready || !current()) return;
    const { hostId } = accepted;
    if (
      preview &&
      !(await quotedSandboxPlacement(auth, queryClient, preview, hostId))
    ) {
      if (current()) toastWakeFailed();
      return;
    }
    if (!current() || guard.destination?.canPlace() === false) return;
    if (placement === null) {
      // The tour goes on by itself: Settings cannot open over it.
      if (getSystemTabModalApi() !== null)
        requestSandboxPage({ summary: accepted.sandbox, listBoundary }, null);
      return;
    }
    placement.place(hostId);
    placement.afterSandboxReady?.();
  };

  const claim = (guard: PressGuard) =>
    claimSandboxStart(auth, {
      surfaceKey,
      epicId,
      draftId: placement?.draftId ?? null,
      isCurrent: guard.current,
      releaseNamedHost: placement?.releaseNamedHost,
    });

  const start = async (
    row: NewRowFacts,
    offer: SandboxCatalogue,
    guard: PressGuard,
  ): Promise<void> => {
    const { configuration, shape } = row;
    if (shape === null) return;
    const { operation, current } = guard;
    let preview: SendPreview | null = null;
    if (needsSandboxPreview()) {
      preview = await review.start({ configuration, shape });
      if (!preview || guard.destination?.canPlace() === false) return;
    }
    const running = claim(guard);
    if (!running) return;
    try {
      const request = await requestForStart(
        configuration,
        shape,
        guard,
        preview,
      );
      if (!request) return;
      const result = await create
        .mutateAsync({
          request,
          preview,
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
      if (!result || !operation.onOriginSignIn()) return;
      const listBoundary = sandboxListReadBoundary();
      refreshSandboxCreateLists(queryClient, directory, result);
      if (!current()) return;
      if (result.kind !== "ok") {
        toast.error(
          createFailureLine(
            result,
            {
              credits: accountCredits(configuration, guard.account),
              shape,
            },
            offer,
          ),
        );
        return;
      }

      warnUnconfirmedCreateSettings(request, result.accepted.sandbox);
      running.created(result.accepted.hostId);
      await placeWhenReady(result.accepted, preview, guard, listBoundary);
    } catch {
      if (current()) toastWakeFailed();
    } finally {
      running.release();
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
      scope,
      accountCredits,
      kept: null,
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
      account: chatAccount ?? readDefaultTraycerAccount(),
      operation,
      current: () =>
        operation.onOriginSignIn() && accountWriteLifetimeCurrent(lifetime),
    }).finally(destination?.stop);
  };

  const rereading = catalogueState === "error" && catalogueQuery.isFetching;
  // No sandbox of the viewer's may join the task.
  if (primary === undefined && scope.kind !== "pending") return null;
  const primaryButton = (
    <StartSandboxButton
      size={props.size}
      joined={placement !== null}
      row={primary}
      loading={catalogueState === "loading"}
      rereading={rereading}
      pending={pending}
      onStart={(row) => void pressStart(row)}
    />
  );
  const payer =
    primary === undefined || primary.uncreatable ? null : (
      <span className="min-w-0 text-ui-xs wrap-anywhere text-muted-foreground">
        {newRowPayerLine(primary)}
      </span>
    );
  if (placement === null)
    return (
      <>
        {review.dialog}
        {primaryButton}
        {payer}
      </>
    );

  return (
    <>
      {review.dialog}
      <div className="inline-flex">
        {primaryButton}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size={props.arrowSize}
              className="rounded-l-none"
              aria-label="Host: none selected"
              disabled={pending || primary === undefined}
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
      {payer}
    </>
  );
}

function refreshSandboxCreateLists(
  queryClient: QueryClient,
  directory: HostDirectoryService,
  result: SandboxCreateFetchResult,
): void {
  void directory.refresh();
  void invalidateListAfterMutation(queryClient, {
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
    /** Whose credits the create named; `null` for a team the app cannot name. */
    readonly credits: StageConfiguration | null;
    readonly shape: StageShape;
  },
  catalogue: SandboxCatalogue,
): string {
  const { credits, shape } = row;
  const teamName = credits?.kind === "team" ? credits.teamName : null;
  const failure = createFailure(result, teamName);
  switch (failure.kind) {
    case "unverified":
      return COULDNT_VERIFY_BALANCE;
    case "credits":
      return sandboxCreditShortLine(
        credits === null ? null : stageConfigurationCopy(credits),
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
