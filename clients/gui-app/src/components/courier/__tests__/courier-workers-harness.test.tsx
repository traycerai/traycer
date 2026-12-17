import type { ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import { useCourierWorkerLists } from "@/components/courier/courier-worker-lists";
import {
  CourierLineContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { chatProjectionFromRecord } from "@/stores/epics/open-epic/projection-helpers";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));

const EPIC_ID = "epic-worker-harness";
const BOT = "bot";
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const indicators = createNotificationIndicatorsStore({ epics: {}, chats: {} });

function fromRecord(
  chatId: string,
  parentChatId: string | null,
  chatKind: "bot" | "agent",
  runSettingsSummary: string | null,
): ChatProjection {
  return chatProjectionFromRecord(
    {
      ...listedChatRecord({
        chatId,
        title: chatId,
        parentChatId,
        ownerUserId: "viewer",
        originHostId: "host",
        docResident: false,
      }),
      runSettingsSummary,
      chatKind,
      pendingMove: false,
    },
    "viewer",
    "viewer",
  );
}

function seed(workers: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, [fromRecord(BOT, null, "bot", null), ...workers]);
  act(() => {
    __setAgentActivityStateForTests(
      {
        [EPIC_ID]: {
          working: workers.map((worker) => worker.id),
          turn: workers.map((worker) => worker.id),
        },
      },
      "local",
      "connected",
    );
  });
}

function WorkerProbe(): ReactNode {
  const lists = useCourierWorkerLists();
  return (
    <output data-testid="workers">
      {JSON.stringify(
        Object.fromEntries(
          lists.working.map(({ id, harnessId }) => [id, harnessId]),
        ),
      )}
    </output>
  );
}

function readWorkers(): Record<string, string | null> {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("worker harness epic is not open");
  render(
    <NotificationIndicatorsContext.Provider value={indicators}>
      <EpicSessionContext value={handle}>
        <CourierLineContext value>
          <CourierSkinContext value>
            <CourierWorkersProvider epicId={EPIC_ID} chatId={BOT}>
              <WorkerProbe />
            </CourierWorkersProvider>
          </CourierSkinContext>
        </CourierLineContext>
      </EpicSessionContext>
    </NotificationIndicatorsContext.Provider>,
  );
  return JSON.parse(screen.getByTestId("workers").textContent ?? "{}");
}

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("Focused worker harnesses", () => {
  it("lists each worker with the harness its chat record states", () => {
    seed([
      fromRecord("claude-worker", BOT, "agent", "claude"),
      fromRecord("codex-worker", BOT, "agent", "codex"),
      fromRecord("unset-worker", BOT, "agent", null),
    ]);

    expect(readWorkers()).toEqual({
      "claude-worker": "claude",
      "codex-worker": "codex",
      "unset-worker": null,
    });
  });

  it("prefers the record's harness over a document entry's settings", () => {
    const recordWins = {
      ...fromRecord("record-wins", BOT, "agent", "codex"),
      settings: SETTINGS,
    };
    const documentFallback = {
      ...fromRecord("document-fallback", BOT, "agent", null),
      settings: SETTINGS,
    };
    seed([recordWins, documentFallback]);

    expect(readWorkers()).toEqual({
      "document-fallback": "claude",
      "record-wins": "codex",
    });
  });
});
