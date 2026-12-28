import { createRoot } from "react-dom/client";
import type {
  MoveRow,
  MoveRowSettingKind,
} from "@traycer/protocol/environment/move-plan";
import {
  buildMoveReview,
  type MoveReview,
} from "@/components/settings/move/one-plan/move-review-model";
import {
  OnePlanMoveDialogFrame,
  OnePlanMoveReviewView,
} from "@/components/settings/move/one-plan/one-plan-move-review";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * `?connectors=1` shows a host with a long name and 30 connectors, each held by five
 * providers: 150 rows of the plan.
 */
const HOST_NAME =
  "build-remote-vm.asia-south2-b.c.vivid-spot-418405.internal (staging)";
const CONNECTOR_NAMES = [
  "animate",
  "animation-vocabulary",
  "apple-design",
  "better-accessibility",
  "better-colors",
  "better-interface",
  "better-layout",
  "better-typography",
  "better-ui",
  "better-writing",
  "break",
  "break-ui",
  "design-engineering",
  "explain-interface",
  "find-animation-opportunities",
  "improve-animations",
  "interface-review",
  "mobile-native",
  "pick-ui-library",
  "prototype",
  "review-animations",
  "rex",
  "sentry-cli",
  "test-audit",
  "variant",
  "thermo-nuclear-code-quality-review",
  "release-notes",
  "incident-review",
  "query-planner",
  "write-changelog",
];
const CONNECTOR_HOLDERS = ["claude", "codex", "copilot", "cursor", "opencode"];

function planRow(
  row: Pick<MoveRow, "category" | "label" | "harnessId"> & {
    readonly settingKind: MoveRowSettingKind;
    readonly before: string;
    readonly after: string;
  },
): MoveRow {
  const key = `${row.settingKind}:${row.harnessId ?? ""}:${row.label}`;
  return {
    ...row,
    id: key,
    key,
    keys: [key],
    os: null,
    beforeDetail: null,
    afterDetail: null,
  };
}

function manyConnectorsReview(): MoveReview {
  const stay = (
    settingKind: MoveRowSettingKind,
    label: string,
    harnessId: string | null,
  ): MoveRow =>
    planRow({
      category: "stay",
      settingKind,
      label,
      harnessId,
      before: "On",
      after: "On",
    });
  return buildMoveReview({
    hostName: HOST_NAME,
    sourceLabel: "Personal",
    destination: { kind: "personal" },
    plan: {
      planId: "11111111-1111-4111-8111-111111111111",
      planHash: "a".repeat(64),
      direction: "local_to_personal",
      targetEnvironmentId: "personal",
      targetTeamId: null,
      firstMoveToPersonal: false,
      rows: [
        planRow({
          category: "replaced",
          settingKind: "provider_enabled",
          label: "OpenRouter",
          harnessId: "openrouter",
          before: "Off",
          after: "On",
        }),
        ...[
          "Codex · build@example.com, personal plus, pg, team@example.com",
          "Cursor · API key",
          "OpenRouter · API key",
        ].map((label) =>
          planRow({
            category: "gain",
            settingKind: "provider_account",
            label,
            harnessId: null,
            before: "",
            after: "On",
          }),
        ),
        ...["openai", "opencode-go", "openrouter"].map((name) =>
          stay("machine_model_provider", name, "opencode"),
        ),
        ...CONNECTOR_HOLDERS.flatMap((holder) =>
          CONNECTOR_NAMES.map((name) =>
            stay("machine_connector", name, holder),
          ),
        ),
      ],
      summary: {
        replacedCount: 1,
        gainCount: 3,
        stayCount: 153,
        moveCount: 0,
        keepCount: 0,
        departCount: 0,
        sameCount: 0,
        hasRemoteAccessChange: false,
        offlineWipePending: false,
        requiresExecutableWrite: false,
        footerNote: `You can move ${HOST_NAME} back to local later.`,
      },
      destRevision: "1",
      overrideRevision: "0",
      sharingGeneration: 0,
      sourceSnapshotHash: null,
    },
  });
}

const longReview: MoveReview = {
  title: "Move Studio to Personal",
  subtitle: null,
  intro: [],
  sections: [
    {
      kind: "replaced",
      heading: "Replaced by Personal",
      description:
        "These host settings will be replaced by Personal's values after the move.",
      rows: Array.from({ length: 24 }, (_, index) => ({
        id: String(index),
        label: `Tool ${String(index + 1)}`,
        before: `/opt/company/custom-toolchains/nested/directory/bin/tool-${String(index + 1)}`,
        beforeDetail: "1.4.2",
        after: "Managed",
        afterDetail: null,
      })),
    },
  ],
  footer: "Studio will restart once.",
  confirmLabel: "Move to Personal",
};

const review = new URLSearchParams(window.location.search).has("connectors")
  ? manyConnectorsReview()
  : longReview;

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <OnePlanMoveDialogFrame onClose={() => undefined}>
    <OnePlanMoveReviewView
      review={review}
      destination={{ kind: "personal" }}
      staleNotice={false}
      confirmPending={false}
      confirmDisabled={false}
      confirmError={null}
      extraContent={null}
      footerWarning={null}
      onBack={null}
      onClose={() => undefined}
      onConfirm={() => undefined}
    />
  </OnePlanMoveDialogFrame>,
);
