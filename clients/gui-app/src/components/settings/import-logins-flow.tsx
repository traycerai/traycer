import { createContext, use, useState, type ReactNode } from "react";
import { AlertTriangle, FileUp, Search } from "lucide-react";
import {
  PLAIN_IMPORT_LOGINS_FRAME,
  type ImportLoginsFrame,
} from "@/components/settings/import-logins-frame";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useLoginImportPickFile } from "@/hooks/browser/use-login-import-pick-file-mutation";
import { useLoginImportRun } from "@/hooks/browser/use-login-import-run-mutation";
import { useLoginImportScanQuery } from "@/hooks/browser/use-login-import-scan-query";
import { useLoginImportSourcesQuery } from "@/hooks/browser/use-login-import-sources-query";
import { useRunnerOpenFullDiskAccessSettings } from "@/hooks/runner/use-open-full-disk-access-settings-mutation";
import { formatRelativeTimestamp, useSampledNow } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import type {
  BrowserViewBridge,
  LoginImportBlocked,
  LoginImportBrowser,
  LoginImportResult,
  LoginImportScan,
  LoginImportSource,
  LoginImportUnlock,
} from "@traycer-clients/shared/platform/browser-view";
import { LOGIN_IMPORT_BROWSER_LABELS } from "@traycer-clients/shared/platform/browser-view";

/**
 * The caller supplies a frame for these three steps. Settings uses Radix
 * dialog parts, which throw outside a dialog. A standalone surface such as
 * a tour stage can use the plain frame.
 *
 * 1. Pick lists profiles without prompting and offers a cookie file picker.
 * 2. Choose scans metadata before any keystore prompt and explains which
 *    prompt Import may raise and what cannot be imported.
 * 3. Done: desktop import counts plus hosts that ACKed the pushed jar (ACK
 *    is not persistence, since a host may still drop the jar).
 *
 * Each failure reason has an explainer. Never retry automatically because
 * retrying after a Keychain denial can prompt the user again.
 */

const FrameContext = createContext<ImportLoginsFrame>(
  PLAIN_IMPORT_LOGINS_FRAME,
);

type ImportStep =
  | { readonly kind: "pick" }
  | {
      readonly kind: "choose";
      readonly source: LoginImportSource;
      /** Restores selection on retry so excluded sites stay unticked. */
      readonly previousChoice: ImportChoice | null;
    }
  | {
      readonly kind: "done";
      readonly choice: ImportChoice;
      readonly source: LoginImportSource;
      readonly result: LoginImportOutcome;
    };

/**
 * What Done can show. A `cancelled` result - the desktop's own confirmation
 * declined - is not an outcome: the Choose step simply stays as it was.
 */
type LoginImportOutcome = Exclude<LoginImportResult, { status: "cancelled" }>;

const BROWSER_LABELS = LOGIN_IMPORT_BROWSER_LABELS;

export function ImportLoginsFlow(props: {
  readonly browserView: BrowserViewBridge;
  /** Whether the Pick step may list sources yet (a closed dialog may not). */
  readonly enabled: boolean;
  readonly frame: ImportLoginsFrame;
  /** Called after resetting to Pick. Pass null to omit the Close action. */
  readonly onFinished: (() => void) | null;
}): ReactNode {
  const [step, setStep] = useState<ImportStep>({ kind: "pick" });
  const importRun = useLoginImportRun(props.browserView);
  const pending = importRun.isPending;
  const onFinished = props.onFinished;
  const finish =
    onFinished === null
      ? null
      : (): void => {
          setStep({ kind: "pick" });
          importRun.reset();
          onFinished();
        };
  const renderStep = (): ReactNode => {
    if (step.kind === "pick") {
      return (
        <PickStep
          browserView={props.browserView}
          enabled={props.enabled}
          onPick={(source) => {
            setStep({ kind: "choose", source, previousChoice: null });
          }}
        />
      );
    }
    if (step.kind === "choose") {
      const source = step.source;
      return (
        <ChooseStep
          browserView={props.browserView}
          source={source}
          previousChoice={step.previousChoice}
          pending={pending}
          onBack={() => {
            importRun.reset();
            setStep({ kind: "pick" });
          }}
          onImport={(choice) => {
            importRun.mutate(
              {
                sourceId: source.id,
                scanId: choice.scanId,
                domains: choice.domains,
                includeDeviceBound: choice.includeDeviceBound,
              },
              {
                onSuccess: (result) => {
                  // Declined desktop confirmation leaves the checklist open.
                  if (result.status === "cancelled") return;
                  setStep({ kind: "done", source, choice, result });
                },
              },
            );
          }}
        />
      );
    }
    return (
      <DoneStep
        source={step.source}
        result={step.result}
        onRetry={() => {
          importRun.reset();
          setStep({
            kind: "choose",
            source: step.source,
            previousChoice: step.choice,
          });
        }}
        onClose={finish}
      />
    );
  };
  return <FrameContext value={props.frame}>{renderStep()}</FrameContext>;
}

function PickStep(props: {
  readonly browserView: BrowserViewBridge;
  readonly enabled: boolean;
  readonly onPick: (source: LoginImportSource) => void;
}): ReactNode {
  const Frame = use(FrameContext);
  const sources = useLoginImportSourcesQuery({
    browserView: props.browserView,
    enabled: props.enabled,
  });
  const pickFile = useLoginImportPickFile(props.browserView);
  const now = useSampledNow();
  const listed = sources.data ?? [];
  return (
    <>
      <Frame.Header>
        <Frame.Title>Import logins from another browser</Frame.Title>
        <Frame.Description>
          Choose a browser profile. Traycer reads which sites it has logins for;
          nothing is imported until you confirm.
        </Frame.Description>
      </Frame.Header>
      <div className="flex max-h-[min(50vh,22rem)] min-h-0 flex-col gap-1 overflow-y-auto">
        {sources.isPending ? (
          <p className="flex items-center gap-2 py-2 text-muted-foreground">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
            Looking for browsers on this computer
          </p>
        ) : null}
        {sources.isError ? (
          <p className="py-2 text-destructive">
            Couldn't list the browsers on this computer. You can still import a
            cookie file.
          </p>
        ) : null}
        {sources.isSuccess && listed.length === 0 ? (
          <p className="py-2 text-muted-foreground">
            No browser profiles were found on this computer. You can import a
            cookie file instead.
          </p>
        ) : null}
        {groupSourcesByBrowser(listed).map((group) => (
          <section
            key={group.browser}
            aria-labelledby={`login-import-browser-${group.browser}`}
            className="flex flex-col gap-0.5 not-first:mt-2"
          >
            <h3
              id={`login-import-browser-${group.browser}`}
              className="mb-0.5 px-3 font-semibold text-ui-xs tracking-wide text-muted-foreground/70 uppercase"
            >
              {BROWSER_LABELS[group.browser]}
            </h3>
            {group.sources.map((source) => (
              <button
                key={source.id}
                type="button"
                // The heading carries the browser visually; the row's own
                // name keeps it so a screen reader does not hear "Default".
                aria-label={`${BROWSER_LABELS[group.browser]} · ${source.profileLabel}`}
                className="flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-3 py-2 text-left hover:bg-foreground/8 focus-visible:bg-foreground/8 focus-visible:outline-none"
                onClick={() => {
                  props.onPick(source);
                }}
              >
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {source.profileLabel}
                </span>
                {source.lastUsedAt !== null ? (
                  <span className="shrink-0 text-ui-xs text-muted-foreground">
                    {formatRelativeTimestamp(source.lastUsedAt, now)}
                  </span>
                ) : null}
              </button>
            ))}
          </section>
        ))}
      </div>
      <Frame.Footer>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pickFile.isPending}
          onClick={() => {
            pickFile.mutate(undefined, {
              onSuccess: (source) => {
                if (source !== null) props.onPick(source);
              },
            });
          }}
        >
          {pickFile.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <FileUp aria-hidden />
          )}
          Import from a file…
        </Button>
      </Frame.Footer>
    </>
  );
}

interface LoginImportSourceGroup {
  readonly browser: LoginImportBrowser;
  readonly sources: readonly LoginImportSource[];
}

/**
 * One section per browser, in the order the browsers first appear in the
 * (most-recently-used-first) list: the browser whose profile was used last
 * heads the list, and its profiles keep their own recency order under it.
 */
function groupSourcesByBrowser(
  sources: readonly LoginImportSource[],
): readonly LoginImportSourceGroup[] {
  const groups = new Map<LoginImportBrowser, LoginImportSource[]>();
  for (const source of sources) {
    const group = groups.get(source.browser);
    if (group === undefined) groups.set(source.browser, [source]);
    else group.push(source);
  }
  return [...groups].map(([browser, grouped]) => ({
    browser,
    sources: grouped,
  }));
}

function ChooseStep(props: {
  readonly browserView: BrowserViewBridge;
  readonly source: LoginImportSource;
  readonly previousChoice: ImportChoice | null;
  readonly pending: boolean;
  readonly onBack: () => void;
  readonly onImport: (choice: ImportChoice) => void;
}): ReactNode {
  const Frame = use(FrameContext);
  const scan = useLoginImportScanQuery({
    browserView: props.browserView,
    sourceId: props.source.id,
  });
  // Blocked either by a typed desktop refusal or an IPC failure.
  const blocked =
    scan.isError || (scan.isSuccess && scan.data.blocked !== null);
  const renderScan = (): ReactNode => {
    if (scan.isPending) {
      return (
        <p className="flex items-center gap-2 py-2 text-muted-foreground">
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
          Reading which sites have logins
        </p>
      );
    }
    if (scan.isError) return <BlockedExplainer reason="unreadable" />;
    if (scan.data.blocked !== null) {
      return <BlockedExplainer reason={scan.data.blocked} />;
    }
    return (
      <SiteChecklist
        scan={scan.data}
        browser={props.source.browser}
        previousChoice={props.previousChoice}
        pending={props.pending}
        onImport={props.onImport}
        onBack={props.onBack}
      />
    );
  };
  return (
    <>
      <Frame.Header>
        <Frame.Title>
          Choose sites from {BROWSER_LABELS[props.source.browser]} ·{" "}
          {props.source.profileLabel}
        </Frame.Title>
        <Frame.Description>
          Traycer signs its browser into the sites you keep. A site already
          signed in here is replaced by the imported login.
        </Frame.Description>
      </Frame.Header>
      {renderScan()}
      {blocked ? (
        <Frame.Footer>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={props.onBack}
          >
            Back
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void scan.refetch();
            }}
          >
            Try again
          </Button>
        </Frame.Footer>
      ) : null}
    </>
  );
}

/**
 * Carries `scanId` alongside the chosen domains and Google opt-in so the
 * desktop validates against the scan this window showed, not a newer one.
 */
interface ImportChoice {
  readonly scanId: string;
  readonly domains: readonly string[];
  readonly includeDeviceBound: boolean;
}

function SiteChecklist(props: {
  readonly scan: LoginImportScan;
  readonly browser: LoginImportBrowser;
  readonly previousChoice: ImportChoice | null;
  readonly pending: boolean;
  readonly onImport: (choice: ImportChoice) => void;
  readonly onBack: () => void;
}): ReactNode {
  const Frame = use(FrameContext);
  const [filter, setFilter] = useState("");
  // Stores unticked exceptions (sites default to selected); retries seed
  // from `previousChoice` so excluded sites stay excluded.
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(() =>
    untickedFor(props.scan, props.previousChoice),
  );
  // Off by default and not persisted (device-bound Google sessions can end
  // early); preserved across retries of a blocked import.
  const [includeDeviceBound, setIncludeDeviceBound] = useState(
    props.previousChoice !== null && props.previousChoice.includeDeviceBound,
  );
  const deviceBound = new Set(props.scan.excluded.map((site) => site.domain));
  const sites = includeDeviceBound
    ? [...props.scan.sites, ...props.scan.excluded]
    : props.scan.sites;
  const selected = sites.filter((site) => !unticked.has(site.domain));
  const needle = filter.trim().toLowerCase();
  const visible =
    needle.length === 0
      ? sites
      : sites.filter((site) => site.domain.includes(needle));
  const visibleExcluded = includeDeviceBound
    ? []
    : props.scan.excluded.filter(
        (site) => needle.length === 0 || site.domain.includes(needle),
      );
  const toggle = (domain: string, checked: boolean): void => {
    setUnticked((current) => {
      const next = new Set(current);
      if (checked) next.delete(domain);
      else next.add(domain);
      return next;
    });
  };
  return (
    <>
      {props.scan.protectedCookieCount > 0 ? (
        <Notice tone="warning">
          {props.scan.protectedCookieCount}{" "}
          {props.scan.protectedCookieCount === 1 ? "login is" : "logins are"}{" "}
          protected by the browser on Windows and can't be imported. Export them
          with a cookie extension and import the file, or sign in once inside
          Traycer.
        </Notice>
      ) : null}
      {sites.length === 0 && props.scan.excluded.length === 0 ? (
        <p className="py-2 text-muted-foreground">
          This profile has no logins Traycer can import.
        </p>
      ) : (
        <>
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              type="search"
              value={filter}
              placeholder="Filter sites"
              aria-label="Filter sites"
              className="pl-8"
              onChange={(event) => {
                setFilter(event.target.value);
              }}
            />
          </div>
          <div className="flex items-center justify-between text-ui-xs text-muted-foreground">
            <span>
              {selected.length} of {sites.length} sites selected
            </span>
            {/* Frozen with the checkboxes while the import is pending: the
                request has captured its domains, and a list that could still
                change would show a selection the desktop is not acting on. */}
            <span className="flex gap-2">
              <button
                type="button"
                className="underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50"
                disabled={props.pending}
                onClick={() => {
                  setUnticked(new Set());
                }}
              >
                Select all
              </button>
              <button
                type="button"
                className="underline-offset-2 hover:underline disabled:pointer-events-none disabled:opacity-50"
                disabled={props.pending}
                onClick={() => {
                  setUnticked(new Set(sites.map((site) => site.domain)));
                }}
              >
                Select none
              </button>
            </span>
          </div>
          <ul className="flex max-h-[min(40vh,18rem)] min-h-0 flex-col gap-0.5 overflow-y-auto">
            {visible.map((site) => (
              <li key={site.domain}>
                <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-foreground/5">
                  <Checkbox
                    checked={!unticked.has(site.domain)}
                    disabled={props.pending}
                    aria-label={`Import logins for ${site.domain}`}
                    onCheckedChange={(checked) => {
                      toggle(site.domain, checked === true);
                    }}
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-foreground">
                    {site.domain}
                  </span>
                  <span className="shrink-0 text-ui-xs text-muted-foreground">
                    {deviceBound.has(site.domain) ? "device-bound · " : null}
                    {site.cookieCount}{" "}
                    {site.cookieCount === 1 ? "cookie" : "cookies"}
                  </span>
                </label>
              </li>
            ))}
            {visibleExcluded.map((site) => (
              <li key={site.domain}>
                <label className="flex items-center gap-2.5 rounded-md px-2 py-1.5 opacity-60">
                  <Checkbox
                    checked={false}
                    disabled
                    aria-label={`${site.domain} can't be imported`}
                  />
                  <span className="min-w-0 flex-1 truncate font-mono text-foreground">
                    {site.domain}
                  </span>
                  <span className="shrink-0 text-ui-xs text-muted-foreground">
                    device-bound
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {props.scan.excluded.length > 0 ? (
        <DeviceBoundOptIn
          enabled={includeDeviceBound}
          pending={props.pending}
          onChange={(next) => {
            setIncludeDeviceBound(next);
            // Opting in ticks all Google rows; opting out clears their
            // unticks so a later opt-in starts clean.
            setUnticked((current) => {
              const rest = [...current].filter(
                (domain) => !deviceBound.has(domain),
              );
              return new Set(rest);
            });
          }}
        />
      ) : null}
      <LeftOutNotes scan={props.scan} />
      <UnlockExplainer
        unlock={unlockForSelection(selected)}
        browser={props.browser}
      />
      <Frame.Footer>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.pending}
          onClick={props.onBack}
        >
          Back
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={props.pending || selected.length === 0}
          onClick={() => {
            props.onImport({
              scanId: props.scan.scanId,
              domains: selected.map((site) => site.domain),
              includeDeviceBound,
            });
          }}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Import {selected.length} {selected.length === 1 ? "site" : "sites"}
        </Button>
      </Frame.Footer>
    </>
  );
}

/**
 * Opt-in toggle for Google device-bound sessions (off by default, never
 * persisted because the device key cannot be copied and sessions may end on
 * Google's next check). Keep the warning beside the switch because some
 * sessions may work briefly before that check.
 */
function DeviceBoundOptIn(props: {
  readonly enabled: boolean;
  readonly pending: boolean;
  readonly onChange: (next: boolean) => void;
}): ReactNode {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3 text-ui-sm">
        <span className="text-foreground">Import Google logins anyway</span>
        <Switch
          checked={props.enabled}
          disabled={props.pending}
          aria-label="Import Google logins anyway"
          onCheckedChange={props.onChange}
        />
      </div>
      {props.enabled ? (
        <Notice tone="warning">
          Google binds sign-ins to the device they were made on. An imported
          Google login can stop working at any moment, and may also sign you out
          of Google in the browser it came from. If it does, sign in to Google
          inside Traycer instead.
        </Notice>
      ) : (
        <p className="text-ui-xs text-muted-foreground">
          Google accounts are left out: Google binds sign-ins to the device they
          were made on. Sign in to Google inside Traycer once, or import them
          anyway and accept that they can stop working.
        </p>
      )}
    </div>
  );
}

/** Embedded and unreadable cookie counts (Windows warnings sit above). */
function LeftOutNotes(props: { readonly scan: LoginImportScan }): ReactNode {
  const partitioned = props.scan.partitionedCookieCount;
  const unreadable = props.scan.unreadableCookieCount;
  return (
    <>
      {partitioned > 0 ? (
        <p className="text-ui-xs text-muted-foreground">
          {partitioned} {partitioned === 1 ? "cookie" : "cookies"} scoped to
          embedded contexts {partitioned === 1 ? "is" : "are"} left out.
        </p>
      ) : null}
      {unreadable > 0 ? (
        <p className="text-ui-xs text-muted-foreground">
          {unreadable} {unreadable === 1 ? "record" : "records"} in this profile
          couldn't be read and {unreadable === 1 ? "is" : "are"} left out.
        </p>
      ) : null}
    </>
  );
}

/**
 * On retry, untick every site in the current scan outside the previous
 * selection, including new sites. Only consider Google rows if the previous
 * choice included them so a fresh opt-in still selects all of them.
 */
function untickedFor(
  scan: LoginImportScan,
  previousChoice: ImportChoice | null,
): ReadonlySet<string> {
  if (previousChoice === null) return new Set();
  const chosen = new Set(previousChoice.domains);
  const listed = previousChoice.includeDeviceBound
    ? [...scan.sites, ...scan.excluded]
    : scan.sites;
  return new Set(
    listed.map((site) => site.domain).filter((domain) => !chosen.has(domain)),
  );
}

/** Only selected sites can trigger a prompt, even if others need a key. */
function unlockForSelection(
  selected: readonly { readonly unlock: LoginImportUnlock | null }[],
): LoginImportUnlock | null {
  for (const site of selected) {
    if (site.unlock !== null) return site.unlock;
  }
  return null;
}

/**
 * Which OS prompt the Import click raises, said BEFORE it fires. Windows'
 * DPAPI unseals silently, so there is nothing to warn about there.
 */
function UnlockExplainer(props: {
  readonly unlock: LoginImportUnlock | null;
  readonly browser: LoginImportBrowser;
}): ReactNode {
  if (props.unlock === "macos-keychain") {
    return (
      <Notice tone="info">
        macOS will ask whether "security" may read{" "}
        {BROWSER_LABELS[props.browser]}'s key from your keychain. Click{" "}
        <span className="font-medium">Allow</span>, not Always Allow.
      </Notice>
    );
  }
  if (props.unlock === "linux-keyring") {
    return (
      <Notice tone="info">
        Your keyring may ask to be unlocked so Traycer can read{" "}
        {BROWSER_LABELS[props.browser]}'s key.
      </Notice>
    );
  }
  return null;
}

/** A surface with its own Continue action can pass null for `onClose`. */
function DoneStep(props: {
  readonly source: LoginImportSource;
  readonly result: LoginImportOutcome;
  readonly onRetry: () => void;
  readonly onClose: (() => void) | null;
}): ReactNode {
  const Frame = use(FrameContext);
  const result = props.result;
  if (result.status === "blocked") {
    return (
      <>
        <Frame.Header>
          <Frame.Title>
            {result.reason === "incomplete"
              ? "The import stopped part-way"
              : "Nothing was imported"}
          </Frame.Title>
        </Frame.Header>
        <BlockedExplainer reason={result.reason} />
        <Frame.Footer>
          {props.onClose === null ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={props.onClose}
            >
              Close
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onRetry}
          >
            Try again
          </Button>
        </Frame.Footer>
      </>
    );
  }
  return (
    <>
      <Frame.Header>
        <Frame.Title>Logins imported</Frame.Title>
        <Frame.Description>{describeImported(result)}</Frame.Description>
      </Frame.Header>
      <ul className="flex flex-col gap-1 text-muted-foreground">
        <li>{describePush(result.notifiedHosts)}</li>
        <li>Reload open browser tabs to use the imported logins.</li>
        {result.skippedInvalid > 0 ? (
          <li>
            {result.skippedInvalid}{" "}
            {result.skippedInvalid === 1 ? "cookie" : "cookies"} couldn't be
            written and {result.skippedInvalid === 1 ? "was" : "were"} left out.
          </li>
        ) : null}
      </ul>
      {props.onClose === null ? null : (
        <Frame.Footer>
          <Button type="button" size="sm" onClick={props.onClose}>
            Done
          </Button>
        </Frame.Footer>
      )}
    </>
  );
}

function describeImported(
  result: Extract<LoginImportResult, { readonly status: "imported" }>,
): string {
  const sites = `${result.importedSites} ${result.importedSites === 1 ? "site" : "sites"}`;
  const cookies = `${result.importedCookies} ${result.importedCookies === 1 ? "cookie" : "cookies"}`;
  const replaced =
    result.replacedSites > 0
      ? `, replacing the logins this computer already had for ${result.replacedSites} of them`
      : "";
  return `Signed in to ${sites} on this computer (${cookies})${replaced}.`;
}

/**
 * Counts hosts that ACKed the opportunistic jar push; zero is normal when no
 * host has a live browser stream (hosts pick it up on next capture).
 */
function describePush(notifiedHosts: number): string {
  if (notifiedHosts === 0) {
    return "Saved on this computer. Hosts pick it up at the next capture.";
  }
  const hosts = `${notifiedHosts} ${notifiedHosts === 1 ? "host" : "hosts"}`;
  return `Sent to ${hosts}. Hosts apply it when they next open a browser session.`;
}

/**
 * Actionable explainer per failure reason. Full Disk Access uses a dedicated
 * `RunnerHost` method (generic external links only open http/https), after
 * the denied scan causes macOS to list Traycer in the pane.
 */
function BlockedExplainer(props: {
  readonly reason:
    | LoginImportBlocked
    | "keychain-denied"
    | "saved-logins-off"
    | "incomplete";
}): ReactNode {
  const openFullDiskAccess = useRunnerOpenFullDiskAccessSettings();
  switch (props.reason) {
    case "needs-full-disk-access":
      return (
        <Notice tone="warning">
          <p>
            Safari's cookies are protected by macOS. Grant Traycer Full Disk
            Access under System Settings › Privacy &amp; Security, then try
            again. If Traycer isn't listed, add it with the + button.
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="mt-2"
            disabled={openFullDiskAccess.isPending}
            onClick={() => {
              openFullDiskAccess.mutate();
            }}
          >
            Open Full Disk Access settings
          </Button>
        </Notice>
      );
    case "browser-locked":
      return (
        <Notice tone="warning">
          The browser is holding its cookie database. Quit it fully - it keeps
          running in the background after its last window closes - and try
          again.
        </Notice>
      );
    case "keyring-unavailable":
      return (
        <Notice tone="warning">
          The browser's encryption key isn't available in this computer's
          keyring, so its cookies can't be decrypted. Export them with a cookie
          extension and import the file instead.
        </Notice>
      );
    case "keychain-denied":
      return (
        <Notice tone="warning">
          macOS didn't let Traycer read the browser's key. Try again and click
          Allow in the Keychain prompt.
        </Notice>
      );
    case "saved-logins-off":
      return (
        <Notice tone="warning">
          Turn on "Save website sessions on this computer" first; imported
          logins go into the saved jar.
        </Notice>
      );
    case "unreadable":
      return (
        <Notice tone="warning">
          Traycer couldn't read this source. Try another profile, or export the
          cookies with an extension and import the file.
        </Notice>
      );
    case "source-changed":
      return (
        <Notice tone="warning">
          This profile's cookies changed after Traycer read them, and importing
          them now would need a keystore you weren't told about. Nothing was
          imported; try again to read the profile afresh.
        </Notice>
      );
    case "file-too-large":
      return (
        <Notice tone="warning">
          This source is larger than Traycer reads in one go. A cookie export is
          normally a few kilobytes; check that you picked the right file, or
          export only the sites you need and import that.
        </Notice>
      );
    case "profile-too-large":
      return (
        <Notice tone="warning">
          This profile's cookie database is far larger than a browser normally
          keeps, so Traycer won't read it. Clear old cookies in that browser and
          try again, or export the sites you need with a cookie extension and
          import the file.
        </Notice>
      );
    case "incomplete":
      return (
        <Notice tone="warning">
          Traycer stopped before every site was written. The logins it did
          import are kept on this computer; import again to finish the rest.
        </Notice>
      );
    case "too-many-sites":
      return (
        <Notice tone="warning">
          That is more sites than Traycer can replace in one go. Choose fewer
          sites and import the rest in another pass.
        </Notice>
      );
    default: {
      const unhandled: never = props.reason;
      return unhandled;
    }
  }
}

function Notice(props: {
  readonly tone: "info" | "warning";
  readonly children: ReactNode;
}): ReactNode {
  // `note`, whatever the tone: these are part of the step's content, present
  // as it renders, so an assertive live region would interrupt a screen
  // reader mid-flow - and re-announce the Google warning on every toggle.
  return (
    <div
      role="note"
      className={cn(
        "flex items-start gap-2 rounded-md px-3 py-2 text-ui-sm",
        props.tone === "warning"
          ? "bg-warning/10 text-foreground"
          : "bg-foreground/5 text-muted-foreground",
      )}
    >
      {props.tone === "warning" ? (
        <AlertTriangle
          className="mt-0.5 size-4 shrink-0 text-warning"
          aria-hidden
        />
      ) : null}
      <div className="min-w-0 flex-1">{props.children}</div>
    </div>
  );
}
