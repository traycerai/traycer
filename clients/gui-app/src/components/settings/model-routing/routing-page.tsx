import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiHarnessId } from "@traycer/protocol/host/agent/shared";
import { ConfigurationConflict } from "@/components/settings/environment/configuration-conflict";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RoutingCatalogsProvider } from "./routing-catalogs-provider";
import { routingSummary } from "./routing-copy";
import { RoutingStepsTab } from "./routing-steps-tab";
import { RoutingTestPanel } from "./routing-test-panel";
import { RoutingTiersTab, type RoutingUndo } from "./routing-tiers-tab";
import type { RoutingSaved, RoutingSaveStatus } from "./routing-save-queue";
import type { RoutingStore } from "./routing-store";
import { asGuiHarnessId, type RoutingComputer } from "./use-routing-computer";
import { useRoutingEditor } from "./use-routing-editor";
import { useProviderNotice } from "./use-provider-notice";

/** A saved policy the computer could not read, and what that means here. */
export interface RoutingUnreadable {
  readonly title: string;
  readonly body: string;
}

interface RoutingPageProps {
  readonly store: RoutingStore;
  readonly computer: RoutingComputer;
  /** Said over a page that can't be changed; `null` where the frame says it. */
  readonly readOnlyNote: string | null;
  /** This person's chats on the computer that are switching or waiting. */
  readonly inFlightCount: number;
  readonly unreadable: RoutingUnreadable | null;
}

const UNDO_SHOWN_MS = 8_000;
const SAVED_SHOWN_MS = 2_000;

type RoutingTab = "tiers" | "steps";

export function RoutingPageSkeleton(): ReactNode {
  return (
    <div className="flex items-center gap-2 px-5 py-6 text-ui-sm text-muted-foreground">
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant="orbit"
      />
      Loading model routing…
    </div>
  );
}

/** Why the page can't be changed, or what is still running with routing off. */
function pageNote(args: {
  readonly readOnly: boolean;
  readonly readOnlyNote: string | null;
  readonly enabled: boolean;
  readonly inFlightCount: number;
  readonly computer: string;
}): string | null {
  const { inFlightCount: count, computer } = args;
  if (args.readOnly) return args.readOnlyNote;
  if (args.enabled || count === 0) return null;
  return count === 1
    ? `1 of your agents on ${computer} is already switching or waiting. It’ll carry on unless you stop it in its chat.`
    : `${String(count)} of your agents on ${computer} are already switching or waiting. They’ll carry on unless you stop them in their chats.`;
}

function PageNote(props: { readonly text: string | null }): ReactNode {
  if (props.text === null) return null;
  return (
    <p className="px-4 pt-3 text-ui-sm text-muted-foreground">{props.text}</p>
  );
}

function SaveStatus(props: {
  readonly status: RoutingSaveStatus;
  readonly onCheckAgain: () => void;
}): ReactNode {
  const { status } = props;
  if (status.kind === "conflict")
    return <ConfigurationConflict changedBy={status.changedBy} />;
  return (
    <p
      role="status"
      className="flex flex-wrap items-baseline gap-x-1.5 text-ui-sm text-muted-foreground"
    >
      {status.kind === "saved" ? "Saved" : null}
      {status.kind === "failed" || status.kind === "unknown" ? (
        <span className="text-warning-foreground">{status.message}</span>
      ) : null}
      {status.kind === "unknown" ? (
        <Button
          type="button"
          variant="link"
          size="inline"
          onClick={props.onCheckAgain}
        >
          Check saved settings
        </Button>
      ) : null}
    </p>
  );
}

function ReadyRoutingPage(
  props: RoutingPageProps & {
    readonly initial: RoutingSaved;
    readonly readAt: number;
  },
): ReactNode {
  const { store, computer, initial } = props;
  const { draft, edit, status, settle, checkAgain } = useRoutingEditor(
    store,
    initial,
    props.readAt,
  );
  const providerNotice = useProviderNotice(computer.client);
  const readOnly = !store.canEdit;
  const [tab, setTab] = useState<RoutingTab>("tiers");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testPick, setTestPick] = useState<TierCandidate | null>(null);
  const [undo, setUndo] = useState<RoutingUndo | null>(null);
  const [seenStatus, setSeenStatus] = useState(status);
  if (seenStatus !== status) {
    setSeenStatus(status);
    // A failed or lost save already put the deleted thing back.
    if (status.kind === "failed" || status.kind === "conflict") setUndo(null);
  }
  const testId = useId();
  const testButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (status.kind !== "saved") return;
    const timer = window.setTimeout(settle, SAVED_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [settle, status]);
  useEffect(() => {
    if (undo === null) return;
    const timer = window.setTimeout(() => setUndo(null), UNDO_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const harnessIds = [
    ...new Set(
      [
        ...draft.tiers.flatMap((tier) => tier.candidates),
        ...(testPick === null ? [] : [testPick]),
      ].flatMap((candidate): readonly GuiHarnessId[] => {
        const harnessId = asGuiHarnessId(candidate.harnessId);
        return harnessId === null ? [] : [harnessId];
      }),
    ),
  ];
  const testShown = testing && computer.client !== null && computer.canSimulate;

  return (
    <RoutingCatalogsProvider
      client={computer.client}
      hostId={computer.hostId}
      harnessIds={harnessIds}
    >
      {props.unreadable === null ? null : (
        <div
          role="alert"
          className="border-b border-warning/30 bg-warning/10 px-4 py-3"
        >
          <p className="text-ui-sm font-medium text-warning-foreground">
            {props.unreadable.title}
          </p>
          <p className="text-ui-sm text-muted-foreground">
            {props.unreadable.body}
          </p>
        </div>
      )}
      <div className="flex items-start gap-3 border-b border-border px-4 py-4">
        <p className="min-w-0 flex-1 text-ui-sm text-muted-foreground">
          {routingSummary(draft)}
        </p>
        <Switch
          aria-label="Model routing"
          checked={draft.enabled}
          disabled={readOnly}
          onCheckedChange={(enabled) =>
            edit((current) => ({ ...current, enabled }))
          }
        />
      </div>
      <PageNote
        text={pageNote({
          readOnly,
          readOnlyNote: props.readOnlyNote,
          enabled: draft.enabled,
          inFlightCount: props.inFlightCount,
          computer: computer.hostLabel ?? "this computer",
        })}
      />
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value === "steps" ? "steps" : "tiers")}
      >
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2">
          <TabsList>
            <TabsTrigger value="tiers">Tiers</TabsTrigger>
            <TabsTrigger value="steps">When to switch</TabsTrigger>
          </TabsList>
          <span className="flex-1" />
          <SaveStatus status={status} onCheckAgain={checkAgain} />
          {computer.client !== null && !computer.canSimulate ? null : (
            <Button
              ref={testButton}
              type="button"
              variant="outline"
              size="sm"
              disabled={computer.client === null}
              aria-expanded={testShown}
              aria-controls={testShown ? testId : undefined}
              onClick={() => setTesting(!testing)}
            >
              Test a model
            </Button>
          )}
        </div>
        {testShown ? (
          <RoutingTestPanel
            id={testId}
            client={computer.client}
            draft={draft}
            providerNotice={providerNotice}
            picked={testPick}
            onPick={setTestPick}
            onClose={() => {
              setTesting(false);
              testButton.current?.focus();
            }}
          />
        ) : null}
        <TabsContent value="tiers">
          <RoutingTiersTab
            client={computer.client}
            draft={draft}
            readOnly={readOnly}
            providerNotice={providerNotice}
            selectedKey={selectedKey}
            onSelect={setSelectedKey}
            onEdit={edit}
            onUndoable={setUndo}
            onShowSteps={() => setTab("steps")}
          />
        </TabsContent>
        <TabsContent value="steps">
          <RoutingStepsTab draft={draft} readOnly={readOnly} onEdit={edit} />
        </TabsContent>
      </Tabs>
      <div role="status" className="sticky bottom-3 flex justify-end px-3">
        {undo === null ? null : (
          <div className="mb-3 flex items-center gap-3 rounded-lg bg-foreground px-3 py-1.5 text-ui-sm text-background">
            {undo.text}
            <Button
              type="button"
              variant="on-fill"
              size="sm"
              onClick={() => {
                undo.undo();
                setUndo(null);
              }}
            >
              Undo
            </Button>
          </div>
        )}
      </div>
    </RoutingCatalogsProvider>
  );
}

/**
 * Model routing: one page over one store, the environment's item or a
 * computer's own policy. Mount it once per environment or computer.
 */
export function RoutingPage(props: RoutingPageProps): ReactNode {
  const read = props.store.read;
  if (read.kind === "loading") return <RoutingPageSkeleton />;
  if (read.kind === "failed")
    return (
      <div className="p-5">
        <TeamReadFailed
          message="Couldn't read these settings."
          onRetry={read.retry}
        />
      </div>
    );
  return (
    <ReadyRoutingPage {...props} initial={read.saved} readAt={read.readAt} />
  );
}
