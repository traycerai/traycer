import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { allowsBrowserLoginSync } from "@traycer-clients/shared/host-client/browser-login-ownership";
import { loggableIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowRightIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { ImportLoginsDialog } from "@/components/settings/import-logins-dialog";
import { BROWSER } from "@/components/settings/panels/browser-settings.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import {
  useBrowserSaveLogins,
  type BrowserSaveLoginsController,
} from "@/lib/browser-view/use-browser-save-logins";
import { useBrowserSavedLoginSitesQuery } from "@/hooks/browser/use-browser-saved-login-sites-query";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useHostBinding } from "@/lib/host";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { appLogger } from "@/lib/logger";
import type { BrowserViewBridge } from "@traycer-clients/shared/platform/browser-view";
import type {
  BrowserSavedLoginSite,
  BrowserSavedLoginSitesResponse,
} from "@traycer/protocol/host/browser/contracts";
import { useBrowserFocusStore } from "@/stores/settings/browser-focus-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { hostNameFromLabel } from "@/hooks/agent/use-host-reachability";
import { HostReadFailure } from "@/components/settings/host-scope/host-scope-gate";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/**
 * The Browser page's host-dependent half: the Agents group and Website
 * sessions.
 *
 * The Agents group holds one row that is drawn in every shell - Agent-opened
 * tabs, which the panel owns and hands in - and one that is not: the dev
 * origins need a terminal to have printed one. So the card always has a row.
 * Whether agents may use the browser at all is Permissions > Browser, not a
 * row here: it follows the configuration, and this page is the window's own
 * browsing.
 */
export function BrowserSettingsSection(props: {
  /** The always-present row of the Agents group, drawn by the panel. */
  readonly agentOpenedTabsRow: ReactNode;
}): ReactNode {
  const browserDevOrigins = useSettingsStore((s) => s.browserDevOrigins);
  const removeBrowserDevOrigin = useSettingsStore(
    (s) => s.removeBrowserDevOrigin,
  );

  return (
    <>
      <SettingsGroup
        group={BROWSER.definitions.agents}
        showTitle
        tone="default"
        dataTestId="settings-browser-agents"
        fill={false}
      >
        {props.agentOpenedTabsRow}
        {browserDevOrigins.length > 0 ? (
          <SettingsRow
            row={BROWSER.definitions.detectedDevOrigins}
            control={
              <BrowserDevOriginsControl
                origins={browserDevOrigins}
                onRemove={removeBrowserDevOrigin}
              />
            }
          />
        ) : null}
      </SettingsGroup>
      <BrowserSavedLoginsGroup />
    </>
  );
}

/**
 * What a sentence calls a host: its directory label, or "the host" when it has
 * no label - never its id. A blank label is no label - "On ." is not a
 * sentence. `null` only when there is no host at all.
 */
function hostNameOf(
  entry: { readonly label: string } | null,
  hostId: string | null,
): string | null {
  const label = entry?.label.trim() ?? "";
  if (hostId === null) return label.length > 0 ? label : null;
  return hostNameFromLabel(label, hostId);
}

function BrowserDevOriginsControl(props: {
  readonly origins: ReadonlyArray<string>;
  readonly onRemove: (origin: string) => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-2">
      {props.origins.map((origin) => (
        <div
          key={origin}
          className="flex min-w-0 items-center justify-end gap-2 text-ui-sm"
        >
          <span className="min-w-0 truncate font-mono text-muted-foreground">
            {origin}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              props.onRemove(origin);
            }}
          >
            Remove
          </Button>
        </div>
      ))}
    </div>
  );
}

/**
 * Settings > Browser's saved-logins group.
 * The one place a privacy-minded person sees where their website logins are
 * kept, turns them off, forgets them, and sees which sites they cover.
 *
 * Saving is silent and on by default, Chrome-style: there is nothing to
 * explain, consent to or retry, so this group is passive - a toggle, a list and
 * one destructive action.
 *
 * Host-scoped like every other host read on this page: the site list comes from
 * THIS surface's host, and clearing goes back out to the browser streams of
 * whichever hosts are live. The toggle is the odd one out on purpose - it is
 * desktop-local, per machine, so it is read from the desktop
 * bridge rather than from any host.
 *
 * Renders nothing without a browser bridge (the web build, a host-less test
 * harness): there is no machine here whose jar this could be about. Nor
 * without a host runtime: the list is a host's own answer and both destructive
 * actions travel to hosts, so with no runtime above this group there is
 * nothing to show and no button here that could work.
 */
function BrowserSavedLoginsGroup(): ReactNode {
  const browserView = useRunnerHostOrNull()?.browserView ?? null;
  // The non-throwing accessor, deliberately: Settings panels render in shells
  // with no host runtime bound, and `useHostClient()` - which the site-list
  // query reaches - throws there rather than answering null.
  const hostBinding = useHostBinding();
  const saveLogins = useBrowserSaveLogins(browserView);
  const enabled = saveLogins.enabled;
  if (browserView === null || hostBinding === null || enabled === null) {
    return null;
  }
  return (
    <BrowserSavedLoginsRows
      browserView={browserView}
      saveLogins={saveLogins}
      enabled={enabled}
    />
  );
}

/**
 * The group's rows, in their own component so the host query lives BELOW the
 * runtime gate: the gate has to govern what renders, since a hook cannot be
 * called conditionally.
 */
function BrowserSavedLoginsRows(props: {
  readonly browserView: BrowserViewBridge;
  readonly saveLogins: BrowserSaveLoginsController;
  readonly enabled: boolean;
}): ReactNode {
  const hostId = useAddressableHostId();
  const showSavedSites = allowsBrowserLoginSync(useHostDirectoryEntry(hostId));
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const sites = useBrowserSavedLoginSitesQuery({
    enabled: showSavedSites,
    viewerId,
  });
  const { refetch } = sites;
  const refresh = useCallback(() => {
    void refetch({ cancelRefetch: false });
  }, [refetch]);
  const importTriggerRef = useRef<HTMLButtonElement>(null);
  const [importOpened, setImportOpened] = useState(false);
  const requested = useBrowserFocusStore((state) => state.openImportLogins);
  const consumeImportLogins = useBrowserFocusStore(
    (state) => state.consumeImportLogins,
  );
  const enabled = props.enabled;
  useEffect(() => {
    if (requested && !enabled) consumeImportLogins();
  }, [consumeImportLogins, enabled, requested]);
  const importOpen = importOpened || (requested && enabled);
  const setImportOpen = (next: boolean): void => {
    setImportOpened(next);
    if (!next && requested) consumeImportLogins();
  };

  return (
    <>
      <SettingsGroup
        group={BROWSER.definitions.websiteSessions}
        showTitle
        tone="default"
        dataTestId="settings-saved-logins"
        fill={false}
      >
        <SavedLoginsToggleRow
          saveLogins={props.saveLogins}
          enabled={props.enabled}
        />
        {showSavedSites ? (
          <SavedWebsiteSessionsRow
            key={JSON.stringify([hostId, viewerId])}
            browserView={props.browserView}
            data={sites.data ?? null}
            computerNeeded={sites.computerNeeded}
            loading={sites.isLoading}
            failed={sites.isError}
            error={sites.error}
            enabled={props.enabled}
            importTriggerRef={importTriggerRef}
            onImport={() => {
              setImportOpen(true);
            }}
            onRefresh={refresh}
            readBeforeRemoval={
              sites.data?.removal === undefined
                ? null
                : async () => {
                    // Join a mount refresh instead of treating its late reply as
                    // the outcome of the removal about to be requested.
                    const result = await refetch({ cancelRefetch: false });
                    return result.isSuccess ? result.data : null;
                  }
            }
            onRetry={() => {
              if (hostId !== null) redialHostForRetry(hostId);
              void sites.refetch();
            }}
          />
        ) : null}
        <ImportLoginsRow
          enabled={props.enabled}
          triggerRef={importTriggerRef}
          onOpen={() => {
            setImportOpen(true);
          }}
        />
      </SettingsGroup>
      {importOpen ? (
        <ImportLoginsDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          browserView={props.browserView}
        />
      ) : null}
    </>
  );
}

/**
 * Turning saving off moves this machine's browser onto a throwaway jar: open
 * tabs reload signed out, and nothing new is kept. What is already saved is
 * left exactly where it is - that is what Forget is for - so turning it back on
 * returns to the same logins.
 */
function SavedLoginsToggleRow(props: {
  readonly saveLogins: BrowserSaveLoginsController;
  readonly enabled: boolean;
}): ReactNode {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <SettingsRow
        row={BROWSER.definitions.saveWebsiteSessions}
        status={
          props.enabled
            ? "Keep session data from Traycer browser tabs so sites can stay signed in."
            : "Saving is paused on this computer. Existing sessions stay available to manage."
        }
        control={
          <Switch
            checked={props.enabled}
            disabled={props.saveLogins.pending}
            aria-label="Save website sessions on this computer"
            onCheckedChange={(next) => {
              if (next) {
                void props.saveLogins.setEnabled(true);
                return;
              }
              setConfirming(true);
            }}
          />
        }
      />
      <ConfirmDestructiveDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Stop saving website sessions?"
        description="Tabs on this desktop may reload signed out. Existing sessions stay saved."
        cascadeSummary={null}
        actionLabel="Stop saving"
        isPending={props.saveLogins.pending}
        blockedReason={null}
        onConfirm={() => {
          void props.saveLogins.setEnabled(false);
          setConfirming(false);
        }}
      />
    </>
  );
}

function ImportLoginsRow(props: {
  readonly enabled: boolean;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onOpen: () => void;
}): ReactNode {
  const { enabled, triggerRef, onOpen } = props;
  return (
    <SettingsRow
      row={BROWSER.definitions.bringInExistingSessions}
      hint={enabled ? null : "Turn on Save website sessions first."}
      control={
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="sm"
          disabled={!enabled}
          onClick={onOpen}
          data-testid="settings-import-logins-trigger"
        >
          Choose source…
        </Button>
      }
    />
  );
}

const REMOVAL_INCOMPLETE =
  "Some saved login data couldn’t be removed on this computer. Try Remove all again.";
const REMOVAL_SENT = "Removal requested. This computer can’t confirm removal.";
const REMOVAL_CHECK_DELAYS_MS = [500, 1000, 2000, 4000, 8000];
interface RemoveAllAction {
  readonly run: () => void;
  readonly error: string;
}
type RemoveAllResult = "sent" | "cancelled" | "readFailed" | "dispatchFailed";
const REMOVE_ALL_ERRORS: Record<RemoveAllResult, string> = {
  sent: "",
  cancelled: "",
  readFailed:
    "Couldn’t read saved website sessions on this computer. Try Remove all again.",
  dispatchFailed: "Not removed on every computer. Try again.",
};

/** Main owns the native confirmation. Keep cancellation (false) distinct from failure (null). */
async function confirmedByMain(
  request: Promise<boolean>,
  failureMessage: string,
): Promise<boolean | null> {
  return request.catch((cause: unknown) => {
    appLogger.warn(failureMessage, {
      cause: loggableIpcError(cause),
    });
    return null;
  });
}

function siteCountLabel(count: number): string {
  return `${count} ${count === 1 ? "site" : "sites"}`;
}

function useRemovalCheck(
  removal: BrowserSavedLoginSitesResponse["removal"],
  refresh: () => void,
) {
  const [sent, setSent] = useState(false);
  const [check, setCheck] = useState<{
    readonly previous: readonly string[];
    readonly warning: boolean;
    readonly expired: boolean;
  } | null>(null);
  // The native dialog acknowledges dispatch. The first read can still
  // describe the previous attempt, even when that attempt succeeded.
  if (!check && removal?.state === "working") {
    setCheck({ previous: [], warning: false, expired: false });
  } else if (
    check &&
    removal &&
    removal.state !== "working" &&
    !check.previous.includes(removal.attemptId)
  ) {
    setCheck(null);
  }
  useEffect(() => {
    if (!check || check.expired) return;
    let timer: number;
    const schedule = (index: number): void => {
      timer = window.setTimeout(() => {
        // Give the last read time to finish. A late deadline from a previous
        // request must not end the wait for a retry.
        if (index === REMOVAL_CHECK_DELAYS_MS.length - 1) {
          setCheck((current) =>
            current === check ? { ...current, expired: true } : current,
          );
          return;
        }
        refresh();
        schedule(index + 1);
      }, REMOVAL_CHECK_DELAYS_MS[index]);
    };
    schedule(0);
    return () => window.clearTimeout(timer);
  }, [check, refresh]);
  const warning = check?.warning === true || removal?.state === "incomplete";
  // A refresh may replace the cached attempt while native confirmation is
  // open. Compare against the last committed result when the dialog answers.
  const latest = useRef<{
    removal: BrowserSavedLoginSitesResponse["removal"];
    warning: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    latest.current = { removal, warning };
    return () => {
      latest.current = null;
    };
  }, [removal, warning]);
  return {
    sent,
    pending: check !== null,
    warning,
    expired: check?.expired === true,
    restart: () => {
      if (check) setCheck({ ...check, expired: false });
    },
    isCurrent: () => latest.current !== null,
    requested: (
      baseline: BrowserSavedLoginSitesResponse,
    ): "sent" | "checking" | null => {
      // The dialog may outlive the account or computer it was opened for.
      const current = latest.current;
      if (current === null) return null;
      if (baseline.removal === undefined) {
        setSent(true);
        return "sent";
      }
      setCheck({
        // Query observers may render after the read promise settles. Neither
        // that read nor an update during the dialog proves a new attempt.
        previous: [
          baseline.removal?.attemptId,
          current.removal?.attemptId,
        ].filter((id) => id !== undefined),
        warning: current.warning || baseline.removal?.state === "incomplete",
        expired: false,
      });
      return "checking";
    },
  };
}

function RemovalStatus(props: {
  readonly warning: boolean;
  readonly expired: boolean;
  readonly onRetry: () => void;
  readonly removeAll: RemoveAllAction;
}): ReactNode {
  let status = "Removing…";
  if (props.expired) status = "Removal unconfirmed";
  if (props.warning) status = "Removal incomplete";
  return (
    <SavedWebsiteSessionsState
      status={status}
      message={
        props.warning || props.expired ? (
          <>
            {props.warning ? (
              <span role="alert">{REMOVAL_INCOMPLETE}</span>
            ) : null}
            {props.expired ? (
              <span>
                {" "}
                Couldn’t confirm removal on this computer. Refresh to check
                again.
              </span>
            ) : null}
          </>
        ) : null
      }
      onRetry={props.expired ? props.onRetry : null}
      removeAll={
        props.warning || props.expired || props.removeAll.error
          ? props.removeAll
          : null
      }
    />
  );
}

function SavedWebsiteSessionsRow(props: {
  /** No computer serves this window while Traycer cloud does. */
  readonly computerNeeded: boolean;
  readonly browserView: BrowserViewBridge;
  readonly data: BrowserSavedLoginSitesResponse | null;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly error: HostRpcError | null;
  readonly enabled: boolean;
  readonly importTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly onImport: () => void;
  readonly onRefresh: () => void;
  readonly readBeforeRemoval:
    | (() => Promise<BrowserSavedLoginSitesResponse | null>)
    | null;
  readonly onRetry: () => void;
}): ReactNode {
  const [cleared, setCleared] = useState<readonly string[]>([]);
  const data = props.data;
  const removal = data?.removal;
  const removalCheck = useRemovalCheck(removal, props.onRefresh);
  const sites = data?.kind === "sites" ? data.sites : [];
  const activeCleared = cleared.filter((domain) =>
    sites.some((site) => site.domain === domain),
  );
  if (activeCleared.length !== cleared.length) setCleared(activeCleared);

  // The baseline read or another refresh can replace the child displaying
  // the action while native confirmation is open. Keep its outcome here.
  const [removeError, setRemoveError] = useState("");
  const confirming = useRef(false);
  const confirmRemoval = async (): Promise<RemoveAllResult> => {
    const baseline = props.readBeforeRemoval
      ? await props.readBeforeRemoval()
      : data;
    if (!removalCheck.isCurrent()) return "cancelled";
    if (baseline === null) return "readFailed";
    const confirmed = await confirmedByMain(
      props.browserView.forgetLogins(),
      "[browser] clearing the browser partition failed",
    );
    if (confirmed === null) return "dispatchFailed";
    if (!confirmed) return "cancelled";
    const status = removalCheck.requested(baseline);
    if (status === null) return "cancelled";
    if (status === "sent") {
      setCleared((current) => [
        ...new Set([...current, ...sites.map((site) => site.domain)]),
      ]);
    }
    props.onRefresh();
    return "sent";
  };
  const removeAll: RemoveAllAction = {
    error: removeError,
    run: () => {
      if (confirming.current) return;
      confirming.current = true;
      void confirmRemoval().then((result) => {
        confirming.current = false;
        if (removalCheck.isCurrent()) setRemoveError(REMOVE_ALL_ERRORS[result]);
      });
    },
  };

  if (removalCheck.pending || removalCheck.warning) {
    return (
      <RemovalStatus
        warning={removalCheck.warning}
        expired={removalCheck.expired}
        onRetry={() => {
          removalCheck.restart();
          props.onRetry();
        }}
        removeAll={removeAll}
      />
    );
  }
  if (data === null && props.computerNeeded) {
    return (
      <div className="border-b border-border/40">
        <SettingsRow
          row={BROWSER.definitions.savedWebsiteSessions}
          control={
            <ComputerNeededState testId="saved-website-sessions-computer-needed" />
          }
        />
      </div>
    );
  }
  if (data === null) {
    if (props.loading) {
      return (
        <SavedWebsiteSessionsState
          status="Loading…"
          message={null}
          onRetry={null}
          removeAll={null}
        />
      );
    }
    if (props.failed) {
      return (
        <SavedWebsiteSessionsState
          status="Unavailable"
          message={
            <HostReadFailure scope="window" error={props.error} form="line">
              {
                "Unable to load saved website sessions. Check the host connection and try again."
              }
            </HostReadFailure>
          }
          onRetry={props.onRetry}
          removeAll={null}
        />
      );
    }
    return (
      <SavedWebsiteSessionsState
        status="Unavailable"
        message="Update the connected Traycer host to view and manage saved website sessions."
        onRetry={null}
        removeAll={null}
      />
    );
  }
  if (data.kind === "sealed") {
    return (
      <SavedWebsiteSessionsState
        status="Locked"
        message={
          removalCheck.sent
            ? REMOVAL_SENT
            : "Connect this desktop to unlock saved website sessions."
        }
        onRetry={null}
        removeAll={removeAll}
      />
    );
  }

  const alphabeticalSites = sites
    .filter((site) => !activeCleared.includes(site.domain))
    .sort((first, second) => first.domain.localeCompare(second.domain));

  const removeSite = async (domain: string): Promise<boolean> => {
    const confirmed = await confirmedByMain(
      props.browserView.clearSavedLoginSite(domain),
      "[browser] clearing one saved login failed",
    );
    if (!confirmed) return false;
    setCleared((current) =>
      current.includes(domain) ? current : [...current, domain],
    );
    props.onRefresh();
    return true;
  };

  return (
    <SavedWebsiteSessionsManager
      sites={alphabeticalSites}
      sent={removalCheck.sent}
      enabled={props.enabled}
      importTriggerRef={props.importTriggerRef}
      onImport={props.onImport}
      onRemove={removeSite}
      removeAll={removeAll}
    />
  );
}

function SavedWebsiteSessionsState(props: {
  readonly status: string;
  readonly message: ReactNode;
  readonly onRetry: (() => void) | null;
  readonly removeAll: RemoveAllAction | null;
}): ReactNode {
  return (
    <div className="border-b border-border/40">
      <SettingsRow
        row={BROWSER.definitions.savedWebsiteSessions}
        control={
          <span className="text-ui-sm text-muted-foreground" role="status">
            {props.status}
          </span>
        }
      />
      {props.message === null && !props.removeAll?.error ? null : (
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-ui-sm text-muted-foreground">
          <p className="max-w-[72ch] text-pretty">{props.message}</p>
          {props.onRetry === null ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={props.onRetry}
            >
              Try again
            </Button>
          )}
          {props.removeAll === null ? null : (
            <Button
              type="button"
              variant="destructive-ghost"
              size="sm"
              onClick={props.removeAll.run}
            >
              Remove all…
            </Button>
          )}
          {props.removeAll?.error ? (
            <p className="w-full" role="alert">
              {props.removeAll.error}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function SavedWebsiteSessionsManager(props: {
  readonly sent: boolean;
  readonly sites: readonly BrowserSavedLoginSite[];
  readonly enabled: boolean;
  readonly importTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly onImport: () => void;
  readonly onRemove: (domain: string) => Promise<boolean>;
  readonly removeAll: RemoveAllAction;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const searchId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const emptyImportRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open || !props.sent || props.sites.length !== 0) return;
    const frame = requestAnimationFrame(() => emptyImportRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, props.sent, props.sites.length]);
  const localHostId = useReactiveLocalHostId();
  const preview = props.sites.slice(0, 3);
  const hiddenCount = props.sites.length - preview.length;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = props.sites.filter((site) =>
    site.domain.toLocaleLowerCase().includes(normalizedQuery),
  );
  const disclosureLabel =
    hiddenCount > 0
      ? `View all ${hiddenCount} more sites`
      : `Manage all ${siteCountLabel(props.sites.length)}`;

  const changeOpen = (next: boolean): void => {
    setOpen(next);
    if (next) return;
    setQuery("");
    setStatus("");
  };

  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <div className="border-b border-border/40">
        <SettingsRow
          row={BROWSER.definitions.savedWebsiteSessions}
          control={
            <span className="tabular-nums text-ui-sm text-muted-foreground">
              {siteCountLabel(props.sites.length)}
            </span>
          }
        />
        {preview.length === 0 ? null : (
          <>
            <ul aria-label="First three saved sites">
              {preview.map((site) => (
                <li
                  key={site.domain}
                  className="flex min-w-0 border-b border-border/40 px-5 py-2.5 last:border-b-0"
                >
                  <SavedWebsiteSessionDetails
                    site={site}
                    localHostId={localHostId}
                  />
                </li>
              ))}
            </ul>
            <SheetTrigger asChild>
              <Button
                type="button"
                variant="muted"
                className="h-auto w-full justify-between rounded-none border-t border-border/40 px-5 py-3 text-start"
              >
                {disclosureLabel}
                <ArrowRightIcon aria-hidden="true" />
              </Button>
            </SheetTrigger>
          </>
        )}
        {!open && props.removeAll.error ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-ui-sm text-muted-foreground">
            <p role="alert">{props.removeAll.error}</p>
            <Button
              type="button"
              variant="destructive-ghost"
              size="sm"
              onClick={props.removeAll.run}
            >
              Remove all…
            </Button>
          </div>
        ) : null}
      </div>
      <SheetContent
        side="right"
        className="gap-0 overflow-hidden data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          if (props.sites.length > 0) return;
          const fallback = props.importTriggerRef.current;
          if (fallback === null || fallback.disabled) return;
          event.preventDefault();
          fallback.focus();
        }}
      >
        <SheetHeader className="shrink-0">
          <SheetTitle>Saved website sessions</SheetTitle>
          <SheetDescription>
            Search and remove website sessions without losing your place in
            Browser settings.
          </SheetDescription>
        </SheetHeader>
        <p className="mx-4 mb-4 rounded-md bg-foreground/8 px-3 py-2 text-ui-sm text-muted-foreground">
          Shared collection · Removing a site may sign you out on connected
          Traycer hosts.
        </p>
        <div className="shrink-0 space-y-2 px-4 pb-4">
          <Label htmlFor={searchId}>Search saved sites</Label>
          <div className="relative">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchInputRef}
              id={searchId}
              name="saved-website-session-search"
              type="search"
              autoComplete="off"
              spellCheck={false}
              placeholder="example.com"
              className="ps-8"
              value={query}
              onChange={(event) => {
                setQuery(event.currentTarget.value);
              }}
            />
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col border-y border-border/60">
          <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-2 text-ui-xs text-muted-foreground">
            <span className="tabular-nums" role="status" aria-live="polite">
              {normalizedQuery.length > 0
                ? `${matches.length} of ${siteCountLabel(props.sites.length)}`
                : siteCountLabel(props.sites.length)}
            </span>
            <span>A–Z</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {matches.length > 0 ? (
              <ul aria-label="Saved website sessions" className="px-2 pb-2">
                {matches.map((site) => (
                  <li
                    key={site.domain}
                    className="flex min-w-0 items-center gap-4 border-t border-border/40 px-2 py-2 first:border-t-0"
                  >
                    <SavedWebsiteSessionDetails
                      site={site}
                      localHostId={localHostId}
                    />
                    <Button
                      type="button"
                      variant="muted-destructive"
                      size="sm"
                      aria-label={`Remove saved website session for ${site.domain}`}
                      onClick={() => {
                        void props.onRemove(site.domain).then((removed) => {
                          if (!removed) return;
                          setStatus("Website session removed.");
                          requestAnimationFrame(() => {
                            searchInputRef.current?.focus();
                          });
                        });
                      }}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            {matches.length === 0 && props.sites.length === 0 ? (
              <div className="grid min-h-full place-items-center px-6 py-8 text-center">
                <div className="max-w-[46ch]">
                  <h3 className="font-medium text-foreground">
                    No saved website sessions
                  </h3>
                  <p className="mt-1 text-pretty text-ui-sm text-muted-foreground">
                    {props.enabled
                      ? "Bring in sessions from another browser, or save new ones as you browse."
                      : "Turn on Save website sessions to import. Existing sessions will remain available when saving resumes."}
                  </p>
                  <Button
                    ref={emptyImportRef}
                    type="button"
                    variant="outline"
                    className="mt-4"
                    disabled={!props.enabled}
                    onClick={() => {
                      changeOpen(false);
                      requestAnimationFrame(props.onImport);
                    }}
                  >
                    Choose source…
                  </Button>
                </div>
              </div>
            ) : null}
            {matches.length === 0 && props.sites.length > 0 ? (
              <div className="grid min-h-full place-items-center px-6 py-8 text-center">
                <div className="max-w-[46ch]">
                  <h3 className="font-medium text-foreground">
                    No matching sites
                  </h3>
                  <p className="mt-1 text-ui-sm text-muted-foreground">
                    No sites match your search.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    className="mt-4"
                    onClick={() => {
                      setQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    Clear search
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
        <SheetFooter className="shrink-0 border-t border-border/60 pb-safe-bottom-gutter sm:flex-row sm:items-center sm:justify-between">
          <span
            className="min-h-4 min-w-0 text-ui-xs text-muted-foreground"
            role="status"
            aria-live="polite"
          >
            {props.removeAll.error || (props.sent ? REMOVAL_SENT : status)}
          </span>
          <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
            <Button
              type="button"
              variant="destructive-ghost"
              disabled={props.sites.length === 0 && !props.removeAll.error}
              onClick={props.removeAll.run}
            >
              Remove all…
            </Button>
            <SheetClose asChild>
              <Button type="button">Done</Button>
            </SheetClose>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function SavedWebsiteSessionDetails(props: {
  readonly site: BrowserSavedLoginSite;
  readonly localHostId: string | null;
}): ReactNode {
  const contributedByHostId = props.site.contributedByHostId;
  const remoteHostId =
    typeof contributedByHostId === "string" &&
    contributedByHostId !== props.localHostId
      ? contributedByHostId
      : null;
  const hostName = hostNameOf(
    useHostDirectoryEntry(remoteHostId),
    remoteHostId,
  );

  return (
    <div className="min-w-0 flex-1">
      <span
        className="block min-w-0 break-all font-mono text-ui-sm text-foreground"
        translate="no"
      >
        {props.site.domain}
      </span>
      {hostName === null ? null : (
        <span className="block min-w-0 truncate text-ui-xs text-muted-foreground">
          Includes a sign-in from {hostName}
        </span>
      )}
    </div>
  );
}
