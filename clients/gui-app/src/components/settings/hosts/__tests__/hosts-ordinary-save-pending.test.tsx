import {
  savedRow,
  mountHostEditors,
  holdEditorRequest,
} from "./host-editor-save-support";
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetTeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

describe("Ordinary host saves", () => {
  afterEach(() => {
    cleanup();
    resetTeamPageHarness();
  });

  it("locks submitted add forms while pending and clears add errors on correction in Variables and provider Env", async () => {
    const user = userEvent.setup();
    let putMode: "409" | "403" | "ok" = "409";
    let releasePut: (() => void) | null = null;

    const { harness, showEnv } = await mountHostEditors({
      items: [],
      onPut: async ({
        hostId,
        kind,
        body,
        setHostOverrides,
        getHostOverrides,
      }) => {
        const gate = holdEditorRequest();
        releasePut = gate.resolve;
        await gate.promise;
        if (putMode === "409") {
          return {
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: null }),
          };
        }
        if (putMode === "403") {
          return {
            status: 403,
            text: JSON.stringify({ error: "Forbidden add" }),
          };
        }
        const saved = savedRow({
          hostId,
          kind:
            kind === "host_env_override"
              ? "host_env_override"
              : "host_variable",
          key: body.key,
          value: body.value.value,
          revision: "1",
        });
        setHostOverrides(hostId, [...getHostOverrides(hostId), saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    await user.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    const varNameInput = screen.getByLabelText("New variable name");
    const varValInput = screen.getByLabelText("Value");
    await user.type(varNameInput, "ADD_ONE");
    await user.type(varValInput, "val-1");

    releasePut = null;
    await user.click(screen.getByRole("button", { name: "Apply variable" }));
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(varNameInput).toHaveProperty("disabled", true);
    expect(varValInput).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Apply variable" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Discard variable" }),
    ).toHaveProperty("disabled", true);

    act(() => {
      releasePut?.();
    });
    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(varNameInput).toHaveProperty("disabled", false);
    expect(varNameInput).toHaveProperty("value", "ADD_ONE");

    await user.type(varNameInput, "_FIXED");
    expect(
      screen.queryByText("Changed by another member a moment ago"),
    ).toBeNull();

    putMode = "ok";
    releasePut = null;
    await user.click(screen.getByRole("button", { name: "Apply variable" }));
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(varNameInput).toHaveProperty("disabled", true);
    act(() => {
      releasePut?.();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      await screen.findByLabelText(
        "Value for ADD_ONE_FIXED on Traycer test host A",
      ),
    ).toBeTruthy();

    showEnv();
    const envSegment = await screen.findByTestId("host-env-segment");
    await user.click(
      within(envSegment).getByRole("button", { name: "Add a variable" }),
    );
    const envNameInput = within(envSegment).getByLabelText("New variable name");
    const envValInput = within(envSegment).getByLabelText("Value");
    await user.type(envNameInput, "ENV_ONE");
    await user.type(envValInput, "env-val-1");

    putMode = "403";
    releasePut = null;
    await user.click(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(envNameInput).toHaveProperty("disabled", true);
    expect(envValInput).toHaveProperty("disabled", true);
    expect(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    ).toHaveProperty("disabled", true);
    expect(
      within(envSegment).getByRole("button", { name: "Discard variable" }),
    ).toHaveProperty("disabled", true);

    act(() => {
      releasePut?.();
    });
    expect(
      await within(envSegment).findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(envNameInput).toHaveProperty("disabled", false);
    expect(envNameInput).toHaveProperty("value", "ENV_ONE");

    await user.type(envNameInput, "_FIXED");
    expect(
      within(envSegment).queryByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeNull();

    putMode = "ok";
    releasePut = null;
    await user.click(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(envNameInput).toHaveProperty("disabled", true);
    act(() => {
      releasePut?.();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      await within(envSegment).findByLabelText(
        "Value for ENV_ONE_FIXED on Traycer test host A",
      ),
    ).toBeTruthy();
  });
});
