import { useState } from "react";
import type { OnePlanMovePlan } from "@traycer-clients/shared/environment/one-plan-move";
import {
  makeEffectiveSnapshot,
  TEST_HOST_ID,
} from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { TeamTransferWarning } from "@/components/settings/move/one-plan/team-transfer-warning";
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

function fixturePlan(
  direction: OnePlanMovePlan["direction"],
  rows: MoveRow[],
  footerNote: string,
): OnePlanMovePlan {
  let target: string | null = "personal";
  if (direction === "personal_to_local") target = null;
  if (direction === "personal_to_team") target = "team";
  const count = (category: MoveRow["category"]) =>
    rows.filter((row) => row.category === category).length;
  return {
    planId: "11111111-1111-4111-8111-111111111111",
    planHash: "a".repeat(64),
    direction,
    targetEnvironmentId: target,
    targetTeamId: null,
    firstMoveToPersonal: false,
    rows,
    summary: {
      replacedCount: count("replaced"),
      gainCount: count("gain"),
      stayCount: count("stay"),
      moveCount: count("move"),
      keepCount: count("keep"),
      departCount: count("depart"),
      sameCount: count("same"),
      hasRemoteAccessChange: count("remote_access") > 0,
      offlineWipePending: false,
      requiresExecutableWrite: false,
      footerNote,
    },
    destRevision: "1",
    overrideRevision: "0",
    sharingGeneration: 0,
    sourceSnapshotHash: null,
  };
}

function manyConnectorsPlan(): OnePlanMovePlan {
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
  return fixturePlan(
    "local_to_personal",
    [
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
        CONNECTOR_NAMES.map((name) => stay("machine_connector", name, holder)),
      ),
    ],
    `You can move ${HOST_NAME} back to local later.`,
  );
}

const longReview: MoveReview = {
  title: "Move Studio to Personal",
  subtitle: null,
  intro: [],
  sections: [
    {
      kind: "replaced",
      heading: "Changes to Personal's settings",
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

const query = new URLSearchParams(window.location.search);
const screen = query.get("screen");
const team = screen === "15";
const local = screen === "16";
const choice = screen === "4";

function exampleRoute() {
  if (team)
    return {
      direction: "personal_to_team",
      destination: { kind: "team", label: "Acme" },
      footer: "You can move it out of Acme later.",
    } as const;
  if (local)
    return {
      direction: "personal_to_local",
      destination: { kind: "local" },
      footer: "You can move it back later.",
    } as const;
  return {
    direction: "local_to_personal",
    destination: { kind: "personal" },
    footer: "You can move it back to local later.",
  } as const;
}

function exampleRows(): MoveRow[] {
  const rows: MoveRow[] = [];
  const unchanged = (
    category: MoveRow["category"],
    harnessId: string | null,
    settingKind: MoveRowSettingKind,
    setting: { label: string; value: string },
  ) => {
    const { label, value } = setting;
    rows.push(
      planRow({
        category,
        harnessId,
        settingKind,
        label,
        before: value,
        after: value,
      }),
    );
  };
  const category = local ? "keep" : "stay";
  if (choice) {
    rows.push(
      planRow({
        category: "replaced",
        settingKind: "variable",
        harnessId: null,
        label: "NODE_OPTIONS",
        before: "--max-old-space-size=4096",
        after: "--max-old-space-size=8192",
      }),
      planRow({
        category: "replaced",
        settingKind: "variable",
        harnessId: null,
        label: "GH_HOST",
        before: "github.example.com",
        after: "github.com",
      }),
    );
    unchanged("move", "claude", "provider_account", {
      label: "Claude Code · work@example.com",
      value: "work@example.com",
    });
    for (const name of [
      "EDITOR",
      "AWS_REGION",
      "LANG",
      "LC_ALL",
      "TZ",
      "PAGER",
      "GIT_EDITOR",
      "DEBUG",
      "BROWSER",
      "VISUAL",
      "PS1",
      "TERM",
    ])
      unchanged("move", null, "variable", { label: name, value: "value" });
    unchanged("stay", "codex", "cli", {
      label: "Codex CLI · /opt/homebrew/bin/codex",
      value: "/opt/homebrew/bin/codex",
    });
  } else {
    if (team) {
      rows.push(
        planRow({
          category: "remote_access",
          settingKind: "remote_access",
          harnessId: null,
          label: "Remote access",
          before: "Your devices",
          after: "Members of Acme",
        }),
        planRow({
          category: "replaced",
          settingKind: "variable",
          harnessId: null,
          label: "NODE_OPTIONS",
          before: "…=4096",
          after: "…=8192",
        }),
      );
    } else {
      for (const harness of ["opencode", "cursor"]) {
        if (!local)
          unchanged("move", harness, "provider_enabled", {
            label: harness,
            value: "On",
          });
        unchanged(local ? "keep" : "same", harness, "provider_auto_judge", {
          label: "Permissions",
          value: "Traycer's judge",
        });
      }
      unchanged(local ? "keep" : "same", "opencode", "cli", {
        label: "OpenCode CLI",
        value: "Managed",
      });
      const cleared = planRow({
        category,
        settingKind: "provider_env",
        harnessId: "claude",
        label: "Claude Code · ANTHROPIC_API_KEY · Unset",
        before: "Unset",
        after: "Unset",
      });
      rows.push({ ...cleared, key: "penv:claude::ANTHROPIC_API_KEY" });
    }
    for (const harness of ["claude", "codex"]) {
      if (local)
        unchanged("keep", harness, "provider_account", {
          label: harness,
          value: "[account]",
        });
      unchanged(category, harness, "cli", { label: harness, value: "PATH" });
    }
    if (local)
      unchanged("keep", "codex", "machine_connector", {
        label: "GitHub",
        value: "On",
      });
    unchanged(category, "codex", "machine_connector", {
      label: "node_repl",
      value: "On",
    });
    unchanged(category, "codex", "machine_connector", {
      label: "computer-use · Off",
      value: "Off",
    });
    unchanged(category, "opencode", "machine_model_provider", {
      label: "openai",
      value: "Shown",
    });
  }
  return rows;
}

function exampleReview(): MoveReview {
  const hostName = choice ? "Work-MacBook" : "Studio-MacBook-Pro";
  const rows = exampleRows();
  const route = exampleRoute();
  const base = fixturePlan(route.direction, rows, route.footer);
  return buildMoveReview({
    hostName,
    sourceLabel: "Personal",
    destination: route.destination,
    snapshot: makeEffectiveSnapshot({
      hostId: TEST_HOST_ID,
      hostOs: "macos",
      bindingKind: local || team ? "personal" : "local",
      environmentId: local || team ? "personal" : null,
      teamId: null,
      declarative: {
        providerEnabled: {
          claude: true,
          codex: true,
          opencode: true,
          cursor: true,
        },
        providerEnvOverrides: { claude: { ANTHROPIC_API_KEY: null } },
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            hidden: false,
            origin: "local_native",
            sourceKind: "oauth",
          },
        ],
      },
      detectedPathVersions: {},
    }),
    plan: {
      ...base,
      choosableRowIds: choice
        ? rows.filter((row) => row.category === "replaced").map((row) => row.id)
        : [],
    },
  });
}

function fixtureReview(): MoveReview {
  if (query.has("connectors"))
    return buildMoveReview({
      hostName: HOST_NAME,
      sourceLabel: "Personal",
      destination: { kind: "personal" },
      plan: manyConnectorsPlan(),
    });
  return screen === null ? longReview : exampleReview();
}

const review = fixtureReview();

export function WindowFixture() {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  return (
    <OnePlanMoveDialogFrame onClose={() => undefined}>
      <OnePlanMoveReviewView
        review={review}
        choices={{
          ids,
          change: (id, keep) => {
            const next = new Set(ids);
            if (keep) next.add(id);
            else next.delete(id);
            setIds(next);
          },
        }}
        staleNotice={false}
        confirmPending={false}
        confirmDisabled={false}
        confirmError={null}
        extraContent={null}
        footerWarning={team ? <TeamTransferWarning /> : null}
        onBack={team || local ? () => undefined : null}
        onClose={() => undefined}
        onConfirm={() => undefined}
      />
    </OnePlanMoveDialogFrame>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<WindowFixture />);
