// The harness installs the desktop bridge before the stores load: keep it first.
import {
  SANDBOX_HOST,
  SANDBOX_ID,
  answerHost,
  createChatCalls,
  main,
  pendingSendSurfaceKey,
  readStagedSandbox,
  recoveryDraftIdOf,
  seedRefusedMarkedRow,
  syncCount,
  useStagedSandboxStore,
  type MarkedRow,
} from "./marked-pending-send-harness";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { registerActiveModelPicker } from "@/lib/commands/active-model-picker-registry";
import type { StagedSandboxFailure } from "@/stores/composer/staged-sandbox-store";

/** The drafts the give-backs asked the Start page to open, in order. */
const opened: string[] = [];
let restoreOpenDraft: (() => void) | null = null;

beforeEach(() => {
  opened.length = 0;
  const { openDraft } = useLandingDraftStore.getState();
  // Main inserts the returned draft outside this window; the open is the give-back's own request.
  useLandingDraftStore.setState({
    openDraft: (id) => {
      opened.push(id);
      openDraft(id);
    },
  });
  restoreOpenDraft = () => useLandingDraftStore.setState({ openDraft });
});

afterEach(() => {
  restoreOpenDraft?.();
  restoreOpenDraft = null;
});

/** The refusal the line now shows, as its remedies read it. */
async function untilRefusal(kind: StagedSandboxFailure["kind"]): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("sandbox-refusal-line").dataset.refusal).toBe(
      kind,
    );
  });
}

/** The give-back main recorded and finished: one Cancel-reason return, one draft, nothing sent again. */
async function givenBack(row: MarkedRow): Promise<unknown> {
  const draftId = recoveryDraftIdOf(row.id);
  await waitFor(() => {
    expect(main.commits).toBe(1);
  });
  await waitFor(() => {
    expect(opened).toEqual([draftId]);
  });
  expect(main.returnReasons).toEqual(["cancel"]);
  expect(syncCount("return-driver")).toBe(1);
  expect(main.raw(row.pendingKey)).toBe("null");
  expect(createChatCalls()).toHaveLength(1);
  const draft = main.drafts.get(draftId);
  expect(draft).toMatchObject({ draftId, text: "fix the login bug" });
  return draft?.destination;
}

describe("a marked row's give-back actions, recorded by main and opened as its Start-page draft", () => {
  it("Choose another host gives the message back with no sandbox", async () => {
    const row = await seedRefusedMarkedRow();

    fireEvent.click(
      await screen.findByTestId("sandbox-refusal-choose-another-host"),
    );

    expect(await givenBack(row)).toBeNull();
  });

  it("Change shape gives the message back on the sandbox it asked for, to choose its shape again", async () => {
    const row = await seedRefusedMarkedRow();
    useStagedSandboxStore
      .getState()
      .report(pendingSendSurfaceKey(row.id), { failure: { kind: "shape" } });
    await untilRefusal("shape");
    const target = readStagedSandbox(pendingSendSurfaceKey(row.id))?.target;
    expect(target).toBeDefined();

    fireEvent.click(await screen.findByTestId("sandbox-refusal-change-shape"));

    expect(await givenBack(row)).toEqual({ target, clientRequestId: null });
  });

  it("Choose model gives the message back on its sandbox, as Cancel keeps it", async () => {
    const row = await seedRefusedMarkedRow();
    // The agent is installed but signed out, and the line says it cannot run there, as readiness reports it.
    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("codex", { available: false, availabilityPending: false }),
      ],
      providers: [providerRow("codex", { status: "installed" })],
    });
    useStagedSandboxStore.getState().report(pendingSendSurfaceKey(row.id), {
      failure: { kind: "no-provider" },
    });
    await untilRefusal("no-provider");

    fireEvent.click(await screen.findByTestId("sandbox-refusal-choose-model"));

    expect(await givenBack(row)).toMatchObject({
      target: { sandboxId: SANDBOX_ID },
    });
  });

  it("Choose model opens no picker once another draft took the Start page", async () => {
    const row = await seedRefusedMarkedRow();
    answerHost(SANDBOX_HOST, {
      harnesses: [
        harnessRow("codex", { available: false, availabilityPending: false }),
      ],
      providers: [providerRow("codex", { status: "installed" })],
    });
    useStagedSandboxStore.getState().report(pendingSendSurfaceKey(row.id), {
      failure: { kind: "no-provider" },
    });
    await untilRefusal("no-provider");
    const { openDraft } = useLandingDraftStore.getState();
    // The person opens another draft as the returned one arrives.
    useLandingDraftStore.setState({
      openDraft: (id) => {
        openDraft(id);
        useLandingDraftStore.setState({ activeDraftId: "another-draft" });
      },
    });
    const openForHarness = vi.fn();
    const getSurfaceKey = vi.fn(() => null);
    onTestFinished(
      registerActiveModelPicker({
        toggle: () => undefined,
        openForHarness,
        getSurfaceKey,
        getSelectionSummary: () => null,
      }),
    );

    fireEvent.click(await screen.findByTestId("sandbox-refusal-choose-model"));

    await givenBack(row);
    expect(getSurfaceKey).not.toHaveBeenCalled();
    expect(openForHarness).not.toHaveBeenCalled();
  });
});
