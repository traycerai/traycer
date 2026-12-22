import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Plus, X } from "lucide-react";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
  SIGN_IN_AGAIN_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  HostOverrideRow,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import { envOverrideVarNameForHarness } from "@traycer/protocol/host/environment/env-override-key";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { ConfigurationConflict } from "@/components/settings/environment/configuration-conflict";
import type { ConfigurationWriteIssue } from "@/components/settings/environment/configuration-write-issue";
import {
  SaveAndNextButton,
  type SaveAndNextArrival,
  type SaveAndNextField,
} from "@/components/settings/hosts/save-and-next";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { configurationTextValueSchema } from "@/hooks/environment/team/configuration-item-values";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  OVERRIDE_WRITE_FAILED,
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import { useHostOverridesQuery } from "@/hooks/environment/use-host-overrides-query";
import { useEnvironmentItemsByIdQuery } from "@/hooks/environment/use-provider-environment-items";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { isUntoldSaveFailure } from "@/lib/environment/settings-save-follow";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { cn } from "@/lib/utils";
import {
  resetHostFormOnSwitch,
  useHostFormScope,
  writeLocksScope,
} from "./use-host-form-scope";
import { projectEnvItemsForHost } from "./use-host-live-readiness";
import {
  HostValueSource,
  UseDefaultButton,
} from "@/components/settings/environment/host-value-source";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface HostSaveQueueFeedback {
  readonly filterScopeKey: string | null;
  readonly terminalHostLabel: (
    hostId: string,
    field: SaveAndNextField,
  ) => string | null;
}

const HostSaveFeedbackContext = createContext<HostSaveQueueFeedback | null>(
  null,
);

export interface SaveAndNextArrivalContextValue {
  readonly arrival: SaveAndNextArrival | null;
  readonly consumeArrival: (token: number) => void;
}

const SaveAndNextArrivalContext =
  createContext<SaveAndNextArrivalContextValue | null>(null);

export type HostOverrideWriteFailure =
  | { readonly kind: "answer"; readonly answer: HostOverrideWriteAnswer }
  | { readonly kind: "error"; readonly error: unknown };

export function HostSaveFeedbackProvider(props: {
  readonly feedback: HostSaveQueueFeedback | null;
  readonly arrival: SaveAndNextArrivalContextValue | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <SaveAndNextArrivalContext.Provider value={props.arrival}>
      <HostSaveFeedbackContext.Provider value={props.feedback}>
        {props.children}
      </HostSaveFeedbackContext.Provider>
    </SaveAndNextArrivalContext.Provider>
  );
}

export function HostSaveFeedbackConsumer(props: {
  readonly children: (feedback: HostSaveQueueFeedback | null) => ReactNode;
}): ReactNode {
  const feedback = useContext(HostSaveFeedbackContext);
  return props.children(feedback);
}

export function HostCliSaveAndNextArrival(props: {
  readonly environmentId: string;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly ready: boolean;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onArrive: () => void;
}): ReactNode {
  const context = useContext(SaveAndNextArrivalContext);
  const consumedToken = useRef<number | null>(null);
  const { environmentId, hostId, providerId, onArrive } = props;
  const canOpen = props.ready && props.canEdit && !props.pending;
  useEffect(() => {
    if (context === null || !canOpen) return;
    const { arrival } = context;
    if (
      arrival === null ||
      arrival.token === consumedToken.current ||
      arrival.tab !== "providers" ||
      arrival.environmentId !== environmentId ||
      arrival.hostId !== hostId ||
      arrival.field.kind !== "cli_path" ||
      arrival.field.providerId !== providerId ||
      arrival.field.key !== harnessIdOfProvider(providerId)
    )
      return;
    consumedToken.current = arrival.token;
    context.consumeArrival(arrival.token);
    onArrive();
  }, [context, environmentId, hostId, providerId, canOpen, onArrive]);
  return null;
}

function saveAndNextTargetKey(field: SaveAndNextField): string {
  if (field.kind === "shell") return "shell";
  if (field.providerId === null) return `var:${field.key}`;
  return `env:${field.providerId}:${field.key}`;
}

function isHiddenArrivalElement(element: Element): boolean {
  return (
    element.closest(
      '[data-state="inactive"], [hidden], [aria-hidden="true"]',
    ) !== null
  );
}

function isSettledCloudQuery(
  query: {
    readonly isSuccess: boolean;
    readonly isError: boolean;
    readonly isFetching: boolean;
  },
  isInvalidated: boolean | undefined,
): boolean {
  return (
    (query.isSuccess || query.isError) &&
    !query.isFetching &&
    isInvalidated !== true
  );
}

/**
 * Focuses and selects the matching value input once this editor has rendered
 * settled environment items and host overrides for a Save and next arrival.
 */
export function HostSaveAndNextArrivalFocus(props: {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly providerId: ProviderId | null;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
}): ReactNode {
  const {
    containerRef,
    environmentId,
    hostId,
    providerId,
    envItems,
    overrides,
  } = props;
  const arrivalContext = useContext(SaveAndNextArrivalContext);
  const arrival = arrivalContext?.arrival ?? null;
  const consumedTokenRef = useRef(0);
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();

  const activeArrival =
    arrival !== null &&
    environmentId !== null &&
    arrival.environmentId === environmentId &&
    arrival.hostId === hostId &&
    arrival.field.kind !== "cli_path" &&
    arrival.field.providerId === providerId
      ? arrival
      : null;

  const envItemsQuery = useEnvironmentItemsByIdQuery({
    environmentId,
    enabled: activeArrival !== null,
  });
  const overridesQuery = useHostOverridesQuery({
    environmentId,
    hostId,
    enabled: activeArrival !== null,
  });

  const overridesCacheState =
    activeArrival !== null && environmentId !== null
      ? queryClient.getQueryState(
          hostOverrideQueryKeys.host(environmentId, hostId, viewerId),
        )
      : undefined;

  const envItemsSettled =
    isSettledCloudQuery(envItemsQuery, false) &&
    (envItemsQuery.data === undefined || envItemsQuery.data === envItems);
  const overridesSettled =
    isSettledCloudQuery(overridesQuery, overridesCacheState?.isInvalidated) &&
    (overridesQuery.data === undefined || overridesQuery.data === overrides);

  useEffect(() => {
    if (
      activeArrival === null ||
      consumedTokenRef.current === activeArrival.token ||
      !envItemsSettled ||
      !overridesSettled
    ) {
      return;
    }
    const container = containerRef.current;
    if (container === null) return;
    const expectedTarget = saveAndNextTargetKey(activeArrival.field);
    const inputs = container.querySelectorAll<HTMLInputElement>(
      "input[data-save-and-next-target]",
    );
    for (const node of inputs) {
      if (isHiddenArrivalElement(node)) continue;
      if (node.dataset.saveAndNextTarget !== expectedTarget) continue;
      if (node.disabled) return;
      consumedTokenRef.current = activeArrival.token;
      node.scrollIntoView({ block: "nearest" });
      node.focus();
      node.select();
      node.setSelectionRange(0, node.value.length);
      arrivalContext?.consumeArrival(activeArrival.token);
      return;
    }
  }, [
    activeArrival,
    arrivalContext,
    containerRef,
    envItems,
    envItemsSettled,
    overrides,
    overridesSettled,
  ]);

  return null;
}

export function HostSavedOnBadge(props: {
  readonly hostLabel: string;
}): ReactNode {
  return (
    <span
      role="status"
      data-testid="hosts-saved-on-host"
      className="text-ui-xs text-muted-foreground"
    >
      {`Saved on ${props.hostLabel}`}
    </span>
  );
}

function hostOverrideIssueFromAnswer(
  answer: HostOverrideWriteAnswer,
): ConfigurationWriteIssue {
  switch (answer.outcome) {
    case "saved":
      return null;
    case "conflict":
      return { kind: "conflict", changedBy: null };
    case "forbidden":
      return { kind: "forbidden" };
    case "host_not_bound":
      return { kind: "refused", line: OVERRIDE_WRITE_FAILED };
  }
}

function hostOverrideIssueFromError(error: unknown): ConfigurationWriteIssue {
  if (
    isUntoldSaveFailure(error) ||
    (error instanceof HostRequestAbortedError && !error.mayHaveDispatched)
  ) {
    return null;
  }
  if (error instanceof EnvironmentCloudError) {
    switch (error.kind) {
      case "no_response":
        return { kind: "refused", line: NEEDS_CONNECTION_MESSAGE.settings };
      case "unauthorized":
        return { kind: "refused", line: SIGN_IN_AGAIN_MESSAGE.settings };
      case "forbidden":
        return { kind: "forbidden" };
      case "unavailable":
        return { kind: "refused", line: CLOUD_UNAVAILABLE_MESSAGE };
      case "invalid":
      case "not_readable":
      case "refused":
        return { kind: "refused", line: SETTINGS_REFUSED_MESSAGE };
    }
  }
  return { kind: "refused", line: OVERRIDE_WRITE_FAILED };
}

function resolveOverrideWriteIssue(
  failure: HostOverrideWriteFailure | null,
): ConfigurationWriteIssue {
  if (failure === null) return null;
  return failure.kind === "answer"
    ? hostOverrideIssueFromAnswer(failure.answer)
    : hostOverrideIssueFromError(failure.error);
}

export function HostOverrideWriteNotice(props: {
  readonly failure: HostOverrideWriteFailure | null;
}): ReactNode {
  const issue = resolveOverrideWriteIssue(props.failure);
  if (issue === null) return null;
  if (issue.kind === "conflict") {
    return <ConfigurationConflict changedBy={issue.changedBy} />;
  }
  if (issue.kind === "forbidden") {
    return (
      <p role="status" className="text-ui-xs text-destructive">
        You no longer have access to change these settings.
      </p>
    );
  }
  return (
    <p role="status" className="text-ui-xs text-destructive">
      {issue.line}
    </p>
  );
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

function stripPrefix(key: string, prefix: string): string {
  return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

function HostInheritedEnvRow(props: {
  readonly varName: string;
  readonly providerId: ProviderId;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly overrideRow: HostOverrideRow | null;
  readonly effectiveValue: string;
  readonly environmentValue: string;
  readonly currentValue: string;
  readonly savedHostLabel: string | null;
  readonly failure: HostOverrideWriteFailure | null;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly saving: boolean;
  readonly registerInput: (
    varName: string,
    node: HTMLInputElement | null,
  ) => void;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: (action: "save" | "next") => Promise<boolean>;
  readonly onReset: (revision: string) => void;
}): ReactNode {
  const { overrideRow, currentValue, effectiveValue, canEdit, pending } = props;
  const dirty = currentValue !== effectiveValue;
  const field: SaveAndNextField = {
    providerId: props.providerId,
    kind: "env_override",
    key: props.varName,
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
          value={props.varName}
          disabled
          aria-label={`Name for ${props.varName}`}
          font="mono"
          size="xs"
        />
        <Input
          ref={(node) => props.registerInput(props.varName, node)}
          data-save-and-next-target={`env:${props.providerId}:${props.varName}`}
          value={currentValue}
          disabled={pending}
          readOnly={!canEdit}
          placeholder="value"
          aria-label={`Value for ${props.varName} on ${props.hostDisplayName}`}
          font="mono"
          size="xs"
          onChange={(event) => props.onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && dirty) {
              void props.onSave("save");
            }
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
            settingName={props.varName}
            current={{ text: effectiveValue, mono: true }}
            fallback={{ text: props.environmentValue, mono: true }}
            confirmLabel={`Use ${props.environmentName}’s value on ${props.hostDisplayName}`}
            disabled={pending}
            onConfirm={() => props.onReset(overrideRow.revision)}
          />
        ) : null}
      </div>
    </li>
  );
}

function HostAddedEnvRow(props: {
  readonly varName: string;
  readonly row: HostOverrideRow;
  readonly providerId: ProviderId;
  readonly hostDisplayName: string;
  readonly effectiveValue: string;
  readonly currentValue: string;
  readonly savedHostLabel: string | null;
  readonly failure: HostOverrideWriteFailure | null;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly saving: boolean;
  readonly registerInput: (
    varName: string,
    node: HTMLInputElement | null,
  ) => void;
  readonly onDraftChange: (value: string) => void;
  readonly onSave: (action: "save" | "next") => Promise<boolean>;
  readonly onRemove: () => void;
}): ReactNode {
  const { currentValue, effectiveValue, canEdit, pending } = props;
  const dirty = currentValue !== effectiveValue;
  const field: SaveAndNextField = {
    providerId: props.providerId,
    kind: "host_env_override",
    key: props.varName,
  };

  return (
    <li
      data-save-and-next-editor=""
      data-host-override-row=""
      className="flex min-w-0 flex-col gap-1.5 py-2.5 pr-4 pl-5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2">
        <Input
          value={props.varName}
          disabled
          aria-label={`Name for ${props.varName}`}
          font="mono"
          size="xs"
        />
        <Input
          ref={(node) => props.registerInput(props.varName, node)}
          data-save-and-next-target={`env:${props.providerId}:${props.varName}`}
          value={currentValue}
          disabled={pending}
          readOnly={!canEdit}
          placeholder="value"
          aria-label={`Value for ${props.varName} on ${props.hostDisplayName}`}
          font="mono"
          size="xs"
          onChange={(event) => props.onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && dirty) {
              void props.onSave("save");
            }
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

// A refresh must not advance an edit's revision. Null means the edit started
// without an override. New edits get new identities even for identical text.
export interface HostOverrideDraft {
  readonly value: string;
  readonly revision: string | null;
}

export type HostOverrideDrafts = Readonly<
  Partial<Record<string, HostOverrideDraft>>
>;

function inheritedEnvVarName(
  itemKey: string,
  harnessId: string,
  prefix: string,
): string {
  return (
    envOverrideVarNameForHarness(itemKey, harnessId) ??
    stripPrefix(itemKey, prefix)
  );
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
  const feedback = useContext(HostSaveFeedbackContext);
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
  const writeSlot = useWriteSlot<string>();
  const pending =
    writeSlot.holder !== null ||
    putOverride.isPending ||
    deleteOverride.isPending;

  const [drafts, setDrafts] = useState<HostOverrideDrafts>({});
  const [failures, setFailures] = useState<
    Readonly<Record<string, HostOverrideWriteFailure>>
  >({});
  const [savedHosts, setSavedHosts] = useState<
    Readonly<
      Partial<
        Record<
          string,
          { readonly label: string; readonly filterScopeKey: string }
        >
      >
    >
  >({});
  const currentFilterKey = feedback?.filterScopeKey ?? null;
  const [lastFilterKey, setLastFilterKey] = useState<string | null>(
    currentFilterKey,
  );
  if (lastFilterKey !== currentFilterKey) {
    setLastFilterKey(currentFilterKey);
    setSavedHosts({});
  }
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const addDraftGenRef = useRef(0);
  const scope = useHostFormScope(`${environmentId}\0${hostId}\0${providerId}`);
  const [writeScope, setWriteScope] = useState<string | null>(null);
  const locked = writeLocksScope(scope, pending, writeScope);
  resetHostFormOnSwitch(scope, () => {
    setDrafts({});
    setFailures({});
    setSavedHosts({});
    setAdding(false);
    setNewName("");
    setNewValue("");
  });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const addNameRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLInputElement>());
  const lastFocusedSignatureRef = useRef<string | null>(null);
  const targetFocusName =
    focusKey === null ? null : inheritedEnvVarName(focusKey, harnessId, prefix);

  useEffect(() => {
    if (targetFocusName === null) {
      lastFocusedSignatureRef.current = null;
      return;
    }
    const signature = `${hostId}\0${providerId}\0${targetFocusName}`;
    if (pending || lastFocusedSignatureRef.current === signature) return;
    const node = rowRefs.current.get(targetFocusName);
    if (node !== undefined) {
      node.scrollIntoView({ block: "nearest" });
      node.focus();
      if (node.ownerDocument.activeElement === node) {
        lastFocusedSignatureRef.current = signature;
      }
    }
  }, [addedRows, envRows, hostId, pending, providerId, targetFocusName]);

  const registerInput = (
    varName: string,
    node: HTMLInputElement | null,
  ): void => {
    if (node !== null) rowRefs.current.set(varName, node);
    else rowRefs.current.delete(varName);
  };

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

  const updateDraft = (
    draftKey: string,
    value: string,
    effective: HostOverrideDraft,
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
    setSavedHosts((prev) => omitRecordKey(prev, draftKey));
  };

  const recordSaveRefusal = (
    pressed: string,
    key: string,
    answer: HostOverrideWriteAnswer,
  ): void => {
    setFailureIfHere(pressed, key, { kind: "answer", answer });
    const submitted = drafts[key];
    if (
      submitted === undefined ||
      answer.outcome !== "conflict" ||
      !scope.matches(pressed)
    ) {
      return;
    }
    // Only the refusal can supply the revision for a deliberate retry.
    const revision = answer.current?.revision ?? null;
    setDrafts((prev) =>
      prev[key] === submitted
        ? { ...prev, [key]: { ...submitted, revision } }
        : prev,
    );
  };

  const clearSubmittedDraft = (key: string): void => {
    setDrafts((prev) =>
      prev[key] === drafts[key] ? omitRecordKey(prev, key) : prev,
    );
  };

  const saveOverride = async (input: {
    readonly kind: "env_override" | "host_env_override";
    readonly fullKey: string;
    readonly varName: string;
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
    const draftKey = `${input.kind}:${input.fullKey}`;
    const field: SaveAndNextField = {
      providerId,
      kind: input.kind,
      key: input.varName,
    };
    const pressedFilterKey = feedback?.filterScopeKey ?? null;
    const terminalLabel =
      feedback === null ? null : feedback.terminalHostLabel(hostId, field);
    const matchesAddDraft = (): boolean =>
      input.expectedAddGen === null ||
      addDraftGenRef.current === input.expectedAddGen;
    setWriteScope(pressed);
    try {
      const answer = await putOverride.mutateAsync({
        environmentId,
        hostId,
        kind: input.kind,
        key: input.fullKey,
        value: { value: input.value },
        revision: input.revision,
      });
      if (answer.outcome !== "saved") {
        if (matchesAddDraft()) {
          recordSaveRefusal(pressed, input.issueKey, answer);
        }
        if (scope.matches(pressed)) {
          setSavedHosts((prev) => omitRecordKey(prev, draftKey));
        }
        return false;
      }
      if (scope.matches(pressed)) {
        clearSubmittedDraft(draftKey);
        if (matchesAddDraft()) {
          setFailures((prev) => omitRecordKey(prev, input.issueKey));
        }
        setSavedHosts((prev) =>
          terminalLabel === null || pressedFilterKey === null
            ? omitRecordKey(prev, draftKey)
            : {
                ...prev,
                [draftKey]: {
                  label: terminalLabel,
                  filterScopeKey: pressedFilterKey,
                },
              },
        );
      }
      return true;
    } catch (error: unknown) {
      if (matchesAddDraft()) {
        setFailureIfHere(pressed, input.issueKey, { kind: "error", error });
      }
      if (scope.matches(pressed)) {
        setSavedHosts((prev) => omitRecordKey(prev, draftKey));
      }
      return false;
    } finally {
      release();
    }
  };

  const removeOverride = async (
    kind: "env_override" | "host_env_override",
    fullKey: string,
    revision: string,
  ): Promise<void> => {
    if (!canEdit) return;
    const release = writeSlot.take("remove");
    if (release === null) return;
    const pressed = scope.capture();
    const draftKey = `${kind}:${fullKey}`;
    setWriteScope(pressed);
    if (scope.matches(pressed)) {
      setSavedHosts((prev) => omitRecordKey(prev, draftKey));
    }
    try {
      const answer = await deleteOverride.mutateAsync({
        environmentId,
        hostId,
        kind,
        key: fullKey,
        revision,
      });
      if (answer.outcome !== "saved") {
        setFailureIfHere(pressed, draftKey, { kind: "answer", answer });
      } else if (scope.matches(pressed)) {
        clearSubmittedDraft(draftKey);
        setFailureIfHere(pressed, draftKey, null);
      }
    } catch (error: unknown) {
      setFailureIfHere(pressed, draftKey, { kind: "error", error });
    } finally {
      release();
    }
  };

  const commitAdd = async (): Promise<boolean> => {
    const trimmed = newName.trim();
    if (!canEdit || !ENV_KEY_PATTERN.test(trimmed)) return false;
    const pressed = scope.capture();
    const addGen = addDraftGenRef.current;
    const ok = await saveOverride({
      kind: "host_env_override",
      fullKey: `${prefix}${trimmed}`,
      varName: trimmed,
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

  const totalCount = envRows.length + addedRows.length;
  const savedLabelFor = (draftKey: string): string | null => {
    if (currentFilterKey === null) return null;
    const entry = savedHosts[draftKey];
    return entry !== undefined && entry.filterScopeKey === currentFilterKey
      ? entry.label
      : null;
  };

  return (
    <div
      ref={containerRef}
      className="flex flex-col gap-3 rounded-lg border border-border/60 p-3"
      data-testid="host-env-segment"
    >
      <div>
        <div className="text-ui-sm font-medium text-foreground">Variables</div>
        <p className="text-ui-xs text-muted-foreground">
          Variables for the selected provider.
        </p>
      </div>

      <div className="overflow-clip rounded-lg border border-border/60 bg-card/40">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-2 border-b border-border/50 bg-foreground/3 px-4 py-2 text-ui-xs font-medium text-muted-foreground">
          <span>Name</span>
          <span>Value</span>
        </div>

        {totalCount === 0 && !adding ? (
          <p className="px-4 py-4 text-ui-xs text-muted-foreground">
            No variables for {providerName}.
          </p>
        ) : null}

        <ul className="divide-y divide-border/50">
          {envRows.map((item) => {
            const varName = inheritedEnvVarName(item.key, harnessId, prefix);
            const canonicalKey = `${prefix}${varName}`;
            const overrideRow = overrideByKey.get(canonicalKey) ?? null;
            const effectiveValue =
              overrideRow !== null
                ? readTextValue(overrideRow.value)
                : readTextValue(item.value);
            const draftKey = `env_override:${canonicalKey}`;
            const effective = {
              value: effectiveValue,
              revision: overrideRow?.revision ?? null,
            };
            const draft = drafts[draftKey] ?? effective;
            return (
              <HostInheritedEnvRow
                key={canonicalKey}
                varName={varName}
                providerId={providerId}
                hostDisplayName={hostDisplayName}
                environmentName={environmentName}
                overrideRow={overrideRow}
                effectiveValue={effectiveValue}
                environmentValue={readTextValue(item.value)}
                currentValue={draft.value}
                savedHostLabel={savedLabelFor(draftKey)}
                failure={failures[draftKey] ?? null}
                canEdit={canEdit}
                pending={pending}
                saving={writeSlot.holder === draftKey}
                registerInput={registerInput}
                onDraftChange={(value) =>
                  updateDraft(draftKey, value, effective)
                }
                onSave={(action) =>
                  saveOverride({
                    kind: "env_override",
                    fullKey: canonicalKey,
                    varName,
                    ...draft,
                    issueKey: draftKey,
                    action,
                    expectedAddGen: null,
                  })
                }
                onReset={(revision) => {
                  void removeOverride("env_override", canonicalKey, revision);
                }}
              />
            );
          })}

          {addedRows.map((row) => {
            const varName = stripPrefix(row.key, prefix);
            const effectiveValue = readTextValue(row.value);
            const draftKey = `host_env_override:${row.key}`;
            const effective = {
              value: effectiveValue,
              revision: row.revision,
            };
            const draft = drafts[draftKey] ?? effective;
            return (
              <HostAddedEnvRow
                key={`added:${row.key}`}
                varName={varName}
                row={row}
                providerId={providerId}
                hostDisplayName={hostDisplayName}
                effectiveValue={effectiveValue}
                currentValue={draft.value}
                savedHostLabel={savedLabelFor(draftKey)}
                failure={failures[draftKey] ?? null}
                canEdit={canEdit}
                pending={pending}
                saving={writeSlot.holder === draftKey}
                registerInput={registerInput}
                onDraftChange={(value) =>
                  updateDraft(draftKey, value, effective)
                }
                onSave={(action) =>
                  saveOverride({
                    kind: "host_env_override",
                    fullKey: row.key,
                    varName,
                    ...draft,
                    issueKey: draftKey,
                    action,
                    expectedAddGen: null,
                  })
                }
                onRemove={() => {
                  void removeOverride(
                    "host_env_override",
                    row.key,
                    row.revision,
                  );
                }}
              />
            );
          })}
        </ul>

        {adding ? (
          <div className="flex flex-col gap-1.5 border-t border-border/50 px-4 py-2.5">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_fit-content(40%)] items-center gap-2">
              <Input
                ref={addNameRef}
                value={newName}
                disabled={!canEdit || locked}
                onChange={(event) => {
                  addDraftGenRef.current += 1;
                  setNewName(event.target.value);
                  setFailures((prev) => omitRecordKey(prev, "add"));
                }}
                placeholder="API_KEY"
                aria-label="New variable name"
                font="mono"
                size="xs"
                autoComplete="off"
                spellCheck={false}
              />
              <Input
                value={newValue}
                disabled={!canEdit || locked}
                onChange={(event) => {
                  addDraftGenRef.current += 1;
                  setNewValue(event.target.value);
                  setFailures((prev) => omitRecordKey(prev, "add"));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !pending) void commitAdd();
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
                  aria-busy={writeSlot.holder === "add"}
                  disabled={pending || !ENV_KEY_PATTERN.test(newName.trim())}
                  onClick={() => {
                    void commitAdd();
                  }}
                >
                  {writeSlot.holder === "add" ? (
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
                  disabled={locked}
                  onClick={() => {
                    addDraftGenRef.current += 1;
                    setAdding(false);
                    setNewName("");
                    setNewValue("");
                    setFailures((prev) => omitRecordKey(prev, "add"));
                  }}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              </div>
            </div>
            <HostOverrideWriteNotice failure={failures["add"] ?? null} />
          </div>
        ) : (
          <div className="border-t border-border/50 px-4 py-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canEdit || locked}
              onClick={() => {
                addDraftGenRef.current += 1;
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
      <HostSaveAndNextArrivalFocus
        containerRef={containerRef}
        environmentId={environmentId}
        hostId={hostId}
        providerId={providerId}
        envItems={envItems}
        overrides={overrides}
      />
    </div>
  );
}
