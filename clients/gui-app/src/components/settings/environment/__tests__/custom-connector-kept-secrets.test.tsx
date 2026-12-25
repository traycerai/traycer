import {
  captureConsoleOutput,
  captureMutationObservers,
  containsTeamPat,
  FAKE_TEAM_MCP_PAT,
  mutationCacheContainsTeamPat,
} from "./mcp-server-dialog-test-support";
import {
  ADDRESS,
  checked,
  field,
  mountFormAuthn,
  openForm,
  paste,
  press,
  type,
} from "./custom-connector-form-test-support";
import { act, screen, waitFor } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import {
  controlTeamSignIn,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";

const EMPTY = { servers: [], secrets: [], host: {} };

describe("What the custom connector form leaves behind", () => {
  it.each([
    { settles: "saved", fails: false },
    { settles: "failed", fails: true },
  ])(
    "keeps a typed key and header value in no mutation and no log line once the save $settles",
    async ({ fails }) => {
      const output = captureConsoleOutput();
      const fake = mountFormAuthn(EMPTY);
      const { queryClient } = fake.harness;
      const observers = captureMutationObservers(queryClient);
      fake.check = (body) => checked("key" in body ? { accepted: true } : {});
      if (fails)
        fake.create = () =>
          Promise.reject(new Error("The connection dropped."));
      fake.render();
      await openForm();
      paste(ADDRESS);
      await waitFor(() => expect(field("Name").value).toBe("Acme"));
      type(field("API key"), FAKE_TEAM_MCP_PAT);
      press("+ Add header");
      type(field("Header name"), "X-Workspace");
      type(field("Header value"), FAKE_TEAM_MCP_PAT);
      press("Add");
      await screen.findByText(
        fails ? "Couldn’t add this connector. Try again." : "Acme connected",
      );

      expect(fake.saves()[0]?.body).toMatchObject({
        pat: FAKE_TEAM_MCP_PAT,
        customHeaders: { "X-Workspace": FAKE_TEAM_MCP_PAT },
      });
      // The address check, the key's try and the save.
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .map(({ state }) => state.status),
      ).toEqual(["success", "success", fails ? "error" : "success"]);
      expect(observers.length).toBeGreaterThan(0);
      expect(mutationCacheContainsTeamPat(queryClient, observers)).toBe(false);
      expect(containsTeamPat(output)).toBe(false);
    },
  );

  it("sends nothing as the next account, and tells them nothing, when the window switched while the save was held", async () => {
    const fake = mountFormAuthn(EMPTY);
    fake.check = () => checked({ signIn: "none" });
    const signIn = controlTeamSignIn(fake.harness);
    signIn.switchTo(TEAM_TEST_VIEWER);
    const toastError = vi.spyOn(toast, "error");
    onTestFinished(() => {
      toastError.mockRestore();
      onlineManager.setOnline(true);
    });
    fake.render();
    await openForm();
    paste(ADDRESS);
    await waitFor(() => expect(field("Name").value).toBe("Acme"));
    await waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));
    onlineManager.setOnline(false);
    press("Add");
    await waitFor(() =>
      expect(fake.harness.queryClient.isMutating()).toBeGreaterThan(0),
    );

    signIn.switchTo("user-b");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(fake.harness.queryClient.isMutating()).toBe(0));

    expect(fake.saves()).toEqual([]);
    expect(toastError).not.toHaveBeenCalled();
    expect(
      screen.queryByText("Couldn’t add this connector. Try again."),
    ).toBeNull();
    expect(screen.queryByText("Acme connected")).toBeNull();
  });
});
