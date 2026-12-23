import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, ChevronDown, Plus, TerminalSquare, X } from "lucide-react";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import type {
  HostOverrideRow,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  configurationShellValueSchema,
  configurationTextValueSchema,
  configurationVariableValueSchema,
} from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  VariableRefreshError,
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import { useHostOverridesQuery } from "@/hooks/environment/use-host-overrides-query";
import { useEnvironmentItemsByIdQuery } from "@/hooks/environment/use-provider-environment-items";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  SaveAndNextButton,
  type SaveAndNextField,
} from "@/components/settings/hosts/save-and-next";
import { cn } from "@/lib/utils";
import "@/components/settings/environment/host-overrides.css";
import {
  HostOverrideWriteNotice,
  HostSaveAndNextArrivalFocus,
  HostSaveFeedbackConsumer,
  HostSavedOnBadge,
  type HostOverrideDrafts,
  type HostOverrideWriteFailure,
  type HostSaveQueueFeedback,
} from "./providers/host-env-segment";
import {
  projectEnvItemsForHost,
  projectShellItemForHost,
  useHostTabMeta,
} from "./providers/use-host-live-readiness";
import {
  resetHostFormOnSwitch,
  useHostFormScope,
  writeLocksScope,
} from "./providers/use-host-form-scope";
import {
  HostValueSource,
  UseDefaultButton,
} from "@/components/settings/environment/host-value-source";

const SHELL_FOCUS_KEY = "control:shell";
const SHELL_FIELD: SaveAndNextField = {
  providerId: null,
  kind: "shell",
  key: "shell",
};

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EMPTY_ITEMS: readonly ConfigurationItem[] = [];
const EMPTY_OVERRIDES: readonly HostOverrideRow[] = [];

const SHELL_PRESETS: readonly {
  readonly label: string;
  readonly path: string;
}[] = [
  { label: "zsh", path: "/bin/zsh" },
  { label: "bash", path: "/bin/bash" },
  { label: "fish", path: "/usr/local/bin/fish" },
];

const hostShellOverrideSchema = configurationShellValueSchema.partial({
  args: true,
});

export interface HostVariablesTabProps {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly canEdit: boolean;
  readonly focusKey: string | null;
}

function omitRecordKey<T>(
  record: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const next: Record<string, T> = { ...record };
  delete next[key];
  return next;
}

function readTextValue(value: unknown): string {
  const parsed = configurationTextValueSchema.safeParse(value);
  return parsed.success ? parsed.data.value : "";
}

function readVariableValue(value: unknown): string | null {
  const parsed = configurationVariableValueSchema.safeParse(value);
  return parsed.success ? parsed.data.value : "";
}

function readShell(value: unknown) {
  const parsed = hostShellOverrideSchema.safeParse(value);
  return parsed.success ? parsed.data : { path: "", args: [] };
}

/** A shell as the reset preview shows it: its full command, path and arguments. */
function describeShell(shell: {
  readonly path: string;
  readonly args?: readonly string[];
}): string {
  const path = shell.path.trim();
  if (path.length === 0) return "No shell set";
  return [path, ...(shell.args ?? [])].join(" ");
}

function shellDisplayLabel(path: string): string {
  const trimmed = path.trim();
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed;
}

function HostInheritedVariableRow(props: {
  readonly item: ConfigurationItem;
  readonly overrideRow: HostOverrideRow | null;
  readonly currentValue: string | null;
  readonly savedHostLabel: string | null;
  readonly failure: HostOverrideWriteFailure | null;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly saving: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: (action: "save" | "next") => Promise<boolean>;
  readonly onReset: (revision: string) => void;
}): ReactNode {
  const { item, overrideRow, currentValue, canEdit, pending } = props;
  const effectiveValue =
    overrideRow !== null
      ? readTextValue(overrideRow.value)
      : readVariableValue(item.value);
  const dirty = currentValue !== effectiveValue;
  const field: SaveAndNextField = {
    providerId: null,
    kind: "variable",
    key: item.key,
  };

  return (
    <li
      data-save-and-next-editor=""
      data-host-override-row={overrideRow !== null ? "" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 px-4 py-2.5",
        overrideRow !== null && "pl-5",
      )}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2">
        <Input
          value={item.key}
          disabled
          aria-label={`Name for ${item.key}`}
          font="mono"
          size="xs"
        />
        <Input
          data-focus-key={item.key}
          data-save-and-next-target={`var:${item.key}`}
          value={currentValue ?? ""}
          disabled={pending}
          readOnly={!canEdit}
          placeholder={currentValue === null ? "Unset" : "value"}
          aria-label={`Value for ${item.key} on ${props.hostDisplayName}`}
          font="mono"
          size="xs"
          onChange={(event) => props.onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && dirty) void props.onSave("save");
          }}
        />
        <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-end gap-1.5 empty:hidden">
          {dirty && canEdit ? (
            <>
              <Button
                type="button"
                size="sm"
                className="max-w-full min-w-0 shrink"
                disabled={pending}
                aria-busy={props.saving}
                onClick={() => {
                  void props.onSave("save");
                }}
              >
                {props.saving ? <MutedAgentSpinner /> : null}
                <span className="truncate">
                  Save for {props.hostDisplayName}
                </span>
              </Button>
              <SaveAndNextButton
                field={field}
                disabled={pending}
                save={() => props.onSave("next")}
              />
            </>
          ) : null}
          {!dirty && props.savedHostLabel !== null ? (
            <HostSavedOnBadge hostLabel={props.savedHostLabel} />
          ) : null}
        </div>
      </div>
      <HostOverrideWriteNotice failure={props.failure} />
      <div className="flex flex-wrap items-center gap-2">
        <HostValueSource
          kind={overrideRow === null ? "inherited" : "overridden"}
          environmentName={props.environmentName}
          className={undefined}
        />
        {canEdit && overrideRow !== null ? (
          <UseDefaultButton
            hostName={props.hostDisplayName}
            environmentName={props.environmentName}
            settingName={item.key}
            current={{ text: effectiveValue ?? "Unset", mono: true }}
            fallback={{
              text: readVariableValue(item.value) ?? "Unset",
              mono: true,
            }}
            confirmLabel={`Use ${props.environmentName}’s value on ${props.hostDisplayName}`}
            disabled={pending}
            onConfirm={() => props.onReset(overrideRow.revision)}
          />
        ) : null}
      </div>
    </li>
  );
}

function HostAddedVariableRow(props: {
  readonly row: HostOverrideRow;
  readonly currentValue: string;
  readonly savedHostLabel: string | null;
  readonly failure: HostOverrideWriteFailure | null;
  readonly hostDisplayName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly saving: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: (action: "save" | "next") => Promise<boolean>;
  readonly onRemove: () => void;
}): ReactNode {
  const { row, currentValue, canEdit, pending } = props;
  const effectiveValue = readTextValue(row.value);
  const dirty = currentValue !== effectiveValue;
  const field: SaveAndNextField = {
    providerId: null,
    kind: "host_variable",
    key: row.key,
  };

  return (
    <li
      data-save-and-next-editor=""
      data-host-override-row=""
      className="flex min-w-0 flex-col gap-1.5 py-2.5 pr-4 pl-5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2">
        <Input
          value={row.key}
          disabled
          aria-label={`Name for ${row.key}`}
          font="mono"
          size="xs"
        />
        <Input
          data-focus-key={row.key}
          data-save-and-next-target={`var:${row.key}`}
          value={currentValue}
          disabled={pending}
          readOnly={!canEdit}
          placeholder="value"
          aria-label={`Value for ${row.key} on ${props.hostDisplayName}`}
          font="mono"
          size="xs"
          onChange={(event) => props.onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && dirty) void props.onSave("save");
          }}
        />
        <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-end gap-1.5 empty:hidden">
          {dirty && canEdit ? (
            <>
              <Button
                type="button"
                size="sm"
                className="max-w-full min-w-0 shrink"
                disabled={pending}
                aria-busy={props.saving}
                onClick={() => {
                  void props.onSave("save");
                }}
              >
                {props.saving ? <MutedAgentSpinner /> : null}
                <span className="truncate">
                  Save for {props.hostDisplayName}
                </span>
              </Button>
              <SaveAndNextButton
                field={field}
                disabled={pending}
                save={() => props.onSave("next")}
              />
            </>
          ) : null}
          {!dirty && props.savedHostLabel !== null ? (
            <HostSavedOnBadge hostLabel={props.savedHostLabel} />
          ) : null}
        </div>
      </div>
      <HostOverrideWriteNotice failure={props.failure} />
      <div className="flex flex-wrap items-center gap-2">
        <HostValueSource
          kind="host-only"
          environmentName=""
          className={undefined}
        />
        {canEdit ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={props.onRemove}
          >
            Remove
          </Button>
        ) : null}
      </div>
    </li>
  );
}

type ShellSaveAction = "shell" | "preset" | "next";

function ShellPresetMenu(props: {
  readonly label: string;
  readonly fallbackLabel: string;
  readonly value: string;
  readonly inherited: boolean;
  readonly overridden: boolean;
  readonly disabled: boolean;
  readonly onPick: (path: string) => void;
}): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.disabled}
          data-testid="host-shell-picker"
        >
          <span>{props.label}</span>
          <ChevronDown className="size-3.5" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={props.inherited ? "__inherit" : props.value}
          onValueChange={(value) =>
            props.onPick(value === "__inherit" ? "" : value)
          }
        >
          {/* An overridden shell goes back through Use default and its preview. */}
          {props.overridden ? null : (
            <>
              <DropdownMenuRadioItem value="__inherit">
                {props.fallbackLabel}
              </DropdownMenuRadioItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuLabel>Common shell paths</DropdownMenuLabel>
          {SHELL_PRESETS.map((preset) => (
            <DropdownMenuRadioItem key={preset.path} value={preset.path}>
              <span className="font-mono text-ui-xs">
                {preset.label} · {preset.path}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function HostShellSection(props: {
  readonly shellOverride: HostOverrideRow | null;
  readonly inheritedShellPath: string;
  /** The environment's shell for this host, for the reset preview. */
  readonly inheritedShell: string;
  readonly shownShellPath: string;
  readonly shellChanged: boolean;
  readonly savedHostLabel: string | null;
  readonly failure: HostOverrideWriteFailure | null;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly saving: boolean;
  readonly onSaveShellPath: (
    nextPath: string,
    action: ShellSaveAction,
  ) => Promise<boolean>;
  readonly onResetShell: (revision: string) => void;
}): ReactNode {
  const {
    shellOverride,
    inheritedShellPath,
    shownShellPath,
    shellChanged,
    canEdit,
    pending,
    onSaveShellPath,
  } = props;
  const fallbackLabel = inheritedShellPath.trim()
    ? `Inherit ${shellDisplayLabel(inheritedShellPath)}`
    : "None";
  // An empty path is no edit: an overridden shell goes back through Use
  // default, and a cleared field still names the saved shell.
  const typedSaveable = shellChanged && shownShellPath.trim().length > 0;
  const { savedPath, emptyLabel } = savedShellLabel(
    shellOverride,
    fallbackLabel,
  );
  const pickerLabel = shellPickerLabel(
    shownShellPath,
    shellOverride === null && !shellChanged,
    emptyLabel,
  );

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-ui-sm font-medium text-foreground">Shell</h2>
      <div
        data-save-and-next-editor=""
        data-host-override-row={shellOverride !== null ? "" : undefined}
        className={cn(
          "flex flex-col gap-2 rounded-lg border border-border/60 px-3 py-3",
          shellOverride !== null && "pl-4",
        )}
        data-testid="host-shell-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-ui-sm font-medium text-foreground">
            <TerminalSquare
              className="size-4 text-muted-foreground"
              aria-hidden
            />
            <span>Shell</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ShellPresetMenu
              label={pickerLabel}
              fallbackLabel={fallbackLabel}
              value={shownShellPath}
              inherited={shellOverride === null && !shellChanged}
              overridden={shellOverride !== null}
              disabled={!canEdit || pending}
              onPick={(path) => {
                void onSaveShellPath(path, "preset");
              }}
            />
            <Input
              data-focus-key={SHELL_FOCUS_KEY}
              data-save-and-next-target="shell"
              value={shownShellPath}
              disabled={pending}
              readOnly={!canEdit}
              placeholder={emptyLabel}
              aria-label={`Shell path on ${props.hostDisplayName}`}
              font="mono"
              size="xs"
              className="w-48 max-w-full"
              onChange={(event) => props.onDraftChange(event.target.value)}
              onBlur={() => {
                if (savedPath !== null && !shownShellPath.trim())
                  props.onDraftChange(savedPath);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && typedSaveable) {
                  void onSaveShellPath(shownShellPath, "shell");
                }
              }}
            />
            {typedSaveable && canEdit ? (
              <>
                <Button
                  className="max-w-full min-w-0 shrink"
                  type="button"
                  size="sm"
                  disabled={pending}
                  aria-busy={props.saving}
                  onClick={() => {
                    void onSaveShellPath(shownShellPath, "shell");
                  }}
                >
                  {props.saving ? <MutedAgentSpinner /> : null}
                  <span className="truncate">
                    Save for {props.hostDisplayName}
                  </span>
                </Button>
                <SaveAndNextButton
                  field={SHELL_FIELD}
                  hasField={() => true}
                  disabled={pending}
                  save={() => onSaveShellPath(shownShellPath, "next")}
                />
              </>
            ) : null}
            {!shellChanged && props.savedHostLabel !== null ? (
              <HostSavedOnBadge hostLabel={props.savedHostLabel} />
            ) : null}
          </div>
        </div>
        <HostOverrideWriteNotice failure={props.failure} />
        <div className="flex flex-wrap items-center gap-2">
          <HostValueSource
            kind={shellOverride === null ? "inherited" : "overridden"}
            environmentName={props.environmentName}
            className={undefined}
          />
          {canEdit && shellOverride !== null ? (
            <UseDefaultButton
              hostName={props.hostDisplayName}
              environmentName={props.environmentName}
              settingName="the shell"
              current={{
                text: describeShell(readShell(shellOverride.value)),
                mono: true,
              }}
              fallback={{ text: props.inheritedShell, mono: true }}
              confirmLabel={`Use ${props.environmentName}’s shell on ${props.hostDisplayName}`}
              disabled={pending}
              onConfirm={() => props.onResetShell(shellOverride.revision)}
            />
          ) : null}
        </div>
      </div>
    </section>
  );
}

function HostAddVariableFooter(props: {
  readonly adding: boolean;
  readonly newName: string;
  readonly newValue: string;
  readonly failure: HostOverrideWriteFailure | null;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly applyDisabled: boolean;
  readonly applying: boolean;
  readonly onStartAdding: () => void;
  readonly onNameChange: (value: string) => void;
  readonly onValueChange: (value: string) => void;
  readonly onCommit: () => Promise<boolean>;
  readonly onDiscard: () => void;
}): ReactNode {
  const addNameRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (props.adding) {
      addNameRef.current?.focus();
    }
  }, [props.adding]);

  if (!props.adding) {
    return (
      <div className="border-t border-border/50 px-4 py-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!props.canEdit || props.pending}
          onClick={props.onStartAdding}
        >
          <Plus className="size-3.5" aria-hidden />
          Add a variable
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 border-t border-border/50 px-4 py-2.5">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_fit-content(40%)] items-center gap-2">
        <Input
          ref={addNameRef}
          value={props.newName}
          disabled={!props.canEdit || props.pending}
          onChange={(event) => props.onNameChange(event.target.value)}
          placeholder="NODE_ENV"
          aria-label="New variable name"
          font="mono"
          size="xs"
          autoComplete="off"
          spellCheck={false}
        />
        <Input
          value={props.newValue}
          disabled={!props.canEdit || props.pending}
          onChange={(event) => props.onValueChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !props.applyDisabled) {
              void props.onCommit();
            }
          }}
          placeholder="value"
          aria-label="Value"
          font="mono"
          size="xs"
          autoComplete="off"
          spellCheck={false}
        />
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Apply variable"
            aria-busy={props.applying}
            disabled={
              props.applyDisabled || !ENV_KEY_PATTERN.test(props.newName.trim())
            }
            onClick={() => {
              void props.onCommit();
            }}
          >
            {props.applying ? (
              <MutedAgentSpinner />
            ) : (
              <Check className="size-3.5" aria-hidden />
            )}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Discard variable"
            disabled={props.pending}
            onClick={props.onDiscard}
          >
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
      </div>
      <HostOverrideWriteNotice failure={props.failure} />
    </div>
  );
}

/**
 * Host `Variables & shell` tab (seam 2). 100% cloud-authoritative: reads and
 * writes `authn-v3` items and per-host overrides with zero host dials or
 * sandbox wakes.
 */
export function HostVariablesTab(props: HostVariablesTabProps): ReactNode {
  return (
    <HostSaveFeedbackConsumer>
      {(feedback) => <HostVariablesTabBody {...props} feedback={feedback} />}
    </HostSaveFeedbackConsumer>
  );
}

interface SavedHostCompletion {
  readonly label: string;
  readonly filterScopeKey: string;
}

function useFocusKeyInContainer(input: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly focusKey: string | null;
  readonly scopeKey: string;
  readonly addedVars: readonly HostOverrideRow[];
  readonly envVars: readonly ConfigurationItem[];
  readonly pending: boolean;
  readonly shellPending: boolean;
}): void {
  const { containerRef, focusKey, scopeKey, addedVars, envVars } = input;
  const pending =
    focusKey === SHELL_FOCUS_KEY ? input.shellPending : input.pending;
  const focused = useRef<string | null>(null);
  useEffect(() => {
    const target = focusKey === null ? null : `${scopeKey}\0${focusKey}`;
    if (focused.current === target) return;
    focused.current = null;
    if (target === null || pending || containerRef.current === null) return;
    const candidates =
      containerRef.current.querySelectorAll<HTMLElement>("[data-focus-key]");
    for (const node of candidates) {
      if (node.dataset.focusKey === focusKey) {
        node.scrollIntoView({ block: "nearest" });
        node.focus();
        if (node.ownerDocument.activeElement === node) focused.current = target;
        break;
      }
    }
  }, [containerRef, focusKey, scopeKey, addedVars, envVars, pending]);
}

function useSavedHostsForFilter(currentFilterKey: string | null): {
  readonly savedLabelFor: (key: string) => string | null;
  readonly recordSaved: (
    key: string,
    label: string | null,
    pressedFilterKey: string | null,
  ) => void;
  readonly clearSaved: (key: string) => void;
  readonly resetSaved: () => void;
} {
  const [savedHosts, setSavedHosts] = useState<
    Readonly<Partial<Record<string, SavedHostCompletion>>>
  >({});
  const [lastFilterKey, setLastFilterKey] = useState<string | null>(
    currentFilterKey,
  );
  if (lastFilterKey !== currentFilterKey) {
    setLastFilterKey(currentFilterKey);
    setSavedHosts({});
  }
  const savedLabelFor = (key: string): string | null => {
    if (currentFilterKey === null) return null;
    const entry = savedHosts[key];
    return entry !== undefined && entry.filterScopeKey === currentFilterKey
      ? entry.label
      : null;
  };
  const recordSaved = (
    key: string,
    label: string | null,
    pressedFilterKey: string | null,
  ): void => {
    setSavedHosts((prev) =>
      label === null || pressedFilterKey === null
        ? omitRecordKey(prev, key)
        : {
            ...prev,
            [key]: { label, filterScopeKey: pressedFilterKey },
          },
    );
  };
  const clearSaved = (key: string): void => {
    setSavedHosts((prev) => omitRecordKey(prev, key));
  };
  const resetSaved = (): void => {
    setSavedHosts({});
  };
  return { savedLabelFor, recordSaved, clearSaved, resetSaved };
}

interface ShellDraft {
  readonly path: string;
  // A path edit must send the arguments from the same row as its revision.
  readonly basis: HostOverrideRow | null;
}

function resolveShellState(
  envItems: readonly ConfigurationItem[],
  overrides: readonly HostOverrideRow[],
  hostOs: HostOs | null,
  shellDraft: ShellDraft | null,
): {
  readonly shellOverride: HostOverrideRow | null;
  readonly inheritedShellPath: string;
  readonly inheritedShellArgs: readonly string[];
  readonly inheritedShell: string;
  readonly shownShellPath: string;
  readonly shellChanged: boolean;
  readonly shellArgs: string[];
  readonly shellRevision: string | null;
  readonly effectiveShellPath: string;
} {
  const inherited = readShell(projectShellItemForHost(envItems, hostOs)?.value);
  const shellOverride =
    overrides.find((row) => row.kind === "shell" && row.key === "shell") ??
    null;
  const effective =
    shellOverride === null ? inherited : readShell(shellOverride.value);
  const basis = shellDraft === null ? shellOverride : shellDraft.basis;
  let source = effective;
  if (basis !== shellOverride) {
    source = basis === null ? inherited : readShell(basis.value);
  }
  const shownShellPath = shellDraft?.path ?? effective.path;
  return {
    shellOverride,
    inheritedShellPath: inherited.path,
    inheritedShellArgs: inherited.args ?? [],
    inheritedShell: describeShell(inherited),
    shownShellPath,
    shellChanged: shownShellPath.trim() !== effective.path.trim(),
    shellArgs: source.args ?? [],
    shellRevision: basis?.revision ?? null,
    effectiveShellPath: effective.path,
  };
}

function savedShellLabel(
  shellOverride: HostOverrideRow | null,
  fallbackLabel: string,
): { readonly savedPath: string | null; readonly emptyLabel: string } {
  if (shellOverride === null)
    return { savedPath: null, emptyLabel: fallbackLabel };
  const savedPath = readShell(shellOverride.value).path;
  return { savedPath, emptyLabel: shellDisplayLabel(savedPath) };
}

function shellPickerLabel(
  shownShellPath: string,
  inheriting: boolean,
  fallbackLabel: string,
): string {
  return !shownShellPath.trim() || inheriting
    ? fallbackLabel
    : shellDisplayLabel(shownShellPath);
}

/** A shell saved as the environment's own follows the environment again. */
function shellFollowsEnvironment(
  path: string,
  args: readonly string[],
  inheritedPath: string,
  inheritedArgs: readonly string[],
): boolean {
  if (path.length === 0) return true;
  return (
    path === inheritedPath.trim() &&
    args.length === inheritedArgs.length &&
    args.every((arg, index) => arg === inheritedArgs[index])
  );
}

interface VariablesRead {
  readonly data: unknown;
  readonly isError: boolean;
  readonly refetch: () => Promise<unknown>;
}

function VariablesReadStatus(props: {
  readonly items: VariablesRead;
  readonly overrides: VariablesRead;
  readonly empty: boolean;
}): ReactNode {
  const missing = [props.items, props.overrides].filter(
    (read) => read.data === undefined,
  );
  const failed = missing.filter((read) => read.isError);
  if (failed.length > 0) {
    return (
      <TeamReadFailed
        message="Couldn't load variables and shell."
        onRetry={() => {
          for (const read of failed) void read.refetch();
        }}
      />
    );
  }
  if (!props.empty) return null;
  if (missing.length > 0) {
    return (
      <div role="status" aria-label="Loading variables">
        <MutedAgentSpinner />
      </div>
    );
  }
  return (
    <p className="px-3 py-4 text-ui-xs text-muted-foreground">No variables.</p>
  );
}

function HostVariablesTabBody(
  props: HostVariablesTabProps & {
    readonly feedback: HostSaveQueueFeedback | null;
  },
): ReactNode {
  const { environmentId, hostId, canEdit, focusKey, feedback } = props;
  const meta = useHostTabMeta({ environmentId, hostId });
  const envItemsQuery = useEnvironmentItemsByIdQuery({
    environmentId,
    enabled: environmentId !== null,
  });
  const overridesQuery = useHostOverridesQuery({
    environmentId,
    hostId,
    enabled: environmentId !== null,
  });
  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const writeSlot = useWriteSlot<string>();
  const pending =
    writeSlot.holder !== null ||
    putOverride.isPending ||
    deleteOverride.isPending;

  const [drafts, setDrafts] = useState<HostOverrideDrafts>({});
  const [shellDraft, setShellDraft] = useState<ShellDraft | null>(null);
  const [failures, setFailures] = useState<
    Readonly<Record<string, HostOverrideWriteFailure>>
  >({});
  const saved = useSavedHostsForFilter(feedback?.filterScopeKey ?? null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const addDraftGenRef = useRef(0);
  const scope = useHostFormScope(`${environmentId ?? ""}\0${hostId}`);
  const [writeScope, setWriteScope] = useState<string | null>(null);
  const locked = writeLocksScope(scope, pending, writeScope);
  resetHostFormOnSwitch(scope, () => {
    setDrafts({});
    setShellDraft(null);
    setFailures({});
    saved.resetSaved();
    setAdding(false);
    setNewName("");
    setNewValue("");
  });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const envItems = envItemsQuery.data ?? EMPTY_ITEMS;
  const overrides = overridesQuery.data ?? EMPTY_OVERRIDES;

  const envVars = useMemo(
    () => projectEnvItemsForHost(envItems, "variable", meta.hostOs, null),
    [envItems, meta.hostOs],
  );

  const overrideByKey = useMemo(() => {
    const map = new Map<string, HostOverrideRow>();
    for (const row of overrides) {
      if (row.kind === "variable") map.set(row.key, row);
    }
    return map;
  }, [overrides]);

  const addedVars = useMemo(
    () =>
      overrides
        .filter((row) => row.kind === "host_variable")
        .sort((a, b) => a.key.localeCompare(b.key)),
    [overrides],
  );

  const shellPending =
    pending ||
    envItemsQuery.data === undefined ||
    overridesQuery.data === undefined;
  useFocusKeyInContainer({
    containerRef,
    focusKey,
    scopeKey: scope.scopeKey,
    addedVars,
    envVars,
    pending,
    shellPending,
  });

  if (environmentId === null) return null;

  const {
    shellOverride,
    inheritedShellPath,
    inheritedShellArgs,
    inheritedShell,
    shownShellPath,
    shellChanged,
    shellArgs,
    shellRevision,
    effectiveShellPath,
  } = resolveShellState(envItems, overrides, meta.hostOs, shellDraft);

  const setFailureIfHere = (
    pressed: string,
    issueKey: string,
    failure: HostOverrideWriteFailure | null,
  ): void => {
    if (!scope.matches(pressed)) return;
    setFailures((prev) =>
      failure === null
        ? omitRecordKey(prev, issueKey)
        : { ...prev, [issueKey]: failure },
    );
  };

  const setSavedIfHere = (
    pressed: string,
    savedKey: string,
    terminalLabel: string | null,
    pressedFilterKey: string | null,
  ): void => {
    if (!scope.matches(pressed)) return;
    saved.recordSaved(savedKey, terminalLabel, pressedFilterKey);
  };

  const updateDraft = (
    draftKey: string,
    value: string,
    effective: { value: string | null; revision: string | null },
  ): void => {
    if (!canEdit) return;
    setDrafts((prev) => {
      const { revision } = prev[draftKey] ?? effective;
      // Typing through a refreshed value does not accept its revision.
      return value === effective.value && revision === effective.revision
        ? omitRecordKey(prev, draftKey)
        : { ...prev, [draftKey]: { value, revision } };
    });
    setFailures((prev) => omitRecordKey(prev, draftKey));
    saved.clearSaved(draftKey);
  };

  const keepDraftRevision = (
    pressed: string,
    key: string,
    revision: string | null,
  ): void => {
    const submitted = drafts[key];
    if (submitted === undefined || !scope.matches(pressed)) return;
    setDrafts((prev) =>
      prev[key] === submitted
        ? { ...prev, [key]: { ...submitted, revision } }
        : prev,
    );
  };

  const recordSaveRefusal = (
    pressed: string,
    key: string,
    answer: HostOverrideWriteAnswer,
  ): void => {
    setFailureIfHere(pressed, key, { kind: "answer", answer });
    if (answer.outcome === "conflict") {
      keepDraftRevision(pressed, key, answer.current?.revision ?? null);
    }
  };

  const clearSubmittedDraft = (key: string): void => {
    if (key === "shell") {
      setShellDraft((prev) => (prev === shellDraft ? null : prev));
      return;
    }
    setDrafts((prev) =>
      prev[key] === drafts[key] ? omitRecordKey(prev, key) : prev,
    );
  };

  const saveVariableOverride = async (input: {
    readonly kind: "variable" | "host_variable";
    readonly key: string;
    readonly value: string;
    readonly revision: string | null;
    readonly issueKey: string;
    readonly action: "save" | "next" | "add";
    readonly expectedAddGen: number | null;
  }): Promise<boolean> => {
    if (!canEdit) return false;
    const release = writeSlot.take(
      input.action === "next" ? "next" : input.issueKey,
    );
    if (release === null) return false;
    const pressed = scope.capture();
    const draftKey = `${input.kind}:${input.key}`;
    const pressedFilterKey = feedback?.filterScopeKey ?? null;
    const terminalLabel =
      feedback === null
        ? null
        : feedback.terminalHostLabel(hostId, {
            providerId: null,
            kind: input.kind,
            key: input.key,
          });
    const matchesAddDraft = (): boolean =>
      input.expectedAddGen === null ||
      addDraftGenRef.current === input.expectedAddGen;
    setWriteScope(pressed);
    try {
      const answer = await putOverride.mutateAsync({
        environmentId,
        hostId,
        kind: input.kind,
        key: input.key,
        value: { value: input.value },
        revision: input.revision,
      });
      if (answer.outcome !== "saved") {
        if (matchesAddDraft()) {
          recordSaveRefusal(pressed, input.issueKey, answer);
        }
        setSavedIfHere(pressed, draftKey, null, null);
        return false;
      }
      if (scope.matches(pressed)) {
        clearSubmittedDraft(draftKey);
        if (matchesAddDraft()) {
          setFailures((prev) => omitRecordKey(prev, input.issueKey));
        }
      }
      setSavedIfHere(pressed, draftKey, terminalLabel, pressedFilterKey);
      return true;
    } catch (error: unknown) {
      if (matchesAddDraft()) {
        if (error instanceof VariableRefreshError && input.action !== "add") {
          keepDraftRevision(pressed, draftKey, error.revision);
        }
        setFailureIfHere(pressed, input.issueKey, { kind: "error", error });
      }
      setSavedIfHere(pressed, draftKey, null, null);
      return false;
    } finally {
      release();
    }
  };

  const removeOverride = async (
    kind: "variable" | "host_variable" | "shell",
    key: string,
    revision: string,
  ): Promise<void> => {
    if (!canEdit) return;
    const release = writeSlot.take("remove");
    if (release === null) return;
    const pressed = scope.capture();
    const recordKey = kind === "shell" ? "shell" : `${kind}:${key}`;
    setWriteScope(pressed);
    setSavedIfHere(pressed, recordKey, null, null);
    try {
      const answer = await deleteOverride.mutateAsync({
        environmentId,
        hostId,
        kind,
        key,
        revision,
      });
      if (answer.outcome === "saved" && scope.matches(pressed)) {
        clearSubmittedDraft(recordKey);
      }
      setFailureIfHere(
        pressed,
        recordKey,
        answer.outcome === "saved" ? null : { kind: "answer", answer },
      );
    } catch (error: unknown) {
      setFailureIfHere(pressed, recordKey, { kind: "error", error });
    } finally {
      release();
    }
  };

  const commitAddedVariable = async (): Promise<boolean> => {
    const trimmedName = newName.trim();
    if (!canEdit || !ENV_KEY_PATTERN.test(trimmedName)) return false;
    const pressed = scope.capture();
    const addGen = addDraftGenRef.current;
    const ok = await saveVariableOverride({
      kind: "host_variable",
      key: trimmedName,
      value: newValue,
      revision: null,
      issueKey: "add",
      action: "add",
      expectedAddGen: addGen,
    });
    if (ok && scope.matches(pressed) && addDraftGenRef.current === addGen) {
      addDraftGenRef.current += 1;
      setAdding(false);
      setNewName("");
      setNewValue("");
    }
    return ok;
  };

  const updateShellDraft = (path: string): void => {
    if (!canEdit) return;
    setShellDraft((prev) => {
      const basis = prev === null ? shellOverride : prev.basis;
      return path === effectiveShellPath &&
        basis?.revision === shellOverride?.revision
        ? null
        : { path, basis };
    });
    setFailures((prev) => omitRecordKey(prev, "shell"));
    saved.clearSaved("shell");
  };

  const recordShellRefusal = (
    pressed: string,
    path: string,
    answer: HostOverrideWriteAnswer,
  ): void => {
    if (!scope.matches(pressed)) return;
    setFailureIfHere(pressed, "shell", { kind: "answer", answer });
    setSavedIfHere(pressed, "shell", null, null);
    if (answer.outcome === "conflict") {
      setShellDraft((prev) =>
        prev === shellDraft ? { path, basis: answer.current } : prev,
      );
    }
  };

  const saveShellPath = async (
    nextPath: string,
    action: ShellSaveAction,
  ): Promise<boolean> => {
    if (!canEdit) return false;
    const release = writeSlot.take(action);
    if (release === null) return false;
    const pressed = scope.capture();
    const trimmed = nextPath.trim();
    const pressedFilterKey = feedback?.filterScopeKey ?? null;
    const terminalLabel =
      feedback === null
        ? null
        : feedback.terminalHostLabel(hostId, SHELL_FIELD);
    setWriteScope(pressed);
    const followsEnvironment = shellFollowsEnvironment(
      trimmed,
      shellArgs,
      inheritedShellPath,
      inheritedShellArgs,
    );
    try {
      if (followsEnvironment && shellRevision === null) {
        if (shellOverride !== null) {
          recordShellRefusal(pressed, nextPath, {
            outcome: "conflict",
            current: shellOverride,
          });
          return false;
        }
        if (scope.matches(pressed)) {
          clearSubmittedDraft("shell");
          setFailures((prev) => omitRecordKey(prev, "shell"));
        }
        return true;
      }
      const answer =
        followsEnvironment && shellRevision !== null
          ? await deleteOverride.mutateAsync({
              environmentId,
              hostId,
              kind: "shell",
              key: "shell",
              revision: shellRevision,
            })
          : await putOverride.mutateAsync({
              environmentId,
              hostId,
              kind: "shell",
              key: "shell",
              value: { path: trimmed, args: shellArgs },
              revision: shellRevision,
            });
      if (answer.outcome !== "saved") {
        recordShellRefusal(pressed, nextPath, answer);
        return false;
      }
      if (scope.matches(pressed)) {
        clearSubmittedDraft("shell");
        setFailures((prev) => omitRecordKey(prev, "shell"));
      }
      setSavedIfHere(pressed, "shell", terminalLabel, pressedFilterKey);
      return true;
    } catch (error: unknown) {
      setFailureIfHere(pressed, "shell", { kind: "error", error });
      setSavedIfHere(pressed, "shell", null, null);
      return false;
    } finally {
      release();
    }
  };

  const totalVarCount = envVars.length + addedVars.length;
  const { savedLabelFor } = saved;

  // A value is editable only once both reads answer: before the host's
  // overrides arrive, an overridden row would read as inherited.
  if (envItemsQuery.data === undefined || overridesQuery.data === undefined) {
    return (
      <div className="flex flex-col gap-6" data-testid="host-variables-tab">
        <VariablesReadStatus
          items={envItemsQuery}
          overrides={overridesQuery}
          empty
        />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex flex-col gap-6"
      data-testid="host-variables-tab"
    >
      <section className="flex flex-col gap-2">
        <h2 className="px-1 font-semibold text-ui-xs text-muted-foreground">
          Variables
        </h2>
        <div className="overflow-clip rounded-lg border border-border/60 bg-card/40">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2 border-b border-border/50 bg-foreground/3 px-4 py-2 text-ui-xs font-medium text-muted-foreground">
            <span>Name</span>
            <span>Value</span>
          </div>

          <VariablesReadStatus
            items={envItemsQuery}
            overrides={overridesQuery}
            empty={totalVarCount === 0 && !adding}
          />

          <ul className="divide-y divide-border/50">
            {envVars.map((item) => {
              const overrideRow = overrideByKey.get(item.key) ?? null;
              const effectiveValue =
                overrideRow !== null
                  ? readTextValue(overrideRow.value)
                  : readVariableValue(item.value);
              const draftKey = `variable:${item.key}`;
              const effective = {
                value: effectiveValue,
                revision: overrideRow?.revision ?? null,
              };
              const draft = drafts[draftKey] ?? effective;
              return (
                <HostInheritedVariableRow
                  key={item.key}
                  item={item}
                  overrideRow={overrideRow}
                  currentValue={draft.value}
                  savedHostLabel={savedLabelFor(draftKey)}
                  failure={failures[draftKey] ?? null}
                  hostDisplayName={meta.hostDisplayName}
                  environmentName={meta.environmentName}
                  canEdit={canEdit}
                  pending={pending}
                  saving={writeSlot.holder === draftKey}
                  onDraftChange={(value) =>
                    updateDraft(draftKey, value, effective)
                  }
                  onSave={(action) =>
                    saveVariableOverride({
                      kind: "variable",
                      key: item.key,
                      ...draft,
                      value: draft.value ?? "",
                      issueKey: draftKey,
                      action,
                      expectedAddGen: null,
                    })
                  }
                  onReset={(revision) => {
                    void removeOverride("variable", item.key, revision);
                  }}
                />
              );
            })}

            {addedVars.map((row) => {
              const effectiveValue = readTextValue(row.value);
              const draftKey = `host_variable:${row.key}`;
              const effective = {
                value: effectiveValue,
                revision: row.revision,
              };
              const draft = drafts[draftKey] ?? effective;
              return (
                <HostAddedVariableRow
                  key={`added:${row.key}`}
                  row={row}
                  currentValue={draft.value}
                  savedHostLabel={savedLabelFor(draftKey)}
                  failure={failures[draftKey] ?? null}
                  hostDisplayName={meta.hostDisplayName}
                  canEdit={canEdit}
                  pending={pending}
                  saving={writeSlot.holder === draftKey}
                  onDraftChange={(value) =>
                    updateDraft(draftKey, value, effective)
                  }
                  onSave={(action) =>
                    saveVariableOverride({
                      kind: "host_variable",
                      key: row.key,
                      ...draft,
                      issueKey: draftKey,
                      action,
                      expectedAddGen: null,
                    })
                  }
                  onRemove={() => {
                    void removeOverride("host_variable", row.key, row.revision);
                  }}
                />
              );
            })}
          </ul>

          <HostAddVariableFooter
            adding={adding}
            newName={newName}
            newValue={newValue}
            failure={failures["add"] ?? null}
            canEdit={canEdit}
            pending={locked}
            applyDisabled={pending}
            applying={writeSlot.holder === "add"}
            onStartAdding={() => {
              addDraftGenRef.current += 1;
              setAdding(true);
            }}
            onNameChange={(value) => {
              addDraftGenRef.current += 1;
              setNewName(value);
              setFailures((prev) => omitRecordKey(prev, "add"));
            }}
            onValueChange={(value) => {
              addDraftGenRef.current += 1;
              setNewValue(value);
              setFailures((prev) => omitRecordKey(prev, "add"));
            }}
            onCommit={commitAddedVariable}
            onDiscard={() => {
              addDraftGenRef.current += 1;
              setAdding(false);
              setNewName("");
              setNewValue("");
              setFailures((prev) => omitRecordKey(prev, "add"));
            }}
          />
        </div>
      </section>

      <HostShellSection
        shellOverride={shellOverride}
        inheritedShellPath={inheritedShellPath}
        inheritedShell={inheritedShell}
        shownShellPath={shownShellPath}
        shellChanged={shellChanged}
        savedHostLabel={savedLabelFor("shell")}
        failure={failures["shell"] ?? null}
        hostDisplayName={meta.hostDisplayName}
        environmentName={meta.environmentName}
        canEdit={canEdit}
        pending={shellPending}
        saving={writeSlot.holder === "shell"}
        onDraftChange={updateShellDraft}
        onSaveShellPath={saveShellPath}
        onResetShell={(revision) => {
          void removeOverride("shell", "shell", revision);
        }}
      />

      <HostSaveAndNextArrivalFocus
        containerRef={containerRef}
        environmentId={environmentId}
        hostId={hostId}
        providerId={null}
        envItems={envItems}
        overrides={overrides}
      />
    </div>
  );
}
