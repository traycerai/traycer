import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Plus, Trash2 } from "lucide-react";
import { z } from "zod";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import { packIdForProvider } from "@traycer/protocol/host/provider-pack-map";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliCandidate,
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
import { registerSettingsEscapeConsumer } from "@/components/settings/settings-escape-consumers";
import { cn } from "@/lib/utils";
import {
  resetHostFormOnSwitch,
  useHostFormScope,
  writeLocksScope,
} from "./use-host-form-scope";
import type { HostLiveReadiness } from "./use-host-live-readiness";

interface HostProviderFocusContextValue {
  readonly focusKey: string | null;
  readonly overridesReady: boolean;
  readonly envItemsReady: boolean;
}

const HostProviderFocusKeyContext =
  createContext<HostProviderFocusContextValue>({
    focusKey: null,
    overridesReady: true,
    envItemsReady: true,
  });

export function HostProviderFocusKeyProvider(props: {
  readonly focusKey: string | null;
  readonly overridesReady: boolean;
  readonly envItemsReady: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const value = useMemo(
    () => ({
      focusKey: props.focusKey,
      overridesReady: props.overridesReady,
      envItemsReady: props.envItemsReady,
    }),
    [props.envItemsReady, props.focusKey, props.overridesReady],
  );
  return (
    <HostProviderFocusKeyContext.Provider value={value}>
      {props.children}
    </HostProviderFocusKeyContext.Provider>
  );
}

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

function formatCliVersion(version: string): string {
  return version.startsWith("v") ? version : `v${version}`;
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

function resolveManagedVersionPresentation(args: {
  readonly packPinned: string | null;
  readonly liveReadable: boolean;
  readonly liveState: ProviderCliState | null;
}): { readonly versionLabel: string; readonly unavailable: boolean } {
  if (args.packPinned !== null) {
    return { versionLabel: args.packPinned, unavailable: false };
  }
  if (!args.liveReadable || args.liveState === null) {
    return { versionLabel: "Latest", unavailable: false };
  }
  const bundled =
    args.liveState.candidates.find(
      (candidate) => candidate.kind === "bundled",
    ) ?? null;
  if (bundled === null) {
    return { versionLabel: "Latest", unavailable: false };
  }
  if (args.liveState.availabilityPending || bundled.versionPending) {
    return { versionLabel: "Checking…", unavailable: false };
  }
  if (bundled.version !== null) {
    return {
      versionLabel: formatCliVersion(bundled.version),
      unavailable: !bundled.available,
    };
  }
  if (!bundled.available) {
    return { versionLabel: "Not installed", unavailable: true };
  }
  return { versionLabel: "Latest", unavailable: false };
}

function resolveMissingCandidateLabel(
  candidate: ProviderCliCandidate | undefined,
): string {
  if (candidate?.version !== null && candidate?.version !== undefined) {
    return formatCliVersion(candidate.version);
  }
  return "Not found";
}

function resolveCandidatePresentation(args: {
  readonly providerId: ProviderId;
  readonly liveReadable: boolean;
  readonly liveState: ProviderCliState | null;
  readonly candidate: ProviderCliCandidate | undefined;
}): { readonly versionLabel: string; readonly unavailable: boolean } {
  if (!args.liveReadable || args.liveState === null) {
    return { versionLabel: "—", unavailable: false };
  }
  if (
    args.liveState.availabilityPending ||
    args.candidate?.versionPending === true
  ) {
    return { versionLabel: "Checking…", unavailable: false };
  }
  if (args.candidate === undefined || !args.candidate.available) {
    return {
      versionLabel: resolveMissingCandidateLabel(args.candidate),
      unavailable: true,
    };
  }
  const antigravityTooOld =
    args.providerId === "antigravity" &&
    args.candidate.version !== null &&
    isBelowAntigravityCliMinVersion(args.candidate.version);
  const versionLabel =
    args.candidate.version !== null
      ? formatCliVersion(args.candidate.version)
      : "—";
  return { versionLabel, unavailable: antigravityTooOld };
}

function useInlinePanelEscape(
  containerRef: React.RefObject<HTMLElement | null>,
  onCancel: () => void,
): void {
  const cancelRef = useRef(onCancel);
  useEffect(() => {
    cancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const unregister = registerSettingsEscapeConsumer(() => {
      const panel = containerRef.current;
      if (panel === null || !panel.contains(document.activeElement)) {
        return false;
      }
      cancelRef.current();
      return true;
    });
    const panel = containerRef.current;
    if (panel === null) return unregister;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        cancelRef.current();
      }
    };
    panel.addEventListener("keydown", handleKeyDown);
    return () => {
      panel.removeEventListener("keydown", handleKeyDown);
      unregister();
    };
  }, [containerRef]);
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
  readonly isChecked: boolean;
  readonly isOverriddenSelection: boolean;
  readonly isCustom: boolean;
  readonly versionLabel: string;
  readonly unavailable: boolean;
  readonly showResetToDefault: boolean;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onSelect: () => void;
  readonly onRemoveCustom: () => void;
  readonly onResetToManaged: () => void;
}): ReactNode {
  const {
    path,
    isChecked,
    isOverriddenSelection,
    isCustom,
    unavailable,
    canEdit,
    pending,
  } = props;
  const showOverrideAccent = isOverriddenSelection || isCustom;
  return (
    <div
      data-host-override-row={showOverrideAccent ? "" : undefined}
      className={cn(
        "flex flex-col gap-1.5 px-3 py-2.5 text-ui-sm",
        showOverrideAccent && "pl-4",
        unavailable && "opacity-60",
      )}
    >
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-2">
        <input
          type="radio"
          name={props.radioGroupName}
          checked={isChecked}
          disabled={!canEdit || pending}
          aria-label={`Use ${path}`}
          onChange={props.onSelect}
        />
        <span className="truncate font-mono text-ui-xs text-foreground">
          {path}
        </span>
        <span
          className={cn(
            "font-mono text-ui-xs",
            unavailable ? "text-destructive" : "text-muted-foreground",
          )}
        >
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
          {props.showResetToDefault && canEdit ? (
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
  readonly onCancelAndRefocus: () => void;
}): ReactNode {
  const {
    providerId,
    readiness,
    pending,
    onSavePath,
    onClose,
    onCancelAndRefocus,
  } = props;
  const [customDraft, setCustomDraft] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useInlinePanelEscape(containerRef, onCancelAndRefocus);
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
    <div ref={containerRef} className="flex flex-col gap-2 px-3 py-2.5">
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
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onCancelAndRefocus}
        >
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
  readonly supportsManaged: boolean;
}): {
  readonly detectedCandidates: readonly ProviderCliCandidate[];
  readonly allPaths: readonly string[];
  readonly defaultUnmanagedPath: string | null;
} {
  const detectedCandidates = args.liveReadable
    ? (args.liveState?.candidates ?? []).filter(
        (candidate) => candidate.kind !== "bundled",
      )
    : [];
  const selectableDetectedPaths = detectedCandidates
    .filter((candidate) => candidate.available || candidate.versionPending)
    .map((candidate) => candidate.path);
  const allPaths = [
    ...new Set([
      ...selectableDetectedPaths,
      ...args.savedCustomPaths,
      ...(args.selectedPath !== null ? [args.selectedPath] : []),
    ]),
  ];
  const defaultUnmanagedPath =
    !args.supportsManaged && args.selectedPath === null
      ? (detectedCandidates.find(
          (candidate) =>
            candidate.kind === "path" &&
            (candidate.available || candidate.versionPending),
        )?.path ?? null)
      : null;
  return { detectedCandidates, allPaths, defaultUnmanagedPath };
}

function UnmanagedEmptyCliRow(props: {
  readonly providerName: string;
  readonly liveReadable: boolean;
  readonly liveState: ProviderCliState | null;
}): ReactNode {
  if (props.liveReadable && props.liveState?.availabilityPending === true) {
    return (
      <div className="px-3 py-2.5 text-ui-xs text-muted-foreground">
        Checking for {props.providerName} CLI…
      </div>
    );
  }
  if (props.liveReadable && props.liveState !== null) {
    return (
      <div className="px-3 py-2.5 text-ui-xs text-destructive">
        No {props.providerName} CLI found on PATH.
      </div>
    );
  }
  return (
    <div className="px-3 py-2.5 text-ui-xs text-muted-foreground">
      Uses {props.providerName} from PATH when online.
    </div>
  );
}

function HostCliManagedRow(props: {
  readonly radioGroupName: string;
  readonly checked: boolean;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly providerName: string;
  readonly environmentName: string;
  readonly versionLabel: string;
  readonly unavailable: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <div
      className={cn(
        "grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-2.5 text-ui-sm",
        props.unavailable && "opacity-60",
      )}
      data-testid="host-cli-row-managed"
    >
      <input
        type="radio"
        name={props.radioGroupName}
        checked={props.checked}
        disabled={!props.canEdit || props.pending}
        aria-label={`Managed ${props.providerName} CLI`}
        onChange={props.onSelect}
      />
      <span className="flex min-w-0 items-center gap-2">
        <span className="font-medium text-foreground">Managed</span>
        <span className="text-ui-xs text-muted-foreground">
          {props.environmentName}
        </span>
      </span>
      <span
        className={cn(
          "font-mono text-ui-xs",
          props.unavailable ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {props.versionLabel}
      </span>
      <span />
    </div>
  );
}

function focusElementOnce(
  target: HTMLElement | null,
  signature: string,
  lastSignatureRef: React.RefObject<string | null>,
): void {
  if (target === null) return;
  lastSignatureRef.current = signature;
  target.scrollIntoView({ block: "nearest" });
  target.focus();
}

function useHostCliFocusEffect(args: {
  readonly focusKey: string | null;
  readonly overridesReady: boolean;
  readonly envItemsReady: boolean;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly allPaths: readonly string[];
  readonly selectedPath: string | null;
  readonly pathsContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly optionsContainerRef: React.RefObject<HTMLDivElement | null>;
}): void {
  const {
    focusKey,
    overridesReady,
    envItemsReady,
    hostId,
    providerId,
    harnessId,
    allPaths,
    selectedPath,
    pathsContainerRef,
    optionsContainerRef,
  } = args;
  const lastFocusedSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    if (focusKey === null) {
      lastFocusedSignatureRef.current = null;
      return;
    }
    if (!overridesReady) return;
    const signature = `${hostId}\0${providerId}\0${focusKey}`;
    if (lastFocusedSignatureRef.current === signature) return;
    if (focusKey === "cli_path" || focusKey === harnessId) {
      const checkedRadio =
        pathsContainerRef.current?.querySelector<HTMLInputElement>(
          "input[type='radio']:checked",
        ) ?? null;
      focusElementOnce(checkedRadio, signature, lastFocusedSignatureRef);
      return;
    }
    if (focusKey === "provider_options") {
      if (!envItemsReady) return;
      const firstControl =
        optionsContainerRef.current?.querySelector<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)",
        ) ?? null;
      focusElementOnce(firstControl, signature, lastFocusedSignatureRef);
    }
  }, [
    allPaths,
    envItemsReady,
    focusKey,
    harnessId,
    hostId,
    optionsContainerRef,
    overridesReady,
    pathsContainerRef,
    providerId,
    selectedPath,
  ]);
}

function HostCliPathsTable(props: {
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly supportsManaged: boolean;
  readonly packPinned: string | null;
  readonly readiness: HostLiveReadiness;
  readonly liveState: ProviderCliState | null;
  readonly selectedPath: string | null;
  readonly activeSelectionKind: "path" | "custom";
  readonly savedCustomPaths: readonly string[];
  readonly detectedCandidates: readonly ProviderCliCandidate[];
  readonly allPaths: readonly string[];
  readonly defaultUnmanagedPath: string | null;
  readonly addingCustom: boolean;
  readonly onSelectPath: (
    selection: "path" | "custom",
    path: string,
    customPaths: readonly string[],
  ) => Promise<boolean>;
  readonly onResetToManaged: () => void;
  readonly onCloseAddCustom: () => void;
  readonly onCancelAddCustomAndRefocus: () => void;
}): ReactNode {
  const radioGroupName = `host-cli-${props.hostId}-${props.providerId}`;
  const managedPresentation = resolveManagedVersionPresentation({
    packPinned: props.packPinned,
    liveReadable: props.readiness.liveReadable,
    liveState: props.liveState,
  });
  const showUnmanagedEmpty =
    !props.supportsManaged &&
    props.allPaths.length === 0 &&
    !props.addingCustom;

  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto_auto] items-center gap-2 border-b border-border/60 px-3 py-2 text-ui-xs font-medium text-muted-foreground">
        <span />
        <span>Path</span>
        <span>Version</span>
        <span />
      </div>

      <div className="divide-y divide-border/60">
        {props.supportsManaged ? (
          <HostCliManagedRow
            radioGroupName={radioGroupName}
            checked={props.selectedPath === null}
            canEdit={props.canEdit}
            pending={props.pending}
            providerName={props.providerName}
            environmentName={props.environmentName}
            versionLabel={managedPresentation.versionLabel}
            unavailable={managedPresentation.unavailable}
            onSelect={props.onResetToManaged}
          />
        ) : null}

        {showUnmanagedEmpty ? (
          <UnmanagedEmptyCliRow
            providerName={props.providerName}
            liveReadable={props.readiness.liveReadable}
            liveState={props.liveState}
          />
        ) : null}

        {props.allPaths.map((path) => {
          const isOverriddenSelection = props.selectedPath === path;
          const isChecked =
            isOverriddenSelection || props.defaultUnmanagedPath === path;
          const isCustom = props.savedCustomPaths.includes(path);
          const candidate = props.detectedCandidates.find(
            (entry) => entry.path === path,
          );
          const presentation = resolveCandidatePresentation({
            providerId: props.providerId,
            liveReadable: props.readiness.liveReadable,
            liveState: props.liveState,
            candidate,
          });
          return (
            <HostCliCandidateRow
              key={path}
              path={path}
              radioGroupName={radioGroupName}
              isChecked={isChecked}
              isOverriddenSelection={isOverriddenSelection}
              isCustom={isCustom}
              versionLabel={presentation.versionLabel}
              unavailable={presentation.unavailable}
              showResetToDefault={isOverriddenSelection}
              providerName={props.providerName}
              hostDisplayName={props.hostDisplayName}
              environmentName={props.environmentName}
              canEdit={props.canEdit}
              pending={props.pending}
              onSelect={() => {
                if (
                  !props.supportsManaged &&
                  props.defaultUnmanagedPath === path
                ) {
                  props.onResetToManaged();
                  return;
                }
                void props.onSelectPath(
                  isCustom ? "custom" : "path",
                  path,
                  props.savedCustomPaths,
                );
              }}
              onRemoveCustom={() => {
                const remaining = props.savedCustomPaths.filter(
                  (entry) => entry !== path,
                );
                if (isOverriddenSelection) {
                  props.onResetToManaged();
                } else if (props.selectedPath !== null) {
                  void props.onSelectPath(
                    props.activeSelectionKind,
                    props.selectedPath,
                    remaining,
                  );
                }
              }}
              onResetToManaged={props.onResetToManaged}
            />
          );
        })}

        {props.addingCustom ? (
          <HostCliCustomPathForm
            providerId={props.providerId}
            readiness={props.readiness}
            pending={props.pending}
            onSavePath={(trimmed) =>
              props.onSelectPath("custom", trimmed, [
                ...props.savedCustomPaths,
                trimmed,
              ])
            }
            onClose={props.onCloseAddCustom}
            onCancelAndRefocus={props.onCancelAddCustomAndRefocus}
          />
        ) : null}
      </div>
    </div>
  );
}

function resolveHostCliDerivedState(args: {
  readonly overrides: readonly HostOverrideRow[];
  readonly envItems: readonly ConfigurationItem[];
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly readiness: HostLiveReadiness;
  readonly liveState: ProviderCliState | null;
}) {
  const supportsManaged =
    packIdForProvider(args.providerId) !== null &&
    args.liveState?.packId !== null;
  const packPinned = supportsManaged
    ? resolvePackPinnedVersion(args.envItems, args.providerId)
    : null;
  const cliOverride =
    args.overrides.find(
      (row) => row.kind === "cli_path" && row.key === args.harnessId,
    ) ?? null;
  const optionsOverride =
    args.overrides.find(
      (row) => row.kind === "provider_options" && row.key === args.harnessId,
    ) ?? null;
  const activeOverride = parseCliOverride(cliOverride);
  const selectedPath = activeOverride?.path ?? null;
  const savedCustomPaths = activeOverride?.customPaths ?? [];
  const activeSelectionKind = activeOverride?.selection ?? "path";
  const { detectedCandidates, allPaths, defaultUnmanagedPath } =
    resolveHostCliPaths({
      liveReadable: args.readiness.liveReadable,
      liveState: args.liveState,
      savedCustomPaths,
      selectedPath,
      supportsManaged,
    });
  return {
    supportsManaged,
    packPinned,
    cliOverride,
    optionsOverride,
    selectedPath,
    savedCustomPaths,
    activeSelectionKind,
    detectedCandidates,
    allPaths,
    defaultUnmanagedPath,
  };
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
  const { focusKey, overridesReady, envItemsReady } = useContext(
    HostProviderFocusKeyContext,
  );
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const derived = resolveHostCliDerivedState({
    overrides,
    envItems,
    providerId,
    harnessId,
    readiness,
    liveState,
  });

  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const pending = putOverride.isPending || deleteOverride.isPending;
  const [addingCustom, setAddingCustom] = useState(false);
  const addCustomButtonRef = useRef<HTMLButtonElement | null>(null);
  const pathsContainerRef = useRef<HTMLDivElement | null>(null);
  const optionsContainerRef = useRef<HTMLDivElement | null>(null);

  const scope = useHostFormScope(`${hostId}\0${providerId}`);
  const [writeScope, setWriteScope] = useState<string | null>(null);
  const locked = writeLocksScope(scope, pending, writeScope);
  resetHostFormOnSwitch(scope, () => {
    setAddingCustom(false);
  });

  useHostCliFocusEffect({
    focusKey,
    overridesReady,
    envItemsReady,
    hostId,
    providerId,
    harnessId,
    allPaths: derived.allPaths,
    selectedPath: derived.selectedPath,
    pathsContainerRef,
    optionsContainerRef,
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
        revision: derived.cliOverride?.revision ?? null,
      });
      return answer.outcome === "saved" && scope.matches(pressed);
    } catch {
      return false;
    }
  };

  const resetToManaged = (): void => {
    if (!canEdit || derived.cliOverride === null) return;
    deleteOverride.mutate({
      environmentId,
      hostId,
      kind: "cli_path",
      key: harnessId,
      revision: derived.cliOverride.revision,
    });
  };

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

      <div ref={pathsContainerRef} className="flex flex-col gap-2">
        <HostCliPathsTable
          hostId={hostId}
          providerId={providerId}
          providerName={providerName}
          hostDisplayName={hostDisplayName}
          environmentName={environmentName}
          canEdit={canEdit}
          pending={pending}
          supportsManaged={derived.supportsManaged}
          packPinned={derived.packPinned}
          readiness={readiness}
          liveState={liveState}
          selectedPath={derived.selectedPath}
          activeSelectionKind={derived.activeSelectionKind}
          savedCustomPaths={derived.savedCustomPaths}
          detectedCandidates={derived.detectedCandidates}
          allPaths={derived.allPaths}
          defaultUnmanagedPath={derived.defaultUnmanagedPath}
          addingCustom={addingCustom}
          onSelectPath={selectPath}
          onResetToManaged={resetToManaged}
          onCloseAddCustom={() => setAddingCustom(false)}
          onCancelAddCustomAndRefocus={() => {
            setAddingCustom(false);
            queueMicrotask(() => addCustomButtonRef.current?.focus());
          }}
        />

        {!addingCustom ? (
          <div>
            <Button
              ref={addCustomButtonRef}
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

      <div ref={optionsContainerRef}>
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
            overrideRow: derived.optionsOverride,
          }}
        />
      </div>
    </div>
  );
}
