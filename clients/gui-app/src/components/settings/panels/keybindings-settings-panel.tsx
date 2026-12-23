import { useId, useState } from "react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Switch } from "@/components/ui/switch";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ChordCaptureInput } from "@/components/settings/controls/chord-capture-input";
import { ChordCaptureCore } from "@/components/settings/controls/chord-capture-core";
import {
  ACTION_IDS,
  ACTION_META,
  isActionAvailable,
  type ActionId,
} from "@/lib/keybindings/actions";
import { formatModifierChordForDisplay } from "@/lib/keybindings/chord";
import { findConflict } from "@/lib/keybindings/conflicts";
import { browserKeepsChord } from "@/lib/keybindings/shortcut-hints";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useRegionShown } from "@/lib/layout-overrides";
import { useSideStripCollapseOffered } from "@/components/layout/tabs/mobile-strip-form-context";
import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";
import { Kbd } from "@/components/ui/kbd";
import { useSummonHotkey } from "@/hooks/runner/use-summon-hotkey";
import { GLOBAL_SHORTCUT_DEFAULT_CHORDS } from "@traycer-clients/shared/keybindings/global-shortcuts";
import { runnerMutationKeys } from "@/lib/query-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { trackSettingChanged } from "@/lib/analytics";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";
import type {
  GlobalShortcutIntent,
  GlobalShortcutStatus,
} from "@/lib/windows/types";

const SUB_LEADER_ACTION_IDS: ReadonlyArray<ActionId> = [
  "epic.switch.byDigit",
  "app.settings.section.byDigit",
];

const SUB_LEADER_ACTION_SET = new Set<ActionId>(SUB_LEADER_ACTION_IDS);

type SummonHotkeyMutation = UseMutationResult<
  GlobalShortcutStatus,
  Error,
  GlobalShortcutIntent
>;

export function KeybindingsSettingsPanel() {
  const [resetOpen, setResetOpen] = useState(false);
  const bindings = useKeybindingStore((s) => s.bindings);
  const setBinding = useKeybindingStore((s) => s.setBinding);
  const clearBinding = useKeybindingStore((s) => s.clearBinding);
  const resetAll = useKeybindingStore((s) => s.resetAll);

  const homeTabEnabled = useRegionShown("homeTab");
  const placement = useTabStripPlacement();
  const collapseOffered = useSideStripCollapseOffered();
  const stripCollapsible = placement !== "top" && collapseOffered;
  // A row here is a promise that the chord does something. `app.home.open`
  // dispatches to nothing while the Home tab is off, so it would be a bindable
  // row for a surface this build has not got - the same reason the command
  // palette omits it. `app.tabs.vertical.collapse` likewise, while this
  // window has no strip whose collapse can do anything.
  // An action this app cannot run (a desktop-only one on the mobile app) has
  // no row either.
  const primaryActionIds = ACTION_IDS.filter(
    (id) =>
      !SUB_LEADER_ACTION_SET.has(id) &&
      (homeTabEnabled || id !== "app.home.open") &&
      (stripCollapsible || id !== "app.tabs.vertical.collapse") &&
      isActionAvailable(id),
  );

  // Lifted (rather than owned by `SummonHotkeyRow`) so the "Reset all to
  // defaults" button below can share the exact same in-flight mutation - one
  // request at a time, and the row's pending-disable also covers a
  // reset triggered from here.
  const { bridge: summonBridge, status: summonStatus } = useSummonHotkey();
  const summonMutation: SummonHotkeyMutation = useMutation({
    mutationKey: runnerMutationKeys.globalShortcutsSet("summon"),
    mutationFn: (intent: GlobalShortcutIntent) => {
      if (summonBridge === null) {
        return Promise.reject(
          new Error("Desktop global shortcuts are unavailable"),
        );
      }
      return summonBridge.set("summon", intent);
    },
    onSuccess: () => {
      trackSettingChanged("keybindings", "summonHotkeyChord");
    },
    onError: (error) =>
      toastFromRunnerError(error, "Couldn't update the summon shortcut."),
  });

  const compact = useSettingsDensity() === "compact";
  return (
    <section
      className={cn(
        "mx-auto w-full max-w-5xl",
        compact ? "px-5 py-5" : "px-4 py-6 sm:px-8 sm:py-10",
      )}
    >
      <h1
        className={cn(
          "font-semibold text-foreground",
          compact ? "mb-4 text-title-md" : "mb-8 text-title-lg",
        )}
      >
        Keybindings
      </h1>
      <KeybindingList
        actionIds={primaryActionIds}
        bindings={bindings}
        setBinding={setBinding}
        clearBinding={clearBinding}
      />
      <SubLeaderSection
        actionIds={SUB_LEADER_ACTION_IDS}
        bindings={bindings}
        setBinding={setBinding}
        clearBinding={clearBinding}
      />
      {summonBridge === null ? null : (
        <GlobalShortcutsSection
          status={summonStatus}
          mutation={summonMutation}
        />
      )}
      <div className="mt-6 flex items-center justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={summonMutation.isPending}
          onClick={() => setResetOpen(true)}
        >
          Reset all to defaults…
          {summonMutation.isPending ? (
            <AgentSpinningDots
              className="size-3"
              testId="reset-keybindings-pending-indicator"
              variant={undefined}
            />
          ) : null}
        </Button>
      </div>
      <ConfirmDestructiveDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Reset all shortcuts?"
        description={
          summonBridge === null
            ? "Your custom shortcuts will be lost."
            : "Your custom shortcuts will be lost. Traycer will try to turn on Summon Traycer with its default shortcut."
        }
        cascadeSummary={null}
        actionLabel="Reset shortcuts"
        isPending={false}
        blockedReason={null}
        onConfirm={() => {
          resetAll();
          if (summonBridge !== null) {
            summonMutation.mutate({ enabled: true, chord: null });
          }
          setResetOpen(false);
        }}
      />
    </section>
  );
}

interface KeybindingListProps {
  readonly actionIds: ReadonlyArray<ActionId>;
  readonly bindings: Readonly<Record<ActionId, string | null>>;
  readonly setBinding: (id: ActionId, chord: string) => void;
  readonly clearBinding: (id: ActionId) => void;
}

function KeybindingList(props: KeybindingListProps) {
  const { actionIds, bindings, setBinding, clearBinding } = props;
  const listId = useId();
  return (
    <div className="overflow-hidden rounded-xl border border-border/60 bg-card/40">
      <ul className="divide-y divide-border/40">
        {actionIds.map((id) => {
          const meta = ACTION_META[id];
          const chord = bindings[id];
          // The row keeps the chord, since this is where it is changed, but
          // says why no other surface shows it in a browser tab.
          const keptByBrowser =
            meta.kind === "chord" && chord !== null && browserKeepsChord(chord);
          const noteId = keptByBrowser ? `${listId}-${id}-browser-note` : null;
          return (
            <li
              key={id}
              className="flex items-center justify-between gap-6 px-5 py-3"
            >
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-ui-sm text-foreground">
                  {meta.label}
                </span>
                {noteId === null ? null : (
                  <span
                    id={noteId}
                    className="text-ui-xs text-muted-foreground"
                  >
                    The browser uses this key in a tab; choose another to use it
                    here.
                  </span>
                )}
              </span>
              {meta.kind === "digit" ? (
                <DigitBindingDisplay actionId={id} chord={chord} />
              ) : (
                <ChordCaptureInput
                  actionId={id}
                  value={chord}
                  onChange={(next) => setBinding(id, next)}
                  onClear={() => clearBinding(id)}
                  describedBy={noteId}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

interface SubLeaderSectionProps {
  readonly actionIds: ReadonlyArray<ActionId>;
  readonly bindings: Readonly<Record<ActionId, string | null>>;
  readonly setBinding: (id: ActionId, chord: string) => void;
  readonly clearBinding: (id: ActionId) => void;
}

function SubLeaderSection(props: SubLeaderSectionProps) {
  return (
    <div className="mt-8">
      <header className="mb-3">
        <h2 className="text-title-sm font-semibold text-foreground">
          Sub-leader
        </h2>
        <p className="mt-1 text-ui-xs text-muted-foreground">
          The primary leader switches tabs within the active task. Configure
          shortcuts for header tabs and Settings sections below.
        </p>
      </header>
      <KeybindingList
        actionIds={props.actionIds}
        bindings={props.bindings}
        setBinding={props.setBinding}
        clearBinding={props.clearBinding}
      />
    </div>
  );
}

interface DigitBindingDisplayProps {
  actionId: ActionId;
  chord: string | null;
}

function DigitBindingDisplay(props: DigitBindingDisplayProps) {
  const { actionId, chord } = props;
  if (chord === null) {
    return <span className="text-ui-xs text-muted-foreground">Unbound</span>;
  }
  const first = formatModifierChordForDisplay(chord, "1");
  const last = formatModifierChordForDisplay(chord, "9");
  if (actionId === "tab.switch.byDigit") {
    return (
      <span className="inline-flex items-center gap-1 text-ui-xs">
        <Kbd className="tabular-nums" variant="mono">
          {first}
        </Kbd>
        <span className="text-muted-foreground">–</span>
        <Kbd className="tabular-nums" variant="mono">
          {last}
        </Kbd>
      </span>
    );
  }
  const overflow = formatModifierChordForDisplay(
    chord,
    actionId === "epic.switch.byDigit" ? "10+" : "0",
  );
  return (
    <span className="inline-flex items-center gap-1 text-ui-xs">
      <Kbd className="tabular-nums" variant="mono">
        {first}
      </Kbd>
      <span className="text-muted-foreground">–</span>
      <Kbd className="tabular-nums" variant="mono">
        {last}
      </Kbd>
      <span className="text-muted-foreground">·</span>
      <Kbd className="tabular-nums" variant="mono">
        {overflow}
      </Kbd>
    </span>
  );
}

interface GlobalShortcutsSectionProps {
  readonly status: GlobalShortcutStatus | null;
  readonly mutation: SummonHotkeyMutation;
}

/**
 * Desktop-only: global (OS-level) shortcuts, backed by the main process
 * rather than `useKeybindingStore`/localStorage. The caller only renders this
 * when the desktop global-shortcuts bridge is present.
 */
function GlobalShortcutsSection(props: GlobalShortcutsSectionProps) {
  return (
    <div className="mt-8">
      <header className="mb-3">
        <h2 className="text-title-sm font-semibold text-foreground">
          Global shortcuts
        </h2>
        <p className="mt-1 text-ui-xs text-muted-foreground">
          Registered system-wide - fires from anywhere, even when Traycer isn't
          focused.
        </p>
      </header>
      <div className="overflow-hidden rounded-xl border border-border/60 bg-card/40">
        <ul className="divide-y divide-border/40">
          <SummonHotkeyRow status={props.status} mutation={props.mutation} />
        </ul>
      </div>
    </div>
  );
}

interface SummonHotkeyRowProps {
  readonly status: GlobalShortcutStatus | null;
  readonly mutation: SummonHotkeyMutation;
}

function SummonHotkeyRow(props: SummonHotkeyRowProps) {
  const { status, mutation } = props;
  const bindings = useKeybindingStore((s) => s.bindings);
  // Local, capture-session-scoped: a blocked ENABLE attempt is a
  // distinct event from the OS `rejected` status and from a capture-time
  // conflict (which `ChordCaptureCore` already renders itself) - it needs
  // its own message slot, cleared on the next attempt.
  const [enableConflictMessage, setEnableConflictMessage] = useState<
    string | null
  >(null);

  if (status === null) {
    return (
      <li className="flex items-center justify-between gap-6 px-5 py-3">
        <span className="truncate text-ui-sm text-foreground">
          Summon Traycer
        </span>
      </li>
    );
  }

  // The OS refused registration, either just now (this row's own rebind
  // attempt) or already at launch (`mutation.data` is only set by an attempt
  // from this row) - either way it's not actually live, so show it rather
  // than let the failure live only in logs.
  const rejected =
    mutation.data?.status === "rejected" || status.status === "rejected";
  const statusMessage =
    enableConflictMessage ??
    (rejected ? "In use by another application." : null);

  return (
    <li className="flex items-center justify-between gap-6 px-5 py-3">
      <div className="flex flex-col gap-0.5">
        <span className="truncate text-ui-sm text-foreground">
          Summon Traycer
        </span>
        <span className="text-ui-xs text-muted-foreground">
          Shows and focuses Traycer from anywhere.
        </span>
      </div>
      <div className="flex flex-col items-end gap-1">
        <div className="flex items-center gap-3">
          {mutation.isPending ? (
            <AgentSpinningDots
              className="size-3"
              testId="summon-hotkey-pending-indicator"
              variant={undefined}
            />
          ) : null}
          <Switch
            checked={status.intent.enabled}
            disabled={mutation.isPending}
            onCheckedChange={(checked) => {
              if (checked) {
                // Enabling makes `status.effectiveChord` live again - a
                // renderer action may have claimed it while summon was off
                // (it isn't reserved while disabled), so this is the one
                // transition-to-live path `ChordCaptureCore`'s own
                // capture-time check never sees.
                const conflict = findConflict(
                  bindings,
                  null,
                  status.effectiveChord,
                  [],
                );
                if (conflict !== null && conflict.severity === "duplicate") {
                  setEnableConflictMessage(conflict.message);
                  return;
                }
              }
              setEnableConflictMessage(null);
              trackSettingChanged("keybindings", "summonHotkeyEnabled");
              mutation.mutate({ enabled: checked, chord: status.intent.chord });
            }}
            aria-label="Enable summon shortcut"
          />
          <ChordCaptureCore
            value={status.effectiveChord}
            controlAware={false}
            requireModifier
            disabled={mutation.isPending}
            clearResolvesTo={GLOBAL_SHORTCUT_DEFAULT_CHORDS.summon}
            label="the summon shortcut"
            describedBy={null}
            onCapture={(chord) => {
              setEnableConflictMessage(null);
              mutation.mutate({ enabled: status.intent.enabled, chord });
            }}
            onClear={() => {
              setEnableConflictMessage(null);
              mutation.mutate({ enabled: status.intent.enabled, chord: null });
            }}
            checkConflict={(candidate) => {
              const result = findConflict(bindings, null, candidate, []);
              if (result === null) return null;
              return {
                blocksCommit: result.severity === "duplicate",
                conflict: result,
              };
            }}
          />
        </div>
        {statusMessage === null ? null : (
          <p className="text-ui-xs text-destructive">{statusMessage}</p>
        )}
      </div>
    </li>
  );
}
