import type { ReactNode } from "react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { ConnectorProposalCard } from "@/components/chat/segments/connector-proposal-card";
import {
  NEW_PROPOSAL_NEEDED,
  SCOPE_UNAVAILABLE,
} from "@/components/chat/segments/trigger-proposal-policy";
import { REQUEST_END_TARGET } from "@/components/chat/segments/request-look";
import { InterviewQuestionPager } from "@/components/chat/segments/interview-visuals";
import {
  ProposalRequestShell,
  RequestShell,
  type RequestKindLabel,
} from "@/components/chat/segments/request-shell";
import { TriggerProposalCard } from "@/components/chat/segments/trigger-proposal-card";
import { Button } from "@/components/ui/button";
import { DeferredTriggerScene } from "./deferred-trigger-scene";
import "@/lib/theme-applier";
import "@/index.css";

const PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: { state: "connected", installKeys: ["sentry-install-a"] },
  dismissed: false,
};

export function TriggerProposalCardFixture(props: {
  readonly proposal: TriggerProposalStamp;
}) {
  const [connected, setConnected] = useState(false);
  const [added, setAdded] = useState(false);
  let actions: ReactNode;
  if (added) {
    actions = (
      <Button type="button" size="sm" variant="outline">
        Manage
      </Button>
    );
  } else if (connected) {
    actions = (
      <>
        <Button type="button" size="sm" variant="ghost">
          Not now
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => setAdded(true)}
        >
          Allow
        </Button>
      </>
    );
  } else {
    actions = (
      <>
        <Button type="button" size="sm" variant="ghost">
          Not now
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => setConnected(true)}
        >
          Connect
        </Button>
      </>
    );
  }

  return (
    <main className="min-h-screen bg-background p-4 text-foreground sm:p-6">
      <div
        data-testid="trigger-proposal-layout"
        className="mx-auto w-full max-w-3xl"
      >
        <TriggerProposalCard
          blockId="proposal-block"
          proposal={props.proposal}
          eventLabel="Issue created"
          status={added ? "Trigger added" : null}
          disconnected={!connected}
          actions={actions}
        />
      </div>
    </main>
  );
}

const CONNECTOR = {
  name: "Sentry",
  catalogueId: "sentry",
  readOnly: false,
  environmentLabel: undefined,
  standing: null,
  waiting: false,
  workspace: null,
  connected: false,
  dismissed: false,
  connectOffer: "ready",
  showDismiss: true,
  reconnect: false,
  connectDisabled: false,
  dismissDisabled: false,
  onConnect: () => undefined,
  onDismiss: () => undefined,
} as const;

// Transcript widths: a phone with the sidebar open, a split tablet, a desktop.
const TRANSCRIPT =
  "ml-auto flex w-[234px] flex-col gap-2 px-[15px] md:w-[141px] xl:w-full xl:max-w-3xl";

const TRIGGER_STATUSES = [
  { key: "scope", status: SCOPE_UNAVAILABLE, verdict: null },
  { key: "new", status: NEW_PROPOSAL_NEEDED, verdict: null },
  { key: "disconnected", status: "Disconnected", verdict: "Disconnected" },
] as const;

function TriggerStatusesFixture() {
  const askedAt = new Date().setHours(0, 1, 0, 0);
  return (
    <main className={TRANSCRIPT}>
      {TRIGGER_STATUSES.flatMap(({ key, status, verdict }) =>
        (["focused", "detailed"] as const).map((view) => (
          <div key={`${view}-${key}`} data-testid={`${view}-${key}`}>
            <TriggerProposalCard
              blockId="proposal-block"
              proposal={PROPOSAL}
              eventLabel="Issue created"
              disconnected={false}
              status={status}
              verdict={verdict}
              renderRequest={
                view === "focused"
                  ? (request) => (
                      <ProposalRequestShell
                        blockId="proposal-block"
                        request={request}
                        askedAt={askedAt}
                      />
                    )
                  : undefined
              }
              actions={
                verdict === null ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className={
                      view === "focused" ? REQUEST_END_TARGET : undefined
                    }
                  >
                    {view === "focused" ? "Dismiss" : "Not now"}
                  </Button>
                ) : null
              }
            />
          </div>
        )),
      )}
    </main>
  );
}

function PendingRequestsFixture() {
  const kinds: readonly RequestKindLabel[] = [
    "Permission",
    "Question",
    "Secret",
    "Trigger",
  ];
  const askedAt = new Date().setHours(0, 1, 0, 0);
  const priorYear = new Date(2025, 8, 18, 0, 1).getTime();
  return (
    <main className={TRANSCRIPT}>
      {kinds.map((kind) => (
        <RequestShell
          find={null}
          key={kind}
          label={kind}
          kind={kind}
          askedAt={kind === "Question" ? priorYear : askedAt}
          aside={
            kind === "Question" ? (
              <InterviewQuestionPager
                current={2}
                total={3}
                disabled={false}
                onPrevious={() => undefined}
                onNext={() => undefined}
              />
            ) : null
          }
          footer={null}
          settled={null}
        >
          {kind}
        </RequestShell>
      ))}
      <ConnectorProposalCard
        blockId="proposal-block"
        {...CONNECTOR}
        renderRequest={(request) => (
          <ProposalRequestShell
            blockId="proposal-block"
            request={request}
            askedAt={askedAt}
          />
        )}
      />
      <ConnectorProposalCard
        blockId="proposal-block"
        {...CONNECTOR}
        renderRequest={undefined}
      />
    </main>
  );
}

/** GitLab's Connect card once it has ended, as the chat keeps it. */
function GitlabConnectedFixture() {
  const askedAt = new Date().setHours(0, 1, 0, 0);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col p-6">
      <ConnectorProposalCard
        blockId="proposal-block"
        {...CONNECTOR}
        name="GitLab"
        connected
        renderRequest={(request) => (
          <ProposalRequestShell
            blockId="proposal-block"
            request={request}
            askedAt={askedAt}
          />
        )}
      />
    </main>
  );
}

const SETTLED: readonly {
  readonly key: string;
  readonly verdict: string;
  readonly proposal: TriggerProposalStamp;
}[] = [
  { key: "one-level", verdict: "Trigger added", proposal: PROPOSAL },
  {
    key: "all-projects",
    verdict: "Already added",
    proposal: { ...PROPOSAL, scopeKey: "all", filters: {} },
  },
  {
    key: "long",
    verdict: "Trigger resumed",
    proposal: {
      ...PROPOSAL,
      scopeLabel: "payments-and-checkout-service-production",
      filters: { levels: ["fatal", "error", "warning"] },
      heldBecause: "paused",
    },
  },
];

function SettledRowsFixture() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-2 p-4">
      {SETTLED.map(({ key, verdict, proposal }) => (
        <div key={key} data-testid={key}>
          <TriggerProposalCard
            blockId="proposal-block"
            proposal={proposal}
            eventLabel="Issue created"
            disconnected={false}
            status={verdict}
            verdict={verdict}
            renderRequest={(request) => (
              <ProposalRequestShell
                blockId="proposal-block"
                request={request}
                askedAt={null}
              />
            )}
            actions={null}
          />
        </div>
      ))}
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root was not found");
const scene = new URLSearchParams(window.location.search);

function Fixture() {
  if (scene.has("trigger-statuses")) return <TriggerStatusesFixture />;
  if (scene.has("settled")) return <SettledRowsFixture />;
  if (scene.has("pending-requests")) return <PendingRequestsFixture />;
  if (scene.has("gitlab-connected")) return <GitlabConnectedFixture />;
  if (scene.has("deferred"))
    return <DeferredTriggerScene column={TRANSCRIPT} />;
  if (scene.has("resume"))
    return (
      <TriggerProposalCardFixture
        proposal={{ ...PROPOSAL, heldBecause: "paused" }}
      />
    );
  return <TriggerProposalCardFixture proposal={PROPOSAL} />;
}
createRoot(root).render(<Fixture />);
