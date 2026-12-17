import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Info, Plus, TriangleAlert, Trash2 } from "lucide-react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliCandidate,
  type ProviderCliState,
  type ProviderManagedInstallState,
  type ProviderManagedLine,
  type ProviderNextRunBinary,
  type ProvidersDetectVersionResponse,
  type ProviderSelection,
} from "@traycer/protocol/host/provider-schemas";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FilePathTooltip } from "@/components/file-path-tooltip";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useProvidersSetSelection } from "@/hooks/providers/use-providers-set-selection-mutation";
import { useProvidersAddCustomPath } from "@/hooks/providers/use-providers-add-custom-path-mutation";
import { useProvidersRemoveCustomPath } from "@/hooks/providers/use-providers-remove-custom-path-mutation";
import { useProvidersDetectVersion } from "@/hooks/providers/use-providers-detect-version-query";
import { useProvidersEnsurePack } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { providersSetSelectionMovesChats } from "@/lib/chat/opencode-line";
import {
  providerPackBlocksExecution,
  providerPackPreparingForProvider,
  providerPackRetryable,
  type ProviderPackPreparing,
} from "@/components/providers/provider-pack-readiness";
import { providerHostBlockLabel } from "@/components/providers/provider-signin-availability";
import { useOpenLink } from "@/lib/links/open-link";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { cn } from "@/lib/utils";
import {
  ARIA_DISABLED_TRIGGER_CLASS,
  resolveDisabledPresentation,
} from "@/lib/disabled-presentation";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import { ProviderPackVersionManagerPanel } from "./provider-pack-version-manager-panel";
import {
  ANTIGRAVITY_CLI_MIN_VERSION,
  antigravityCliCustomPathHeldReason,
  isBelowAntigravityCliMinVersion,
  providerCustomCliPathHeldReason,
  useAntigravityCliPickerSupport,
} from "./provider-cli-path-support";
import { useProviderPackVersionManagerSupport } from "./provider-pack-version-manager-capability";
import {
  managedInstallFailureMessage,
  managedVersionsUnavailableMessage,
} from "./provider-pack-version-manager-model";

type ProviderId = ProviderCliState["providerId"];

// ONE grid for the whole table, with the header and every row joining it via
// `grid-cols-subgrid`. This used to be the same template applied SEPARATELY to
// the header and to each row, which are sibling grids - so the Version track
// resolved against each row's own content and no two rows agreed where the
// column started.
//
// The Version track is deliberately NOT content-sized. It was
// `minmax(5.5rem,auto)`, and once the header and rows shared one grid, `auto`
// meant ANY row's content could resize the column for EVERY row: clicking
// Retry swapped that cell to a progress bar and the whole table reflowed. The
// `0.2fr` max keeps it fluid (it grows with the dialog, per the repo's
// no-fixed-layout-widths rule) while making it impossible for cell content to
// size it - the property that makes the table hold still.
//
// The floor is `0`, not the `5.5rem` a `v0.147.0` wants before it truncates.
// A rem floor is a fixed layout width: combined with the other tracks and the
// cell padding it stops the grid shrinking with its viewport-sized container,
// so a narrow settings dialog overflows horizontally instead of truncating.
// The cell already truncates, which is the graceful answer at that width.
//
// The row wrapper still has to be a real box (borders, hover, dimming), which
// is why this is subgrid and not `display: contents`.
const TABLE_GRID =
  "grid grid-cols-[2.25rem_minmax(0,1fr)_minmax(0,0.2fr)_2.25rem]";
const TABLE_ROW = "col-span-4 grid grid-cols-subgrid items-center";
// Every cell in every row and in the header uses the SAME horizontal padding,
// so the Version header's right edge lands exactly on each row's version. The
// header used `p-2` against the rows' `p-2.5` and was 2px out.
const TABLE_CELL_X = "px-2.5";

/**
 * Which OTHER provider's CLI candidates this one falls back to when its own
 * list is empty, because the two resolve to the same binary on disk (host:
 * `baseBinaryName`/`providerSubdir` map traycer and openrouter onto opencode).
 * `null` for a provider that owns its binary.
 *
 * Exhaustive rather than the `traycer || openrouter` id test it replaces:
 * the pair was correct, but a provider added without an entry here silently
 * inherited "owns its own binary", which for the next opencode-family member
 * is an empty CLI table with a working binary sitting one row away. The
 * compiler now asks.
 *
 * A borrowed row is only ever a shortcut to the same absolute path - selecting
 * one writes a `custom` selection into THIS provider's own overrides, so
 * nothing here is shared state.
 */
const SHARED_CLI_CANDIDATE_SOURCE: Record<ProviderId, ProviderId | null> = {
  "claude-code": null,
  codex: null,
  opencode: null,
  cursor: null,
  traycer: "opencode",
  openrouter: "opencode",
  huggingface: "opencode",
  grok: null,
  qwen: null,
  kiro: null,
  droid: null,
  kimi: null,
  copilot: null,
  kilocode: null,
  amp: null,
  devin: null,
  pi: null,
  hermes: null,
  omp: null,
  // Reasonix ships its own self-contained binary (six prebuilt targets), so it
  // borrows nobody's.
  reasonix: null,
  // Antigravity runs its own `agy` CLI (`antigravity-cli` pack, PATH `agy`, or
  // custom `agy` binary; legacy `agy_acp_server` on older or team hosts), so it
  // borrows nobody's either.
  antigravity: null,
  // Command Code runs its own `cmd` binary (`cmdc` on Windows).
  commandcode: null,
};

/**
 * Where to send a user whose provider ships no Traycer-managed binary and has
 * none on this machine. `null` means "no install page we can point at" - the
 * empty state still explains itself, it just has no link.
 *
 * Exhaustive rather than the `providerId === "hermes"` test it replaces. That
 * test was the second of the two registration points `adding-a-harness.md`
 * warns about (the first being the host's `PROVIDERS_WITHOUT_BUNDLED_BINARY`):
 * they happened to agree while hermes was the only member, and the moment amp
 * and cursor joined the host set they stopped agreeing. The empty state is now
 * driven by the CANDIDATE LIST itself - the host omits the bundled row for
 * exactly the providers in that set - and this map only supplies the link.
 */
const PROVIDER_INSTALL_GUIDE_URL: Record<ProviderId, string | null> = {
  "claude-code": null,
  codex: null,
  opencode: null,
  // No entry: no cursor-agent install page is referenced anywhere in this repo
  // and one has not been verified, so this stays null rather than shipping a
  // guessed URL that 404s from a screen a stuck user was sent to.
  cursor: null,
  traycer: null,
  openrouter: null,
  // Borrows OpenCode's binary (see `SHARED_CLI_CANDIDATE_SOURCE`), so there is
  // no Hugging-Face-specific install page to send anyone to.
  huggingface: null,
  grok: null,
  qwen: null,
  kiro: null,
  droid: null,
  kimi: null,
  copilot: null,
  kilocode: null,
  // The one URL `@ampcode/cli`'s own README publishes.
  amp: "https://ampcode.com/manual",
  devin: null,
  pi: null,
  hermes:
    "https://hermes-agent.nousresearch.com/docs/getting-started/installation",
  omp: null,
  // Reasonix IS bundled, so this empty state is not its normal path - it only
  // appears if the managed binary is missing on this machine. Left null rather
  // than shipping an unverified upstream install page for that edge.
  reasonix: null,
  // Antigravity's empty state is an edge: a missing managed pack or an older
  // host that still excludes Intel macOS. Keep the install guide for hosts
  // that cannot offer a managed candidate.
  antigravity: "https://antigravity.google/docs/ide/extensions",
  // Command Code is never bundled: Traycer finds the user's own install on
  // PATH, like Hermes. Not found is therefore this provider's normal first
  // state, and the quickstart is the page that installs it.
  commandcode: "https://commandcode.ai/docs/quickstart",
};

interface ProviderCandidateConfig {
  readonly selected: ProviderSelection;
  readonly candidates: readonly ProviderCliCandidate[];
}

type VersionManagerPanelData =
  | {
      readonly kind: "panel";
      readonly packId: string;
      readonly packDisplayName: string;
      readonly managedVersions: NonNullable<
        ProviderCliState["managedVersions"]
      >;
      readonly refusedVersions: NonNullable<
        ProviderCliState["macosRequirement"]
      >["refusedVersions"];
      readonly runningMacos: string | null;
    }
  | {
      readonly kind: "unavailable";
      readonly packId: string;
      readonly packDisplayName: string;
      readonly message: string;
    };

function candidateConfigForProvider(
  state: ProviderCliState,
  providers: readonly ProviderCliState[],
): ProviderCandidateConfig {
  const sourceId = SHARED_CLI_CANDIDATE_SOURCE[state.providerId];
  if (sourceId === null || state.candidates.length > 0) {
    return { selected: state.selected, candidates: state.candidates };
  }

  const source = providers.find((provider) => provider.providerId === sourceId);
  return {
    selected: state.selected,
    candidates: source?.candidates ?? state.candidates,
  };
}

/**
 * Three outcomes, not two.
 *
 * `null` still means HIDE, but it now means only one thing: this provider has
 * no managed pack, so there is nothing to manage and nothing to explain.
 * Every other way the panel can fail to appear returns `unavailable` and gets
 * rendered as a sentence. Silently hiding those was the reported bug - a
 * settings tab with no control and no reason reads as "this feature does not
 * exist on my machine".
 */
function versionManagerPanelDataFor(args: {
  readonly hostId: string | null;
  readonly supportsVersionManager: boolean | null;
  readonly packId: ProviderCliState["packId"];
  readonly managedVersions: ProviderCliState["managedVersions"];
  readonly managedVersionsUnavailable: ProviderCliState["managedVersionsUnavailable"];
  readonly macosRequirement: ProviderCliState["macosRequirement"];
}): VersionManagerPanelData | null {
  // No host is the second case that still HIDES rather than explains. Every
  // reason below is a statement about a host; with none bound there is nothing
  // true to say, and the capability read is null for a null hostId - so
  // explaining here would confidently report "your host is too old" about a
  // host that does not exist.
  if (args.hostId === null) return null;
  if (args.packId === null || args.packId === undefined) return null;
  // A pack can back several providers. Its manager must retain the
  // shared-store name rather than inheriting whichever provider row
  // happened to open it (for example, `opencode CLI`, not `OpenRouter CLI`).
  const packDisplayName = `${args.packId} CLI`;
  // Null is "not answered yet", not "unsupported" - treat only an explicit
  // false as a capability refusal, so a first paint does not flash a
  // "your host is too old" line at a host that supports it perfectly.
  if (args.supportsVersionManager === false) {
    return {
      kind: "unavailable",
      packId: args.packId,
      packDisplayName,
      message: managedVersionsUnavailableMessage("host-unsupported"),
    };
  }
  if (args.managedVersions === null || args.managedVersions === undefined) {
    const unavailable = args.managedVersionsUnavailable;
    if (unavailable === null || unavailable === undefined) return null;
    return {
      kind: "unavailable",
      packId: args.packId,
      packDisplayName,
      message: managedVersionsUnavailableMessage(unavailable.reason),
    };
  }
  return {
    kind: "panel",
    packId: args.packId,
    packDisplayName,
    managedVersions: args.managedVersions,
    refusedVersions: args.macosRequirement?.refusedVersions ?? [],
    runningMacos: args.macosRequirement?.runningMacos ?? null,
  };
}

/**
 * The Managed line a plain `{ kind: "bundled" }` selection means on a host that
 * offers more than one ("Managed, Traycer's default"). Every selection stored
 * before the line existed is plain, so this is also the row those users see
 * selected.
 */
const DEFAULT_MANAGED_LINE: OpencodeLine = 2;

/**
 * One Managed row per line, for a provider whose host lists `managedLines`
 * (OpenCode): each line is its own pack, so each row carries its own install
 * state, its own pack-preparing derivation and its own version menu. The
 * default line comes first.
 */
type ManagedLineRow = {
  readonly line: OpencodeLine;
  readonly candidate: ProviderCliCandidate;
  readonly managedInstallState: ProviderManagedInstallState | null;
  readonly packPreparing: ProviderPackPreparing | null;
  readonly versionMenu: VersionManagerPanelData | null;
};

function managedLineRowsFor(args: {
  readonly state: ProviderCliState;
  readonly hostId: string | null;
  readonly supportsVersionManager: boolean | null;
  readonly packVersionMenu: boolean;
}): readonly ManagedLineRow[] {
  const lines: readonly ProviderManagedLine[] = args.state.managedLines ?? [];
  return lines
    .toSorted((left, right) => right.line - left.line)
    .map((entry) => ({
      line: entry.line,
      candidate: entry.candidate,
      managedInstallState: entry.managedInstallState,
      packPreparing: providerPackPreparingForProvider({
        ...args.state,
        selected: { kind: "bundled", line: entry.line },
      }),
      versionMenu: args.packVersionMenu
        ? versionManagerPanelDataFor({
            hostId: args.hostId,
            supportsVersionManager: args.supportsVersionManager,
            packId: entry.packId,
            managedVersions: entry.managedVersions,
            managedVersionsUnavailable: entry.managedVersionsUnavailable,
            // The provider-level macOS verdict describes the provider's own
            // pack, which is line 1's.
            macosRequirement:
              entry.line === 1 ? args.state.macosRequirement : null,
          })
        : null,
    }));
}

function isManagedLineSelected(
  selection: ProviderSelection,
  line: OpencodeLine,
): boolean {
  return (
    selection.kind === "bundled" &&
    (selection.line ?? DEFAULT_MANAGED_LINE) === line
  );
}

/**
 * How a pick behaves on this provider's rows: `linesMoveChats` where the host's
 * `providers.setSelection` is at 2.3 and the provider shows Managed lines
 * (OpenCode), and the row's `chatsFollow`.
 */
type ManagedPickMode = {
  readonly linesMoveChats: boolean;
  readonly chatsFollow: boolean;
};

/**
 * Whether existing chats follow the saved selection: the host says they do
 * (`chatsFollow`), and the selection names something to follow. A plain
 * Managed selection names no line, so it is never followed.
 */
function selectionFollowed(
  selection: ProviderSelection,
  chatsFollow: boolean,
): boolean {
  return (
    chatsFollow &&
    !(selection.kind === "bundled" && selection.line === undefined)
  );
}

/** Whether `selection` is exactly what picking `row` saves. */
function selectionIsRow(
  selection: ProviderSelection,
  row: ProviderSelection,
): boolean {
  switch (selection.kind) {
    case "bundled":
      return row.kind === "bundled" && row.line === selection.line;
    case "path":
      return row.kind === "path";
    case "custom":
      return row.kind === "custom" && row.path === selection.path;
  }
}

/**
 * Whether a row's radio is checked where a pick moves existing chats: only the
 * followed selection's row. A plain selection, or one an older client saved,
 * checks no row, so any pick is a change that saves a followed selection.
 */
function isFollowedRow(
  selection: ProviderSelection,
  row: ProviderSelection,
  chatsFollow: boolean,
): boolean {
  return (
    selectionFollowed(selection, chatsFollow) && selectionIsRow(selection, row)
  );
}

/** The caption under the Managed rows. */
function managedLinesCaption(
  selection: ProviderSelection,
  managedPick: ManagedPickMode,
): string {
  if (!managedPick.linesMoveChats) {
    return "New agents use the Managed line you pick; existing agents keep the line they started on.";
  }
  if (selectionFollowed(selection, managedPick.chatsFollow)) {
    return "Your agents use the line you pick, including existing ones from their next message.";
  }
  switch (selection.kind) {
    case "bundled":
      return `New agents use Managed ${String(selection.line ?? DEFAULT_MANAGED_LINE)}.x until you pick one.`;
    case "path":
      return "New agents use the OpenCode on your PATH until you pick one.";
    case "custom":
      return `New agents use ${selection.path} until you pick one.`;
  }
}

/**
 * What the candidate area shows: the table, or one of the two empty states.
 *
 * A plain function rather than nested ternaries in the JSX — the three-way
 * choice reads as a rule here, and the table branch is long enough that a
 * reader arriving at its `)` should not have to reconstruct which of two
 * conditions got them there.
 *
 * `adding` forces the table because that is where the custom-path input lives:
 * a user who opened it must still be able to type, whatever the probe says.
 */
type CandidateArea = "probing" | "missing" | "table";

function candidateAreaFor(args: {
  readonly adding: boolean;
  readonly probePending: boolean;
  readonly candidateCount: number;
}): CandidateArea {
  if (args.adding || args.candidateCount > 0) return "table";
  return args.probePending ? "probing" : "missing";
}

/**
 * Once the host's PATH probe settles, an empty candidate list means
 * "nothing runnable was found on this machine", not "nothing detected yet": the host only omits the bundled row for the
 * providers it ships no binary for (`PROVIDERS_WITHOUT_BUNDLED_BINARY`), and
 * for everyone else the row is always present even when unavailable. So a settled
 * empty table is a terminal state that owes the user a sentence and, where one
 * exists, a link - not a bare header with no rows under it.
 *
 * This used to be hermes-only, by id. Amp and cursor joined the host's set
 * (their SDKs spawn their own copies, so Traycer vendors neither) and would
 * otherwise have rendered that bare table - which for amp is exactly the dead
 * end this whole change is about: MCP add/remove/auth silently gone, and the
 * one screen that could explain it saying nothing.
 *
 * Extracted for the same reason as `CandidateNotices`: it keeps the section
 * below orchestration, and keeps this anchor's RunnerHost branch out of that
 * component's complexity budget.
 */
function CandidateEmptyArea({
  area,
  providerId,
  customPathSupported,
}: {
  readonly area: Exclude<CandidateArea, "table">;
  readonly providerId: ProviderId;
  readonly customPathSupported: boolean;
}): ReactNode {
  if (area === "probing") {
    return (
      <CliBinaryProbePendingNotice
        providerLabel={PROVIDER_DISPLAY_NAMES[providerId]}
      />
    );
  }
  return (
    <CliBinaryMissingNotice
      providerLabel={PROVIDER_DISPLAY_NAMES[providerId]}
      installGuideUrl={PROVIDER_INSTALL_GUIDE_URL[providerId]}
      customPathSupported={customPathSupported}
    />
  );
}

/**
 * Shown INSTEAD of the missing-binary notice while the host's PATH probe is
 * still in flight and has turned up nothing yet.
 *
 * Deliberately says nothing about installing: at this point we do not know
 * whether a binary exists, and the missing notice's advice ("install it, or
 * add its path below") is wrong often enough — every PATH-only provider on a
 * cold open — that showing it early is worse than showing nothing.
 */
function CliBinaryProbePendingNotice({
  providerLabel,
}: {
  readonly providerLabel: string;
}): ReactNode {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-foreground/2 p-3 text-ui-sm text-muted-foreground">
      <MutedAgentSpinner />
      Looking for the {providerLabel} CLI…
    </div>
  );
}

function CliBinaryMissingNotice({
  providerLabel,
  installGuideUrl,
  customPathSupported,
}: {
  readonly providerLabel: string;
  readonly installGuideUrl: string | null;
  readonly customPathSupported: boolean;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <div className="rounded-lg border border-border/60 bg-foreground/2 p-3 text-ui-sm text-muted-foreground">
      <p>
        No {providerLabel} CLI was found on this computer, and Traycer ships no
        bundled copy of it.{" "}
        {customPathSupported
          ? "Install it, or add its path below."
          : "Install it."}
      </p>
      {installGuideUrl === null ? null : (
        <a
          href={installGuideUrl}
          onClick={(event) => {
            // The app owns every URL egress (A6); the `href` stays for anchor
            // semantics only.
            // oxlint-disable-next-line react-doctor/no-prevent-default -- `openLink` owns the open, not renderer navigation.
            event.preventDefault();
            void openLink(installGuideUrl, "docs", null);
          }}
          className="mt-1 inline-flex text-ui-xs font-medium text-primary transition-colors hover:text-primary/80 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 rounded"
        >
          {providerLabel} installation guide
        </a>
      )}
    </div>
  );
}

function resolveCliPickerCapabilities(
  state: ProviderCliState,
  hostSupportsCliPicker: boolean,
): {
  readonly antigravityCliActive: boolean;
  readonly customPathHeldReason: string | null;
  readonly customPathSupported: boolean;
  readonly retryPackRequest: {
    readonly providerId: ProviderId;
    readonly pack?: string;
  };
} {
  const providerId = state.providerId;
  const isServerPackTable =
    providerId === "antigravity" && state.antigravityCliPicker !== true;
  const antigravityCliActive =
    providerId === "antigravity" && hostSupportsCliPicker && !isServerPackTable;
  const customPathHeldReason =
    providerId === "antigravity"
      ? antigravityCliCustomPathHeldReason({
          hostSupportsCliPicker,
          isServerPackTable,
        })
      : providerCustomCliPathHeldReason(providerId);
  return {
    antigravityCliActive,
    customPathHeldReason,
    customPathSupported: customPathHeldReason === null,
    retryPackRequest: antigravityCliActive
      ? { providerId, pack: "antigravity-cli" }
      : { providerId },
  };
}

/**
 * The CLI-path-management subsection of `ProviderDetail` (binary
 * selection table + "Add custom path" flow), extracted so the panel stays
 * orchestration.
 *
 * Renders for EVERY provider. It used to bail out for cursor and amp via
 * `hidesCliCandidates`, on the premise that an SDK-driven provider has no CLI
 * binary the user could pick. Both of them spawn the Traycer-resolved binary
 * for their MCP write verbs (`runAmpCliCapture`, `runCursorMcpCli`), so this
 * table was never decorative for them - it is the only control over the binary
 * those verbs use, and the only way to supply one when none is on PATH.
 */
export function ProviderCliCandidatesSection({
  state,
  providers,
  hostId,
  packVersionMenu,
}: {
  readonly state: ProviderCliState;
  readonly providers: readonly ProviderCliState[];
  readonly hostId: string | null;
  /**
   * False where an environment holds the pack's version: the computer
   * refuses a pin or auto-download change there, and the environment's own
   * pack setting is the control.
   */
  readonly packVersionMenu: boolean;
}): ReactNode {
  const providerId = state.providerId;
  const cliConfig = candidateConfigForProvider(state, providers);
  const radioName = useId();
  const [adding, setAdding] = useState(false);
  const [draftPath, setDraftPath] = useState("");
  // The version manager's RPCs are all non-floor, so support is a real
  // per-host question. Read THREE-VALUED: `useHostSupportsMethod` collapses
  // "not answered yet" into `false`, which this surface can no longer use -
  // it now renders a reason rather than hiding, and would confidently tell a
  // perfectly capable host it is too old for the moments before its handshake
  // lands.
  const canEdit = useCanEditConfiguration();
  const supportsVersionManager = useProviderPackVersionManagerSupport(hostId);
  const {
    antigravityCliActive,
    customPathHeldReason,
    customPathSupported,
    retryPackRequest,
  } = resolveCliPickerCapabilities(
    state,
    useAntigravityCliPickerSupport(hostId),
  );
  const effectiveAdding = canEdit && adding && customPathSupported;
  const setSelectionMovesChats = providersSetSelectionMovesChats(
    useHostMethodSchemaVersion(hostId, "providers.setSelection"),
  );
  const focusDraftInput = useCallback((node: HTMLInputElement | null): void => {
    node?.focus();
  }, []);

  const setSelection = useProvidersSetSelection();
  const ensurePack = useProvidersEnsurePack(undefined);
  const addCustom = useProvidersAddCustomPath();
  const removeCustom = useProvidersRemoveCustomPath();
  // Debounce so we don't spawn a `<bin> --version` probe on every keystroke.
  const debouncedPath = useDebouncedValue(draftPath.trim(), 250);
  const probe = useProvidersDetectVersion({
    candidatePath: debouncedPath,
    providerId,
    enabled: effectiveAdding && debouncedPath.length > 0,
  });

  const onSelect = (selection: ProviderSelection): void => {
    if (!canEdit || setSelection.isPending) return;
    if (selection.kind === "custom" && !customPathSupported) return;
    setSelection.mutate({ providerId, selection });
  };

  const onSaveCustom = (): void => {
    if (!canEdit || !customPathSupported) return;
    const trimmed = draftPath.trim();
    if (trimmed.length === 0 || addCustom.isPending) return;
    addCustom.mutate(
      { providerId, path: trimmed },
      {
        onSuccess: () => {
          setAdding(false);
          setDraftPath("");
        },
      },
    );
  };

  // Normalize once: an old host's payload leaves the key genuinely absent
  // (`undefined`), which reads identically to an explicit `null` everywhere
  // below.
  const managedInstallState = state.managedInstallState ?? null;
  // Derived from the WHOLE row, which is the only place the fallback
  // candidates live - the point of `providerPackPreparingForProvider` taking a
  // provider rather than a state. This section used to build its own
  // `ProviderPackPreparing` at the two render sites with `fallbackRunnable:
  // false` written in, on the argument that Settings shows the pack's lifecycle
  // and not whether the provider can run. Those are the same object: every
  // label and every colour in this module reads that field, so hardcoding it
  // did not scope the display - it asserted "nothing runs" about a provider
  // that may be running from PATH right now. On an offline first launch that is
  // a red row and a blocking "Setup failed" for every pin-carrying provider on
  // the machine, at the moment the user is least able to tell it is wrong.
  const packPreparing = providerPackPreparingForProvider(state);
  const versionManagerData = packVersionMenu
    ? versionManagerPanelDataFor({
        hostId,
        supportsVersionManager,
        packId: state.packId,
        managedVersions: state.managedVersions,
        managedVersionsUnavailable: state.managedVersionsUnavailable,
        macosRequirement: state.macosRequirement,
      })
    : null;
  // `availabilityPending` means the host's shell/PATH probe is still running,
  // and the protocol is explicit that `candidates` must not be trusted until
  // it settles ("A pending row always carries `available: false` semantically"
  // — provider-schemas). An empty interim list is therefore not evidence of
  // absence: for the PATH-only providers (amp, cursor) this pane would tell
  // people to install a binary the in-flight probe is about to find, and offer
  // an install guide for a CLI they already have.
  const managedLines = managedLineRowsFor({
    state,
    hostId,
    supportsVersionManager,
    packVersionMenu,
  });
  const managedPick: ManagedPickMode = {
    linesMoveChats: setSelectionMovesChats && managedLines.length > 0,
    chatsFollow: state.chatsFollow === true,
  };
  const candidateArea = candidateAreaFor({
    adding: effectiveAdding,
    probePending: state.availabilityPending,
    candidateCount: cliConfig.candidates.length,
  });

  const canAddCustomPath = canEdit && customPathSupported;

  return (
    <>
      <CandidateAreaContent
        area={candidateArea}
        providerId={providerId}
        customPathSupported={canAddCustomPath}
        macosRequirement={state.macosRequirement}
        table={{
          candidates: cliConfig.candidates,
          antigravityCliActive,
          managedLines,
          managedInstallState,
          packPreparing,
          nextRunBinary: state.nextRunBinary ?? null,
          advisory: state.advisory ?? null,
          differingSessionCount:
            state.versionVisibility?.differingSessionCount ?? 0,
          radioName,
          selection: cliConfig.selected,
          managedPick,
          canEdit,
          busy: !canEdit || setSelection.isPending || removeCustom.isPending,
          onSelect,
          onRetryPack: () => {
            if (!canEdit) return;
            ensurePack.mutate(retryPackRequest);
          },
          retryingPack: ensurePack.isPending,
          onRemove: (path) => {
            if (!canEdit) return;
            removeCustom.mutate({ providerId, path });
          },
          // The Version cell IS the control. It carries the reason too, so an
          // unavailable pack still has somewhere to say why.
          versionMenu: versionManagerData,
          versionMenuHostId: hostId,
          adding: effectiveAdding,
          draftPath,
          onDraftPathChange: setDraftPath,
          focusDraftInput,
          onSaveCustom,
          savingCustom: addCustom.isPending,
          onCancelCustom: () => {
            setAdding(false);
            setDraftPath("");
          },
          probing: probe.isFetching,
          ...probeLineFields(probe.data),
        }}
      />
      {managedLines.length === 0 ? null : (
        <p className="mt-2 text-ui-xs text-muted-foreground">
          {managedLinesCaption(cliConfig.selected, managedPick)}
        </p>
      )}
      <AddCustomPathButton
        hidden={effectiveAdding || !canEdit}
        heldReason={customPathHeldReason}
        onClick={() => setAdding(true)}
      />
    </>
  );
}

type CandidateTableProps = {
  readonly candidates: readonly ProviderCliCandidate[];
  readonly antigravityCliActive: boolean;
  /** Replaces the `bundled` candidate's single row when non-empty. */
  readonly managedLines: readonly ManagedLineRow[];
  readonly managedInstallState: ProviderManagedInstallState | null;
  readonly packPreparing: ProviderPackPreparing | null;
  readonly nextRunBinary: ProviderNextRunBinary | null;
  readonly advisory: ProviderCliState["advisory"] | null;
  readonly differingSessionCount: number;
  readonly radioName: string;
  readonly selection: ProviderSelection;
  readonly managedPick: ManagedPickMode;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onSelect: (selection: ProviderSelection) => void;
  readonly onRetryPack: () => void;
  readonly retryingPack: boolean;
  readonly onRemove: (path: string) => void;
  readonly versionMenu: VersionManagerPanelData | null;
  readonly versionMenuHostId: string | null;
  readonly adding: boolean;
  readonly draftPath: string;
  readonly onDraftPathChange: (path: string) => void;
  readonly focusDraftInput: (node: HTMLInputElement | null) => void;
  readonly onSaveCustom: () => void;
  readonly savingCustom: boolean;
  readonly onCancelCustom: () => void;
  readonly probing: boolean;
  readonly probeExecutable: boolean | null;
  readonly probeVersion: string | null;
  readonly probeRefusal: string | null;
};

function CandidateAreaContent({
  area,
  providerId,
  customPathSupported,
  macosRequirement,
  table,
}: {
  readonly area: CandidateArea;
  readonly providerId: ProviderId;
  readonly customPathSupported: boolean;
  readonly macosRequirement: ProviderCliState["macosRequirement"];
  readonly table: CandidateTableProps;
}): ReactNode {
  const content =
    area === "table" ? (
      <CandidateTable {...table} />
    ) : (
      <CandidateEmptyArea
        area={area}
        providerId={providerId}
        customPathSupported={customPathSupported}
      />
    );
  const launchBlocked = (macosRequirement?.launch ?? null) !== null;
  return (
    <>
      <MacosRequirementNotice
        requirement={macosRequirement}
        providerId={providerId}
      />
      {launchBlocked && area !== "table" ? null : content}
    </>
  );
}

function MacosRequirementNotice({
  requirement,
  providerId,
}: {
  readonly requirement: ProviderCliState["macosRequirement"];
  readonly providerId: ProviderId;
}): ReactNode {
  if (requirement === null || requirement === undefined) return null;
  const label = PROVIDER_DISPLAY_NAMES[providerId];
  const launch = requirement.launch;
  if (launch !== null) {
    return (
      <p role="status" className="text-ui-sm text-muted-foreground">
        {providerHostBlockLabel(
          {
            kind: "macos",
            requiredMacos: launch.requiredMacos,
            runningMacos: requirement.runningMacos,
          },
          label,
        )}
      </p>
    );
  }
  if (requirement.managed === null) return null;
  return (
    <p role="status" className="text-ui-sm text-muted-foreground">
      {`Traycer's managed ${label} needs macOS ${requirement.managed.requiredMacos} or later. This Mac runs macOS ${requirement.runningMacos}.`}
    </p>
  );
}

function CandidateTable({
  candidates,
  antigravityCliActive,
  managedLines,
  managedInstallState,
  packPreparing,
  nextRunBinary,
  advisory,
  differingSessionCount,
  radioName,
  selection,
  managedPick,
  canEdit,
  busy,
  onSelect,
  onRetryPack,
  retryingPack,
  onRemove,
  versionMenu,
  versionMenuHostId,
  adding,
  draftPath,
  onDraftPathChange,
  focusDraftInput,
  onSaveCustom,
  savingCustom,
  onCancelCustom,
  probing,
  probeExecutable,
  probeVersion,
  probeRefusal,
}: CandidateTableProps): ReactNode {
  return (
    <div
      className={cn(
        TABLE_GRID,
        "overflow-hidden rounded-lg border border-border/60",
      )}
    >
      <div
        className={cn(
          TABLE_ROW,
          "border-b border-border/40 bg-foreground/3 py-2 text-ui-xs font-medium text-muted-foreground",
        )}
      >
        <span />
        <span className={cn("min-w-0", TABLE_CELL_X)}>Path</span>
        {/* Right-aligned to match the cell below it, which now holds nothing
            but the version, so every row's version lands on this edge. */}
        <span className={cn("text-right", TABLE_CELL_X)}>Version</span>
        <span />
      </div>
      {managedLines.map((row) => (
        <CandidateRow
          key={`bundled:${String(row.line)}`}
          candidate={row.candidate}
          antigravityCliActive={false}
          managedLine={row.line}
          rowSelection={{ kind: "bundled", line: row.line }}
          managedInstallState={row.managedInstallState}
          packPreparing={row.packPreparing}
          nextRunBinary={nextRunBinary}
          advisory={advisory}
          // The running-session count is the provider's own pack's, line 1.
          differingSessionCount={row.line === 1 ? differingSessionCount : 0}
          radioName={radioName}
          selection={selection}
          selected={isManagedLineSelected(selection, row.line)}
          checked={
            managedPick.linesMoveChats
              ? isFollowedRow(
                  selection,
                  { kind: "bundled", line: row.line },
                  managedPick.chatsFollow,
                )
              : isManagedLineSelected(selection, row.line)
          }
          canEdit={canEdit}
          busy={busy}
          onSelect={onSelect}
          onRetryPack={onRetryPack}
          retryingPack={retryingPack}
          onRemove={onRemove}
          versionMenu={row.versionMenu}
          versionMenuHostId={versionMenuHostId}
        />
      ))}
      {candidates
        .filter(
          (candidate) =>
            managedLines.length === 0 || candidate.kind !== "bundled",
        )
        .map((candidate) => (
          <CandidateRow
            key={candidateKey(candidate)}
            candidate={candidate}
            antigravityCliActive={antigravityCliActive}
            managedLine={null}
            rowSelection={selectionFor(candidate)}
            managedInstallState={managedInstallState}
            packPreparing={packPreparing}
            nextRunBinary={nextRunBinary}
            advisory={advisory}
            differingSessionCount={differingSessionCount}
            radioName={radioName}
            selection={selection}
            selected={isSelected(selection, candidate)}
            checked={
              managedPick.linesMoveChats
                ? isFollowedRow(
                    selection,
                    selectionFor(candidate),
                    managedPick.chatsFollow,
                  )
                : isSelected(selection, candidate)
            }
            canEdit={canEdit}
            busy={busy}
            onSelect={onSelect}
            onRetryPack={onRetryPack}
            retryingPack={retryingPack}
            onRemove={onRemove}
            versionMenu={candidate.kind === "bundled" ? versionMenu : null}
            versionMenuHostId={versionMenuHostId}
          />
        ))}
      <CustomPathForm
        open={adding}
        draftPath={draftPath}
        onDraftPathChange={onDraftPathChange}
        focusDraftInput={focusDraftInput}
        onSave={onSaveCustom}
        saving={savingCustom}
        onCancel={onCancelCustom}
        probing={probing}
        executable={probeExecutable}
        version={probeVersion}
        refusal={probeRefusal}
      />
    </div>
  );
}

function CustomPathForm({
  open,
  draftPath,
  onDraftPathChange,
  focusDraftInput,
  onSave,
  saving,
  onCancel,
  probing,
  executable,
  version,
  refusal,
}: {
  readonly open: boolean;
  readonly draftPath: string;
  readonly onDraftPathChange: (path: string) => void;
  readonly focusDraftInput: (node: HTMLInputElement | null) => void;
  readonly onSave: () => void;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly probing: boolean;
  readonly executable: boolean | null;
  readonly version: string | null;
  readonly refusal: string | null;
}): ReactNode {
  if (!open) return null;
  return (
    // `col-span-4`: the table container is the shared grid the header and rows
    // subgrid onto, so this form is a grid item too - without it, it lands in
    // the 2.25rem radio column and collapses to a sliver.
    <div className="col-span-4 flex flex-col gap-2 border-t border-border/40 bg-foreground/2 p-3">
      <div className="flex items-center gap-2">
        <Input
          ref={focusDraftInput}
          className="w-full"
          placeholder="/absolute/path/to/binary"
          value={draftPath}
          onChange={(event) => onDraftPathChange(event.target.value)}
          disabled={saving}
          onKeyDown={(event) => {
            if (event.key === "Enter") onSave();
            if (event.key === "Escape") onCancel();
          }}
          font="mono"
          size="sm"
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={onSave}
          disabled={saving || draftPath.trim().length === 0}
        >
          {saving ? <MutedAgentSpinner /> : null}
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </div>
      <ProbeLine
        probing={probing}
        executable={executable}
        version={version}
        refusal={refusal}
      />
    </div>
  );
}

/**
 * Held, not hidden, for a provider that cannot run a custom CLI
 * (`providerSupportsCustomCliPath`): the button stays where the user expects
 * it, and its tooltip says why it does nothing.
 *
 * Held with `aria-disabled`, never native `disabled` (`disabled-presentation.ts`):
 * the tooltip is the only place the reason is shown, and a natively disabled
 * button leaves the tab order and takes no pointer events, so neither a
 * keyboard nor a pointer could reach it. Activation is blocked here instead.
 */
function AddCustomPathButton({
  hidden,
  heldReason,
  onClick,
}: {
  readonly hidden: boolean;
  readonly heldReason: string | null;
  readonly onClick: () => void;
}): ReactNode {
  if (hidden) return null;
  const { ariaDisabled, nativeDisabled } = resolveDisabledPresentation(
    heldReason !== null,
    heldReason,
  );
  return (
    <TooltipWrapper label={heldReason} side="top" sideOffset={6} align="start">
      <button
        type="button"
        aria-disabled={ariaDisabled ? true : undefined}
        disabled={nativeDisabled}
        onClick={() => {
          if (heldReason === null) onClick();
        }}
        className={cn(
          "mt-2 inline-flex w-fit items-center gap-1.5 rounded-md px-2 py-1 text-ui-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground",
          ARIA_DISABLED_TRIGGER_CLASS,
        )}
      >
        <Plus className="size-4" /> Add custom path
      </button>
    </TooltipWrapper>
  );
}

function CandidateRow({
  candidate,
  antigravityCliActive,
  managedLine,
  rowSelection,
  managedInstallState,
  packPreparing,
  nextRunBinary,
  advisory,
  differingSessionCount,
  radioName,
  selection,
  selected,
  checked,
  canEdit,
  busy,
  onSelect,
  onRetryPack,
  retryingPack,
  onRemove,
  versionMenu,
  versionMenuHostId,
}: {
  readonly candidate: ProviderCliCandidate;
  readonly antigravityCliActive: boolean;
  /** The Managed line this row stands for, or null for every other row. */
  readonly managedLine: OpencodeLine | null;
  /** What picking this row's radio stores. */
  readonly rowSelection: ProviderSelection;
  // Provider-level (not per-candidate - see that schema's comment), so only
  // meaningful for the bundled row; other candidates ignore it. Still the
  // source for `bundledPathLabel`, which asks a different question than the
  // status cell does: whether this build has a managed opinion at all, not what
  // that opinion currently is.
  readonly managedInstallState: ProviderManagedInstallState | null;
  /** The same state, derived against the row's fallbacks. See the call site. */
  readonly packPreparing: ProviderPackPreparing | null;
  readonly nextRunBinary: ProviderNextRunBinary | null;
  readonly advisory: ProviderCliState["advisory"] | null;
  readonly differingSessionCount: number;
  readonly radioName: string;
  readonly selection: ProviderSelection;
  /** Whether this row is the one that runs, for its status line. */
  readonly selected: boolean;
  /** Whether this row's radio is checked. */
  readonly checked: boolean;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onSelect: (selection: ProviderSelection) => void;
  readonly onRetryPack: () => void;
  readonly retryingPack: boolean;
  readonly onRemove: (path: string) => void;
  readonly versionMenu: VersionManagerPanelData | null;
  readonly versionMenuHostId: string | null;
}): ReactNode {
  const presentation = candidateRowPresentation({
    candidate,
    managedLine,
    managedInstallState,
    packPreparing,
    nextRunBinary,
    advisory,
    selection,
    selected,
    differingSessionCount,
  });
  return (
    <div
      className={cn(
        TABLE_ROW,
        "border-b border-border/40 py-2.5 last:border-b-0 hover:bg-foreground/3",
        presentation.unavailable ? "opacity-60" : null,
      )}
    >
      <CandidateSelectionControl
        candidate={candidate}
        managedLine={managedLine}
        rowSelection={rowSelection}
        radioName={radioName}
        checked={checked}
        busy={busy}
        onSelect={onSelect}
      />
      <CandidatePathCell
        candidate={candidate}
        isDefaultLine={managedLine === DEFAULT_MANAGED_LINE}
        pathLabel={presentation.pathLabel}
        pathAdvisory={presentation.pathAdvisory}
      />
      <CandidateVersionCell
        candidate={candidate}
        unavailable={presentation.unavailable}
        unavailableReason={
          antigravityCliActive &&
          candidate.kind !== "bundled" &&
          presentation.unavailable &&
          isBelowAntigravityCliMinVersion(candidate.version)
            ? `Needs agy ${ANTIGRAVITY_CLI_MIN_VERSION} or later. Run \`agy update\`.`
            : null
        }
      />
      <CandidateRowActions
        candidate={candidate}
        canEdit={canEdit}
        busy={busy}
        onRemove={onRemove}
        versionMenu={versionMenu}
        versionMenuHostId={versionMenuHostId}
      />
      <RowStatusLine
        status={presentation.status}
        canEdit={canEdit}
        onRetry={onRetryPack}
        retrying={retryingPack}
      />
    </div>
  );
}

type CandidateRowPresentation = {
  readonly pathLabel: string;
  readonly pathAdvisory: string | null;
  readonly unavailable: boolean;
  readonly status: RowStatus | null;
};

function candidateRowPresentation(args: {
  readonly candidate: ProviderCliCandidate;
  readonly managedLine: OpencodeLine | null;
  readonly managedInstallState: ProviderManagedInstallState | null;
  readonly packPreparing: ProviderPackPreparing | null;
  readonly nextRunBinary: ProviderNextRunBinary | null;
  readonly advisory: ProviderCliState["advisory"] | null;
  readonly selection: ProviderSelection;
  readonly selected: boolean;
  readonly differingSessionCount: number;
}): CandidateRowPresentation {
  const isBundled = args.candidate.kind === "bundled";
  const packExcusesMissingBinary =
    isBundled &&
    args.packPreparing !== null &&
    (args.packPreparing.kind === "downloading" ||
      !providerPackBlocksExecution(args.packPreparing));
  return {
    pathLabel: isBundled
      ? managedRowLabel(args.managedLine, args.managedInstallState)
      : args.candidate.path,
    pathAdvisory:
      args.candidate.kind === "path" &&
      args.advisory?.kind === "row-incompatibility"
        ? args.advisory.detail
        : null,
    unavailable:
      !args.candidate.available &&
      !args.candidate.versionPending &&
      !packExcusesMissingBinary,
    status: rowStatusFor({
      // The managed install, the pack-preparing derivation and the session
      // count are all PROVIDER-level facts that belong to the bundled row, so
      // they are scoped here rather than at the call site - every other row
      // gets null and cannot accidentally narrate the pack's business.
      managedInstallState: isBundled ? args.managedInstallState : null,
      preparing: isBundled ? args.packPreparing : null,
      differingSessionCount: isBundled ? args.differingSessionCount : 0,
      // NOT scoped: `nextRunMatchesSelection` has to know whether this provider
      // has a managed pack at all to tell an inline bundled fallback apart from
      // the managed install that shares its row.
      providerManagedInstallState: args.managedInstallState,
      nextRunBinary: args.nextRunBinary,
      selection: args.selection,
      selected: args.selected,
    }),
  };
}

function CandidateSelectionControl({
  candidate,
  managedLine,
  rowSelection,
  radioName,
  checked,
  busy,
  onSelect,
}: {
  readonly candidate: ProviderCliCandidate;
  readonly managedLine: OpencodeLine | null;
  readonly rowSelection: ProviderSelection;
  readonly radioName: string;
  readonly checked: boolean;
  readonly busy: boolean;
  readonly onSelect: (selection: ProviderSelection) => void;
}): ReactNode {
  const label =
    candidate.kind === "bundled"
      ? `Select ${managedLine === null ? "bundled binary" : managedRowLabel(managedLine, null)}`
      : `Select ${candidate.path}`;
  return (
    // `min-h-6` sets the row's content floor. Vertical padding lives on the row
    // wrapper now (so the status line sits INSIDE the row's box), which means
    // nothing else guarantees a rowtrack tall enough for the 24px action
    // buttons - and a Managed row 4px taller than the PATH row under it is the
    // same misalignment this revision exists to remove.
    <span className="flex min-h-6 items-center justify-center">
      <input
        type="radio"
        aria-label={label}
        name={radioName}
        checked={checked}
        disabled={busy}
        onChange={() => onSelect(rowSelection)}
        className="size-3.5 cursor-pointer accent-primary"
      />
    </span>
  );
}

function CandidatePathCell({
  candidate,
  isDefaultLine,
  pathLabel,
  pathAdvisory,
}: {
  readonly candidate: ProviderCliCandidate;
  readonly isDefaultLine: boolean;
  readonly pathLabel: string;
  readonly pathAdvisory: string | null;
}): ReactNode {
  if (candidate.kind === "bundled") {
    // The differing-session caption used to hang off this cell. It is a status,
    // not an identity, so it moved to the row's one status line where it takes
    // its turn behind an install failure or an install in flight.
    return (
      <span className={cn("flex min-w-0 items-center gap-1.5", TABLE_CELL_X)}>
        <span className="min-w-0 truncate text-ui-sm text-foreground">
          {pathLabel}
        </span>
        {isDefaultLine ? (
          <Badge variant="muted" size="xs">
            Default
          </Badge>
        ) : null}
      </span>
    );
  }
  return (
    <ExternalCandidatePathCell candidate={candidate} advisory={pathAdvisory} />
  );
}

function ExternalCandidatePathCell({
  candidate,
  advisory,
}: {
  readonly candidate: Exclude<
    ProviderCliCandidate,
    { readonly kind: "bundled" }
  >;
  readonly advisory: string | null;
}): ReactNode {
  const advisoryRef = useRef<HTMLButtonElement>(null);
  const [dialogContainer, setDialogContainer] = useState<HTMLElement | null>(
    null,
  );
  return (
    <div className={cn("flex min-w-0 items-center gap-1", TABLE_CELL_X)}>
      <FilePathTooltip content={candidate.path} side="bottom">
        <StartTruncatedText className="min-w-0 font-mono text-ui-sm text-foreground">
          {candidate.path}
        </StartTruncatedText>
      </FilePathTooltip>
      {advisory === null ? null : (
        <TooltipWrapper
          label={advisory}
          side="bottom"
          sideOffset={undefined}
          align={undefined}
          collisionBoundary={dialogContainer}
          collisionPadding={8}
          onOpenChange={(next) => {
            if (!next) return;
            setDialogContainer(
              advisoryRef.current?.closest<HTMLElement>(
                '[data-slot="dialog-content"]',
              ) ?? null,
            );
          }}
        >
          <button
            ref={advisoryRef}
            type="button"
            aria-label="Why this PATH binary is not used automatically"
            className="shrink-0 rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Info className="size-3.5" aria-hidden="true" />
          </button>
        </TooltipWrapper>
      )}
    </div>
  );
}

/**
 * ONE subject: the version this row would run. Nothing else.
 *
 * It used to hold the version, a chevron, the Active chip, a warning icon, a
 * Retry button, a progress bar and a progress label - six subjects under a
 * header that says "Version", which is why no amount of alignment work made
 * the column line up. The chevron moved to the action column and everything
 * else moved to the row's status line; what is left is right-aligned text that
 * lands on the same edge on every row by construction.
 */
function CandidateVersionCell({
  candidate,
  unavailable,
  unavailableReason,
}: {
  readonly candidate: ProviderCliCandidate;
  readonly unavailable: boolean;
  readonly unavailableReason: string | null;
}): ReactNode {
  return (
    <TooltipWrapper
      label={unavailableReason}
      side="top"
      sideOffset={6}
      align="end"
    >
      <span
        tabIndex={unavailableReason === null ? undefined : 0}
        className={cn(
          "min-w-0 truncate text-right text-ui-sm tabular-nums",
          TABLE_CELL_X,
          unavailable ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {versionLabel(candidate)}
      </span>
    </TooltipWrapper>
  );
}

/**
 * The version MENU, in the per-row action column beside the custom-path trash.
 *
 * It used to wrap the version value itself, on the argument that clicking the
 * version to change the version needs no label. True, but it made the version
 * a padded button on exactly one row while every other row rendered bare text,
 * so the two could not share a right edge - the reported "weird indentation",
 * unfixable while the control and the value were the same element.
 *
 * Anchored with the same dialog-scoped collision handling the other settings
 * pickers use, so it cannot escape the modal.
 */
function VersionMenuTrigger({
  data,
  hostId,
}: {
  readonly data: VersionManagerPanelData;
  readonly hostId: string | null;
}): ReactNode {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [dialogContainer, setDialogContainer] = useState<HTMLElement | null>(
    null,
  );
  return (
    <Popover
      onOpenChange={(next) => {
        if (!next) return;
        setDialogContainer(
          triggerRef.current?.closest<HTMLElement>(
            '[data-slot="dialog-content"]',
          ) ?? null,
        );
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label={`${data.packDisplayName} version`}
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <ChevronDown className="size-3.5" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        align="end"
        container={dialogContainer ?? undefined}
        collisionBoundary={dialogContainer ?? undefined}
        collisionPadding={8}
        // Bounded in BOTH axes and clamped to Radix's available height inside
        // the dialog collision boundary, because passing an unprefixed `max-h-*`
        // displaces `PopoverContent`'s own available-height cap. The panel
        // scrolls its own list (`min-h-0 overflow-y-auto`), so banners and the
        // auto-download footer stay inside the modal bounds when space is tight.
        className="flex max-h-[min(var(--radix-popover-content-available-height,70vh),70vh,32rem)] w-[min(90vw,26rem)] flex-col overflow-hidden"
      >
        {data.kind === "unavailable" ? (
          <div className="px-4 py-3" data-testid="version-manager-unavailable">
            <p className="text-ui-sm font-medium text-foreground">
              {data.packDisplayName} versions are unavailable
            </p>
            <p className="mt-1 text-ui-xs text-muted-foreground">
              {data.message}
            </p>
          </div>
        ) : (
          <ProviderPackVersionManagerPanel
            packId={data.packId}
            packDisplayName={data.packDisplayName}
            managedVersions={data.managedVersions}
            refusedVersions={data.refusedVersions}
            runningMacos={data.runningMacos}
            hostId={hostId}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * The one per-row action, whatever that row's action happens to be: the
 * version menu on the managed row, Remove on a custom row, nothing elsewhere.
 * The two can never collide - `versionMenu` is only ever passed for the
 * bundled candidate, and a custom row is never bundled.
 */
function CandidateRowActions({
  candidate,
  canEdit,
  busy,
  onRemove,
  versionMenu,
  versionMenuHostId,
}: {
  readonly candidate: ProviderCliCandidate;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onRemove: (path: string) => void;
  readonly versionMenu: VersionManagerPanelData | null;
  readonly versionMenuHostId: string | null;
}): ReactNode {
  if (candidate.kind === "custom") {
    if (!canEdit) return <span className="flex items-center justify-center" />;
    return (
      <span className="flex items-center justify-center">
        <button
          type="button"
          aria-label="Remove custom path"
          disabled={busy}
          onClick={() => onRemove(candidate.path)}
          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
        >
          <Trash2 className="size-3.5" />
        </button>
      </span>
    );
  }
  if (versionMenu === null) {
    return <span className="flex items-center justify-center" />;
  }
  return (
    <span className="flex items-center justify-center">
      <VersionMenuTrigger data={versionMenu} hostId={versionMenuHostId} />
    </span>
  );
}

function versionLabel(candidate: ProviderCliCandidate): string {
  // Pending resolves INSIDE the column rather than replacing it with a spinner
  // and a label, so a probing row keeps the same shape as every other row.
  if (candidate.versionPending) return "Checking…";
  if (candidate.version !== null) return `v${candidate.version}`;
  if (candidate.kind === "bundled" && !candidate.available) {
    return "Not installed";
  }
  if (!candidate.available) return "Not found";
  return "-";
}

function differentVersionSessionsLabel(differingSessionCount: number): string {
  return differingSessionCount === 1
    ? "1 running session uses a different version."
    : `${differingSessionCount} running sessions use a different version.`;
}

/**
 * AT MOST ONE status line per row, ever.
 *
 * The bounded row shape is the property this whole layout rests on: the four
 * columns each hold exactly one subject, and everything else a row might need
 * to say queues up here. A second line would reintroduce the crowding that
 * made the version column unreadable, so the states are ranked instead.
 *
 * Ranking, most urgent first:
 *
 * 1. `install-failed` - the managed install failed.
 * 2. `installing` - bytes are moving.
 * 3. `substituted` - this is the row the radio picks, and the host will start
 *    something else.
 * 4. `sessions` - other live sessions hold a different version.
 *
 * 3 IS NOT STARVED BY 1 OR 2 - it is FOLDED INTO THEM. "What will actually
 * start" is the one fact the deleted Active chip carried, and the ranking is a
 * presentation rule, not a licence to drop it: a failed install whose sentence
 * does not say what is running instead is the exact reading that made a
 * healthy fallback look broken, and an install in flight that hides it loses
 * the fact entirely, because the row that WOULD have worn the chip is not this
 * one. So `runningInstead` is computed once and every arm that can coexist
 * with it says it.
 *
 * 4 genuinely is starved, and that is the accepted trade: it is a quiet,
 * self-correcting count, and it is never why someone opened this screen while
 * 1-3 are true.
 */
type RowStatus =
  | {
      readonly kind: "install-failed";
      readonly text: string;
      readonly retryable: boolean;
    }
  | {
      readonly kind: "installing";
      readonly label: string;
      readonly percent: number | null;
      readonly note: string | null;
    }
  | { readonly kind: "substituted"; readonly text: string }
  | { readonly kind: "sessions"; readonly text: string };

function rowStatusFor(args: {
  /** Bundled-row-scoped: null on every other row. */
  readonly managedInstallState: ProviderManagedInstallState | null;
  /** Bundled-row-scoped. */
  readonly preparing: ProviderPackPreparing | null;
  /** Bundled-row-scoped. */
  readonly differingSessionCount: number;
  /** Provider-level - see `nextRunMatchesSelection`. */
  readonly providerManagedInstallState: ProviderManagedInstallState | null;
  readonly nextRunBinary: ProviderNextRunBinary | null;
  readonly selection: ProviderSelection;
  readonly selected: boolean;
}): RowStatus | null {
  // Non-null only on the row the radio picks, and only when the host says it
  // will start something else. Every arm below reads it; nothing else decides
  // "what runs", which is what keeps the four states from contradicting.
  const runningInstead =
    args.selected &&
    args.nextRunBinary !== null &&
    !nextRunMatchesSelection(
      args.nextRunBinary,
      args.selection,
      args.providerManagedInstallState,
    )
      ? nextRunSourceLabel(args.nextRunBinary)
      : null;

  const managed = args.managedInstallState;
  if (managed?.status === "error") {
    const detail = managedInstallFailureMessage(
      managed.reason,
      managed.version ?? null,
    );
    return {
      kind: "install-failed",
      // What runs comes FIRST. Leading with the failure is what made a
      // provider that had cleanly fallen back read as broken.
      text:
        runningInstead === null
          ? detail
          : `Running ${runningInstead}. ${detail}`,
      retryable:
        args.preparing !== null && providerPackRetryable(args.preparing),
    };
  }
  if (managed?.status === "downloading") {
    return {
      kind: "installing",
      label: installProgressLabel(managed.version ?? null, managed.percent),
      percent: managed.percent,
      note:
        runningInstead === null
          ? null
          : `Running ${runningInstead} until it's ready.`,
    };
  }
  if (runningInstead !== null) {
    return {
      kind: "substituted",
      text: `Not used right now — Traycer will start ${runningInstead} instead. Sessions already running keep the binary they started with.`,
    };
  }
  if (args.differingSessionCount > 0) {
    return {
      kind: "sessions",
      text: differentVersionSessionsLabel(args.differingSessionCount),
    };
  }
  return null;
}

function nextRunSourceLabel(nextRunBinary: ProviderNextRunBinary): string {
  switch (nextRunBinary.kind) {
    case "managed":
      return "the managed copy";
    case "bundled":
      return "the bundled build";
    case "path":
      return "the copy on your PATH";
    case "custom":
      return "your custom binary";
  }
}

function nextRunMatchesSelection(
  nextRunBinary: ProviderNextRunBinary,
  selection: ProviderSelection,
  managedInstallState: ProviderManagedInstallState | null,
): boolean {
  if (nextRunBinary.kind === "managed") {
    return selection.kind === "bundled";
  }
  // The inline `bundled` fallback and a managed install share the Managed UI
  // row but are different binaries, so that IS a substitution worth naming. A
  // legacy Bundled row (`managedInstallState === null`) is the inline binary
  // itself, where a bundled next run matches the persisted bundled selection
  // and there is nothing to report.
  if (nextRunBinary.kind === "bundled") {
    return selection.kind === "bundled" && managedInstallState === null;
  }
  if (nextRunBinary.kind === "path") return selection.kind === "path";
  return (
    selection.kind === "custom" &&
    nextRunBinary.path !== null &&
    selection.path === nextRunBinary.path
  );
}

// The bundled row's label: its line on a provider that offers more than one
// Managed line, else the single row's name.
function managedRowLabel(
  managedLine: OpencodeLine | null,
  managedInstallState: ProviderManagedInstallState | null,
): string {
  if (managedLine !== null) return `Managed ${String(managedLine)}.x`;
  return bundledPathLabel(managedInstallState);
}

// "Bundled" while this provider still ships the still-inline binary (no
// install-state signal at all, whether an old host or T7 hasn't cut this
// provider over yet); "Managed" once the registry pack is what's actually
// resolved here.
function bundledPathLabel(
  managedInstallState: ProviderManagedInstallState | null,
): string {
  return managedInstallState === null ? "Bundled" : "Managed";
}

/**
 * The row's one subordinate line. Sits at `col-start-2 col-span-3`, so it
 * starts under the Path column and runs to the row's right edge.
 *
 * It costs no extra nesting: the row wrapper is already
 * `col-span-4 grid grid-cols-subgrid`, so this is simply its fifth child and
 * auto-places onto a second internal row. The wrapper keeps its border, hover
 * and dimming untouched - which is what lets a status appear and disappear
 * without any column resizing.
 *
 * Replaces `ManagedInstallProgress`, `ManagedInstallFailureNote` and
 * `ActiveNextRunChip`. Those were three affordances competing for one cell.
 */
function RowStatusLine({
  status,
  canEdit,
  onRetry,
  retrying,
}: {
  readonly status: RowStatus | null;
  readonly canEdit: boolean;
  readonly onRetry: () => void;
  readonly retrying: boolean;
}): ReactNode {
  if (status === null) return null;
  if (status.kind === "installing") {
    // Clamp before the value reaches a width or an accessible name. `percent`
    // is a host wire field: above 100 it overflows the track, below 0 it emits
    // an invalid width, and `aria-valuenow` would report a figure outside its
    // own declared min/max. `DownloadProgress` in the version manager clamps
    // the same field, and the two progress surfaces have to agree.
    const percent =
      status.percent === null
        ? null
        : Math.min(100, Math.max(0, Math.round(status.percent)));
    return (
      // STACKED, not side by side. The bar and the label used to share one
      // flex line with the bar `w-full shrink-0` - it claimed the whole line
      // and then refused to give any of it back, so the label was squeezed
      // into whatever remained and wrapped to four lines against the right
      // edge, under the narrow `0.2fr` Version column it does not even belong
      // to. Nothing about the pair wants to be horizontal: the label is a
      // sentence with a variable-length fallback clause appended, and a
      // sentence next to a progress track is two things fighting for the same
      // inline axis. Column layout also drops `shrink-0`, which only existed
      // to stop the bar collapsing in that fight.
      <span className="col-span-3 col-start-2 mt-1.5 flex min-w-0 flex-col gap-1.5 px-2.5">
        <span className="min-w-0 text-ui-xs text-muted-foreground">
          {/* Own element so the visible progress label stays byte-identical to
              the progressbar's accessible name, whether or not a fallback
              clause follows it. */}
          <span>{status.label}</span>
          {status.note === null ? null : <span> · {status.note}</span>}
        </span>
        <span
          role="progressbar"
          aria-label={status.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent === null ? undefined : percent}
          // Viewport-bounded, not a fixed 12rem. `max-w-48` is a fixed layout
          // width, which this repo's UI rule excludes for layout surfaces - the
          // track has to shrink with a narrow settings dialog rather than hold
          // a rem figure chosen against one window size.
          className="h-1 w-full max-w-[min(100%,30vw)] overflow-hidden rounded-full bg-foreground/8"
        >
          <span
            className={cn(
              "block h-full rounded-full bg-primary",
              percent === null ? "w-1/3 animate-pulse" : null,
            )}
            style={
              percent === null ? undefined : { width: `${String(percent)}%` }
            }
          />
        </span>
      </span>
    );
  }
  return (
    <span className="col-span-3 col-start-2 mt-1.5 flex min-w-0 items-start gap-1.5 px-2.5 text-ui-xs text-muted-foreground">
      {status.kind === "sessions" ? null : (
        <TriangleAlert
          className="mt-0.5 size-3.5 shrink-0 text-warning"
          aria-hidden="true"
        />
      )}
      {/* The reason is TEXT, not a tooltip. It used to be the accessible name
          of a warning icon, which is the wrong home for the one sentence that
          decides whether a retry is worth attempting - four of the eight
          reasons are terminal and say so. There is room for it here. */}
      <span className="min-w-0">{status.text}</span>
      {canEdit && status.kind === "install-failed" && status.retryable ? (
        <button
          type="button"
          disabled={retrying}
          onClick={onRetry}
          className="shrink-0 rounded-md px-1.5 text-ui-xs font-medium text-primary underline-offset-2 transition-colors hover:underline disabled:opacity-50"
        >
          Retry
        </button>
      ) : null}
    </span>
  );
}

function installProgressLabel(
  version: string | null,
  percent: number | null,
): string {
  const versionLabel =
    version === null ? "Installing" : `Installing v${version}`;
  return percent === null
    ? `${versionLabel}…`
    : `${versionLabel} · ${percent}%`;
}

function probeLineFields(data: ProvidersDetectVersionResponse | undefined): {
  readonly probeExecutable: boolean | null;
  readonly probeVersion: string | null;
  readonly probeRefusal: string | null;
} {
  return {
    probeExecutable: data?.executable ?? null,
    probeVersion: data?.version ?? null,
    probeRefusal: data?.refusal ?? null,
  };
}

function candidateKey(candidate: ProviderCliCandidate): string {
  return candidate.kind === "custom"
    ? `custom:${candidate.path}`
    : candidate.kind;
}

function selectionFor(candidate: ProviderCliCandidate): ProviderSelection {
  if (candidate.kind === "custom") {
    return { kind: "custom", path: candidate.path };
  }
  return { kind: candidate.kind };
}

function isSelected(
  selected: ProviderSelection,
  candidate: ProviderCliCandidate,
): boolean {
  if (selected.kind !== candidate.kind) return false;
  if (selected.kind === "custom" && candidate.kind === "custom") {
    return selected.path === candidate.path;
  }
  return true;
}

function ProbeLine({
  probing,
  executable,
  version,
  refusal,
}: {
  readonly probing: boolean;
  readonly executable: boolean | null;
  readonly version: string | null;
  /** The host's sentence for a path saving would refuse; never "Detected". */
  readonly refusal: string | null;
}): ReactNode {
  if (probing) {
    return (
      <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
        <MutedAgentSpinner /> Checking
      </div>
    );
  }
  if (executable === null) return null;
  if (!executable) {
    return <div className="text-ui-xs text-destructive">Not executable.</div>;
  }
  if (refusal !== null) {
    return <div className="text-ui-xs text-destructive">{refusal}</div>;
  }
  return (
    <div className="text-ui-xs text-muted-foreground">
      {version === null
        ? "Detected (no version reported)"
        : `Detected v${version}`}
    </div>
  );
}
