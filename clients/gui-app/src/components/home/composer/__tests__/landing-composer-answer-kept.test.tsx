import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftRetirements } from "@/lib/persist/landing-sends-port";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { toast, type ExternalToast } from "sonner";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  host,
  signInUserA,
  HOST_ID,
  TRAYCER_PICK,
  NEW_STAGE,
  SURFACE,
  TYPED,
  mount,
  render,
  composer,
  draftById,
  toolbar,
} from "./landing-composer-stage-fixture";

async function leaveEditor(creating: boolean) {
  const navigate = vi.fn();
  signInUserA();
  host.harnesses = { harnesses: [{ id: "traycer", available: true }] };
  host.cloudModels = ["traycer-saved"];
  host.traycerHostModels = [{ slug: "traycer-saved", label: "Traycer A" }];
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(TRAYCER_PICK);
  drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
  const view = render(
    <CommandPaletteRouterContext.Provider
      value={{
        navigateToTabIntent: navigate,
        navigateHome: vi.fn(),
        navigateSettings: vi.fn(),
        navigateSettingsSection: vi.fn(),
        navigateToEpic: vi.fn(),
        navigateToEpicTab: vi.fn(),
        navigateToEpicList: vi.fn(),
        getPathname: () => "/",
        goBack: vi.fn(),
        goForward: vi.fn(),
        canGoBack: () => false,
        canGoForward: () => false,
        isHistoryNavAvailable: () => false,
      }}
    >
      {composer(id, TRAYCER_PICK)}
    </CommandPaletteRouterContext.Provider>,
  );
  const stages = useStagedSandboxStore.getState();
  act(() => {
    stages.stage(SURFACE, NEW_STAGE);
    stages.report(SURFACE, {
      ownerId: id,
      phase: creating ? "creating" : "staged",
      draftStart: true,
      clientRequestId: "first",
    });
    host.installEditor?.();
    host.snapshot?.();
  });
  await waitFor(() =>
    expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
  );
  const error = vi.spyOn(toast, "error").mockReturnValue("notice");
  onTestFinished(() => error.mockRestore());
  const balance = Promise.withResolvers<{ data: null; isError: boolean }>();
  host.readBalance.mockReturnValueOnce(balance.promise);
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
  expect(host.readBalance).toHaveBeenCalledTimes(1);
  expect(error).not.toHaveBeenCalled();
  view.unmount();

  const finish = async () => {
    await act(async () => {
      balance.resolve({ data: null, isError: false });
      await balance.promise;
    });
  };
  return { finish, error, navigate, drafts, id };
}
const reason = "Update Traycer on the other computer.";
function pressAgain(id: string, step: "new refusal" | "delivered") {
  useStagedSandboxStore.getState().clear(SURFACE);
  host.placementHostId = HOST_ID;
  host.realSubmit = ({ settled }) => {
    if (step === "new refusal") return { message: reason };
    settled?.(true);
    return null;
  };
  mount(id, TRAYCER_PICK);
  act(() => {
    host.installEditor?.();
    host.snapshot?.();
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit landing" }));
  expect(host.submittedHost).toHaveBeenCalledTimes(1);
}

it.for([
  { step: "staged", lines: 0, toasts: 1 },
  { step: "creating", lines: 0, toasts: 1 },
  { step: "closed", lines: 0, toasts: 0 },
  { step: "reopened", lines: 0, toasts: 0 },
  { step: "another draft", lines: 0, toasts: 1 },
  { step: "new refusal", lines: 1, toasts: 0 },
  { step: "delivered", lines: 0, toasts: 0 },
] as const)(
  "answers a late Send only for the open draft's latest press ($step)",
  async ({ step, lines, toasts }) => {
    const { finish, error, navigate, drafts, id } = await leaveEditor(
      step === "creating",
    );
    if (step === "closed" || step === "reopened") drafts.closeDraft(id);
    if (step === "reopened") {
      drafts.openDraft(id);
      expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
      mount(id, TRAYCER_PICK);
    }
    if (step === "another draft") drafts.createDraft(TRAYCER_PICK);
    if (step === "new refusal" || step === "delivered") pressAgain(id, step);
    await finish();
    expect(host.readBalance).toHaveBeenCalledTimes(1);
    expect(host.startTask).not.toHaveBeenCalled();
    expect(draftById(id)?.content).toEqual(TYPED);
    expect(screen.queryAllByTestId("composer-host-notice")).toHaveLength(lines);
    if (lines) expect(screen.getByText(reason)).toBeTruthy();
    expect(error).toHaveBeenCalledTimes(toasts);
    if (step === "another draft") {
      expect(error.mock.calls[0]?.[0]).toBe("Message not sent. Try again.");
      clickAction(error.mock.calls[0]?.[1]?.action);
      expect(navigate).toHaveBeenCalledExactlyOnceWith({
        kind: "draft",
        draftId: id,
      });
      expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
    } else if (toasts) {
      expect(readStagedSandbox(SURFACE)?.sendTaken).toBe(false);
      expect(error).toHaveBeenCalledExactlyOnceWith(
        "Message not sent. Try again.",
        expect.objectContaining({
          id: "landing-unsent-" + JSON.stringify(["user-a", id]),
          action: null,
        }),
      );
    }
  },
);

function clickAction(action: ExternalToast["action"]) {
  if (!action || typeof action !== "object" || !("onClick" in action))
    throw new Error("Missing draft action");
  expect(action).toMatchObject({ label: "Open draft" });

  fireEvent.click(
    Object.assign(document.createElement("button"), {
      onclick: action.onClick,
    }),
  );
}

const events = ["close", "press", "delivery", "account", "clear"] as const;
function endPress(event: (typeof events)[number], id: string) {
  const state = useLandingDraftStore.getState();
  switch (event) {
    case "close":
      state.closeDraft(id);
      state.openDraft(id);
      break;
    case "press":
      state.openDraft(id);
      pressAgain(id, "new refusal");
      expect(screen.getByText(reason)).toBeTruthy();
      break;
    case "delivery": {
      const before = useLandingDraftRetirements.getState();
      useLandingDraftRetirements.setState({ retiredIds: new Set([id]) });
      useLandingDraftRetirements.setState(before);
      break;
    }
    case "account":
      useAuthStore.setState({
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
      signInUserA();
      useLandingDraftStore.setState({ drafts: state.drafts });
      break;
    case "clear":
      draftRuntimeRegistry.clearAll();
      useLandingDraftStore.setState({ drafts: [] });
      useLandingDraftStore.setState({ drafts: state.drafts });
  }
}

it.for(
  events.flatMap((event) =>
    ["before", "after"].map((order) => ({ event, order })),
  ),
)(
  "ends the draft answer on $event $order the toast appears",
  async ({ event, order }) => {
    const { finish, error, navigate, drafts, id } = await leaveEditor(false);
    const other = drafts.createDraft(TRAYCER_PICK);
    const dismiss = vi.spyOn(toast, "dismiss");
    onTestFinished(() => dismiss.mockRestore());
    if (order === "after") await finish();
    endPress(event, id);
    act(() => drafts.openDraft(other));
    if (order === "before") await finish();
    expect(draftById(id)?.content).toEqual(TYPED);
    expect(error).toHaveBeenCalledTimes(order === "after" ? 1 : 0);
    if (order === "after") {
      const options = error.mock.calls[0]?.[1];
      clickAction(options?.action);
      expect(navigate).not.toHaveBeenCalled();
      expect(useLandingDraftStore.getState().activeDraftId).toBe(other);
      expect(options?.id).toBeDefined();
      expect(dismiss).toHaveBeenCalledWith(options?.id);
    }
  },
);

it.for(["onDismiss", "onAutoClose"] as const)(
  "disarms the Open draft action on %s",
  async (event) => {
    const { finish, error, navigate, drafts } = await leaveEditor(false);
    const other = drafts.createDraft(TRAYCER_PICK);
    await finish();
    const options = error.mock.calls[0]?.[1];
    options?.[event]?.({ id: options.id ?? "missing" });
    clickAction(options?.action);
    expect(navigate).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().activeDraftId).toBe(other);
  },
);
