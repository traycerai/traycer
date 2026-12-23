import { cancelArmedVersionDelete } from "@/components/settings/panels/provider-pack-version-escape";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { z } from "zod";
import type {
  HostOverrideRow,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import { isStrictSemVer } from "@traycer/protocol/framework/index";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import { packIdForProvider } from "@traycer/protocol/host/provider-pack-map";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliCandidate,
  type ProviderCliState,
  type ProvidersDetectVersionResponse,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useSafeAreaCollisionPadding } from "@/components/ui/safe-area-collision-padding";
import { configurationPackValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { useWriteSlot } from "@/hooks/use-write-slot";
import type { HostRpcRegistry } from "@/lib/host";
import { CloudProviderOptionsGroups } from "@/components/settings/environment/cloud-provider-options-groups";
import { useHostsListNavigation } from "@/components/settings/hosts/hosts-list-navigation";
import {
  CliSaveAndNext,
  type NextCliHost,
} from "@/components/settings/hosts/save-and-next";
import {
  ANTIGRAVITY_CLI_MIN_VERSION,
  isBelowAntigravityCliMinVersion,
} from "@/components/settings/panels/provider-cli-path-support";
import { useProviderPackVersionManagerSupport } from "@/components/settings/panels/provider-pack-version-manager-capability";
import { managedVersionsUnavailableMessage } from "@/components/settings/panels/provider-pack-version-manager-model";
import { ProviderPackVersionManagerPanel } from "@/components/settings/panels/provider-pack-version-manager-panel";
import { registerSettingsEscapeConsumer } from "@/components/settings/settings-escape-consumers";
import { cn } from "@/lib/utils";
import {
  HostOverrideWriteNotice,
  HostCliSaveAndNextArrival,
  type HostOverrideWriteFailure,
} from "./host-env-segment";
import { resetHostFormOnSwitch, useHostFormScope } from "./use-host-form-scope";
import type { HostLiveReadiness } from "./use-host-live-readiness";
import {
  HostValueSource,
  UseDefaultButton,
} from "@/components/settings/environment/host-value-source";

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

const cliPathOverrideValueSchema = z.discriminatedUnion("selection", [
  z.object({
    selection: z.enum(["path", "custom"]),
    path: z.string().min(1),
    customPaths: z.array(z.string()).optional(),
  }),
  z.strictObject({
    selection: z.literal("inherit"),
    customPaths: z.array(z.string().min(1).max(4096)).min(1).max(32),
  }),
]);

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
      versionLabel: bundled.version,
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
  readonly isCustom: boolean;
}): {
  readonly versionLabel: string;
  readonly unavailable: boolean;
  readonly incompatible: boolean;
} {
  if (!args.liveReadable || args.liveState === null) {
    return { versionLabel: "—", unavailable: false, incompatible: false };
  }
  if (
    args.liveState.availabilityPending ||
    args.candidate?.versionPending === true ||
    // A host lists every custom path it holds, found or not, so one it does
    // not list is a save it has not picked up yet.
    (args.isCustom && args.candidate === undefined)
  ) {
    return {
      versionLabel: "Checking…",
      unavailable: false,
      incompatible: false,
    };
  }
  const incompatible =
    args.providerId === "antigravity" &&
    isBelowAntigravityCliMinVersion(args.candidate?.version ?? null);
  if (args.candidate === undefined || !args.candidate.available) {
    return {
      versionLabel: resolveMissingCandidateLabel(args.candidate),
      unavailable: true,
      incompatible,
    };
  }
  const versionLabel =
    args.candidate.version !== null
      ? formatCliVersion(args.candidate.version)
      : "—";
  return { versionLabel, unavailable: incompatible, incompatible };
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
  readonly refusal: string | null;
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
  if (props.refusal !== null) {
    return (
      <p role="alert" className="text-ui-xs text-destructive">
        {props.refusal}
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
  readonly incompatible: boolean;
  readonly requiresReplacement: boolean;
  readonly providerName: string;
  /** What the host uses without its own choice: the managed CLI, or a CLI found on PATH. */
  readonly inheritedCli: string;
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
  const showReset = isOverriddenSelection && canEdit;
  return (
    <div
      data-host-override-row={showOverrideAccent ? "" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 px-4 py-2.5 text-ui-sm",
        showOverrideAccent && "pl-5",
        unavailable && "opacity-60",
      )}
    >
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(5.5rem,auto)_2rem] items-center gap-3">
        <input
          type="radio"
          name={props.radioGroupName}
          checked={isChecked}
          disabled={!canEdit || pending || props.incompatible}
          aria-label={`Use ${path}`}
          onChange={props.onSelect}
        />
        <span className="truncate font-mono text-ui-xs text-foreground">
          {path}
        </span>
        <span
          className={cn(
            "text-right font-mono text-ui-xs",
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
            disabled={pending || props.requiresReplacement}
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
          <HostValueSource
            kind={isCustom ? "host-only" : "overridden"}
            environmentName={props.environmentName}
            className={undefined}
          />
          {props.requiresReplacement ? (
            <span className="text-ui-xs text-muted-foreground">
              Select another path before removing this one.
            </span>
          ) : null}
          {showReset ? (
            <UseDefaultButton
              hostName={props.hostDisplayName}
              environmentName={props.environmentName}
              settingName={`the ${props.providerName} CLI path`}
              current={{ text: path, mono: true }}
              fallback={{ text: props.inheritedCli, mono: false }}
              confirmLabel={`Use ${props.inheritedCli} on ${props.hostDisplayName}`}
              disabled={pending}
              onConfirm={props.onResetToManaged}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function customPathCheck(args: {
  readonly providerId: ProviderId;
  readonly checkingPath: boolean;
  readonly readyToProbe: boolean;
  readonly pending: boolean;
  readonly result: ProvidersDetectVersionResponse | null;
}) {
  const requiresVersion = args.providerId === "antigravity";
  if (!args.checkingPath) {
    return { checking: false, version: null, refusal: null, blocked: false };
  }
  if (!args.readyToProbe || args.pending) {
    return {
      checking: true,
      version: null,
      refusal: null,
      blocked: requiresVersion,
    };
  }
  const { result } = args;
  const version = result?.version ?? null;
  let refusal = result?.refusal ?? null;
  if (requiresVersion && refusal === null) {
    if (
      !result?.executable ||
      version === null ||
      !isStrictSemVer(version.trim().replace(/^v/u, ""))
    ) {
      refusal =
        "Couldn’t verify the agy version. Check the path and try again.";
    } else if (isBelowAntigravityCliMinVersion(version)) {
      refusal = `Needs agy ${ANTIGRAVITY_CLI_MIN_VERSION} or later. Run \`agy update\`.`;
    }
  }
  return { checking: false, refusal, version, blocked: refusal !== null };
}

interface CustomPathDraft {
  readonly value: string;
  readonly base: HostOverrideRow | null;
}

function HostCliCustomPathForm(props: {
  readonly cliOverride: HostOverrideRow | null;
  readonly nextHost: NextCliHost | null;
  readonly providerId: ProviderId;
  readonly hostDisplayName: string;
  readonly readiness: HostLiveReadiness;
  readonly pending: boolean;
  readonly canEdit: boolean;
  readonly onSavePath: (
    trimmedPath: string,
    base: HostOverrideRow | null,
  ) => Promise<HostOverrideWriteAnswer | null>;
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
  const [draft, setDraft] = useState<CustomPathDraft | null>(null);
  const customDraft = draft?.value ?? "";
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  useInlinePanelEscape(containerRef, () => {
    if (!pending) onCancelAndRefocus();
  });
  const trimmed = customDraft.trim();
  const debouncedDraft = useDebouncedValue(trimmed, 250);
  const online = readiness.liveReadable && readiness.client !== null;
  const checkingPath = online && trimmed.length > 0 && props.canEdit;
  const readyToProbe = checkingPath && trimmed === debouncedDraft;

  // Only probe version when the host is already online/awake (never dial or wake).
  const detectQuery = useHostQuery<HostRpcRegistry, "providers.detectVersion">({
    client: readiness.client,
    method: "providers.detectVersion",
    params: { providerId, candidatePath: debouncedDraft },
    cacheKeyIdentity: undefined,
    options: {
      enabled: readyToProbe,
    },
  });

  const check = customPathCheck({
    providerId,
    checkingPath,
    readyToProbe,
    pending: detectQuery.isPending || detectQuery.isFetching,
    result: detectQuery.isSuccess ? detectQuery.data : null,
  });
  const saveDisabled =
    !props.canEdit || pending || trimmed.length === 0 || check.blocked;

  const handleSave = async (): Promise<boolean> => {
    if (saveDisabled || draft === null) return false;
    const answer = await onSavePath(trimmed, draft.base);
    if (answer?.outcome === "conflict") {
      // Only a refusal can rebase the submitted edit for an explicit retry.
      setDraft((current) =>
        current === draft ? { ...draft, base: answer.current } : current,
      );
    }
    if (answer?.outcome !== "saved") return false;
    onClose();
    return true;
  };

  return (
    <div
      ref={containerRef}
      data-save-and-next-editor=""
      className="flex flex-col gap-2 px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={inputRef}
          value={customDraft}
          disabled={!props.canEdit || pending}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((current) => ({
              value,
              // A null base is a create, even if a row appears while typing.
              base: current === null ? props.cliOverride : current.base,
            }));
          }}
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
          className="max-w-full min-w-0 shrink"
          type="button"
          size="sm"
          variant="secondary"
          disabled={saveDisabled}
          onClick={() => {
            void handleSave();
          }}
        >
          {pending ? <MutedAgentSpinner /> : null}
          <span className="truncate">Save for {props.hostDisplayName}</span>
        </Button>
        {props.nextHost !== null ? (
          <CliSaveAndNext
            target={props.nextHost}
            providerId={providerId}
            disabled={saveDisabled}
            save={handleSave}
          />
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={onCancelAndRefocus}
        >
          Cancel
        </Button>
      </div>
      <CustomPathVersionNotice
        liveReadable={online}
        isFetching={check.checking}
        refusal={check.refusal}
        detectedVersion={check.version}
      />
    </div>
  );
}

function resolveHostCliPaths(args: {
  readonly liveReadable: boolean;
  readonly liveState: ProviderCliState | null;
  readonly savedCustomPaths: ReadonlySet<string>;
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

type HostManagedVersionMenuData =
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

function hostManagedVersionMenuData(args: {
  readonly supportsVersionManager: boolean | null;
  readonly liveState: ProviderCliState | null;
}): HostManagedVersionMenuData | null {
  const { liveState, supportsVersionManager } = args;
  const packId = liveState?.packId ?? null;
  if (liveState === null || packId === null) return null;
  const packDisplayName = `${packId} CLI`;
  if (supportsVersionManager === false) {
    return {
      kind: "unavailable",
      packId,
      packDisplayName,
      message: managedVersionsUnavailableMessage("host-unsupported"),
    };
  }
  if (
    liveState.managedVersions === null ||
    liveState.managedVersions === undefined
  ) {
    const unavailable = liveState.managedVersionsUnavailable;
    if (unavailable === null || unavailable === undefined) return null;
    return {
      kind: "unavailable",
      packId,
      packDisplayName,
      message: managedVersionsUnavailableMessage(unavailable.reason),
    };
  }
  return {
    kind: "panel",
    packId,
    packDisplayName,
    managedVersions: liveState.managedVersions,
    refusedVersions: liveState.macosRequirement?.refusedVersions ?? [],
    runningMacos: liveState.macosRequirement?.runningMacos ?? null,
  };
}

function HostManagedVersionMenu(props: {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly data: HostManagedVersionMenuData;
  readonly versionLabel: string;
}): ReactNode {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const insets = useSafeAreaCollisionPadding();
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
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          size="xs"
          aria-label={`${props.data.packDisplayName} version`}
        >
          <span className="font-mono">{props.versionLabel}</span>
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        onEscapeKeyDown={(event) =>
          cancelArmedVersionDelete(event, contentRef.current)
        }
        layout="bare"
        align="end"
        container={dialogContainer ?? undefined}
        collisionBoundary={dialogContainer ?? undefined}
        collisionPadding={
          dialogContainer === null
            ? {
                top: Math.max(8, insets.top),
                right: Math.max(8, insets.right),
                bottom: Math.max(8, insets.bottom),
                left: Math.max(8, insets.left),
              }
            : 8
        }
        className="flex max-h-[min(var(--radix-popover-content-available-height,70vh),70vh,32rem)] w-[min(90vw,26rem)] flex-col overflow-hidden"
      >
        {props.data.kind === "unavailable" ? (
          <div className="px-4 py-3" data-testid="version-manager-unavailable">
            <p className="text-ui-sm font-medium text-foreground">
              {props.data.packDisplayName} versions are unavailable
            </p>
            <p className="mt-1 text-ui-xs text-muted-foreground">
              {props.data.message}
            </p>
          </div>
        ) : (
          <ProviderPackVersionManagerPanel
            packId={props.data.packId}
            packDisplayName={props.data.packDisplayName}
            managedVersions={props.data.managedVersions}
            refusedVersions={props.data.refusedVersions}
            runningMacos={props.data.runningMacos}
            hostId={props.hostId}
            client={props.client}
            environmentPin={null}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function HostCliManagedRow(props: {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly liveReadable: boolean;
  readonly liveState: ProviderCliState | null;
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
  const supportsVersionManager = useProviderPackVersionManagerSupport(
    props.liveReadable ? props.hostId : null,
  );
  const menuData = props.liveReadable
    ? hostManagedVersionMenuData({
        supportsVersionManager,
        liveState: props.liveState,
      })
    : null;
  return (
    <div
      className={cn(
        "grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(5.5rem,auto)_2rem] items-center gap-3 px-4 py-2.5 text-ui-sm",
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
        <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
          {props.environmentName}
        </span>
      </span>
      <div className="flex items-center justify-end">
        {menuData === null ? (
          <span
            className={cn(
              "text-right font-mono text-ui-xs",
              props.unavailable ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {props.versionLabel}
          </span>
        ) : (
          <HostManagedVersionMenu
            hostId={props.hostId}
            client={props.client}
            data={menuData}
            versionLabel={props.versionLabel}
          />
        )}
      </div>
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
  target.focus({ preventScroll: true });
  if (target.ownerDocument.activeElement !== target) return;
  lastSignatureRef.current = signature;
  target.scrollIntoView({ block: "nearest" });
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
      const target =
        pathsContainerRef.current?.querySelector<HTMLInputElement>(
          "input[type='radio']:checked:not(:disabled)",
        ) ?? pathsContainerRef.current;
      focusElementOnce(target, signature, lastFocusedSignatureRef);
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
  readonly cliOverride: HostOverrideRow | null;
  readonly nextHost: NextCliHost | null;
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
  readonly savedCustomPaths: ReadonlySet<string>;
  readonly detectedCandidates: readonly ProviderCliCandidate[];
  readonly allPaths: readonly string[];
  readonly defaultUnmanagedPath: string | null;
  readonly addingCustom: boolean;
  readonly onSelectPath: (
    selection: "path" | "custom",
    path: string,
    customPaths: readonly string[],
    revision: string | null,
  ) => Promise<HostOverrideWriteAnswer | null>;
  readonly onInherit: (customPaths: string[]) => void;
  readonly onCloseAddCustom: () => void;
  readonly onCancelAddCustomAndRefocus: () => void;
}): ReactNode {
  const radioGroupName = `host-cli-${props.hostId}-${props.providerId}`;
  const revision = props.cliOverride?.revision ?? null;
  const resetSelection = (): void =>
    props.onInherit([...props.savedCustomPaths]);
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
    <div className="overflow-clip rounded-lg border border-border/60 bg-card/40">
      <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(5.5rem,auto)_2rem] items-center gap-3 border-b border-border/50 bg-foreground/3 px-4 py-2 text-ui-xs font-medium text-muted-foreground">
        <span />
        <span>Path</span>
        <span className="text-right">Version</span>
        <span />
      </div>

      <div className="divide-y divide-border/50">
        {props.supportsManaged ? (
          <HostCliManagedRow
            hostId={props.hostId}
            client={props.readiness.client}
            liveReadable={props.readiness.liveReadable}
            liveState={props.liveState}
            radioGroupName={radioGroupName}
            checked={props.selectedPath === null}
            canEdit={props.canEdit}
            pending={props.pending}
            providerName={props.providerName}
            environmentName={props.environmentName}
            versionLabel={managedPresentation.versionLabel}
            unavailable={managedPresentation.unavailable}
            onSelect={resetSelection}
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
          const isCustom = props.savedCustomPaths.has(path);
          const requiresReplacement =
            props.canEdit &&
            isOverriddenSelection &&
            isCustom &&
            props.savedCustomPaths.size > 1;
          const candidate = props.detectedCandidates.find(
            (entry) => entry.path === path,
          );
          const presentation = resolveCandidatePresentation({
            providerId: props.providerId,
            liveReadable: props.readiness.liveReadable,
            liveState: props.liveState,
            candidate,
            isCustom,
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
              incompatible={presentation.incompatible}
              requiresReplacement={requiresReplacement}
              providerName={props.providerName}
              inheritedCli={
                props.supportsManaged
                  ? `the managed ${props.providerName} CLI`
                  : `${props.providerName} from PATH`
              }
              hostDisplayName={props.hostDisplayName}
              environmentName={props.environmentName}
              canEdit={props.canEdit}
              pending={props.pending}
              onSelect={() => {
                if (
                  !props.supportsManaged &&
                  props.defaultUnmanagedPath === path
                ) {
                  resetSelection();
                  return;
                }
                void props.onSelectPath(
                  isCustom ? "custom" : "path",
                  path,
                  [...props.savedCustomPaths],
                  revision,
                );
              }}
              onRemoveCustom={() => {
                const remaining = [...props.savedCustomPaths].filter(
                  (entry) => entry !== path,
                );
                if (isOverriddenSelection && remaining.length > 0) return;
                if (isOverriddenSelection || props.selectedPath === null) {
                  props.onInherit(remaining);
                } else {
                  void props.onSelectPath(
                    props.activeSelectionKind,
                    props.selectedPath,
                    remaining,
                    revision,
                  );
                }
              }}
              onResetToManaged={resetSelection}
            />
          );
        })}

        {props.addingCustom ? (
          <HostCliCustomPathForm
            nextHost={props.nextHost}
            providerId={props.providerId}
            hostDisplayName={props.hostDisplayName}
            readiness={props.readiness}
            pending={props.pending}
            canEdit={props.canEdit}
            cliOverride={props.cliOverride}
            onSavePath={(trimmed, base) =>
              props.onSelectPath(
                "custom",
                trimmed,
                [...savedPathsFor(parseCliOverride(base)), trimmed],
                base?.revision ?? null,
              )
            }
            onClose={props.onCloseAddCustom}
            onCancelAndRefocus={props.onCancelAddCustomAndRefocus}
          />
        ) : null}
      </div>
    </div>
  );
}

function savedPathsFor(
  stored: CliPathOverrideValue | null,
): ReadonlySet<string> {
  // A custom selection is saved even on rows that omit the optional list.
  const paths = new Set(stored?.customPaths);
  if (stored?.selection === "custom") paths.add(stored.path);
  return paths;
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
  const stored = parseCliOverride(cliOverride);
  const activeOverride = stored?.selection === "inherit" ? null : stored;
  const selectedPath = activeOverride?.path ?? null;
  const savedCustomPaths = savedPathsFor(stored);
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
  const write = useWriteSlot<string>();
  const [failure, setFailure] = useState<HostOverrideWriteFailure | null>(null);
  const [addingCustom, setAddingCustom] = useState(false);
  const addCustomButtonRef = useRef<HTMLButtonElement | null>(null);
  const pathsContainerRef = useRef<HTMLDivElement | null>(null);
  const optionsContainerRef = useRef<HTMLDivElement | null>(null);

  const scope = useHostFormScope(`${environmentId}\0${hostId}\0${providerId}`);
  const pending = write.holder === scope.scopeKey;
  resetHostFormOnSwitch(scope, () => {
    setAddingCustom(false);
    setFailure(null);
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

  const navigation = useHostsListNavigation();
  const nextHostId =
    addingCustom && canEdit
      ? (navigation?.readNextHostId(hostId) ?? null)
      : null;
  const nextHost =
    nextHostId === null
      ? null
      : {
          hostId: nextHostId,
          environmentId,
          items: envItems,
          itemsReady: envItemsReady,
        };
  const target = {
    environmentId,
    hostId,
    kind: "cli_path" as const,
    key: harnessId,
  };
  const revision = derived.cliOverride?.revision ?? null;
  const writePath = async (
    send: () => Promise<HostOverrideWriteAnswer>,
  ): Promise<HostOverrideWriteAnswer | null> => {
    if (!canEdit || !scope.matches(scope.scopeKey)) return null;
    const release = write.take(scope.scopeKey);
    if (release === null) return null;
    setFailure(null);
    try {
      const answer = await send();
      if (!scope.matches(scope.scopeKey)) return null;
      if (answer.outcome !== "saved") setFailure({ kind: "answer", answer });
      return answer;
    } catch (error) {
      if (scope.matches(scope.scopeKey)) setFailure({ kind: "error", error });
      return null;
    } finally {
      release();
    }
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

      <HostCliSaveAndNextArrival
        environmentId={environmentId}
        hostId={hostId}
        providerId={providerId}
        ready={addingCustom || (overridesReady && envItemsReady)}
        canEdit={canEdit}
        pending={pending}
        onArrive={() => setAddingCustom(true)}
      />
      <div
        ref={pathsContainerRef}
        role="group"
        aria-label={`${providerName} CLI paths`}
        tabIndex={-1}
        className="flex flex-col gap-2"
      >
        <HostCliPathsTable
          cliOverride={derived.cliOverride}
          nextHost={nextHost}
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
          onSelectPath={(selection, path, customPaths, baseRevision) =>
            writePath(() =>
              putOverride.mutateAsync({
                ...target,
                revision: baseRevision,
                value: {
                  selection,
                  path,
                  customPaths: [...new Set(customPaths)],
                },
              }),
            )
          }
          onInherit={(customPaths) => {
            if (revision === null) return;
            void writePath(() =>
              customPaths.length === 0
                ? deleteOverride.mutateAsync({ ...target, revision })
                : putOverride.mutateAsync({
                    ...target,
                    revision,
                    value: { selection: "inherit", customPaths },
                  }),
            );
          }}
          onCloseAddCustom={() => setAddingCustom(false)}
          onCancelAddCustomAndRefocus={() => {
            setAddingCustom(false);
            queueMicrotask(() => addCustomButtonRef.current?.focus());
          }}
        />

        {pending && !addingCustom ? <MutedAgentSpinner /> : null}
        <HostOverrideWriteNotice failure={failure} />
        {!addingCustom ? (
          <div>
            <Button
              ref={addCustomButtonRef}
              type="button"
              variant="outline"
              size="sm"
              disabled={!canEdit || pending}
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
