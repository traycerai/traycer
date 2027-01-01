import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiHarnessId } from "@traycer/protocol/host/agent/shared";
import { ConfigurationConflict } from "@/components/settings/environment/configuration-conflict";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { RoutingCatalogsProvider } from "./routing-catalogs-provider";
import { routingSummary } from "./routing-copy";
import { RoutingStepsTab } from "./routing-steps-tab";
import { RoutingTestPanel } from "./routing-test-panel";
import { RoutingTiersTab, type RoutingUndo } from "./routing-tiers-tab";
import type { RoutingSaved, RoutingSaveStatus } from "./routing-save-queue";
import type { RoutingStore, RoutingStoreRead } from "./routing-store";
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
    <p className="shrink-0 px-5 pt-3 text-ui-sm text-muted-foreground">
      {props.text}
    </p>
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
    readonly afterFailure: boolean;
    readonly readAt: number;
  },
): ReactNode {
  const { store, computer, initial } = props;
  const { draft, edit, status, settle, checkAgain } = useRoutingEditor(
    store,
    initial,
    props.readAt,
    props.afterFailure,
  );
  const providerNotice = useProviderNotice(computer.client);
  const readOnly = !store.canEdit;
  const [tab, setTab] = useState<RoutingTab>("tiers");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testPick, setTestPick] = useState<TierCandidate | null>(null);
  const testId = useId();
  // One toast per page, under an id no other page shares: the toaster takes a
  // toast away some frames after it is told to, and must not take the next
  // page's with it.
  const [undoToastId] = useState(() => `model-routing-undo-${uuidv4()}`);
  const testButton = useRef<HTMLButtonElement | null>(null);
  const tabBody = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (status.kind !== "saved") return;
    const timer = window.setTimeout(settle, SAVED_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [settle, status]);
  const failed = store.read.kind === "failed";
  useEffect(() => {
    // A failed save put the deleted thing back. A failed read left
    // no editor on screen for Undo to change.
    if (failed || status.kind === "failed" || status.kind === "conflict")
      toast.dismiss(undoToastId);
  }, [failed, status, undoToastId]);
  useEffect(() => () => void toast.dismiss(undoToastId), [undoToastId]);

  if (store.read.kind === "failed") return <ReadFailed read={store.read} />;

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
  // A tab picked while the test covers it closes the test.
  const uncoverTab = (): void => {
    if (
      tabBody.current !== null &&
      getComputedStyle(tabBody.current).display === "none"
    )
      setTesting(false);
  };

  return (
    <RoutingCatalogsProvider
      client={computer.client}
      hostId={computer.hostId}
      harnessIds={harnessIds}
    >
      {/* From `md` up the card fills the pane and only the lists inside it
          scroll, so every control stays on screen. */}
      <div className="flex flex-col md:h-full md:min-h-0">
        {props.unreadable === null ? null : (
          <div
            role="alert"
            className="shrink-0 border-b border-warning/30 bg-warning/10 px-5 py-3"
          >
            <p className="text-ui-sm font-medium text-warning-foreground">
              {props.unreadable.title}
            </p>
            <p className="text-ui-sm text-muted-foreground">
              {props.unreadable.body}
            </p>
          </div>
        )}
        <div className="flex shrink-0 items-start gap-3 border-b border-border/60 px-5 py-4">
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
          onValueChange={(value) => {
            setTab(value === "steps" ? "steps" : "tiers");
            uncoverTab();
          }}
          className="gap-0 md:min-h-0 md:flex-1"
        >
          {/* The strip rules only its own width, so what is beside it carries
              the rule on to the card's edges. */}
          <div className="flex shrink-0 items-end pt-2">
            <div className="w-5 shrink-0 self-stretch border-b border-border/60" />
            <TabsList variant="line" className="shrink-0">
              <TabsTrigger value="tiers" onClick={uncoverTab}>
                Tiers
              </TabsTrigger>
              <TabsTrigger value="steps" onClick={uncoverTab}>
                When to switch
              </TabsTrigger>
            </TabsList>
            <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-3 self-stretch border-b border-border/60 pr-5 pb-2 pl-3">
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
          </div>
          <div className="flex flex-col md:[container-type:size] md:min-h-0 md:flex-1">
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
            {/* Too short for both, the test covers the tab until it closes. */}
            <div
              ref={tabBody}
              className={cn(
                "flex flex-col md:min-h-0 md:flex-1",
                testShown && "md:[@container(height<28rem)]:hidden",
              )}
            >
              <TabsContent value="tiers" className="md:min-h-0">
                <RoutingTiersTab
                  client={computer.client}
                  draft={draft}
                  readOnly={readOnly}
                  providerNotice={providerNotice}
                  selectedKey={selectedKey}
                  onSelect={setSelectedKey}
                  onEdit={edit}
                  onUndoable={(undo) => offerUndo(undoToastId, undo)}
                  onShowSteps={() => setTab("steps")}
                />
              </TabsContent>
              <TabsContent
                value="steps"
                className="md:min-h-0 md:overflow-y-auto"
              >
                <RoutingStepsTab
                  draft={draft}
                  readOnly={readOnly}
                  onEdit={edit}
                />
              </TabsContent>
            </div>
          </div>
        </Tabs>
      </div>
    </RoutingCatalogsProvider>
  );
}

function offerUndo(toastId: string, undo: RoutingUndo): void {
  toast(undo.text, {
    id: toastId,
    duration: UNDO_SHOWN_MS,
    action: {
      label: "Undo",
      onClick: (event) => {
        // A toast hands focus back as it loses it, so it does that before the
        // undo moves focus to what came back.
        event.currentTarget.blur();
        undo.undo();
      },
    },
  });
}

/**
 * Model routing: one page over one store, the environment's item or a
 * computer's own policy. Mount it once per environment or computer.
 */
export function RoutingPage(props: RoutingPageProps): ReactNode {
  const read = props.store.read;
  // Keep the existing draft and selection through a failed refresh, but
  // never start an editor until the first good read.
  const [opened, setOpened] = useState<RoutingSaved | null>(
    read.kind === "ready" ? read.saved : null,
  );
  const [afterFailure, setAfterFailure] = useState(false);
  if (read.kind === "loading") return <SettingsPageLoading />;
  let initial: RoutingSaved;
  if (read.kind === "failed") {
    if (!read.keepDraft || opened === null) {
      if (read.keepDraft && !afterFailure) setAfterFailure(true);
      return <ReadFailed read={read} />;
    }
    initial = opened;
  } else {
    initial = read.saved;
    if (opened === null) setOpened(initial);
  }
  return (
    <ReadyRoutingPage
      {...props}
      initial={initial}
      readAt={read.kind === "ready" ? read.readAt : 0}
      afterFailure={afterFailure}
    />
  );
}

function ReadFailed(props: {
  readonly read: Extract<RoutingStoreRead, { kind: "failed" }>;
}): ReactNode {
  return (
    <div className="p-5">
      <TeamReadFailed
        message="Couldn't read these settings."
        onRetry={props.read.retry}
      />
    </div>
  );
}
