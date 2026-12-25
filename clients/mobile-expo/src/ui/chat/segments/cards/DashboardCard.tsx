import { useEffect, useState } from "react";
import type { FactoryDashboardPreview } from "@traycer/protocol/host/factory-dashboard";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import {
  previewCounts,
  previewTabTitles,
} from "@/lib/factory-dashboard/dashboard-preview";
import { call } from "../../../../live/directory/rpc";
import { openDashboard } from "../../../create/dashboard/DashboardScreen";
import { dashboards } from "../../../create/dashboard/reads";
import { useHostRead } from "../../../create/read";
import { useNavigator } from "../../../shell/navigator";
import { useTaskLive } from "../../../task/live";
import { useTranscript } from "../context";
import { Alert, Ask, Buttons, CardButton, commit, refused, Why } from "./kit";
import { Proposal } from "./Proposal";

const subject = "Dashboard preview";
const endings = {
  keep: {
    verdict: "Kept",
    subject,
    title: "You kept this dashboard preview",
  },
  discard: {
    verdict: "Discarded",
    subject,
    title: "You discarded this dashboard preview",
  },
  // A request can also be saved at once, or end, with no preview.
  elsewhere: {
    verdict: "Closed",
    subject: "Dashboard request",
    title: "This dashboard request is closed",
  },
} as const;

type Answer = "keep" | "discard";

/** A change to the task's dashboard the agent made for the person to look at. */
export function DashboardCard({
  requestId,
  askedAt,
}: {
  requestId: string;
  askedAt: number | null;
}) {
  const { computer, taskId } = useTranscript();
  const { remote } = computer;
  const { live } = useTaskLive(computer, taskId);
  const served =
    remote !== null &&
    remote.unaryVersion("host.factory.dashboard.request") !== null;
  const { data, readAt, refresh } = useHostRead(
    dashboards,
    served ? remote : null,
    { epicId: taskId },
  );
  const [heldAt] = useState(readAt);
  const [answered, setAnswered] = useState<Answer | null>(null);
  const [busy, setBusy] = useState<Answer | null>(null);
  const [failed, setFailed] = useState(false);
  const preview =
    data?.previews.find((entry) => entry.requestId === requestId) ?? null;
  const missing = preview === null;
  // An answer from before the agent finished does not hold its preview yet.
  useEffect(() => {
    if (served && missing) void refresh();
  }, [missing, refresh, served]);
  if (data === null || (preview === null && readAt === heldAt))
    return (
      <Proposal
        kind="Dashboard"
        waiting={false}
        askedAt={askedAt}
        verdict={null}
        subject="Dashboard request"
        notice={null}
        footer={null}
      >
        <Ask>The agent answered a dashboard request</Ask>
      </Proposal>
    );
  if (preview === null) {
    const ending = endings[answered ?? "elsewhere"];
    return (
      <Proposal
        kind="Dashboard"
        waiting={false}
        askedAt={askedAt}
        verdict={ending.verdict}
        subject={ending.subject}
        notice={null}
        footer={null}
      >
        <Ask>{ending.title}</Ask>
      </Proposal>
    );
  }
  const canAnswer = grantedRole(live.role) !== null;
  const answer = (action: Answer) => {
    if (remote === null) return;
    commit();
    setBusy(action);
    setFailed(false);
    call(
      remote,
      "host.factory.dashboard.request",
      {
        action,
        epicId: taskId,
        operationId: globalThis.crypto.randomUUID(),
        requestId,
      },
      null,
    )
      .then(({ outcome }) => {
        if (outcome !== "applied" && outcome !== "replayed")
          throw new Error(outcome);
        setAnswered(action);
      })
      .catch(() => {
        refused();
        setFailed(true);
      })
      .then(refresh)
      .finally(() => setBusy(null));
  };
  return (
    <Proposal
      kind="Dashboard"
      waiting={canAnswer}
      askedAt={askedAt}
      verdict={null}
      subject="Dashboard request"
      notice={null}
      footer={
        <Actions
          preview={preview}
          canAnswer={canAnswer}
          busy={busy}
          answer={answer}
        />
      }
    >
      <Ask>{`Preview of ${previewTabTitles(preview, data.tabs)} is ready`}</Ask>
      <Counts
        words={
          preview.stale
            ? "The dashboard changed after this preview was made, so it can no longer be kept."
            : previewCounts(preview, data.tabs)
        }
      />
      {failed ? <Alert>Couldn’t save your answer. Try again.</Alert> : null}
    </Proposal>
  );
}

function Counts({ words }: { words: string | null }) {
  return words === null ? null : <Why>{words}</Why>;
}

function Actions({
  preview,
  canAnswer,
  busy,
  answer,
}: {
  preview: FactoryDashboardPreview;
  canAnswer: boolean;
  busy: Answer | null;
  answer: (action: Answer) => void;
}) {
  const navigator = useNavigator();
  const { computer, taskId } = useTranscript();
  return (
    <Buttons
      main={
        <CardButton
          label="Open preview"
          look="primary"
          busy={false}
          disabled={false}
          symbol={null}
          press={() =>
            openDashboard(
              navigator,
              computer,
              { id: taskId, title: "" },
              preview.tabs.at(0)?.tabId ?? preview.removedTabIds.at(0) ?? null,
            )
          }
        />
      }
      others={
        canAnswer ? (
          <>
            {preview.stale ? null : (
              <CardButton
                label="Keep"
                look="secondary"
                busy={busy === "keep"}
                disabled={busy !== null}
                symbol={null}
                press={() => answer("keep")}
              />
            )}
            <CardButton
              label="Discard"
              look="secondary"
              busy={busy === "discard"}
              disabled={busy !== null}
              symbol={null}
              press={() => answer("discard")}
            />
          </>
        ) : null
      }
    />
  );
}
