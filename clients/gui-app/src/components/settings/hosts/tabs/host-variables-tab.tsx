import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Plus, TerminalSquare, X } from "lucide-react";
import { z } from "zod";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  configurationShellValueSchema,
  configurationTextValueSchema,
} from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import { useHostOverridesQuery } from "@/hooks/environment/use-host-overrides-query";
import { useEnvironmentItemsByIdQuery } from "@/hooks/environment/use-provider-environment-items";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import { cn } from "@/lib/utils";
import "@/components/settings/environment/host-overrides.css";
import {
  projectEnvItemsForHost,
  projectShellItemForHost,
  useHostTabMeta,
} from "./providers/use-host-live-readiness";
import {
  resetHostFormOnSwitch,
  useHostFormScope,
} from "./providers/use-host-form-scope";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EMPTY_ITEMS: readonly ConfigurationItem[] = [];
const EMPTY_OVERRIDES: readonly HostOverrideRow[] = [];

const SHELL_PRESETS: readonly { readonly label: string; readonly path: string }[] =
  [
    { label: "zsh", path: "/bin/zsh" },
    { label: "bash", path: "/bin/bash" },
    { label: "fish", path: "/usr/local/bin/fish" },
  ];

const hostShellOverrideSchema = z.object({
  path: z.string(),
  args: z.array(z.string()).optional(),
});

export interface HostVariablesTabProps {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly canEdit: boolean;
  readonly focusKey: string | null;
}

function readTextValue(value: unknown): string {
  const parsed = configurationTextValueSchema.safeParse(value);
  return parsed.success ? parsed.data.value : "";
}

function readShellPath(value: unknown): string {
  const parsed = hostShellOverrideSchema.safeParse(value);
  if (parsed.success) return parsed.data.path;
  const cfg = configurationShellValueSchema.safeParse(value);
  return cfg.success ? cfg.data.path : "";
}

function shellDisplayLabel(path: string): string {
  const trimmed = path.trim();
  if (trimmed.length === 0) return "None";
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed;
}

function HostInheritedVariableRow(props: {
  readonly item: ConfigurationItem;
  readonly overrideRow: HostOverrideRow | null;
  readonly currentValue: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: () => Promise<boolean>;
  readonly onReset: (revision: string) => void;
}): ReactNode {
  const { item, overrideRow, currentValue, canEdit, pending } = props;
  const effectiveValue =
    overrideRow !== null
      ? readTextValue(overrideRow.value)
      : readTextValue(item.value);
  const dirty = currentValue !== effectiveValue;

  return (
    <li
      data-host-override-row={overrideRow !== null ? "" : undefined}
      className={cn(
        "flex flex-col gap-1.5 px-3 py-2.5",
        overrideRow !== null && "pl-4",
      )}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2">
        <Input
          value={item.key}
          disabled
          aria-label={`Name for ${item.key}`}
          font="mono"
          size="xs"
        />
        <Input
          data-focus-key={item.key}
          value={currentValue}
          disabled={!canEdit || pending}
          placeholder="value"
          aria-label={`Value for ${item.key} on ${props.hostDisplayName}`}
          font="mono"
          size="xs"
          onChange={(event) => props.onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && dirty) void props.onSave();
          }}
        />
        <div className="flex items-center gap-1.5">
          {dirty && canEdit ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={pending}
                onClick={() => {
                  void props.onSave();
                }}
              >
                {pending ? <MutedAgentSpinner /> : null}
                Save
              </Button>
              <SaveAndNextButton
                hasField={() => true}
                disabled={pending}
                save={props.onSave}
              />
            </>
          ) : null}
        </div>
      </div>
      {overrideRow !== null ? (
        <div className="flex flex-wrap items-center gap-2">
          <span data-host-override-only-tag="">
            {props.hostDisplayName} only
          </span>
          {canEdit ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => props.onReset(overrideRow.revision)}
            >
              Use {props.environmentName}&apos;s value
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function HostAddedVariableRow(props: {
  readonly row: HostOverrideRow;
  readonly currentValue: string;
  readonly hostDisplayName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: () => Promise<boolean>;
  readonly onRemove: () => void;
}): ReactNode {
  const { row, currentValue, canEdit, pending } = props;
  const effectiveValue = readTextValue(row.value);
  const dirty = currentValue !== effectiveValue;

  return (
    <li
      data-host-override-row=""
      className="flex flex-col gap-1.5 py-2.5 pr-3 pl-4"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2">
        <Input
          value={row.key}
          disabled
          aria-label={`Name for ${row.key}`}
          font="mono"
          size="xs"
        />
        <Input
          data-focus-key={row.key}
          value={currentValue}
          disabled={!canEdit || pending}
          placeholder="value"
          aria-label={`Value for ${row.key} on ${props.hostDisplayName}`}
          font="mono"
          size="xs"
          onChange={(event) => props.onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && dirty) void props.onSave();
          }}
        />
        <div className="flex items-center gap-1.5">
          {dirty && canEdit ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={pending}
                onClick={() => {
                  void props.onSave();
                }}
              >
                Save
              </Button>
              <SaveAndNextButton
                hasField={() => true}
                disabled={pending}
                save={props.onSave}
              />
            </>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span data-host-override-only-tag="">{props.hostDisplayName} only</span>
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

function HostShellSection(props: {
  readonly shellOverride: HostOverrideRow | null;
  readonly shownShellPath: string;
  readonly shellChanged: boolean;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onDraftChange: (value: string) => void;
  readonly onSaveShellPath: (nextPath: string) => Promise<boolean>;
  readonly onResetShell: (revision: string) => void;
}): ReactNode {
  const {
    shellOverride,
    shownShellPath,
    shellChanged,
    canEdit,
    pending,
    onSaveShellPath,
  } = props;

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-ui-sm font-medium text-foreground">Shell</h2>
      <div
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
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canEdit || pending}
                  data-testid="host-shell-picker"
                >
                  <span>{shellDisplayLabel(shownShellPath)}</span>
                  <ChevronDown className="size-3.5" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {SHELL_PRESETS.map((preset) => (
                  <DropdownMenuItem
                    key={preset.path}
                    onSelect={() => {
                      void onSaveShellPath(preset.path);
                    }}
                  >
                    <span className="font-mono text-ui-xs">{preset.label}</span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuItem
                  onSelect={() => {
                    void onSaveShellPath("");
                  }}
                >
                  <span className="text-ui-xs">None</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Input
              data-focus-key="shell"
              value={shownShellPath}
              disabled={!canEdit || pending}
              placeholder="None"
              aria-label={`Shell path on ${props.hostDisplayName}`}
              font="mono"
              size="xs"
              className="w-48 max-w-full"
              onChange={(event) => props.onDraftChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && shellChanged) {
                  void onSaveShellPath(shownShellPath);
                }
              }}
            />
            {shellChanged && canEdit ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    void onSaveShellPath(shownShellPath);
                  }}
                >
                  Save
                </Button>
                <SaveAndNextButton
                  hasField={() => true}
                  disabled={pending}
                  save={() => onSaveShellPath(shownShellPath)}
                />
              </>
            ) : null}
          </div>
        </div>
        {shellOverride !== null ? (
          <div className="flex flex-wrap items-center gap-2">
            <span data-host-override-only-tag="">
              {props.hostDisplayName} only
            </span>
            {canEdit ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => props.onResetShell(shellOverride.revision)}
              >
                Use {props.environmentName}&apos;s value
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Host `Variables & shell` tab (seam 2). 100% cloud-authoritative: reads and
 * writes `authn-v3` items and per-host overrides with zero host dials or
 * sandbox wakes.
 */
export function HostVariablesTab(props: HostVariablesTabProps): ReactNode {
  const { environmentId, hostId, canEdit, focusKey } = props;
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
  const pending = putOverride.isPending || deleteOverride.isPending;

  const [draftValues, setDraftValues] = useState<
    Readonly<Record<string, string>>
  >({});
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const [shellDraft, setShellDraft] = useState<string | null>(null);
  const scope = useHostFormScope(hostId);
  resetHostFormOnSwitch(scope, () => {
    setDraftValues({});
    setAdding(false);
    setNewName("");
    setNewValue("");
    setShellDraft(null);
  });

  const addNameRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (focusKey === null || containerRef.current === null) return;
    const candidates =
      containerRef.current.querySelectorAll<HTMLElement>("[data-focus-key]");
    for (const node of candidates) {
      if (node.dataset.focusKey === focusKey) {
        node.scrollIntoView({ block: "nearest" });
        node.focus();
        break;
      }
    }
  }, [focusKey, overridesQuery.data, envItemsQuery.data]);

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

  if (environmentId === null) return null;

  const envShellItem = projectShellItemForHost(envItems, meta.hostOs);
  const envShellPath =
    envShellItem === null ? "" : readShellPath(envShellItem.value);
  const shellOverride =
    overrides.find((row) => row.kind === "shell" && row.key === "shell") ??
    null;
  const effectiveShellPath =
    shellOverride !== null ? readShellPath(shellOverride.value) : envShellPath;
  const shownShellPath = shellDraft ?? effectiveShellPath;
  const shellChanged =
    shellDraft !== null && shellDraft.trim() !== effectiveShellPath.trim();

  const clearIfStillHere = (pressed: string, clear: () => void): void => {
    if (scope.matches(pressed)) clear();
  };

  const saveVariableOverride = async (
    kind: "variable" | "host_variable",
    key: string,
    value: string,
    revision: string | null,
  ): Promise<boolean> => {
    if (!canEdit) return false;
    const pressed = scope.capture();
    try {
      const answer = await putOverride.mutateAsync({
        environmentId,
        hostId,
        kind,
        key,
        value: { value },
        revision,
      });
      if (answer.outcome !== "saved") return false;
      clearIfStillHere(pressed, () => {
        setDraftValues((prev) => {
          const next = { ...prev };
          delete next[`${kind}:${key}`];
          return next;
        });
      });
      return true;
    } catch {
      return false;
    }
  };

  const commitAddedVariable = async (): Promise<boolean> => {
    const trimmedName = newName.trim();
    if (!canEdit || !ENV_KEY_PATTERN.test(trimmedName)) return false;
    const pressed = scope.capture();
    const ok = await saveVariableOverride(
      "host_variable",
      trimmedName,
      newValue,
      null,
    );
    if (ok && scope.matches(pressed)) {
      setAdding(false);
      setNewName("");
      setNewValue("");
    }
    return ok;
  };

  const dropEmptyShell = (pressed: string): boolean => {
    if (shellOverride !== null) return false;
    clearIfStillHere(pressed, () => setShellDraft(null));
    return true;
  };

  const deleteShellOverride = async (pressed: string): Promise<boolean> => {
    if (shellOverride === null) return false;
    try {
      const answer = await deleteOverride.mutateAsync({
        environmentId,
        hostId,
        kind: "shell",
        key: "shell",
        revision: shellOverride.revision,
      });
      if (answer.outcome !== "saved") return false;
      clearIfStillHere(pressed, () => setShellDraft(null));
      return true;
    } catch {
      return false;
    }
  };

  const saveShellPath = async (nextPath: string): Promise<boolean> => {
    if (!canEdit) return false;
    const pressed = scope.capture();
    const trimmed = nextPath.trim();
    if (trimmed.length === 0) {
      if (dropEmptyShell(pressed)) return true;
      return deleteShellOverride(pressed);
    }
    try {
      const answer = await putOverride.mutateAsync({
        environmentId,
        hostId,
        kind: "shell",
        key: "shell",
        value: { path: trimmed, args: [] },
        revision: shellOverride?.revision ?? null,
      });
      if (answer.outcome !== "saved") return false;
      clearIfStillHere(pressed, () => setShellDraft(null));
      return true;
    } catch {
      return false;
    }
  };

  const totalVarCount = envVars.length + addedVars.length;

  return (
    <div
      ref={containerRef}
      className="flex flex-col gap-6"
      data-testid="host-variables-tab"
    >
      <section className="flex flex-col gap-3">
        <h2 className="text-ui-sm font-medium text-foreground">Variables</h2>
        <div className="overflow-hidden rounded-lg border border-border/60">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2 border-b border-border/60 px-3 py-2 text-ui-xs font-medium text-muted-foreground">
            <span>Name</span>
            <span>Value</span>
            <span className="sr-only">Actions</span>
          </div>

          {totalVarCount === 0 && !adding ? (
            <p className="px-3 py-4 text-ui-xs text-muted-foreground">
              No variables.
            </p>
          ) : null}

          <ul className="divide-y divide-border/60">
            {envVars.map((item) => {
              const overrideRow = overrideByKey.get(item.key) ?? null;
              const effectiveValue =
                overrideRow !== null
                  ? readTextValue(overrideRow.value)
                  : readTextValue(item.value);
              const draftKey = `variable:${item.key}`;
              const currentValue = draftValues[draftKey] ?? effectiveValue;
              return (
                <HostInheritedVariableRow
                  key={item.key}
                  item={item}
                  overrideRow={overrideRow}
                  currentValue={currentValue}
                  hostDisplayName={meta.hostDisplayName}
                  environmentName={meta.environmentName}
                  canEdit={canEdit}
                  pending={pending}
                  onDraftChange={(value) =>
                    setDraftValues((prev) => ({ ...prev, [draftKey]: value }))
                  }
                  onSave={() =>
                    saveVariableOverride(
                      "variable",
                      item.key,
                      currentValue,
                      overrideRow?.revision ?? null,
                    )
                  }
                  onReset={(revision) =>
                    deleteOverride.mutate({
                      environmentId,
                      hostId,
                      kind: "variable",
                      key: item.key,
                      revision,
                    })
                  }
                />
              );
            })}

            {addedVars.map((row) => {
              const effectiveValue = readTextValue(row.value);
              const draftKey = `host_variable:${row.key}`;
              const currentValue = draftValues[draftKey] ?? effectiveValue;
              return (
                <HostAddedVariableRow
                  key={`added:${row.key}`}
                  row={row}
                  currentValue={currentValue}
                  hostDisplayName={meta.hostDisplayName}
                  canEdit={canEdit}
                  pending={pending}
                  onDraftChange={(value) =>
                    setDraftValues((prev) => ({ ...prev, [draftKey]: value }))
                  }
                  onSave={() =>
                    saveVariableOverride(
                      "host_variable",
                      row.key,
                      currentValue,
                      row.revision,
                    )
                  }
                  onRemove={() =>
                    deleteOverride.mutate({
                      environmentId,
                      hostId,
                      kind: "host_variable",
                      key: row.key,
                      revision: row.revision,
                    })
                  }
                />
              );
            })}
          </ul>

          {adding ? (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2 border-t border-border/60 px-3 py-2.5">
              <Input
                ref={addNameRef}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="NODE_ENV"
                aria-label="New variable name"
                font="mono"
                size="xs"
                autoComplete="off"
                spellCheck={false}
              />
              <Input
                value={newValue}
                onChange={(event) => setNewValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void commitAddedVariable();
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
                  disabled={pending || !ENV_KEY_PATTERN.test(newName.trim())}
                  onClick={() => {
                    void commitAddedVariable();
                  }}
                >
                  <Check className="size-3.5" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Discard variable"
                  onClick={() => {
                    setAdding(false);
                    setNewName("");
                    setNewValue("");
                  }}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              </div>
            </div>
          ) : (
            <div className="border-t border-border/60 px-3 py-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canEdit || pending}
                onClick={() => {
                  setAdding(true);
                  queueMicrotask(() => addNameRef.current?.focus());
                }}
              >
                <Plus className="size-3.5" aria-hidden />
                Add a variable
              </Button>
            </div>
          )}
        </div>
      </section>

      <HostShellSection
        shellOverride={shellOverride}
        shownShellPath={shownShellPath}
        shellChanged={shellChanged}
        hostDisplayName={meta.hostDisplayName}
        environmentName={meta.environmentName}
        canEdit={canEdit}
        pending={pending}
        onDraftChange={setShellDraft}
        onSaveShellPath={saveShellPath}
        onResetShell={(revision) =>
          deleteOverride.mutate({
            environmentId,
            hostId,
            kind: "shell",
            key: "shell",
            revision,
          })
        }
      />
    </div>
  );
}
