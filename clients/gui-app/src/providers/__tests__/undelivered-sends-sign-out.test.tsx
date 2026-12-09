// First: the stores below load with the desktop channel installed.
import { sendsMain } from "@/lib/persist/__tests__/undelivered-sends-desktop-window";
import { afterAll, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { nodeUndeliveredSendsFs } from "../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const SENDS = "traycer-gui-app:pending-sandbox-sends";
const STAGES = "traycer-gui-app:staged-sandbox-sends";
const COMPOSER_SURFACE = "landing:draft-1";
const TARGET: StagedSandboxTarget = {
  kind: "existing",
  hostId: "host-sbx",
  sandboxId: "sbx-1",
  name: "api-refactor",
  configuration: { kind: "personal" },
  verb: "resume",
};

function recordText(
  main: UndeliveredSendsTestMain,
  name: string,
  id: string,
): string | null {
  const text = main.read(`${name}:records:${encodeURIComponent(id)}`);
  return text === "null" ? null : text;
}

afterAll(async () => {
  cleanup();
  await sendsMain.remove();
});

describe("sign-out with the undelivered sends in main", () => {
  it("drops the delivered send and keeps the undelivered one across a reopen", async () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "user-alice",
        userName: "alice",
        email: "alice@example.com",
      },
      contextMetadata: { userId: "user-alice", username: "alice" },
    });
    const sends = usePendingSandboxSendStore.getState();
    sends.add(
      pendingSend({
        id: "send-delivered",
        userId: "user-alice",
        createdAt: 900,
        delivery: {
          chatId: "chat-alice",
          hostId: "host-sbx",
          sandboxId: "sbx-1",
          readySeconds: 24,
        },
      }),
    );
    sends.add(pendingSend({ id: "send-waiting", userId: "user-alice" }));
    const staged = useStagedSandboxStore.getState();
    staged.stage(pendingSendSurfaceKey("send-waiting"), TARGET);
    staged.stage(COMPOSER_SURFACE, TARGET);
    expect(
      JSON.parse(recordText(sendsMain, SENDS, "send-delivered") ?? "null"),
    ).toMatchObject({ delivery: { chatId: "chat-alice" } });
    expect(recordText(sendsMain, SENDS, "send-waiting")).not.toBeNull();

    render(
      <EpicSessionLifecycleBridge>
        <div />
      </EpicSessionLifecycleBridge>,
    );
    // A real sign-out names the account it retires.
    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
        namedRetirementAccountId: "user-alice",
      });
    });

    expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
      "send-waiting",
    ]);
    expect(Object.keys(useStagedSandboxStore.getState().bySurface)).toEqual([
      pendingSendSurfaceKey("send-waiting"),
    ]);

    await sendsMain.close();
    const reopened = await UndeliveredSendsTestMain.start(
      sendsMain.directory,
      nodeUndeliveredSendsFs,
    );
    try {
      expect(recordText(reopened, SENDS, "send-delivered")).toBeNull();
      expect(
        JSON.parse(recordText(reopened, SENDS, "send-waiting") ?? "null"),
      ).toMatchObject({ userId: "user-alice", text: "fix the login bug" });
      expect(
        recordText(reopened, STAGES, pendingSendSurfaceKey("send-waiting")),
      ).not.toBeNull();
    } finally {
      await reopened.close();
    }
  });
});
