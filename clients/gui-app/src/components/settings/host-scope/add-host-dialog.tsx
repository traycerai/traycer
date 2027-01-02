import { authorizedHomes } from "@/components/environments/authorized-homes";
import {
  canInstallComputer,
  onlyPersonalDefault,
  computerMethod,
} from "@/hooks/environment/computer-placement";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ConnectComputer, ConnectionSelect } from "./connect-computer";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useMemo, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CLI_NPM_PACKAGE_NAME } from "@traycer-clients/shared/cli-install/package-manager-upgrade-command";
import {
  HostGlyph,
  HostPresenceDot,
} from "@/components/settings/host-scope/host-glyph";
import { formatPlatform } from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { isPhoneOrTabletBrowser } from "@/hooks/ui/use-coarse-pointer";
import { downloadPageUrl } from "@/lib/auth/platform-base-url";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { useOpenLink } from "@/lib/links/open-link";
import { isWebApp } from "@/lib/mobile-app";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { toast } from "sonner";

// For Personal Default, `traycer login` can authorize a running host.
// Other destinations need their environment ID at install time.
//
// `host ensure` rather than `host install`: it resolves the archive packaged
// beside the CLI before the registry, so the host matches the CLI just
// installed, and it no-ops when the host is already installed, registered and
// running instead of stopping a live host to re-swap it.
//
// A machine someone installs the desktop app on registers its own host at
// sign-in and never needs these commands, so on the web the download stands
// above them.
const CLI_NPM_COMMAND = `npm install -g ${CLI_NPM_PACKAGE_NAME}`;
const CLI_HOMEBREW_COMMAND = "brew install traycerai/traycer/traycer";
const LOGIN_COMMAND = "traycer login";
const HOST_ENSURE_COMMAND = "traycer host ensure";

/**
 * Tolerance when comparing a registry `createdAt` (server clock) against the
 * dialog's open time (client clock) — see the enrollment-beat-the-baseline
 * arm of the arrival check.
 */
const ENROLLED_DURING_OPEN_SLACK_MS = 2 * 60_000;

/**
 * Watch the registry while open. Once a new registration is identified,
 * show the machine in place of the setup instructions.
 */
export function AddHostDialog(): ReactNode {
  const open = useAddHostDialogStore((s) => s.open);
  const closeDialog = useAddHostDialogStore((s) => s.closeDialog);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeDialog();
      }}
    >
      {/* Pair `w-[…]` with `sm:max-w-[…]` so `DialogContent`'s base
          `sm:max-w-sm` does not cap the panel at 24rem. */}
      <DialogContent
        className="flex w-[min(92vw,30rem)] flex-col sm:max-w-[min(92vw,30rem)]"
        data-testid="add-host-dialog"
      >
        {open ? <AddHostDialogBody /> : null}
      </DialogContent>
    </Dialog>
  );
}

function useConnectionChoice() {
  const metadata = useAuthStore((state) => state.contextMetadata);
  const teams = useAuthStore((state) => state.shareableTeams);
  const directoryExpected =
    !!metadata?.directory || !!metadata?.directoryIncomplete;
  const [opening] = useState(() => ({
    userId: metadata?.userId,
    scoped: directoryExpected,
  }));
  const identity = scopedIdentity(metadata);
  const [selection, select] = useState<string | null>(null);
  const defaultOnly = onlyPersonalDefault(identity);
  const homes =
    identity &&
    identity.userId === opening.userId &&
    (defaultOnly || computerMethod(identity, "scoped.host.directory"))
      ? authorizedHomes(identity.directory, teams, identity.userId).filter(
          (home) => canInstallComputer(identity, home.id),
        )
      : [];
  const target = homes.find((home) =>
    selection === null
      ? home.personal && home.isDefault
      : home.id === selection,
  );
  const single = selection === null && target?.personal && defaultOnly;
  const scoped = (opening.scoped || directoryExpected) && !single;
  return {
    scoped,
    target,
    selector: <ConnectionSelect homes={homes} value={target} select={select} />,
  };
}

function useArrivedHost(scoped: boolean) {
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const knownHostIds = useAddHostDialogStore((s) => s.knownHostIds);

  // Reset the baseline on each open. Use the known hosts if both lists
  // succeeded, or wait for the first complete read so a retry includes
  // hosts hidden by a failed list. Check arrivals against that baseline.
  // - `openSnapshot` excludes hosts already visible when the dialog opened;
  // - `registered` suffices without `connectable` (relay route may lag);
  // - `createdAt` admits recent enrollments within the clock skew allowance
  //   even if they beat a deferred baseline.
  const listsSettled = !scope.isLoading && !scope.listsFailed;
  const [baseline, setBaseline] = useState<readonly string[] | null>(() =>
    listsSettled ? knownHostIds : null,
  );
  const [openedAtMs] = useState(() => Date.now());
  // Filled during render, not in an effect — the documented "adjusting state
  // when data changes" shape: React re-renders before committing, and the
  // arrival check below never sees a settled list without a baseline.
  if (baseline === null && listsSettled) {
    setBaseline(scope.hosts.map((host) => host.hostId));
  }

  return useMemo(() => {
    if (baseline === null) return null;
    const known = new Set(baseline);
    const openSnapshot = new Set(knownHostIds);
    return (
      scope.hosts.find((host) => {
        // Present when this dialog opened means not an arrival, however the
        // rest resolves — the person watched it exist before running anything.
        if (
          !host.registered ||
          openSnapshot.has(host.hostId) ||
          (scoped && host.kind === "sandbox")
        )
          return false;
        if (!known.has(host.hostId)) return true;
        // In the baseline, but only because enrollment BEAT the first clean
        // read: a dialog opened during a failed or in-flight list waits for
        // the retry, and a fast host can register inside that window. Set
        // membership cannot tell that host from a pre-existing one the retry
        // merely revealed — the registry's enrollment time can. The slack
        // absorbs modest client/server clock skew without readmitting
        // long-standing hosts.
        if (host.item === null) return false;
        const createdAtMs = Date.parse(host.item.createdAt);
        return (
          Number.isFinite(createdAtMs) &&
          createdAtMs >= openedAtMs - ENROLLED_DURING_OPEN_SLACK_MS
        );
      }) ?? null
    );
  }, [scope.hosts, baseline, knownHostIds, openedAtMs, scoped]);
}

function AddHostDialogBody(): ReactNode {
  const { scoped, selector, target } = useConnectionChoice();
  const arrived = useArrivedHost(scoped);
  // The tour covers Settings, where "Set up host" goes.
  const tourOpen = useOnboardingTourOpenStore((s) => s.open);
  const closeDialog = useAddHostDialogStore((s) => s.closeDialog);
  if (scoped && arrived)
    return (
      <ConnectComputer
        key={arrived.hostId}
        hostId={arrived.hostId}
        name={arrived.name}
        target={target}
        selector={selector}
      />
    );
  if (arrived !== null) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>
            {arrived.connectable ? "Host connected" : "Host registered"}
          </DialogTitle>
          <DialogDescription>
            {arrived.connectable
              ? "It registered itself and is ready to run agents."
              : "It's in your account. This window doesn't have a live connection to it, but you can manage it from Settings."}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 min-w-0 overflow-y-auto">
          <div
            className="flex items-center gap-3 rounded-lg border border-success/30 bg-success/5 px-4 py-3"
            data-testid="add-host-arrived"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-success/10 text-success-foreground">
              <HostGlyph host={arrived} className="size-4.5" />
            </span>
            <span className="min-w-0 flex-1">
              <TooltipWrapper
                label={arrived.name}
                side="top"
                sideOffset={undefined}
                align="start"
              >
                <span
                  aria-label={arrived.name}
                  className="line-clamp-2 text-ui-sm font-medium [overflow-wrap:anywhere]"
                >
                  {arrived.name}
                </span>
              </TooltipWrapper>
              <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
                <HostPresenceDot
                  tone={arrived.health.tone}
                  className={undefined}
                />
                <span className="truncate">
                  {[arrived.health.label, formatPlatform(arrived.platform)]
                    .filter((p): p is string => p !== null && p.length > 0)
                    .join(" · ")}
                </span>
              </span>
            </span>
            <Check
              className="size-4 shrink-0 text-success-foreground"
              aria-hidden
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto"
            onClick={closeDialog}
          >
            Close
          </Button>
          {tourOpen ? null : (
            <Button
              type="button"
              className="w-full sm:w-auto"
              onClick={() => {
                carryViewedHostIntoSettingsScope(arrived.hostId);
                closeDialog();
                navigateToSettingsSection("host");
              }}
              data-testid="add-host-manage-arrived"
            >
              Set up host
            </Button>
          )}
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Add host</DialogTitle>
        <DialogDescription className="text-pretty">
          {isWebApp()
            ? "Install the desktop app on the computer you want to use and sign in with this account. This window shows it when it connects."
            : "Run these commands on the computer you want to reach. This window detects it when it connects."}
        </DialogDescription>
      </DialogHeader>

      {scoped ? selector : null}
      {scoped && !target ? (
        <p role="status" className="text-ui-sm">
          Choose an environment for this computer.
        </p>
      ) : (
        <div className="min-h-0 min-w-0 overflow-y-auto">
          {isWebApp() ? <DesktopAppDownload /> : null}
          <ol className="flex min-w-0 flex-col" data-testid="add-host-steps">
            <Step index={1} title="Install the Traycer CLI">
              <Tabs defaultValue="npm" className="gap-1.5">
                <TabsList
                  variant="line"
                  size="sm"
                  aria-label="Install method"
                  className="justify-start"
                >
                  <TabsTrigger value="npm" className="flex-none">
                    npm
                  </TabsTrigger>
                  <TabsTrigger value="homebrew" className="flex-none">
                    Homebrew
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="npm" className="grid gap-1.5">
                  <CommandBlock command={CLI_NPM_COMMAND} />
                  <StepNote>Requires Node 22.13.0 or newer.</StepNote>
                </TabsContent>
                <TabsContent value="homebrew" className="grid gap-1.5">
                  <CommandBlock command={CLI_HOMEBREW_COMMAND} />
                  <StepNote>Available on macOS and Linux.</StepNote>
                </TabsContent>
              </Tabs>
            </Step>
            <Step index={2} title="Sign in">
              <CommandBlock command={LOGIN_COMMAND} />
              <StepNote>
                Open the link on any device, enter the code, and approve
                sign-in.
              </StepNote>
            </Step>
            <Step index={3} title="Install and start the host">
              {target && (!target.personal || !target.isDefault) ? (
                <>
                  <CommandBlock
                    command={`traycer host install --environment '${target.id.replaceAll("'", "'\\''")}'`}
                  />
                  {!target.personal ? (
                    <StepNote>The team will own this computer.</StepNote>
                  ) : null}
                </>
              ) : (
                <>
                  <CommandBlock command={HOST_ENSURE_COMMAND} />
                  <StepNote>
                    Installs, registers, and starts the host. Safe to run again.
                  </StepNote>
                </>
              )}
            </Step>
          </ol>
        </div>
      )}
    </>
  );
}

function DesktopAppDownload(): ReactNode {
  const openLink = useOpenLink();
  const url = downloadPageUrl(useRunnerHostOrNull()?.signInUrl);
  // The hardware, not the window: a phone on its side and a tablet are wide,
  // and neither runs the download. A touch laptop does.
  const handheld = isPhoneOrTabletBrowser();
  return (
    <div className="mb-3 flex min-w-0 flex-col gap-4">
      {handheld ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-ui-sm font-medium">On your computer, open</span>
          <CommandBlock command={url} />
        </div>
      ) : (
        <Button
          type="button"
          className="w-full"
          onClick={(event) => {
            void openLink(url, "app", event).catch(ignoreError);
          }}
        >
          Download the desktop app
        </Button>
      )}
      <h3 className="text-ui-sm font-medium text-muted-foreground">
        Or use the terminal
      </h3>
    </div>
  );
}

/**
 * One numbered step on a connected rail. The connector is drawn behind the
 * badge and stops at the last step (`group-last:hidden`), so the list reads as
 * one sequence rather than as separate rows.
 */
function Step(props: {
  readonly index: number;
  readonly title: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <li className="group relative flex min-w-0 gap-3 pb-4 last:pb-0">
      {/* `group-last:`, not `last:` — the rail hides on the LAST STEP, and this
          span is always its own parent's first child. */}
      <span
        aria-hidden
        className="absolute top-7 bottom-0 left-3 w-px bg-border group-last:hidden"
      />
      <span className="relative flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground/8 text-ui-xs font-medium text-muted-foreground ring-1 ring-border">
        {props.index}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
        <span className="text-ui-sm font-medium">{props.title}</span>
        {props.children}
      </div>
    </li>
  );
}

function StepNote(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="text-pretty text-ui-xs text-muted-foreground">
      {props.children}
    </span>
  );
}

function CommandBlock(props: { readonly command: string }): ReactNode {
  // Withholds success if `writeText` rejects and clears its timer on unmount.
  const clipboard = useClipboardCopy({
    resetMs: 1600,
    onSuccess: null,
    onError: () => toast.error("Couldn't copy the command"),
  });
  return (
    <div className="group flex min-w-0 items-center gap-2 rounded-lg border border-border bg-foreground/5 px-2.5 py-1.5 transition-colors hover:bg-foreground/6">
      <code className="min-w-0 flex-1 overflow-x-auto font-mono text-code-xs whitespace-pre text-foreground">
        {props.command}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="inline"
        className="size-6 shrink-0 opacity-60 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
        aria-label={`Copy: ${props.command}`}
        onClick={() => clipboard.copy(props.command)}
      >
        {clipboard.copied ? (
          <Check className="size-3.5 text-success-foreground" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </Button>
    </div>
  );
}
