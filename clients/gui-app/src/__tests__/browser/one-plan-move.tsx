import { QueryClientProvider } from "@tanstack/react-query";
import { createPageQueryClient } from "./page-query-client";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ComputerDestinations } from "@/components/settings/move/one-plan/move-destination-picker";
import { ConnectComputer } from "@/components/settings/host-scope/connect-computer";
import { useState } from "react";
import type {
  HostEffectiveMcpServer,
  HostEffectiveDeclarativeSettings,
} from "@traycer/protocol/host/environment/effective-settings-contracts";
import {
  makeEffectiveSnapshot,
  makeCloudSnapshot,
  buildServerMovePlanResponse,
  TEST_PERSONAL_ENV_ID,
  TEST_TEAM_A_ID,
  TEST_TEAM_A_ENV_ID,
  TEST_HOST_ID,
} from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { GIVE_RESTARTS } from "@/components/settings/panels/team-give-copy";
import { TeamTransferWarning } from "@/components/settings/move/one-plan/team-transfer-warning";
import { createRoot } from "react-dom/client";
import type {
  MoveDirection,
  MoveCloudEnvironmentSnapshot,
  MoveEnvironmentItem,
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

const query = new URLSearchParams(window.location.search);
const screen = query.get("screen");
const longTable = screen === null && !query.has("connectors");
const team = screen === "15" || longTable;
const local = screen === "16";
const leavingTeam = screen === "team-to-local";

function machineConnector(
  harnessId: string,
  name: string,
  sourceLabel: "native_config" | "host_override",
): HostEffectiveMcpServer {
  return {
    scope: "machine_only",
    harnessId,
    name,
    command: "example",
    transport: "stdio",
    enabled: name !== "computer-use",
    sourceLabel,
  };
}

function sourceBinding() {
  if (leavingTeam)
    return {
      bindingKind: "team" as const,
      environmentId: TEST_TEAM_A_ENV_ID,
      teamId: TEST_TEAM_A_ID,
    };
  if (local || team)
    return {
      bindingKind: "personal" as const,
      environmentId: TEST_PERSONAL_ENV_ID,
      teamId: null,
    };
  return { bindingKind: "local" as const, environmentId: null, teamId: null };
}

function example(
  hostName: string,
  declarative: Partial<HostEffectiveDeclarativeSettings>,
  destSnapshot: MoveCloudEnvironmentSnapshot | null,
): MoveReview {
  const sourceLabel = leavingTeam ? "Orchard" : "Personal";
  const sourceSnapshot = makeEffectiveSnapshot({
    hostId: TEST_HOST_ID,
    hostOs: leavingTeam ? "linux" : "macos",
    ...sourceBinding(),
    declarative,
    detectedPathVersions: {},
    nativeMcpServers: local
      ? { codex: { "computer-use": false, node_repl: true } }
      : undefined,
  });
  let direction: MoveDirection = "local_to_personal";
  if (local) direction = "personal_to_local";
  if (team) direction = "personal_to_team";
  if (leavingTeam) direction = "team_to_local";
  const { response: plan } = buildServerMovePlanResponse({
    planIndex: 1,
    hostId: TEST_HOST_ID,
    hostName,
    sourceHostOs: sourceSnapshot.hostOs,
    direction,
    sourceEnvironmentId: sourceSnapshot.environmentId,
    sourceEnvironmentLabel:
      sourceSnapshot.bindingKind === "local" ? null : sourceLabel,
    sourceTeamId: sourceSnapshot.teamId ?? null,
    sourceSnapshot,
    destSnapshot,
    storedSourceTeamSnapshot: null,
    isThisHost: true,
    sourceOnline: true,
    skills: { before: [], after: [] },
  });
  return buildMoveReview({
    plan,
    hostName,
    sourceLabel,
    snapshot: sourceSnapshot,
    destination: destSnapshot === null ? { kind: "local" } : destSnapshot,
  });
}

function variableItems(
  variables: Record<string, string>,
): MoveEnvironmentItem[] {
  return Object.entries(variables).map(([key, value]) => ({
    kind: "variable",
    key,
    os: "any",
    value: { value },
  }));
}

function teamSnapshot(
  variables: Record<string, string>,
): MoveCloudEnvironmentSnapshot {
  return makeCloudSnapshot({
    kind: "team",
    label: "Acme",
    teamId: TEST_TEAM_A_ID,
    environmentId: TEST_TEAM_A_ENV_ID,
    items: variableItems(variables),
  });
}

function fixtureReview(): MoveReview {
  if (query.has("connectors")) {
    return example(
      HOST_NAME,
      {
        providerEnabled: Object.fromEntries(
          CONNECTOR_HOLDERS.map((id) => [id, true]),
        ),
        mcpServers: CONNECTOR_HOLDERS.flatMap((holder) =>
          CONNECTOR_NAMES.map((name) =>
            machineConnector(holder, name, "native_config"),
          ),
        ),
      },
      makeCloudSnapshot({ hostCount: 1 }),
    );
  }
  if (longTable) {
    const keys = Array.from(
      { length: 24 },
      (_, index) => `Tool ${String(index + 1).padStart(2, "0")}`,
    );
    const variables = Object.fromEntries(
      keys.map((key) => [
        key,
        `/opt/company/custom-toolchains/nested/directory/bin/${key}`,
      ]),
    );
    return example(
      "Studio",
      { variables },
      teamSnapshot(Object.fromEntries(keys.map((key) => [key, "Managed"]))),
    );
  }
  if (screen === "4") {
    const names = [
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
    ];
    return example(
      "Work-MacBook",
      {
        variables: {
          ...Object.fromEntries(names.map((key) => [key, "example"])),
          NODE_OPTIONS: "--max-old-space-size=4096",
          GH_HOST: "github.example.com",
        },
        providerAccounts: [
          {
            harnessId: "claude",
            label: "work@example.com",
            profileId: "work",
            shared: false,
          },
        ],
        cliSelections: {
          codex: {
            selection: "custom",
            path: "/opt/homebrew/bin/codex",
            pinnedVersion: null,
          },
        },
      },
      makeCloudSnapshot({
        hostCount: 1,
        items: variableItems({
          NODE_OPTIONS: "--max-old-space-size=8192",
          GH_HOST: "github.com",
        }),
      }),
    );
  }
  const installed = {
    selection: "path",
    path: null,
    pinnedVersion: null,
  } as const;
  if (leavingTeam) {
    return example(
      "Atlas",
      {
        providerEnabled: { claude: true, codex: true, droid: false },
        cliSelections: {
          claude: installed,
          codex: installed,
          droid: {
            selection: "custom",
            path: "/usr/bin/true",
            pinnedVersion: null,
          },
        },
        variables: { MOVE_TEAM: "sample" },
      },
      null,
    );
  }
  const connectors = ["computer-use", "node_repl"].map((name) =>
    machineConnector("codex", name, "native_config"),
  );
  if (local)
    connectors.push(
      machineConnector("codex", "GitHub", "host_override"),
      machineConnector("codex", "internal-docs", "host_override"),
    );
  const settings: Partial<HostEffectiveDeclarativeSettings> = {
    providerEnabled: {
      claude: true,
      codex: true,
      antigravity: true,
      opencode: true,
      cursor: true,
    },
    cliSelections: {
      claude: installed,
      codex: installed,
      cursor: installed,
      opencode: { selection: "bundled", path: null, pinnedVersion: null },
    },
    autoJudge: {
      claude: "traycer",
      codex: "traycer",
      opencode: "traycer",
      cursor: "traycer",
    },
    providerEnvOverrides: team ? {} : { claude: { ANTHROPIC_API_KEY: null } },
    variables: team ? { NODE_OPTIONS: "…=4096" } : {},
    providerAccounts: local
      ? ["claude", "codex"].map((harnessId) => ({
          harnessId,
          label: "[account]",
          shared: true,
        }))
      : [],
    mcpServers: connectors,
    modelProviders: [
      {
        harnessId: "opencode",
        modelProviderId: "openai",
        hidden: false,
        origin: "local_native",
        sourceKind: "oauth",
      },
    ],
  };
  if (local) return example("Studio-MacBook-Pro", settings, null);
  const target = team
    ? teamSnapshot({ NODE_OPTIONS: "…=8192" })
    : makeCloudSnapshot({});
  return example("Studio-MacBook-Pro", settings, target);
}

const review = fixtureReview();

export function WindowFixture() {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  if (query.has("picker")) {
    return (
      <OnePlanMoveDialogFrame moving={false} onClose={() => undefined}>
        <ComputerDestinations
          hostName={"W".repeat(32)}
          purpose={undefined}
          options={[]}
          currentId={null}
          onSelect={() => undefined}
          onClose={() => undefined}
          pending={false}
          retry={null}
        />
      </OnePlanMoveDialogFrame>
    );
  }
  return (
    <OnePlanMoveDialogFrame moving={false} onClose={() => undefined}>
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
        extraContent={
          team ? (
            <p className="text-ui-xs text-muted-foreground">{GIVE_RESTARTS}</p>
          ) : null
        }
        footerWarning={team ? <TeamTransferWarning /> : null}
        onBack={team || local || leavingTeam ? () => undefined : null}
        onClose={() => undefined}
        onConfirm={() => undefined}
      />
    </OnePlanMoveDialogFrame>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  query.has("connect") ? (
    <QueryClientProvider client={createPageQueryClient()}>
      <Dialog open>
        <DialogContent className="flex w-[min(92vw,30rem)] flex-col sm:max-w-[min(92vw,30rem)]">
          <ConnectComputer
            hostId={TEST_HOST_ID}
            name={"W".repeat(32)}
            target={undefined}
            selector={null}
          />
        </DialogContent>
      </Dialog>
    </QueryClientProvider>
  ) : (
    <WindowFixture />
  ),
);
