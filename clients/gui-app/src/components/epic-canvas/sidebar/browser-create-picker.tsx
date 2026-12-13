import type { BrowserCatalogModel } from "@/hooks/browser/use-browser-catalog-inventory";
import type { HostOptions } from "@/components/settings/host-scope/use-host-options";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { isBrowserDeviceOffline } from "./browser-device-availability";
import { useState } from "react";
import { Plus, RotateCcw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import {
  sandboxPickerLine,
  hostForNewWork,
  pickableHostOptions,
  sandboxPayerUnknown,
  isSleepingSandboxPick,
} from "@/components/settings/host-scope/host-option-model";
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

function creationDeviceChoices(args: {
  readonly options: HostOptions;
  readonly scope: BrowserCatalogModel["scope"] | undefined;
  readonly ownerHostId: string | null;
  readonly suggestedHostId: string | null;
}) {
  const eligible =
    args.scope === "local-only"
      ? args.options.hosts.filter((host) => host.hostId === args.ownerHostId)
      : args.options.hosts;
  const hosts = pickableHostOptions(eligible).filter(
    (host) => host.health.state !== "removed",
  );
  const suggested = hosts.find(
    (host) =>
      host.hostId === args.suggestedHostId &&
      host.connectable &&
      host.health.state !== "unknown" &&
      !isBrowserDeviceOffline(host),
  );
  const ordered =
    suggested === undefined
      ? hosts
      : [
          suggested,
          ...hosts.filter((host) => host.hostId !== suggested.hostId),
        ];
  return { ordered, suggestedHostId: suggested?.hostId ?? null };
}

function canCreateBrowserOn(
  host: HostScopeOption,
  onPool: boolean,
  canDialOwner: (hostId: string) => boolean,
): boolean {
  return (
    host.health.state !== "removed" &&
    host.sandbox?.frozen !== true &&
    !(isSleepingSandboxPick(host) && sandboxPayerUnknown(host)) &&
    (onPool ? canDialOwner(host.hostId) : !isBrowserDeviceOffline(host))
  );
}

export function BrowserCreatePicker(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onOpened: (() => void) | null;
  readonly testId: string;
  readonly trigger: "icon" | "label";
}) {
  const options = useHostOptions();
  const onPool = useSelectionAuthorityStore(
    (state) => state.servingPeer?.kind === "pool",
  );
  const [open, setOpen] = useState(false);
  const catalog = useBrowserCatalogContext();
  const localSessions = useBrowserSessionsContext();
  const pin = useSurfaceHostPin(useTabSurfaceKey("browsers", props.tabId));
  // This machine while it can serve, so the tab is native, else the task's
  // host. Never the pin: choosing here is already explicit.
  const preferredHostId = useServingLocalHostId() ?? pin.followingHostId;
  const { withOwner, canDialOwner } = useBrowserCatalogActions(props.epicId);
  const { openTile } = useEpicTileNavigation();
  const queryClient = useQueryClient();
  const key = browserMutationKeys.createOnDevice(props.epicId);
  const capturePress = useWritePress();
  const canStartNow = (hostId: string): boolean => {
    const current = hostForNewWork(options.readHosts(), hostId);
    return (
      current !== null &&
      canCreateBrowserOn(current, readPoolServing(), canDialOwner)
    );
  };
  const mutation = usePressCapturedMutation<void, Error, string, WritePress>(
    capturePress,
    {
      mutationKey: key,
      retry: false,
      // The open waits for its device's stream, so it goes out only on the
      // sign-in the person chose the device on.
      mutationFn: async (hostId, write) =>
        failedOnPress(write, "browser.sessions", null, () =>
          withOwner(hostId, async (sessions) => {
            if (!canStartNow(hostId)) return;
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
              await sendOnPress(write, "browser.sessions", null, () =>
                pending.request.send(),
              );
            } catch (error) {
              pending.request.dismiss();
              throw error;
            }
          }),
        ),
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
  const { ordered, suggestedHostId } = creationDeviceChoices({
    options,
    scope: catalog?.scope,
    ownerHostId: localSessions.hostId,
    suggestedHostId: preferredHostId,
  });
  const canOpen = (poolServing: boolean): boolean =>
    catalog?.scope !== "inaccessible" &&
    (!poolServing ||
      ordered.some((host) =>
        canCreateBrowserOn(host, poolServing, canDialOwner),
      ));
  const readPoolServing = (): boolean =>
    useSelectionAuthorityStore.getState().servingPeer?.kind === "pool";
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) =>
        setOpen(
          next &&
            queryClient.isMutating({ mutationKey: key }) === 0 &&
            canOpen(readPoolServing()),
        )
      }
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={props.trigger === "icon" ? "muted" : "outline"}
          size={props.trigger === "icon" ? "icon-sm" : "sm"}
          aria-label="Add browser"
          data-testid={props.testId}
          disabled={adding || !canOpen(onPool)}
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
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-[min(90vw,28rem)]"
        data-testid="browser-create-device-picker"
      >
        <DropdownMenuLabel>New browser on</DropdownMenuLabel>
        {ordered.map((host) => {
          const cost = sandboxPickerLine(host, false);
          const offline = isBrowserDeviceOffline(host);
          const unknown =
            host.health.state === "unknown" ||
            host.health.state === "viewer-offline";
          let stateLabel = host.hostId === suggestedHostId ? "Suggested" : null;
          if (unknown) stateLabel = "Availability unknown";
          if (offline) stateLabel = "Offline";
          return (
            <DropdownMenuItem
              key={host.hostId}
              disabled={
                adding || !canCreateBrowserOn(host, onPool, canDialOwner)
              }
              onSelect={() => {
                if (
                  canStartNow(host.hostId) &&
                  queryClient.isMutating({ mutationKey: key }) === 0
                )
                  mutation.mutate(host.hostId);
              }}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{host.name}</span>
                {cost === null ? null : (
                  <span className="text-ui-xs whitespace-normal wrap-anywhere text-muted-foreground">
                    {cost}
                  </span>
                )}
              </span>
              <span className="shrink-0 text-ui-xs text-muted-foreground">
                {stateLabel}
              </span>
            </DropdownMenuItem>
          );
        })}
        {options.isLoading ? (
          <DropdownMenuItem disabled>Loading devices…</DropdownMenuItem>
        ) : null}
        {!options.isLoading && ordered.length === 0 && !options.listsFailed ? (
          <DropdownMenuItem disabled>No devices available</DropdownMenuItem>
        ) : null}
        {options.listsFailed ? (
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault();
              options.retryLists();
            }}
          >
            <RotateCcw className="size-4" aria-hidden />
            Retry loading devices
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
