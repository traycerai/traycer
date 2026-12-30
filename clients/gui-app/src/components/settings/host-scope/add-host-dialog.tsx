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

// The commands that actually stand a host up, and nothing else.
//
// What used to be here was fiction on every line. `curl -fsSL
// traycer.ai/install | sh` pipes an HTML page into a shell — that path 308s to
// docs.traycer.ai/install, a Mintlify document, not a script — and
// `traycer.ai/install.ps1` is a 404, so the Windows tab printed a command that
// could only ever fail. Neither installer has ever existed: the CLI ships
// through npm and Homebrew (`clients/traycer-cli/README.md`).
//
// The step it then skipped is the one that does the work. `traycer login` ONLY
// authenticates — `commands/login.ts` says so in as many words, and refuses to
// provision a host as a side effect of signing in — so a person who ran the old
// three steps to the letter finished with no host, and this dialog watched for
// a machine that was never going to arrive.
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
 * Adding a host, as something you WATCH happen.
 *
 * The dialog used to end on a static paragraph — "Waiting for a new host to
 * come online…" — that always rendered and was never true, because nothing was
 * watching. The wait is real now and needs no sentence to say so: the registry
 * already polls every ~15s and this dialog already knows which hosts existed
 * when it opened, so the moment the new machine registers, the whole body is
 * replaced by that host's identity and a button to set it up. The arrival IS
 * the indicator; a spinner beside it only restated the header.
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
      {/* Both halves, or neither works: `DialogContent`'s base class caps at
          `sm:max-w-sm`, so a lone `w-[…]` is dead weight — the panel painted at
          24rem while its grid track stretched to whatever the widest command
          needed, and every row rendered outside the box. Same pairing as the
          other wide dialogs (chat-fork). */}
      <DialogContent
        className="flex w-[min(92vw,30rem)] flex-col sm:max-w-[min(92vw,30rem)]"
        data-testid="add-host-dialog"
      >
        {open ? <AddHostDialogBody /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AddHostDialogBody(): ReactNode {
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const knownHostIds = useAddHostDialogStore((s) => s.knownHostIds);
  const closeDialog = useAddHostDialogStore((s) => s.closeDialog);
  // The tour covers Settings, where "Set up host" goes.
  const tourOpen = useOnboardingTourOpenStore((s) => s.open);

  // The arrival: a host that was NOT in the last COMPLETE picture of the
  // account and has finished enrolling.
  //
  // Two rules, each carrying a false claim this dialog used to make:
  //
  // "Complete picture", not "open-time snapshot". The union is only whole
  // when both source lists have answered cleanly, and the click that opened
  // this dialog can land while one of them is failed or still in flight. A
  // snapshot taken then is missing every host the absent list would have
  // contributed, so a later successful retry made those PRE-EXISTING hosts
  // look new, and the banner named one of them as the machine that just
  // connected. The baseline therefore waits for the first clean read after
  // opening (`null` until then — the watcher keeps watching, claiming
  // nothing); the body remounts per open, so it resets with the dialog.
  //
  // `registered`, not `registered && connectable`. Requiring a dialable route
  // strands a machine that registers before its relay leg is up: this dialog
  // would spin on "Watching for a new host…" over a host that is already in
  // the account. Registration is the enrollment claim; the route is a
  // separate fact the banner copy states honestly either way.
  //
  // And a third rule the first two conspire to need: enrollment can BEAT the
  // deferred baseline. Waiting for a clean read is what stops pre-existing
  // hosts from being announced, but a fast machine can finish enrolling
  // inside that same window and land in the baseline — swallowed forever by
  // set membership. The registry's `createdAt` breaks the tie: a baseline
  // host enrolled after this dialog opened is the arrival being watched for.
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

  const arrived = useMemo(() => {
    if (baseline === null) return null;
    const known = new Set(baseline);
    const openSnapshot = new Set(knownHostIds);
    return (
      scope.hosts.find((host) => {
        // Present when this dialog opened means not an arrival, however the
        // rest resolves — the person watched it exist before running anything.
        if (!host.registered || openSnapshot.has(host.hostId)) return false;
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
  }, [scope.hosts, baseline, knownHostIds, openedAtMs]);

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
              Open the link on any device, enter the code, and approve sign-in.
            </StepNote>
          </Step>
          <Step index={3} title="Install and start the host">
            <CommandBlock command={HOST_ENSURE_COMMAND} />
            <StepNote>
              Installs, registers, and starts the host. Safe to run again.
            </StepNote>
          </Step>
        </ol>
      </div>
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
  // The hook, not a hand-rolled writeText + timeout: it withholds the success
  // check when the write rejects (denied permission, insecure context) and
  // clears its reset timer on unmount, both of which the inline version got
  // wrong.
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
