import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Plus, X } from "lucide-react";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { configurationTextValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import { cn } from "@/lib/utils";
import {
  resetHostFormOnSwitch,
  useHostFormScope,
  writeLocksScope,
} from "./use-host-form-scope";
import { projectEnvItemsForHost } from "./use-host-live-readiness";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function readTextValue(value: unknown): string {
  const parsed = configurationTextValueSchema.safeParse(value);
  return parsed.success ? parsed.data.value : "";
}

function stripPrefix(key: string, prefix: string): string {
  return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

export function HostEnvSegment(props: {
  readonly environmentId: string;
  readonly hostId: string;
  readonly hostDisplayName: string;
  readonly hostOs: HostOs | null;
  readonly environmentName: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly focusKey: string | null;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
}): ReactNode {
  const {
    environmentId,
    hostId,
    hostDisplayName,
    hostOs,
    environmentName,
    providerId,
    canEdit,
    focusKey,
    envItems,
    overrides,
  } = props;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const prefix = `${harnessId}:`;

  const envRows = useMemo(
    () => projectEnvItemsForHost(envItems, "env_override", hostOs, prefix),
    [envItems, hostOs, prefix],
  );

  const overrideByKey = useMemo(() => {
    const map = new Map<string, HostOverrideRow>();
    for (const row of overrides) {
      if (row.kind === "env_override" && row.key.startsWith(prefix)) {
        map.set(row.key, row);
      }
    }
    return map;
  }, [overrides, prefix]);

  const addedRows = useMemo(
    () =>
      overrides
        .filter(
          (row) =>
            row.kind === "host_env_override" && row.key.startsWith(prefix),
        )
        .sort((a, b) => a.key.localeCompare(b.key)),
    [overrides, prefix],
  );

  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const pending = putOverride.isPending || deleteOverride.isPending;

  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const scope = useHostFormScope(`${hostId}\0${providerId}`);
  const [writeScope, setWriteScope] = useState<string | null>(null);
  const locked = writeLocksScope(scope, pending, writeScope);
  resetHostFormOnSwitch(scope, () => {
    setDrafts({});
    setAdding(false);
    setNewName("");
    setNewValue("");
  });
  const addNameRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLInputElement>());
  const lastFocusedSignatureRef = useRef<string | null>(null);
  const targetFocusName =
    focusKey === null ? null : stripPrefix(focusKey, prefix);

  useEffect(() => {
    if (targetFocusName === null) {
      lastFocusedSignatureRef.current = null;
      return;
    }
    const signature = `${hostId}\0${providerId}\0${targetFocusName}`;
    if (lastFocusedSignatureRef.current === signature) return;
    const node = rowRefs.current.get(targetFocusName);
    if (node !== undefined) {
      lastFocusedSignatureRef.current = signature;
      node.scrollIntoView({ block: "nearest" });
      node.focus();
    }
  }, [addedRows, envRows, hostId, providerId, targetFocusName]);

  const clearDraftIfHere = (pressed: string, draftKey: string): void => {
    if (!scope.matches(pressed)) return;
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[draftKey];
      return next;
    });
  };

  const saveOverride = async (
    kind: "env_override" | "host_env_override",
    fullKey: string,
    value: string,
    revision: string | null,
  ): Promise<boolean> => {
    if (!canEdit) return false;
    const pressed = scope.capture();
    setWriteScope(pressed);
    try {
      const answer = await putOverride.mutateAsync({
        environmentId,
        hostId,
        kind,
        key: fullKey,
        value: { value },
        revision,
      });
      if (answer.outcome !== "saved") return false;
      clearDraftIfHere(pressed, `${kind}:${fullKey}`);
      return true;
    } catch {
      return false;
    }
  };

  const commitAdd = async (): Promise<boolean> => {
    const trimmed = newName.trim();
    if (!canEdit || !ENV_KEY_PATTERN.test(trimmed)) return false;
    const pressed = scope.capture();
    const ok = await saveOverride(
      "host_env_override",
      `${prefix}${trimmed}`,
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

  const totalCount = envRows.length + addedRows.length;

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border/60 p-3"
      data-testid="host-env-segment"
    >
      <div>
        <div className="text-ui-sm font-medium text-foreground">Variables</div>
        <p className="text-ui-xs text-muted-foreground">
          Variables for the selected provider.
        </p>
      </div>

      <div className="overflow-hidden rounded-lg border border-border/60">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2 border-b border-border/60 px-3 py-2 text-ui-xs font-medium text-muted-foreground">
          <span>Name</span>
          <span>Value</span>
          <span className="sr-only">Actions</span>
        </div>

        {totalCount === 0 && !adding ? (
          <p className="px-3 py-4 text-ui-xs text-muted-foreground">
            No variables for {providerName}.
          </p>
        ) : null}

        <ul className="divide-y divide-border/60">
          {envRows.map((item) => {
            const varName = stripPrefix(item.key, prefix);
            const overrideRow = overrideByKey.get(item.key) ?? null;
            const effectiveValue =
              overrideRow !== null
                ? readTextValue(overrideRow.value)
                : readTextValue(item.value);
            const draftKey = `env_override:${item.key}`;
            const currentValue = drafts[draftKey] ?? effectiveValue;
            const dirty = currentValue !== effectiveValue;
            return (
              <li
                key={item.key}
                data-host-override-row={overrideRow !== null ? "" : undefined}
                className={cn(
                  "flex flex-col gap-1.5 px-3 py-2.5",
                  overrideRow !== null && "pl-4",
                )}
              >
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2">
                  <Input
                    value={varName}
                    disabled
                    aria-label={`Name for ${varName}`}
                    font="mono"
                    size="xs"
                  />
                  <Input
                    ref={(node) => {
                      if (node !== null) rowRefs.current.set(varName, node);
                      else rowRefs.current.delete(varName);
                    }}
                    value={currentValue}
                    disabled={!canEdit || pending}
                    placeholder="value"
                    aria-label={`Value for ${varName} on ${hostDisplayName}`}
                    font="mono"
                    size="xs"
                    onChange={(event) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [draftKey]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && dirty) {
                        void saveOverride(
                          "env_override",
                          item.key,
                          currentValue,
                          overrideRow?.revision ?? null,
                        );
                      }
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
                            void saveOverride(
                              "env_override",
                              item.key,
                              currentValue,
                              overrideRow?.revision ?? null,
                            );
                          }}
                        >
                          {pending ? <MutedAgentSpinner /> : null}
                          Save
                        </Button>
                        <SaveAndNextButton
                          hasField={() => true}
                          disabled={pending}
                          save={() =>
                            saveOverride(
                              "env_override",
                              item.key,
                              currentValue,
                              overrideRow?.revision ?? null,
                            )
                          }
                        />
                      </>
                    ) : null}
                  </div>
                </div>
                {overrideRow !== null ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span data-host-override-only-tag="">
                      {providerName} on {hostDisplayName} only
                    </span>
                    {canEdit ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => {
                          deleteOverride.mutate({
                            environmentId,
                            hostId,
                            kind: "env_override",
                            key: item.key,
                            revision: overrideRow.revision,
                          });
                        }}
                      >
                        Use {environmentName}&apos;s value
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}

          {addedRows.map((row) => {
            const varName = stripPrefix(row.key, prefix);
            const effectiveValue = readTextValue(row.value);
            const draftKey = `host_env_override:${row.key}`;
            const currentValue = drafts[draftKey] ?? effectiveValue;
            const dirty = currentValue !== effectiveValue;
            return (
              <li
                key={`added:${row.key}`}
                data-host-override-row=""
                className="flex flex-col gap-1.5 py-2.5 pr-3 pl-4"
              >
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2">
                  <Input
                    value={varName}
                    disabled
                    aria-label={`Name for ${varName}`}
                    font="mono"
                    size="xs"
                  />
                  <Input
                    ref={(node) => {
                      if (node !== null) rowRefs.current.set(varName, node);
                      else rowRefs.current.delete(varName);
                    }}
                    value={currentValue}
                    disabled={!canEdit || pending}
                    placeholder="value"
                    aria-label={`Value for ${varName} on ${hostDisplayName}`}
                    font="mono"
                    size="xs"
                    onChange={(event) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [draftKey]: event.target.value,
                      }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && dirty) {
                        void saveOverride(
                          "host_env_override",
                          row.key,
                          currentValue,
                          row.revision,
                        );
                      }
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
                            void saveOverride(
                              "host_env_override",
                              row.key,
                              currentValue,
                              row.revision,
                            );
                          }}
                        >
                          Save
                        </Button>
                        <SaveAndNextButton
                          hasField={() => true}
                          disabled={pending}
                          save={() =>
                            saveOverride(
                              "host_env_override",
                              row.key,
                              currentValue,
                              row.revision,
                            )
                          }
                        />
                      </>
                    ) : null}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span data-host-override-only-tag="">
                    {providerName} on {hostDisplayName} only
                  </span>
                  {canEdit ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        deleteOverride.mutate({
                          environmentId,
                          hostId,
                          kind: "host_env_override",
                          key: row.key,
                          revision: row.revision,
                        });
                      }}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>

        {adding ? (
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_auto] items-center gap-2 border-t border-border/60 px-3 py-2.5">
            <Input
              ref={addNameRef}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="API_KEY"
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
                if (event.key === "Enter") void commitAdd();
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
                  void commitAdd();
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
              disabled={!canEdit || locked}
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
    </div>
  );
}
