import { useDraftSandboxStart } from "@/components/composer/use-draft-sandbox-start";
import { runStagedSandbox } from "@/lib/sandboxes/staged-sandbox-run";
import {
  created,
  deferredCreateHarness,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  SANDBOX_ID,
  type DeferredCreateRunHarness,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  surfaceHostKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import type { SandboxFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

const SURFACE = surfaceHostKey("composer", "window-test");

function Probe(props: { readonly run: (fresh: boolean) => void }) {
  const [text, setText] = useState("");
  const start = useDraftSandboxStart({
    surfaceKey: SURFACE,
    ownerId: "draft-1",
    eligible: true,
    hasDraft: text.length > 0,
    preparation: {
      run: props.run,
      costLine: "$0.12 an hour while awake",
    },
    signIn: {
      check: () => null,
      beforeSend: () => Promise.resolve(null),
    },
    refused: () => undefined,
  });
  return (
    <>
      <input
        aria-label="Draft"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          start.noteEdit();
        }}
      />
      <div data-testid="draft-start-line">{start.line}</div>
    </>
  );
}

async function startDraft(): Promise<{
  readonly run: DeferredCreateRunHarness;
  readonly active: Promise<void>;
}> {
  const run = deferredCreateHarness(Date.now(), "creating");
  onTestFinished(() => {
    run.deps.queryClient.clear();
    run.directory.dispose();
  });
  useStagedSandboxStore.getState().stage(SURFACE, PERSONAL_NEW);
  const active = Promise.withResolvers<void>();
  render(
    <Probe
      run={() => {
        void runStagedSandbox(
          SURFACE,
          false,
          { taskId: null, resume: false },
          { ...run.deps, windowSurfaceKey: () => SURFACE },
        ).then(active.resolve, active.reject);
      }}
    />,
  );
  await userEvent.type(screen.getByRole("textbox", { name: "Draft" }), "h");
  await userEvent.click(screen.getByRole("button", { name: "Start once" }));
  await run.createDispatched;
  return { run, active: active.promise };
}

beforeEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("a draft start whose first create is retired", () => {
  it.each(["Cancel", "change environment"])(
    "stops the late sandbox once it wakes after %s",
    async (action) => {
      const { run, active } = await startDraft();
      const answers: SandboxFetchResult[] = [
        { kind: "ok", sandbox: row({ state: "creating" }) },
        { kind: "ok", sandbox: row({ state: "awake", guestConfigured: true }) },
      ];
      const getSandbox = vi
        .spyOn(run.auth, "getSandbox")
        .mockImplementation(() =>
          Promise.resolve(
            answers.shift() ?? {
              kind: "network-error",
              detail: "unexpected read",
            },
          ),
        );
      if (action === "Cancel") {
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      } else {
        await act(async () => {
          await useStagedSandboxStore.getState().pick(
            SURFACE,
            {
              ...PERSONAL_NEW,
              configuration: { kind: "team", teamId: "acme", teamName: "Acme" },
            },
            null,
          );
        });
      }
      expect(readStagedSandbox(SURFACE)?.clientRequestId).toBeNull();
      run.resolveCreate(created);
      await active;
      await waitFor(() => expect(run.auth.verbs).toHaveLength(1));
      expect(getSandbox).toHaveBeenCalledTimes(2);
      expect(run.auth.verbs).toEqual([{ sandboxId: SANDBOX_ID, verb: "stop" }]);
      expect(run.clock.sleeps).toBeGreaterThan(0);
    },
  );

  it("does not stop a late sandbox picked for use", async () => {
    const { run, active } = await startDraft();
    const getSandbox = vi.spyOn(run.auth, "getSandbox");
    const target: StagedSandboxTarget = {
      kind: "existing",
      hostId: NEW_HOST_ID,
      sandboxId: SANDBOX_ID,
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    };
    await act(async () => {
      await useStagedSandboxStore.getState().pick(SURFACE, target, NEW_HOST_ID);
    });
    run.resolveCreate(created);
    await active;

    expect(readStagedSandbox(SURFACE)?.target).toEqual(target);
    expect(getSandbox).not.toHaveBeenCalled();
    expect(run.auth.verbs).toEqual([]);
  });
});
