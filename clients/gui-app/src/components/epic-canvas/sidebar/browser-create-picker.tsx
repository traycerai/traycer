import { useTaskAwaitingFirstSession } from "@/stores/epics/use-new-task-handoff";
import { HostPickerRefreshControl } from "@/components/settings/host-scope/host-refresh-buttons";
import type { BrowserCatalogModel } from "@/hooks/browser/use-browser-catalog-inventory";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { isBrowserDeviceOffline } from "./browser-device-availability";
import { useLayoutEffect, useRef, useState } from "react";
import { Box, Laptop, Monitor, Plus, RotateCcw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { shortMachineName } from "@/lib/host/short-machine-name";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { preserveWhenNestedOverlay } from "@/components/home/host-workspace-selector/preserve-when-nested-overlay";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import {
  HOST_PICKER_ACTION_ICON,
  HOST_PICKER_ACTION_ROW,
  HOST_PICKER_STATUS_LINE,
} from "@/components/settings/host-scope/host-picker-action-row";
import { hostChoice } from "@/components/settings/host-scope/host-choice-model";
import { useEpicNodeHostIds } from "@/hooks/epic/use-epic-node-host-ids";
import {
  useHostOptions,
  type HostOptions,
} from "@/components/settings/host-scope/use-host-options";
import { pickableHostOptions } from "@/components/settings/host-scope/host-option-model";
import { useBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { useBrowserCatalogContext } from "@/components/epic-canvas/renderers/browser-catalog-context";
import { useBrowserCatalogActions } from "@/hooks/browser/use-browser-catalog-actions";
import { useServingLocalHostId } from "@/hooks/browser/use-browser-open-host";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  useSurfaceHostPin,
  useTabSurfaceKey,
} from "@/hooks/host/use-surface-host-pin";
import {
  openBrowserTabFromSessions,
  preparePendingBrowserTile,
} from "@/lib/browser-view/tiles/pending-browser-tab";
import { browserMutationKeys } from "@/lib/query-keys/browser-mutation-keys";
import { toastFromHostError } from "@/lib/host-error-toast";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  DEFAULT_BROWSER_TILE_URL,
  makeBrowserSessionTileRef,
} from "@/stores/epics/canvas/tile-schema/browser-tile";
import {
  tilePlacementForCategory,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

function creationScope(
  catalog: BrowserCatalogModel | null,
): BrowserCatalogModel["scope"] | null {
  if (catalog?.readCreationScope) return catalog.readCreationScope();
  if (!catalog || (catalog.status !== "ready" && catalog.scope === "cloud"))
    return null;
  return catalog.scope;
}

function scopeAllowsCreation(
  hostId: string,
  scope: BrowserCatalogModel["scope"] | null,
  ownerHostId: string | null,
): boolean {
  return (
    scope === "cloud" || (scope !== "inaccessible" && hostId === ownerHostId)
  );
}

function creationDevices(
  hosts: readonly HostScopeOption[],
  scope: BrowserCatalogModel["scope"] | null,
  ownerHostId: string | null,
): readonly HostScopeOption[] {
  // Creating a tab is a direct action. A suggested host cannot grant a
  // keep-selected exception to a device outside the picker.
  return pickableHostOptions(hosts, null).filter(
    (host) =>
      host.health.state !== "removed" &&
      scopeAllowsCreation(host.hostId, scope, ownerHostId),
  );
}

function canCreateBrowserOn(
  host: HostScopeOption,
  onPool: boolean,
  canDialOwner: (hostId: string) => boolean,
): boolean {
  return (
    host.health.state !== "removed" &&
    host.sandbox?.frozen !== true &&
    (onPool ? canDialOwner(host.hostId) : !isBrowserDeviceOffline(host))
  );
}

function creationFeedback(
  options: HostOptions,
  catalog: BrowserCatalogModel | null,
  scope: BrowserCatalogModel["scope"] | null,
) {
  const scopeFailed = scope === null && catalog?.status === "error";
  const loading =
    options.isLoading || (scope === null && catalog?.status === "loading");
  const failed = options.listsFailed || scopeFailed;
  if (!loading && !failed) return null;
  return (
    <>
      {loading ? (
        <p role="status" className={HOST_PICKER_STATUS_LINE}>
          Loading devices…
        </p>
      ) : null}
      {failed ? (
        <button
          type="button"
          className={HOST_PICKER_ACTION_ROW}
          onClick={() => {
            if (options.listsFailed) options.retryLists();
            if (scopeFailed) catalog.refetch();
          }}
        >
          <RotateCcw aria-hidden className={HOST_PICKER_ACTION_ICON} />
          Retry loading devices
        </button>
      ) : null}
    </>
  );
}

export function BrowserCreatePicker(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onOpened: (() => void) | null;
  readonly testId: string;
  readonly trigger: "icon" | "label";
}) {
  const opening = useTaskAwaitingFirstSession(props.epicId);
  const options = useHostOptions();
  const onPool = useSelectionAuthorityStore(
    (state) => state.servingPeer?.kind === "pool",
  );
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const catalog = useBrowserCatalogContext();
  const taskHostIds = useEpicNodeHostIds();
  const localSessions = useBrowserSessionsContext();
  const scope = creationScope(catalog);
  const creationContext = useRef({
    catalog,
    ownerHostId: localSessions.hostId,
    epicId: props.epicId,
  });
  useLayoutEffect(() => {
    creationContext.current = {
      catalog,
      ownerHostId: localSessions.hostId,
      epicId: props.epicId,
    };
  }, [catalog, localSessions.hostId, props.epicId]);
  function canCreateInCurrentScope(hostId: string): boolean {
    const current = creationContext.current;
    return (
      current.epicId === props.epicId &&
      scopeAllowsCreation(
        hostId,
        creationScope(current.catalog),
        current.ownerHostId,
      )
    );
  }
  function requireCreationScope(hostId: string): void {
    if (!canCreateInCurrentScope(hostId))
      throw new Error("This device is no longer available for this task.");
  }
  const pin = useSurfaceHostPin(useTabSurfaceKey("browsers", props.tabId));
  // This machine while it can serve, so the tab is native, else the task's
  // host. Never the pin: choosing here is already explicit.
  const preferredHostId = useServingLocalHostId() ?? pin.followingHostId;
  const { withOwner, canDialOwner } = useBrowserCatalogActions(props.epicId);
  const { openTile } = useEpicTileNavigation();
  const queryClient = useQueryClient();
  const key = browserMutationKeys.createOnDevice(props.epicId);
  const capturePress = useWritePress();
  const mutation = usePressCapturedMutation<void, Error, string, WritePress>(
    capturePress,
    {
      mutationKey: key,
      retry: false,
      // The open waits for its device's stream, so it goes out only on the
      // sign-in the person chose the device on.
      mutationFn: async (hostId, write) =>
        failedOnPress(write, "browser.sessions", null, async () => {
          requireCreationScope(hostId);
          return withOwner(hostId, async (sessions) => {
            requireCreationScope(hostId);
            if (sessions.hostId !== hostId || sessions.lifecycle !== "live")
              throw new Error(
                "Couldn't connect to the selected device. Try again.",
              );
            if (
              tilePlacementForCategory(
                useSettingsStore.getState().tilePlacement,
                "browser",
              ) === "pip"
            ) {
              const opened = await sendOnPress(
                write,
                "browser.sessions",
                null,
                () =>
                  openBrowserTabFromSessions(
                    sessions,
                    null,
                    DEFAULT_BROWSER_TILE_URL,
                  ),
              );
              openTile(
                tileIntent(
                  makeBrowserSessionTileRef({ hostId, ...opened }),
                  { tabId: props.tabId },
                  "explicit",
                  "direct_ui",
                ),
                "user",
              );
              props.onOpened?.();
              return;
            }
            const pending = preparePendingBrowserTile(
              sessions,
              DEFAULT_BROWSER_TILE_URL,
            );
            flushSync(() =>
              openTile(
                tileIntent(
                  pending.node,
                  { tabId: props.tabId },
                  "explicit",
                  "direct_ui",
                ),
                "user",
              ),
            );
            if (!pending.observe()) return;
            props.onOpened?.();
            try {
              requireCreationScope(hostId);
              await sendOnPress(write, "browser.sessions", null, () =>
                pending.request.send(),
              );
            } catch (error) {
              pending.request.dismiss();
              throw error;
            }
          });
        }),
      onError: (error) => {
        if (error instanceof HostRpcError) {
          toastFromHostError(error, "Couldn't add browser.");
        } else {
          reportableErrorToast(
            error.message,
            undefined,
            createReportIssueContext({
              title: "Couldn't add browser",
              message: null,
              code: null,
              source: "Browsers",
            }),
          );
        }
      },
    },
  );
  const adding = useIsMutatingOf({ mutationKey: key }) > 0;
  const hosts = creationDevices(options.hosts, scope, localSessions.hostId);
  const hasCreateTarget = (poolServing: boolean): boolean =>
    scope !== "inaccessible" &&
    (!poolServing ||
      hosts.some((host) =>
        canCreateBrowserOn(host, poolServing, canDialOwner),
      ));
  const creationAvailable = !adding && hasCreateTarget(onPool);
  const awaitingSession = opening && creationAvailable;
  const readPoolServing = (): boolean =>
    useSelectionAuthorityStore.getState().servingPeer?.kind === "pool";
  const choices = open
    ? hosts.map((host) => {
        const disabled =
          adding || !canCreateBrowserOn(host, onPool, canDialOwner);
        const choice = hostChoice(host, {
          inTask: taskHostIds.has(host.hostId),
          disabled,
          immediate: true,
          consequence: null,
        });
        const suggested =
          !disabled && host.hostId === preferredHostId && choice.ready;
        let detail = suggested ? "Suggested" : null;
        if (
          host.health.state === "unknown" ||
          host.health.state === "viewer-offline"
        ) {
          detail = "Availability unknown";
        }
        if (
          disabled &&
          onPool &&
          !isBrowserDeviceOffline(host) &&
          !host.sandbox?.frozen
        ) {
          detail = "Can't connect to this device";
        }
        if (detail === null) return choice;
        return {
          ...choice,
          detail: [choice.detail, detail].filter(Boolean).join(" · "),
        };
      })
    : [];
  function choose(hostId: string): void {
    const offered = choices.find((choice) => choice.hostId === hostId);
    if (
      offered === undefined ||
      offered.disabled ||
      queryClient.isMutating({ mutationKey: key }) > 0
    )
      return;
    const host = pickableHostOptions(options.readHosts(), null).find(
      (device) => device.hostId === hostId,
    );
    if (
      host === undefined ||
      !canCreateInCurrentScope(hostId) ||
      !canCreateBrowserOn(host, readPoolServing(), canDialOwner)
    )
      return;
    const current = hostChoice(host, {
      inTask: offered.inTask,
      disabled: false,
      immediate: true,
      consequence: null,
    });
    if (
      offered.ownerKey !== current.ownerKey ||
      offered.wakeTermsKey !== current.wakeTermsKey
    )
      return;
    mutation.mutate(hostId);
    setOpen(false);
  }
  function changeOpen(next: boolean): void {
    setOpen(
      next &&
        !opening &&
        queryClient.isMutating({ mutationKey: key }) === 0 &&
        hasCreateTarget(readPoolServing()),
    );
  }
  const feedback = creationFeedback(options, catalog, scope);
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={props.trigger === "icon" ? "muted" : "outline"}
          size={props.trigger === "icon" ? "icon-sm" : "sm"}
          aria-label="Add browser"
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              changeOpen(true);
            }
          }}
          data-testid={props.testId}
          disabled={opening || !creationAvailable}
          retainEnabledAppearance={awaitingSession}
        >
          {adding ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : (
            <Plus className="size-4" aria-hidden />
          )}
          {props.trigger === "label" ? "Add browser" : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        layout="panel"
        ref={contentRef}
        onInteractOutside={(event) =>
          preserveWhenNestedOverlay(event, contentRef.current)
        }
        aria-label="New browser on"
        className="w-[min(90vw,28rem)]"
        data-testid="browser-create-device-picker"
      >
        {choices.length === 0 && feedback !== null ? (
          <div className="grid gap-1 p-1">
            <p className="px-2 py-1 font-medium">New browser on</p>
            {feedback}
          </div>
        ) : (
          <HostChoiceList
            choices={choices}
            selectedId={null}
            recentIds={[]}
            heading="New browser on"
            alwaysShowSearch
            onChoose={choose}
            refreshControl={<HostPickerRefreshControl />}
            onDismiss={() => setOpen(false)}
            renderRow={(choice) => {
              let Icon = Monitor;
              if (choice.kind !== "computer") Icon = Box;
              else if (choice.local) Icon = Laptop;
              const short = shortMachineName(choice.name);
              const ambiguous = choices.some(
                (other) =>
                  other.hostId !== choice.hostId &&
                  shortMachineName(other.name) === short,
              );
              return (
                <TooltipWrapper
                  label={choice.name}
                  side="top"
                  sideOffset={undefined}
                  align={undefined}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span
                      aria-hidden
                      data-slot="host-choice-name"
                      className="min-w-0 truncate"
                    >
                      {ambiguous ? choice.name : short}
                    </span>
                    <span className="sr-only">{choice.name}</span>
                  </span>
                </TooltipWrapper>
              );
            }}
            footer={feedback}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
