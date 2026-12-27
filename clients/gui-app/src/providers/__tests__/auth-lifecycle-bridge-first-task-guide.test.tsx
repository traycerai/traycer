import { afterEach, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  firstTaskImports,
  useFirstTaskGuideStore,
} from "@/stores/onboarding/first-task-guide-store";
import {
  progressEntryFrom,
  useSessionImportRunStore,
} from "@/stores/session-import/session-import-run-store";

function signIn(userId: string): void {
  act(() => {
    useAuthStore.getState().setSignedIn(
      {
        userId,
        userName: userId,
        email: `${userId}@example.com`,
      },
      { userId, username: userId },
      [],
    );
  });
}

/** The person imported a session in the setup and has the guide ahead. */
function importOneSession(): void {
  const runs = useSessionImportRunStore.getState();
  const runId = "run-1";
  runs.markStarting("host-a", new Map());
  runs.applyStarted("host-a", { runId, total: 1, attached: false });
  runs.applyProgress(
    "host-a",
    progressEntryFrom({
      runId,
      harness: "codex",
      nativeSessionId: "session-1",
      outcome: { kind: "imported", epicId: "task-1", chatId: "chat-1" },
    }),
  );
  const guide = useFirstTaskGuideStore.getState();
  guide.rememberImport("host-a");
  guide.activate();
}

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOutUnclassified();
  useSessionImportRunStore.setState({ runs: new Map() });
  useFirstTaskGuideStore.setState(useFirstTaskGuideStore.getInitialState());
});

it("doesn't show the next account the imported tasks of the last one", () => {
  signIn("alice");
  render(
    <EpicSessionLifecycleBridge>
      <div />
    </EpicSessionLifecycleBridge>,
  );
  importOneSession();
  expect(
    firstTaskImports(useFirstTaskGuideStore.getState().imports),
  ).toHaveLength(1);

  signIn("bob");

  const { status, imports } = useFirstTaskGuideStore.getState();
  expect(status).toBe("inactive");
  expect(firstTaskImports(imports)).toEqual([]);
});
