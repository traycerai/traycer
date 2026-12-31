import { useEffect, useRef, useState } from "react";
import {
  CancelledError,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Check, ChevronsUpDown, RotateCcw, X } from "lucide-react";
import type {
  ConfigDetectedShell,
  ConfigShellProbeResponse,
} from "@traycer/protocol/host/config/index";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import type { ShellProbeSource } from "@/components/settings/panels/shell/shell-config-controller";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { cn } from "@/lib/utils";

const PROBE_DEBOUNCE_MS = 250;

function basenameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function looksWindows(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.includes("\\");
}

/** Case-insensitive when either side looks like a Windows path, exact otherwise. */
function samePath(a: string, b: string): boolean {
  return looksWindows(a) || looksWindows(b)
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

/**
 * One options builder for both probe callers — the live status line's query and
 * the imperative `fetchQuery` after a Browse pick — so the two can never land on
 * different cache slots for the same path. The key comes from the source, not
 * from here: a local-bridge answer and a per-host RPC answer are different
 * facts about different machines.
 */
function shellProbeQueryOptions(
  source: ShellProbeSource,
  path: string,
  enabled: boolean,
) {
  return queryOptions<ConfigShellProbeResponse>({
    queryKey: source.queryKeyFor(path),
    queryFn: ({ signal }) => source.probe(path, signal),
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

function canAddShell(probe: ConfigShellProbeResponse | undefined): boolean {
  return probe !== undefined && probe.exists && probe.executable;
}

/**
 * The concrete rows below "System default": detected ∪ added, plus a transient
 * row for a `value` that is neither (e.g. set via the CLI by hand) so the picker
 * never shows an unrepresented choice. Sorted purely alphabetically - the
 * "System default" row carries the auto concept, so default-first ordering no
 * longer means anything here. `matched` is the row (if any) the current value
 * pins to.
 */
function buildEntryList(
  shells: readonly ConfigDetectedShell[],
  value: string,
): { entries: ConfigDetectedShell[]; matched: ConfigDetectedShell | null } {
  const entries: ConfigDetectedShell[] = [...shells];
  if (!entries.some((entry) => samePath(entry.path, value))) {
    entries.push({
      name: basenameOf(value),
      path: value,
      isDefault: false,
      source: "detected",
      missing: false,
    });
  }
  entries.sort(
    (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
  );
  const matched = entries.find((entry) => samePath(entry.path, value)) ?? null;
  return { entries, matched };
}

/**
 * The Settings → Shell picker: a first "System default" row (the auto option),
 * followed by one alphabetical list of concrete shells (detected plus the
 * user's remembered "added" ones) and an "Add a shell" section with a
 * live-validated path input and a native Browse action.
 *
 * "System default" is the single place the auto state lives: it is checked when
 * `synthesised`, and picking it clears the selection (returns to the login shell)
 * via `onUseSystemDefault` - remembered shells and their flags are kept, so it
 * stays checked even when the login shell has its own flag entry. A concrete row
 * is checked only when a shell is explicitly stored (`!synthesised`) and its path
 * matches. Selecting a concrete row auto-saves via `onSelect`; adding (Enter on a
 * green path, or a Browse pick that probes executable) auto-saves via `onAdd`;
 * the hover ✕ on an added row removes it via `onRemove` without closing the
 * popover.
 */
export function ShellProgramCombobox(props: {
  readonly value: string;
  readonly synthesised: boolean;
  readonly shells: readonly ConfigDetectedShell[];
  readonly disabled: boolean;
  /**
   * Where "does this path exist and can it run?" is asked — the machine being
   * configured, which is not necessarily this one. See `ShellProbeSource`.
   */
  readonly probeSource: ShellProbeSource;
  readonly onSelect: (path: string) => void;
  readonly onAdd: (path: string) => void;
  readonly onRemove: (path: string) => void;
  readonly onUseSystemDefault: () => void;
  /** Re-runs detection on the target machine; see `refreshShells`. */
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
}) {
  const {
    value,
    synthesised,
    shells,
    disabled,
    probeSource,
    onSelect,
    onAdd,
    onRemove,
    onUseSystemDefault,
    onRefresh,
    refreshing,
  } = props;
  const pickProgramFile = probeSource.pickProgramFile;
  const queryClient = useQueryClient();

  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  // Browse owns the immediate fetch. A null debounce key lets the observer
  // display its answer without starting a second probe.
  const [debounced, setDebounced] = useState<string | null>("");
  // The Settings modal is a Radix dialog that scroll-locks everything outside
  // its content shard (react-remove-scroll), so a body-portaled popover list is
  // un-scrollable by wheel/touch. Portaling into the dialog content puts the
  // list inside that shard; outside a dialog (Settings-as-tab) this stays null
  // and the popover falls back to the default body portal.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [dialogContainer, setDialogContainer] = useState<HTMLElement | null>(
    null,
  );

  const trimmedInput = input.trim();
  useEffect(() => {
    if (debounced === null || debounced === trimmedInput) return;
    const handle = setTimeout(
      () => setDebounced(trimmedInput),
      PROBE_DEBOUNCE_MS,
    );
    return () => clearTimeout(handle);
  }, [debounced, trimmedInput]);

  const probePath = debounced ?? trimmedInput;
  const inputIsAbsolute = isAbsolutePath(trimmedInput);
  const probeQuery = useQuery(
    shellProbeQueryOptions(
      probeSource,
      probePath,
      open && debounced !== null && isAbsolutePath(probePath),
    ),
  );
  // Only trust the probe result when it describes the value currently typed,
  // so a stale (pre-debounce) result never colours the status line.
  const probe =
    probePath === trimmedInput &&
    inputIsAbsolute &&
    !probeQuery.isFetching &&
    !probeQuery.isError
      ? probeQuery.data
      : undefined;
  const canAdd = canAddShell(probe);

  // The OS default powers the dedicated "System default" row; it still appears
  // as a concrete pickable row below (choosing it explicitly stores that path).
  const defaultEntry = shells.find((entry) => entry.isDefault) ?? null;

  const { entries, matched } = buildEntryList(shells, value);

  const closeAndReset = () => {
    setOpen(false);
    setInput("");
    setDebounced("");
  };

  const commitAdd = (path: string) => {
    onAdd(path);
    closeAndReset();
  };

  const commitSelect = (path: string) => {
    // While synthesised, `value` already equals the default path, but an
    // explicit pick still needs storing - it pins the shell so it no longer
    // follows the login shell.
    if (synthesised || !samePath(path, value)) onSelect(path);
    closeAndReset();
  };

  const onBrowse = async () => {
    if (pickProgramFile === null) return;
    try {
      const picked = await pickProgramFile();
      if (picked === null) return;
      setInput(picked);
      setDebounced(null);
      // Same gate as a typed path: only an executable file is added outright; a
      // non-executable pick is left in the input so its amber status explains why.
      const result = await queryClient.fetchQuery(
        shellProbeQueryOptions(probeSource, picked, true),
      );
      if (canAddShell(result)) commitAdd(picked);
    } catch (error) {
      if (!(error instanceof CancelledError))
        toastFromRunnerError(error, "Failed to browse for a shell");
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          const content = triggerRef.current?.closest<HTMLElement>(
            '[data-slot="dialog-content"]',
          );
          setDialogContainer(content ?? null);
        }
        setOpen(next);
        if (!next) {
          setInput("");
          setDebounced("");
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          className="inline-flex w-[min(60vw,22rem)] items-center gap-2 rounded-md border border-border/60 bg-foreground/3 px-3 py-2 text-left text-ui-sm transition-colors hover:bg-foreground/5 disabled:opacity-50"
        >
          <TriggerLabel
            synthesised={synthesised}
            value={value}
            matched={matched}
            defaultEntry={defaultEntry}
          />
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        align="end"
        container={dialogContainer ?? undefined}
        collisionBoundary={dialogContainer ?? undefined}
        collisionPadding={8}
        className="w-[min(88vw,26rem)]"
      >
        <div
          role="listbox"
          aria-label="Shells"
          className="max-h-[min(50vh,15rem)] overflow-y-auto py-1"
        >
          {defaultEntry !== null ? (
            <ShellOptionRow
              checked={synthesised}
              disabled={disabled}
              label="System default"
              labelMono={false}
              detail={`${defaultEntry.name} · ${defaultEntry.path}`}
              // The OS default is `%COMSPEC%` on Windows, which a user can
              // point at wsl.exe - so this row can be a broken WSL too, and
              // must refuse exactly like its concrete twin rather than
              // resetting the config to a shell that cannot start.
              notice={shellRowNotice(defaultEntry)}
              selectable={defaultEntry.wslHealth === undefined}
              testId="settings-shell-reset"
              onSelect={() => {
                onUseSystemDefault();
                closeAndReset();
              }}
              onRemove={null}
              removeLabel=""
            />
          ) : null}
          {entries.map((entry) => (
            <ShellOptionRow
              key={entry.path}
              checked={!synthesised && samePath(entry.path, value)}
              disabled={disabled}
              label={entry.name}
              labelMono
              detail={entry.path}
              notice={shellRowNotice(entry)}
              // A missing added row stays selectable (reinstalling the shell
              // heals it in place), but a broken-WSL row is refused outright:
              // selecting it yields a terminal that prints wsl.exe usage text
              // and dies, which reads as "terminals don't start at all".
              selectable={entry.wslHealth === undefined}
              testId={null}
              onSelect={() => commitSelect(entry.path)}
              onRemove={
                entry.source === "added" ? () => onRemove(entry.path) : null
              }
              removeLabel={`Remove ${entry.name}`}
            />
          ))}
        </div>

        <RedetectShellsFooter
          disabled={disabled}
          refreshing={refreshing}
          onRefresh={onRefresh}
        />

        <div className="border-t border-border/60" />

        <div className="px-2 py-2">
          <div className="px-1 pb-1 text-ui-xs uppercase tracking-wide text-muted-foreground/70">
            Add a shell
          </div>
          <div className="flex items-center gap-2 rounded-md border border-border/60 bg-foreground/3 px-2 py-1.5 focus-within:border-border">
            <span className="shrink-0 font-mono text-[var(--term-ansi-green)]">
              ❯
            </span>
            <input
              type="text"
              value={input}
              disabled={disabled}
              spellCheck={false}
              autoComplete="off"
              aria-label="Add a shell by path"
              placeholder="Absolute path to any program…"
              onChange={(event) => {
                setInput(event.target.value);
                setDebounced("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (canAdd) commitAdd(trimmedInput);
                }
              }}
              className="min-w-0 flex-1 bg-transparent font-mono text-code-sm outline-none placeholder:text-muted-foreground/60"
            />
            {/* The target reaches 5.5 spacing units toward the input and has
                two px-2 paddings on the other side. Reserve the rest of 44px
                so the popover cannot clip it when the return glyph is narrow. */}
            <button
              type="button"
              disabled={disabled || !canAdd}
              aria-label="Add this shell"
              onClick={() => commitAdd(trimmedInput)}
              className="shrink-0 rounded border border-border/60 px-1 text-ui-xs text-muted-foreground transition-colors hover:enabled:border-border hover:enabled:text-foreground disabled:opacity-50 pointer-coarse:relative pointer-coarse:ms-4 pointer-coarse:min-w-[calc(44px-(--spacing(9.5)))] pointer-coarse:after:absolute pointer-coarse:after:-start-5.5 pointer-coarse:after:top-1/2 pointer-coarse:after:size-[44px] pointer-coarse:after:-translate-y-1/2"
            >
              ⏎
            </button>
          </div>
          <ProbeStatus
            input={trimmedInput}
            isAbsolute={inputIsAbsolute}
            probe={probe}
          />
          {pickProgramFile !== null ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                void onBrowse();
              }}
              className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left text-ui-sm outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 disabled:opacity-50"
            >
              <span className="font-medium">Browse…</span>
              <span className="text-ui-xs text-muted-foreground">
                choose a program file
              </span>
            </button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TriggerLabel(props: {
  readonly synthesised: boolean;
  readonly value: string;
  readonly matched: ConfigDetectedShell | null;
  readonly defaultEntry: ConfigDetectedShell | null;
}) {
  const { synthesised, value, matched, defaultEntry } = props;
  const storedName = matched !== null ? matched.name : basenameOf(value);
  const label = synthesised ? "System default" : storedName;
  const detail =
    synthesised && defaultEntry !== null
      ? `${defaultEntry.name} · ${value}`
      : value;
  return (
    <>
      <span className="shrink-0 font-mono font-medium">{label}</span>
      <StartTruncatedText className="min-w-0 flex-1 font-mono text-code-xs text-muted-foreground">
        {detail}
      </StartTruncatedText>
    </>
  );
}

/**
 * The explicit freshness control under the shell list. Detection is otherwise
 * per-panel-visit, deliberately never focus-driven (unreliable desktop focus
 * signals, a wsl.exe probe spawn per run, and window focus says nothing about
 * a remote host) - this button is what lets a user who just ran `wsl --install`
 * verify the picker now agrees.
 */
function RedetectShellsFooter(props: {
  readonly disabled: boolean;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
}) {
  return (
    <div className="flex justify-end border-t border-border/60 px-2 py-1">
      <button
        type="button"
        disabled={props.disabled || props.refreshing}
        onClick={props.onRefresh}
        data-testid="settings-shell-refresh"
        className="inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-ui-xs text-muted-foreground transition-colors hover:enabled:text-foreground disabled:opacity-50"
      >
        <RotateCcw
          className={cn("size-3", props.refreshing && "animate-spin")}
        />
        {props.refreshing ? "Detecting…" : "Re-detect shells"}
      </button>
    </div>
  );
}

/**
 * The amber annotation on a row, when it has one: a vanished added shell reads
 * "not found" (echoing the add-time probe), a WSL that cannot host a terminal
 * names why. One slot - `missing` and `wslHealth` never coincide, since only
 * detected rows carry health and detected rows are never missing.
 */
function shellRowNotice(entry: ConfigDetectedShell): string | null {
  if (entry.missing) return "not found";
  if (entry.wslHealth === "not-installed") return "WSL not installed";
  if (entry.wslHealth === "no-distro") return "no Linux distribution";
  return null;
}

/**
 * A single selectable option row (the System default row and every concrete
 * shell share this shape). A row that commits a selection and a nested remove
 * control cannot both be `<button>`, so the row is a `div[role=option]` (click +
 * Enter/Space) and the ✕ is a real `<button>` with `stopPropagation`. An
 * unselectable row (broken WSL) stays listed with its notice - hiding it would
 * read as "Traycer doesn't support WSL" - but commits nothing.
 */
function ShellOptionRow(props: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly label: string;
  readonly labelMono: boolean;
  readonly detail: string;
  readonly notice: string | null;
  readonly selectable: boolean;
  readonly testId: string | null;
  readonly onSelect: () => void;
  readonly onRemove: (() => void) | null;
  readonly removeLabel: string;
}) {
  const {
    checked,
    disabled,
    label,
    labelMono,
    detail,
    notice,
    selectable,
    testId,
    onSelect,
    onRemove,
    removeLabel,
  } = props;
  const inert = disabled || !selectable;
  return (
    <div
      role="option"
      aria-selected={checked}
      aria-disabled={!selectable || undefined}
      tabIndex={inert ? -1 : 0}
      data-testid={testId ?? undefined}
      data-checked={checked ? "true" : "false"}
      onClick={() => {
        if (!inert) onSelect();
      }}
      onKeyDown={(event) => {
        if (inert) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        "group flex items-center gap-2 px-3 py-1.5 text-ui-sm outline-none pointer-coarse:min-h-[44px]",
        selectable
          ? "cursor-pointer hover:bg-accent/50 focus-visible:bg-accent/50 data-[checked=true]:bg-accent/30"
          : "cursor-default opacity-70",
      )}
    >
      <Check
        className={cn(
          "size-3.5 shrink-0",
          checked ? "text-[var(--term-ansi-green)]" : "text-transparent",
        )}
      />
      <span className={cn("shrink-0 font-medium", labelMono && "font-mono")}>
        {label}
      </span>
      <StartTruncatedText
        className={cn(
          "min-w-0 flex-1 font-mono text-code-xs",
          notice !== null
            ? "text-[var(--term-ansi-yellow)]"
            : "text-muted-foreground",
        )}
      >
        {detail}
      </StartTruncatedText>
      {notice !== null ? (
        <span className="shrink-0 text-ui-xs text-[var(--term-ansi-yellow)]/80">
          {notice}
        </span>
      ) : null}
      {onRemove !== null ? (
        <button
          type="button"
          disabled={disabled}
          aria-label={removeLabel}
          onClick={(event) => {
            event.stopPropagation();
            if (!disabled) onRemove();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.stopPropagation();
            }
          }}
          className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-[var(--term-ansi-red)] focus-visible:opacity-100 group-hover:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function ProbeStatus(props: {
  readonly input: string;
  readonly isAbsolute: boolean;
  readonly probe:
    | { readonly exists: boolean; readonly executable: boolean }
    | undefined;
}) {
  const { input, isAbsolute, probe } = props;
  let content: { text: string; tone: "muted" | "ok" | "warn" } | null = null;
  if (input.length === 0) {
    content = null;
  } else if (!isAbsolute) {
    content = { text: "an absolute path is required", tone: "muted" };
  } else if (probe === undefined) {
    content = null;
  } else if (probe.exists && probe.executable) {
    content = { text: "✓ found · executable", tone: "ok" };
  } else if (probe.exists) {
    content = { text: "found, but not executable", tone: "warn" };
  } else {
    content = { text: "not found on this computer", tone: "warn" };
  }
  return (
    <div className="min-h-[1.25rem] px-1 py-1 text-ui-xs">
      {content !== null ? (
        <span
          className={cn(
            content.tone === "ok" && "text-[var(--term-ansi-green)]",
            content.tone === "warn" && "text-[var(--term-ansi-yellow)]",
            content.tone === "muted" && "text-muted-foreground",
          )}
        >
          {content.text}
        </span>
      ) : null}
    </div>
  );
}
