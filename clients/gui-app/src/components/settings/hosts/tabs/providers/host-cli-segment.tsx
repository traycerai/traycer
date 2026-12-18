import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { z } from "zod";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import { packIdForProvider } from "@traycer/protocol/host/provider-pack-map";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { configurationPackValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import type { HostRpcRegistry } from "@/lib/host";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import {
  ANTIGRAVITY_CLI_MIN_VERSION,
  isBelowAntigravityCliMinVersion,
} from "@/components/settings/panels/provider-cli-path-support";
import { cn } from "@/lib/utils";
import {
  resetHostFormOnSwitch,
  useHostFormScope,
  writeLocksScope,
} from "./use-host-form-scope";
import type { HostLiveReadiness } from "./use-host-live-readiness";

const cliPathOverrideValueSchema = z.object({
  selection: z.enum(["path", "custom"]),
  path: z.string().min(1),
  customPaths: z.array(z.string()).optional(),
});

type CliPathOverrideValue = z.infer<typeof cliPathOverrideValueSchema>;

function parseCliOverride(
  cliOverride: HostOverrideRow | null,
): CliPathOverrideValue | null {
  if (cliOverride === null) return null;
  const parsed = cliPathOverrideValueSchema.safeParse(cliOverride.value);
  return parsed.success ? parsed.data : null;
}

function resolvePackPinnedVersion(
  envItems: readonly ConfigurationItem[],
  providerId: ProviderId,
): string | null {
  const packId = packIdForProvider(providerId);
  if (packId === null) return null;
  const packItem =
    envItems.find(
      (item) => item.kind === "pack_policy" && item.key === packId,
    ) ?? null;
  if (packItem === null) return null;
  return (
    configurationPackValueSchema.safeParse(packItem.value).data
      ?.pinnedVersion ?? null
  );
}

function CustomPathVersionNotice(props: {
  readonly liveReadable: boolean;
  readonly isFetching: boolean;
  readonly antigravityTooOld: boolean;
  readonly detectedVersion: string | null;
}): ReactNode {
  if (!props.liveReadable) {
    return (
      <p
        className="text-ui-xs text-muted-foreground"
        data-testid="host-cli-version-check-offline"
      >
        Version check runs when online
      </p>
    );
  }
  if (props.isFetching) {
    return (
      <p className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
        <MutedAgentSpinner />
        Checking version…
      </p>
    );
  }
  if (props.antigravityTooOld) {
    return (
      <p role="alert" className="text-ui-xs text-destructive">
        Needs agy {ANTIGRAVITY_CLI_MIN_VERSION} or later. Run `agy update`.
      </p>
    );
  }
  if (props.detectedVersion !== null) {
    return (
      <p className="text-ui-xs text-muted-foreground">
        Detected version {props.detectedVersion}
      </p>
    );
  }
  return null;
}

function HostCliCandidateRow(props: {
  readonly path: string;
  readonly radioGroupName: string;
  readonly isSelected: boolean;
  readonly isCustom: boolean;
  readonly versionLabel: string;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onSelect: () => void;
  readonly onRemoveCustom: () => void;
  readonly onResetToManaged: () => void;
}): ReactNode {
  const { path, isSelected, isCustom, canEdit, pending } = props;
  const showOverrideAccent = isSelected || isCustom;
  return (
    <div
      data-host-override-row={showOverrideAccent ? "" : undefined}
      className={cn(
        "flex flex-col gap-1.5 px-3 py-2.5 text-ui-sm",
        showOverrideAccent && "pl-4",
      )}
    >
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-2">
        <input
          type="radio"
          name={props.radioGroupName}
          checked={isSelected}
          disabled={!canEdit || pending}
          aria-label={`Use ${path}`}
          onChange={props.onSelect}
        />
        <span className="truncate font-mono text-ui-xs text-foreground">
          {path}
        </span>
        <span className="font-mono text-ui-xs text-muted-foreground">
          {props.versionLabel}
        </span>
        {isCustom && canEdit ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={`Remove ${path}`}
            disabled={pending}
            onClick={props.onRemoveCustom}
          >
            <Trash2 className="size-3.5" aria-hidden />
          </Button>
        ) : (
          <span />
        )}
      </div>
      {showOverrideAccent ? (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          <span data-host-override-only-tag="">
            {props.providerName} on {props.hostDisplayName} only
          </span>
          {isSelected && canEdit ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={props.onResetToManaged}
            >
              Use {props.environmentName}&apos;s value
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function HostCliCustomPathForm(props: {
  readonly providerId: ProviderId;
  readonly readiness: HostLiveReadiness;
  readonly pending: boolean;
  readonly onSavePath: (trimmedPath: string) => Promise<boolean>;
  readonly onClose: () => void;
}): ReactNode {
  const { providerId, readiness, pending, onSavePath, onClose } = props;
  const [customDraft, setCustomDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  const debouncedDraft = useDebouncedValue(customDraft.trim(), 250);

  // Only probe version when the host is already online/awake (never dial or wake).
  const detectQuery = useHostQuery<HostRpcRegistry, "providers.detectVersion">({
    client: readiness.client,
    method: "providers.detectVersion",
    params: { providerId, candidatePath: debouncedDraft },
    cacheKeyIdentity: undefined,
    options: {
      enabled:
        readiness.liveReadable &&
        readiness.client !== null &&
        debouncedDraft.length > 0,
    },
  });

  const detectedVersion = detectQuery.data?.version ?? null;
  const antigravityTooOld =
    providerId === "antigravity" &&
    detectedVersion !== null &&
    isBelowAntigravityCliMinVersion(detectedVersion);
  const saveDisabled =
    pending || customDraft.trim().length === 0 || antigravityTooOld;

  const handleSave = async (): Promise<boolean> => {
    const trimmed = customDraft.trim();
    if (trimmed.length === 0 || antigravityTooOld) return false;
    const ok = await onSavePath(trimmed);
    if (ok) onClose();
    return ok;
  };

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={inputRef}
          value={customDraft}
          onChange={(event) => setCustomDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void handleSave();
          }}
          placeholder="/absolute/path/to/binary"
          aria-label="Custom path"
          font="mono"
          size="xs"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={saveDisabled}
          onClick={() => {
            void handleSave();
          }}
        >
          {pending ? <MutedAgentSpinner /> : null}
          Save
        </Button>
        <SaveAndNextButton
          hasField={() => true}
          disabled={saveDisabled}
          save={handleSave}
        />
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <CustomPathVersionNotice
        liveReadable={readiness.liveReadable}
        isFetching={detectQuery.isFetching}
        antigravityTooOld={antigravityTooOld}
        detectedVersion={detectedVersion}
      />
    </div>
  );
}

function resolveHostCliPaths(args: {
  readonly liveReadable: boolean;
  readonly liveState: ProviderCliState | null;
  readonly savedCustomPaths: readonly string[];
  readonly selectedPath: string | null;
}) {
  const detectedCandidates = args.liveReadable
    ? (args.liveState?.candidates ?? []).filter(
        (candidate) => candidate.kind !== "bundled",
      )
    : [];
  const allPaths = [
    ...new Set([
      ...detectedCandidates.map((c) => c.path),
      ...args.savedCustomPaths,
      ...(args.selectedPath !== null ? [args.selectedPath] : []),
    ]),
  ];
  return { detectedCandidates, allPaths };
}

export function HostCliSegment(props: {
  readonly environmentId: string;
  readonly hostId: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
  readonly readiness: HostLiveReadiness;
  readonly liveState: ProviderCliState | null;
}): ReactNode {
  const {
    environmentId,
    hostId,
    hostDisplayName,
    environmentName,
    providerId,
    canEdit,
    envItems,
    overrides,
    readiness,
    liveState,
  } = props;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const packPinned = resolvePackPinnedVersion(envItems, providerId);

  const cliOverride =
    overrides.find((row) => row.kind === "cli_path" && row.key === harnessId) ??
    null;
  const optionsOverride =
    overrides.find(
      (row) => row.kind === "provider_options" && row.key === harnessId,
    ) ?? null;

  const activeOverride = parseCliOverride(cliOverride);
  const selectedPath = activeOverride?.path ?? null;
  const savedCustomPaths = activeOverride?.customPaths ?? [];
  const { detectedCandidates, allPaths } = resolveHostCliPaths({
    liveReadable: readiness.liveReadable,
    liveState,
    savedCustomPaths,
    selectedPath,
  });

  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const pending = putOverride.isPending || deleteOverride.isPending;
  const [addingCustom, setAddingCustom] = useState(false);
  const scope = useHostFormScope(`${hostId}\0${providerId}`);
  const [writeScope, setWriteScope] = useState<string | null>(null);
  const locked = writeLocksScope(scope, pending, writeScope);
  resetHostFormOnSwitch(scope, () => {
    setAddingCustom(false);
  });

  const selectPath = async (
    selection: "path" | "custom",
    path: string,
    customPaths: readonly string[],
  ): Promise<boolean> => {
    if (!canEdit) return false;
    const pressed = scope.capture();
    setWriteScope(pressed);
    try {
      const answer = await putOverride.mutateAsync({
        environmentId,
        hostId,
        kind: "cli_path",
        key: harnessId,
        value: {
          selection,
          path,
          customPaths: [...new Set(customPaths)],
        },
        revision: cliOverride?.revision ?? null,
      });
      return answer.outcome === "saved" && scope.matches(pressed);
    } catch {
      return false;
    }
  };

  const resetToManaged = (): void => {
    if (!canEdit || cliOverride === null) return;
    deleteOverride.mutate({
      environmentId,
      hostId,
      kind: "cli_path",
      key: harnessId,
      revision: cliOverride.revision,
    });
  };

  const radioGroupName = `host-cli-${hostId}-${providerId}`;

  return (
    <div className="flex flex-col gap-5" data-testid="host-cli-segment">
      {!readiness.liveReadable && readiness.offlineNote !== null ? (
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="host-cli-offline-note"
        >
          {readiness.offlineNote}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <div className="overflow-hidden rounded-lg border border-border/60">
          <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-2 border-b border-border/60 px-3 py-2 text-ui-xs font-medium text-muted-foreground">
            <span />
            <span>Path</span>
            <span>Version</span>
            <span />
          </div>

          <div className="divide-y divide-border/60">
            <div
              className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-2.5 text-ui-sm"
              data-testid="host-cli-row-managed"
            >
              <input
                type="radio"
                name={radioGroupName}
                checked={selectedPath === null}
                disabled={!canEdit || pending}
                aria-label={`Managed ${providerName} CLI`}
                onChange={resetToManaged}
              />
              <span className="flex min-w-0 items-center gap-2">
                <span className="font-medium text-foreground">Managed</span>
                <span className="text-ui-xs text-muted-foreground">
                  {environmentName}
                </span>
              </span>
              <span className="font-mono text-ui-xs text-muted-foreground">
                {packPinned ?? "Latest"}
              </span>
              <span />
            </div>

            {allPaths.map((path) => {
              const isSelected = selectedPath === path;
              const isCustom = savedCustomPaths.includes(path);
              const candidate = detectedCandidates.find(
                (entry) => entry.path === path,
              );
              return (
                <HostCliCandidateRow
                  key={path}
                  path={path}
                  radioGroupName={radioGroupName}
                  isSelected={isSelected}
                  isCustom={isCustom}
                  versionLabel={candidate?.version ?? "—"}
                  providerName={providerName}
                  hostDisplayName={hostDisplayName}
                  environmentName={environmentName}
                  canEdit={canEdit}
                  pending={pending}
                  onSelect={() => {
                    void selectPath(
                      isCustom ? "custom" : "path",
                      path,
                      savedCustomPaths,
                    );
                  }}
                  onRemoveCustom={() => {
                    const remaining = savedCustomPaths.filter(
                      (entry) => entry !== path,
                    );
                    if (isSelected) {
                      resetToManaged();
                    } else if (selectedPath !== null) {
                      void selectPath(
                        activeOverride?.selection ?? "path",
                        selectedPath,
                        remaining,
                      );
                    }
                  }}
                  onResetToManaged={resetToManaged}
                />
              );
            })}

            {addingCustom ? (
              <HostCliCustomPathForm
                providerId={providerId}
                readiness={readiness}
                pending={pending}
                onSavePath={(trimmed) =>
                  selectPath("custom", trimmed, [...savedCustomPaths, trimmed])
                }
                onClose={() => setAddingCustom(false)}
              />
            ) : null}
          </div>
        </div>

        {!addingCustom ? (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canEdit || locked}
              onClick={() => setAddingCustom(true)}
            >
              <Plus className="size-3.5" aria-hidden />
              Add custom path
            </Button>
          </div>
        ) : null}
      </div>

      <CloudProviderOptionsGroups
        environmentId={environmentId}
        providerId={providerId}
        items={envItems}
        canEdit={canEdit}
        mode={{
          kind: "host",
          hostId,
          hostDisplayName,
          environmentName,
          overrideRow: optionsOverride,
        }}
      />
    </div>
  );
}
