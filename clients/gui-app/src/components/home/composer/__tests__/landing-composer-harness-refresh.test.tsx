import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import * as verification from "@/components/home/hooks/use-new-bot-verification";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  composer,
  host,
  mount,
  PICK,
  signInUserA,
  START_MODELS,
  toolbar,
  TYPED,
} from "./landing-composer-stage-fixture";

type Refresh =
  | "available"
  | "no settled verdict"
  | "missing model"
  | "running install";

function openDraft(state: Refresh) {
  signInUserA();
  host.startOnce = "copilot";
  host.localModels = state === "missing model" ? "missing" : "luna";
  host.providers = [
    providerRow(
      "copilot",
      state === "running install"
        ? { status: "downloading", percent: 20 }
        : { status: "installed", version: "1.0.0" },
    ),
  ];
  host.harnesses = {
    harnesses: [
      harnessRow("copilot", {
        available: state !== "no settled verdict",
        availabilityPending: true,
      }),
    ],
  };
  const settings = {
    ...PICK,
    harnessId: "copilot" as const,
    model: START_MODELS.copilot.slug,
  };
  const drafts = useLandingDraftStore.getState();
  const id = drafts.createDraft(settings);
  drafts.setDraftContent(id, TYPED, { from: 1, to: 1 });
  const view = mount(id, settings);
  act(() => {
    host.installEditor?.();
    host.snapshot?.();
  });
  return () => {
    host.harnesses = { harnesses: [harnessRow("copilot", {})] };
    view.rerender(composer(id, settings));
  };
}

describe("New task during a managed harness refresh", () => {
  it("sends once with a positive verdict while the next check is pending", async () => {
    const finishRefresh = openDraft("available");
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.matches(":disabled")).toBe(false);
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(send);
    await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
    expect(host.submit.mock.calls[0]?.[0].toolbar.selection).toMatchObject({
      harnessId: "copilot",
      modelSlug: START_MODELS.copilot.slug,
    });
    finishRefresh();
    expect(host.submit).toHaveBeenCalledTimes(1);
  });

  it("after a cancelled catalog read, sends only on a fresh press", async () => {
    // The landing fixture supplies settled lists. Give the verifier real
    // cache entries for its initial check and hold the first model read.
    const started = Promise.withResolvers<QueryClient>();
    const key = ["agent.gui.listModels"];
    const first = Promise.withResolvers<string>();
    const read = vi
      .fn(() => Promise.resolve("ready"))
      .mockImplementationOnce(() => first.promise);
    function useRead(method: string) {
      const client = useQueryClient();
      const queryKey = [method];
      const { refetch } = useQuery(
        queryOptions<string, HostRpcError>({
          queryKey,
          enabled: false,
          initialData: "cached",
          queryFn: () => {
            if (method !== key[0]) return "ready";
            started.resolve(client);
            return read();
          },
        }),
      );
      return {
        entryHash: client.defaultQueryOptions({ queryKey }).queryHash,
        refetch,
      };
    }
    const useVerify = verification.useNewBotVerification;
    const spy = vi
      .spyOn(verification, "useNewBotVerification")
      .mockImplementation(function useVerification(input) {
        return useVerify({
          ...input,
          cached: true,
          providers: useRead("providers.list"),
          harnesses: useRead("agent.gui.listHarnesses"),
          models: useRead(key[0]),
        });
      });
    onTestFinished(() => spy.mockRestore());
    openDraft("available");
    const client = await started.promise;
    const send = () => screen.getByRole("button", { name: "Send" });
    const disabled = ':disabled, [aria-disabled="true"]';
    expect(send().matches(disabled)).toBe(true);
    fireEvent.click(send());
    await client.cancelQueries({ queryKey: key, exact: true });
    first.resolve("late");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(toolbar().getState().checkingNewBot).toBe(false),
    );
    await waitFor(() => expect(send().matches(disabled)).toBe(false));
    expect(host.submit).not.toHaveBeenCalled();
    fireEvent.click(send());
    await waitFor(() => expect(host.submit).toHaveBeenCalledTimes(1));
  });

  it.each(["no settled verdict", "missing model", "running install"] as const)(
    "holds Send with %s",
    (state) => {
      openDraft(state);
      expect(toolbar().getState().catalog.waitingForPack).toBe(true);
      const send = screen.getByRole("button", { name: "Send" });
      expect(send.matches(':disabled, [aria-disabled="true"]')).toBe(true);
      fireEvent.click(send);
      expect(host.submit).not.toHaveBeenCalled();
    },
  );
});
