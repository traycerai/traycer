import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiHarnessId } from "@traycer/protocol/host/agent/shared";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { useRoutingCatalogs } from "@/components/settings/model-routing/routing-catalogs";
import { RoutingCatalogsProvider } from "@/components/settings/model-routing/routing-catalogs-provider";
import { routingSummary } from "@/components/settings/model-routing/routing-copy";
import type { RoutingSaved } from "@/components/settings/model-routing/routing-save-queue";
import type { RoutingStore } from "@/components/settings/model-routing/routing-store";
import { useProviderNotice } from "@/components/settings/model-routing/use-provider-notice";
import {
  asGuiHarnessId,
  type RoutingComputer,
} from "@/components/settings/model-routing/use-routing-computer";
import {
  useRoutingEditor,
  type RoutingEditor,
} from "@/components/settings/model-routing/use-routing-editor";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { toast } from "../../../shell/toast";
import { Group, Row, Segments, Toggle } from "../../controls";
import { useLive } from "../live";
import { SaveProblem, SavedMark, saveProblem } from "./SaveStatus";
import {
  RoutingScope,
  useRouting,
  useRoutingPages,
  type Routing,
  type RoutingUndo,
} from "./session";
import { Steps } from "./Steps";
import { TestPage } from "./TestPage";
import { Tiers } from "./Tiers";

/** A saved policy the computer could not read, and what that means here. */
export interface RoutingUnreadable {
  readonly title: string;
  readonly body: string;
}

interface RoutingPageProps {
  readonly store: RoutingStore;
  readonly computer: RoutingComputer;
  readonly readOnlyNote: string | null;
  readonly inFlightCount: number;
  readonly unreadable: RoutingUnreadable | null;
}

const SAVED_SHOWN_MS = 2000;
const UNDO_SHOWN_MS = 6000;
const TABS = ["tiers", "steps"] as const;
type RoutingTab = (typeof TABS)[number];
const TAB_LABELS: Readonly<Record<RoutingTab, string>> = {
  tiers: "Tiers",
  steps: "When to switch",
};

export function RoutingPage(props: RoutingPageProps): ReactNode {
  const { read } = props.store;
  if (read.kind === "loading") return <SettingsPageLoading />;
  if (read.kind === "failed")
    return (
      <Group footer="Couldn’t read these settings.">
        <Row
          label="Try again"
          symbol="arrow.clockwise"
          chevron={false}
          onPress={read.retry}
        />
      </Group>
    );
  return <Ready {...props} initial={read.saved} readAt={read.readAt} />;
}

function Ready(
  props: RoutingPageProps & {
    readonly initial: RoutingSaved;
    readonly readAt: number;
  },
) {
  const { computer } = props;
  const editor = useRoutingEditor(props.store, props.initial, props.readAt);
  const [tested, setTested] = useState<TierCandidate | null>(null);
  const harnessIds = [
    ...new Set(
      [
        ...editor.draft.tiers.flatMap((tier) => tier.candidates),
        ...(tested === null ? [] : [tested]),
      ].flatMap((candidate): readonly GuiHarnessId[] => {
        const harnessId = asGuiHarnessId(candidate.harnessId);
        return harnessId === null ? [] : [harnessId];
      }),
    ),
  ];
  return (
    <RoutingCatalogsProvider
      client={computer.client}
      hostId={computer.hostId}
      harnessIds={harnessIds}
    >
      <Editing
        {...props}
        editor={editor}
        tested={tested}
        setTested={setTested}
      />
    </RoutingCatalogsProvider>
  );
}

/** Offers to take the last delete back, until a save fails or the page closes. */
function useUndo(problem: string | null): (undo: RoutingUndo) => void {
  const offered = useRef<{
    readonly text: string;
    readonly until: number;
  } | null>(null);
  const withdraw = useCallback((message: string | null, failed: boolean) => {
    const offer = offered.current;
    offered.current = null;
    if (offer !== null && Date.now() < offer.until)
      toast({
        message: message ?? offer.text,
        tone: failed ? "error" : undefined,
      });
  }, []);
  useEffect(() => {
    if (problem !== null) withdraw(problem, true);
  }, [problem, withdraw]);
  useEffect(() => () => withdraw(null, false), [withdraw]);
  return useCallback(({ text, undo }: RoutingUndo) => {
    const offer = { text, until: Date.now() + UNDO_SHOWN_MS };
    offered.current = offer;
    toast({
      message: text,
      action: {
        label: "Undo",
        onPress: () => {
          if (offered.current !== offer) return;
          offered.current = null;
          undo();
        },
      },
    });
  }, []);
}

function Editing({
  store,
  computer,
  readOnlyNote,
  inFlightCount,
  unreadable,
  editor,
  tested,
  setTested,
}: RoutingPageProps & {
  readonly editor: RoutingEditor;
  readonly tested: TierCandidate | null;
  readonly setTested: (candidate: TierCandidate) => void;
}) {
  const { draft, edit, status, settle, checkAgain } = editor;
  const [tab, setTab] = useState<RoutingTab>("tiers");
  const catalogs = useRoutingCatalogs();
  const providerNotice = useProviderNotice(computer.client);
  const offerUndo = useUndo(
    status.kind === "failed" || status.kind === "conflict"
      ? saveProblem(status)
      : null,
  );
  const showSteps = useCallback(() => setTab("steps"), []);
  const readOnly = !store.canEdit;

  useEffect(() => {
    if (status.kind !== "saved") return undefined;
    const timer = setTimeout(settle, SAVED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [settle, status]);

  const { client, hostId, hostLabel, canSimulate } = computer;
  const routing = useMemo<Routing>(
    () => ({
      computer: { client, hostId, hostLabel, canSimulate },
      draft,
      edit,
      readOnly,
      status,
      checkAgain,
      catalogs,
      providerNotice,
      offerUndo,
      showSteps,
      tested,
      setTested,
    }),
    [
      client,
      hostId,
      hostLabel,
      canSimulate,
      draft,
      edit,
      readOnly,
      status,
      checkAgain,
      catalogs,
      providerNotice,
      offerUndo,
      showSteps,
      tested,
      setTested,
    ],
  );
  const live = useLive(routing);
  return (
    <RoutingScope live={live}>
      <View style={{ gap: 26 }}>
        {unreadable !== null && (
          <Group>
            <Row
              label={unreadable.title}
              detail={unreadable.body}
              symbol="exclamationmark.triangle"
            />
          </Group>
        )}
        <SaveProblem />
        <OnOff
          note={pageNote({
            readOnly,
            readOnlyNote,
            enabled: draft.enabled,
            inFlightCount,
            computer: hostLabel ?? "this computer",
          })}
        />
        <Segments
          label="Model routing"
          options={TABS}
          value={tab}
          onChange={setTab}
          display={(value) => TAB_LABELS[value]}
        />
        <SavedMark />
        {tab === "tiers" ? <Tiers /> : <Steps />}
      </View>
    </RoutingScope>
  );
}

function OnOff({ note }: { note: string | null }) {
  const { draft, edit, readOnly, computer } = useRouting();
  const pages = useRoutingPages();
  return (
    <Group
      footer={[routingSummary(draft), note]
        .filter((line) => line !== null)
        .join("\n\n")}
    >
      <Toggle
        label="Model routing"
        value={draft.enabled}
        disabled={readOnly}
        onChange={(enabled) => edit((current) => ({ ...current, enabled }))}
      />
      {(computer.client === null || computer.canSimulate) && (
        <Row
          label="Test a model"
          disabled={computer.client === null}
          onPress={() => pages.push("Test a model", <TestPage />)}
        />
      )}
    </Group>
  );
}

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
