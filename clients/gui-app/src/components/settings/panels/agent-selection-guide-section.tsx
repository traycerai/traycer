/**
 * Docs: see ../SETTINGS.md (Providers → Agent selection guide).
 * Update that file whenever this settings surface changes.
 */
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import type { ReactNode } from "react";
import { useEffect, useReducer, useRef } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { AGENT_SELECTION_GUIDE_REVERT_LABEL } from "@/components/agent-selection-guide-copy";
import {
  AGENT_SELECTION_GUIDE_TITLE,
  AgentSelectionGuideEditorSurface,
  AgentSelectionGuideReadOnly,
} from "@/components/agent-selection-guide-editor-surface";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useAgentSelectionGuideGlobalQuery } from "@/hooks/agent/use-agent-selection-guide-global-query";
import { useAgentSelectionGuideSetGlobalMutation } from "@/hooks/agent/use-agent-selection-guide-set-global-mutation";
import { useAgentSelectionGuideResetGlobalMutation } from "@/hooks/agent/use-agent-selection-guide-reset-global-mutation";
import {
  readHostMethodSupport,
  useHostMethodSupport,
} from "@/hooks/host/use-host-supports-method";
import { HostRuntimeContext, useHostBinding } from "@/lib/host/runtime";
import {
  HostReadFailure,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  usePersonalHostScope,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";

import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { EnvironmentAvatarSheets } from "@/components/settings/environment/environment-avatar-sheets";
import { TeamGuide } from "@/components/settings/environment/team-guide";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

const SAVE_DEBOUNCE_MS = 600;
const SAVE_GUIDE = "agent.selectionGuide.setGlobal";

type AgentsGuideEditorState = {
  readonly value: string;
  readonly savedContent: string;
  readonly confirmOpen: boolean;
  readonly saveInFlight: boolean;
  readonly resetInFlight: boolean;
  readonly saveError: boolean;
};

type AgentsGuideEditorAction =
  | { readonly type: "edit"; readonly value: string }
  | { readonly type: "confirm-open-changed"; readonly open: boolean }
  | { readonly type: "save-started" }
  | { readonly type: "save-queued" }
  | { readonly type: "save-succeeded"; readonly content: string }
  | { readonly type: "save-failed" }
  | { readonly type: "save-idle" }
  | { readonly type: "reset-started" }
  | { readonly type: "reset-queued" }
  | { readonly type: "reset-succeeded"; readonly content: string }
  | { readonly type: "reset-failed" }
  | { readonly type: "reset-idle" }
  | { readonly type: "reset-idle-before-save" };

function createAgentsGuideEditorState(
  initialContent: string,
): AgentsGuideEditorState {
  return {
    value: initialContent,
    savedContent: initialContent,
    confirmOpen: false,
    saveInFlight: false,
    resetInFlight: false,
    saveError: false,
  };
}

function agentsGuideEditorReducer(
  state: AgentsGuideEditorState,
  action: AgentsGuideEditorAction,
): AgentsGuideEditorState {
  switch (action.type) {
    case "edit":
      return { ...state, value: action.value };
    case "confirm-open-changed":
      return { ...state, confirmOpen: action.open };
    case "save-started":
      return { ...state, saveInFlight: true, saveError: false };
    case "save-queued":
      return { ...state, saveError: false };
    case "save-succeeded":
      return { ...state, savedContent: action.content };
    case "save-failed":
      return { ...state, saveError: true };
    case "save-idle":
      return { ...state, saveInFlight: false };
    case "reset-started":
      return { ...state, resetInFlight: true, saveError: false };
    case "reset-queued":
      return { ...state, resetInFlight: true, saveError: false };
    case "reset-succeeded":
      return {
        ...state,
        value: action.content,
        savedContent: action.content,
      };
    case "reset-failed":
      return { ...state, saveError: true };
    case "reset-idle":
      return { ...state, resetInFlight: false, saveInFlight: false };
    case "reset-idle-before-save":
      return { ...state, resetInFlight: false };
  }
}

export function AgentSelectionGuideSection() {
  const source = useConfigurationSource();
  // Keyed by configuration: a draft or a write's outcome stays with the
  // configuration it was made in.
  const configurationKey = useConfigurationKey();
  return source.kind === "pool" ? (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <TeamGuide key={configurationKey} />
      </div>
      <EnvironmentAvatarSheets key={configurationKey} />
    </div>
  ) : (
    <HostAgentSelectionGuideSection />
  );
}

function HostAgentSelectionGuideSection() {
  const scope = usePersonalHostScope();
  const realBinding = useHostBinding();

  // Only a fully-resolved scope re-provides the client — a still-connecting or
  // vanished pick renders under the ambient context, where the gate keeps it
  // inert instead of letting it read/write through the active-host client.
  // `following` is usable but needs no re-provision either: the ambient client
  // already IS the scoped host's, and building a second one would duplicate
  // its socket for nothing.
  //
  // A GOVERNED SECOND COPY of `useScopedHostBinding`, narrowed to `ready` — see
  // that hook's exception list, which names this one and why. `hostId` is what
  // makes the re-provide reach `useHostClient()` at all, and the spread cannot
  // be type-checked into supplying it: `...realBinding` satisfies the field
  // with the app-wide `null`, so dropping it compiles clean and silently
  // returns this section to the ambient host.
  const scopedBinding =
    scope.status === "ready" && realBinding !== null && scope.client !== null
      ? { ...realBinding, hostClient: scope.client, hostId: scope.hostId }
      : null;

  // ONE gate, wrapping everything that talks to the scoped host — including
  // the guide query, which lives in the content component so it sits INSIDE
  // the boundary. This section used to also early-return before mounting the
  // content, because a mounted query hook under a non-usable scope fired
  // against the ambient host and cached ITS guide here. The gate now holds
  // non-usable children in a hidden `<Activity>`, which tears subscriptions
  // down — the query cannot fire — while preserving the editor's state, so a
  // transient same-host disconnect inside the save debounce no longer
  // discards what was typed.
  const content = <AgentSelectionGuideSectionInner scope={scope} />;
  return (
    <div className="h-full min-h-0 p-5">
      <section className="flex h-full min-h-0 flex-col">
        {/* This file is per-host, but neither the control that says WHICH host
            nor the readout of it lives here: both are the sidebar's, one row
            away and always on screen. */}
        <HostScopeGate
          scope={scope}
          skeleton={
            <AgentSelectionGuideMessage>
              <EditorSkeleton />
            </AgentSelectionGuideMessage>
          }
        >
          {scopedBinding === null ? (
            content
          ) : (
            <HostRuntimeContext.Provider value={scopedBinding}>
              {content}
            </HostRuntimeContext.Provider>
          )}
        </HostScopeGate>
      </section>
    </div>
  );
}

function AgentSelectionGuideSectionInner(props: { readonly scope: HostScope }) {
  const { scope } = props;
  // Host-scoped file: remount the editor with fresh content whenever the
  // scoped host changes so one host's edits never carry to another. The query
  // mounts only inside the gate, so while the scope is not usable it is held
  // unsubscribed (hidden Activity) and cannot fire; once the scope is usable
  // the context above supplies the scoped client, so the result read here is
  // the scoped host's.
  const query = useAgentSelectionGuideGlobalQuery();
  // A computer that has not said yet (`null`) keeps the editor: only one known
  // to lack a call loses it.
  const canSave = useHostMethodSupport(scope.hostId, SAVE_GUIDE) !== false;
  const canReset =
    useHostMethodSupport(
      scope.hostId,
      "agent.selectionGuide.resetGlobalToDefault",
    ) !== false;

  let body: ReactNode;
  if (query.isError) {
    body = (
      <HostReadFailure
        scope={scope}
        error={query.error}
        form="notice"
        retry={null}
      >
        <AgentSelectionGuideMessage>
          <div className="text-ui-sm text-muted-foreground">
            Couldn&apos;t load agent instructions for this host.
            <ReportIssueAction
              context={createReportIssueContext({
                title: "Couldn't load agent instructions",
                message: null,
                code: null,
                source: "Agent instructions",
              })}
              presentation="link"
              className="ml-1"
            />
          </div>
        </AgentSelectionGuideMessage>
      </HostReadFailure>
    );
  } else if (query.data === undefined) {
    body = (
      <AgentSelectionGuideMessage>
        <EditorSkeleton />
      </AgentSelectionGuideMessage>
    );
  } else if (!canSave || query.data.readOnly === true) {
    body = (
      <AgentSelectionGuideReadOnly
        value={query.data.content}
        testId="agents-selection-guide-read-only"
      />
    );
  } else {
    // No heading here: `AgentSelectionGuideEditorSurface` renders the title and
    // description itself. Adding one above it printed both, twice over.
    body = (
      <AgentsGuideEditor
        key={scope.hostId}
        hostId={scope.hostId}
        canReset={canReset}
        hostLabel={scope.hostLabel}
        initialContent={query.data.content}
        generatedDefaultContent={query.data.generatedDefaultContent}
      />
    );
  }

  return body;
}

/** Heading + description for the states that render no editor surface. */
function AgentSelectionGuideMessage(props: { readonly children: ReactNode }) {
  return (
    <section
      aria-labelledby="agent-selection-guide-heading"
      className="flex h-full min-h-0 flex-col gap-3"
    >
      <div className="min-w-0">
        <h2
          id="agent-selection-guide-heading"
          className="text-ui-md font-semibold text-foreground"
        >
          {AGENT_SELECTION_GUIDE_TITLE}
        </h2>
      </div>
      {props.children}
    </section>
  );
}

function AgentsGuideEditor(props: {
  readonly hostId: string | null;
  readonly canReset: boolean;
  readonly hostLabel: string;
  readonly initialContent: string;
  readonly generatedDefaultContent: string;
}) {
  const {
    hostId,
    canReset,
    hostLabel,
    initialContent,
    generatedDefaultContent,
  } = props;
  const pick = useEnvironmentPick();
  const setMutation = useAgentSelectionGuideSetGlobalMutation();
  const resetMutation = useAgentSelectionGuideResetGlobalMutation();
  const [state, dispatch] = useReducer(
    agentsGuideEditorReducer,
    initialContent,
    createAgentsGuideEditorState,
  );
  const debounceRef = useRef<number | null>(null);
  const latestRef = useRef(initialContent);
  const savedRef = useRef(initialContent);
  const inFlightRef = useRef(false);
  const queuedSaveRef = useRef<string | null>(null);
  const queuedResetRef = useRef(false);
  const mountedRef = useRef(true);

  // Drop a pending debounced save when unmounting (blur already flushes the
  // common close paths) so the timer can't fire into an unmounted component.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (debounceRef.current !== null) clearTimeout(debounceRef.current);
    };
  }, []);

  const clearPendingDebounce = (): void => {
    if (debounceRef.current === null) return;
    clearTimeout(debounceRef.current);
    debounceRef.current = null;
  };

  // A write queued behind another outlives this editor, which goes once the
  // computer stops offering the save. Asked as each write leaves, so a queued
  // one is not sent to be refused.
  const saveWithdrawn = (): boolean =>
    readHostMethodSupport(hostId, SAVE_GUIDE) === false;

  const runSave = (content: string): void => {
    if (saveWithdrawn()) return;
    if (inFlightRef.current) {
      queuedSaveRef.current = content;
      if (mountedRef.current) dispatch({ type: "save-queued" });
      return;
    }
    inFlightRef.current = true;
    if (mountedRef.current) dispatch({ type: "save-started" });
    void setMutation
      .mutateAsync({ content })
      .then((result) => {
        savedRef.current = result.content;
        if (!mountedRef.current) return;
        dispatch({ type: "save-succeeded", content: result.content });
      })
      .catch(() => {
        if (mountedRef.current) dispatch({ type: "save-failed" });
      })
      .finally(() => {
        inFlightRef.current = false;
        const queuedSave = queuedSaveRef.current;
        queuedSaveRef.current = null;
        if (queuedResetRef.current) {
          queuedResetRef.current = false;
          runReset();
          return;
        }
        if (queuedSave !== null && queuedSave !== savedRef.current) {
          runSave(queuedSave);
          return;
        }
        if (mountedRef.current) dispatch({ type: "save-idle" });
      });
  };

  const runReset = (): void => {
    if (saveWithdrawn()) return;
    if (inFlightRef.current) {
      queuedResetRef.current = true;
      queuedSaveRef.current = null;
      if (mountedRef.current) dispatch({ type: "reset-queued" });
      return;
    }
    inFlightRef.current = true;
    if (mountedRef.current) dispatch({ type: "reset-started" });
    void resetMutation
      .mutateAsync({})
      .then((result) => {
        latestRef.current = result.content;
        savedRef.current = result.content;
        if (!mountedRef.current) return;
        dispatch({ type: "reset-succeeded", content: result.content });
      })
      .catch(() => {
        if (mountedRef.current) dispatch({ type: "reset-failed" });
      })
      .finally(() => {
        inFlightRef.current = false;
        const queuedSave = queuedSaveRef.current;
        queuedSaveRef.current = null;
        if (queuedSave !== null && queuedSave !== savedRef.current) {
          if (mountedRef.current) dispatch({ type: "reset-idle-before-save" });
          runSave(queuedSave);
          return;
        }
        if (mountedRef.current) dispatch({ type: "reset-idle" });
      });
  };

  const saveLatest = (): void => {
    if (inFlightRef.current || latestRef.current !== savedRef.current) {
      runSave(latestRef.current);
    }
  };

  const onChange = (next: string): void => {
    dispatch({ type: "edit", value: next });
    latestRef.current = next;
    clearPendingDebounce();
    debounceRef.current = window.setTimeout(saveLatest, SAVE_DEBOUNCE_MS);
  };

  // Flush immediately on blur (e.g. closing settings) so the last edit is never
  // lost to a pending debounce.
  const onBlur = (): void => {
    clearPendingDebounce();
    saveLatest();
  };

  const onRevert = (): void => {
    clearPendingDebounce();
    runReset();
    dispatch({ type: "confirm-open-changed", open: false });
  };

  const isAtDefault = state.value === generatedDefaultContent;
  const isDirty = state.value !== state.savedContent;
  // A failed save/reset leaves the editor dirty; surface that as an error
  // rather than a spinner that would otherwise run forever.
  const hasError = state.saveError && isDirty;
  const isSaving =
    !hasError && (state.saveInFlight || state.resetInFlight || isDirty);
  const disabled = state.resetInFlight;

  // Closed for good: a reset that is offered again later must not bring the
  // confirmation back by itself.
  if (state.confirmOpen && !canReset)
    dispatch({ type: "confirm-open-changed", open: false });

  return (
    <>
      <AgentSelectionGuideEditorSurface
        titleId="agent-selection-guide-heading"
        value={state.value}
        onValueChange={onChange}
        onBlur={onBlur}
        disabled={disabled}
        placeholder={undefined}
        ariaLabel="Global agent selection instructions"
        testId="agents-selection-guide-input"
        editorClassName="flex-1"
        className="h-full"
        revertDisabled={
          !canReset || isAtDefault || state.saveInFlight || state.resetInFlight
        }
        onRevert={() => dispatch({ type: "confirm-open-changed", open: true })}
        revertTestId="agents-selection-guide-revert"
        status={<SaveStatus saving={isSaving} error={hasError} />}
      />
      <ConfirmDestructiveDialog
        blockedReason={null}
        open={state.confirmOpen}
        onOpenChange={(open) =>
          dispatch({ type: "confirm-open-changed", open })
        }
        title="Reset to default instructions?"
        description={
          pick.kind === "personal"
            ? "This replaces your selection guide with the default on every computer and sandbox running Personal. Your changes to it are lost."
            : `This replaces your agent selection instructions with defaults based on the providers currently available on ${hostLabel}. Your custom instructions will be lost.`
        }
        cascadeSummary={null}
        actionLabel={AGENT_SELECTION_GUIDE_REVERT_LABEL}
        isPending={state.resetInFlight}
        onConfirm={onRevert}
      />
    </>
  );
}

function SaveStatus(props: {
  readonly saving: boolean;
  readonly error: boolean;
}) {
  if (props.error) {
    return (
      <span className="inline-flex items-center gap-1.5 text-ui-xs text-destructive">
        <TriangleAlert className="size-3.5" />
        Not saved
      </span>
    );
  }
  if (props.saving) {
    return (
      <span className="inline-flex items-center gap-1.5 text-ui-xs text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId="agents-selection-guide-saving-spinner"
          variant={undefined}
          tone="muted"
        />
        Saving…
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-ui-xs text-muted-foreground">
      <Check className="size-3.5 text-[var(--term-ansi-green)]" />
      Saved
    </span>
  );
}

function EditorSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="min-h-[min(22vh,11rem)] flex-1 animate-pulse rounded-md bg-foreground/10" />
      <div className="h-4 w-2/3 animate-pulse rounded bg-foreground/10" />
    </div>
  );
}
