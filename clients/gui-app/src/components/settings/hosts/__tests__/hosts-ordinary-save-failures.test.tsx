import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { savedRow, mountHostEditors } from "./host-editor-save-support";
import {
  configurationItem,
  resetTeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

describe("Ordinary host save failures", () => {
  afterEach(() => {
    cleanup();
    resetTeamPageHarness();
  });

  it("keeps ordinary save drafts after 403, 409, and offline failures and clears notices on correction or success", async () => {
    const user = userEvent.setup();
    let mode: "409" | "403" | "offline" | "ok" = "409";
    let attempts = 0;

    const { showEnv } = await mountHostEditors({
      items: [
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
        configurationItem({
          kind: "env_override",
          key: "codex:OPENAI_BASE_URL",
          os: "any",
          value: { value: "https://api.openai.com/v1" },
          revision: 1,
        }),
      ],
      onPut: ({ hostId, kind, body, setHostOverrides }) => {
        attempts += 1;
        if (mode === "409") {
          return Promise.resolve({
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: null }),
          });
        }
        if (mode === "403") {
          return Promise.resolve({
            status: 403,
            text: JSON.stringify({ error: "Forbidden secret-canary-771" }),
          });
        }
        if (mode === "offline") {
          return Promise.reject(new Error("ECONNREFUSED secret-canary-772"));
        }
        const overrideKind =
          kind === "env_override" ? "env_override" : "variable";
        const saved = savedRow({
          hostId,
          kind: overrideKind,
          key: body.key,
          value: body.value.value,
          revision: "2",
        });
        setHostOverrides(hostId, [saved]);
        return Promise.resolve(jsonEnvironmentAnswer({ override: saved }));
      },
    });

    const varInput = await screen.findByLabelText(
      "Value for NODE_ENV on Traycer test host A",
    );
    await user.clear(varInput);
    await user.type(varInput, "secret-canary-771");
    await user.click(await screen.findByRole("button", { name: /^Save for / }));

    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(attempts).toBe(1);
    expect(varInput).toHaveProperty("value", "secret-canary-771");
    expect(document.body.textContent).not.toContain("secret-canary-771");

    await user.type(varInput, "x");
    expect(
      screen.queryByText("Changed by another member a moment ago"),
    ).toBeNull();

    mode = "403";
    await user.click(await screen.findByRole("button", { name: /^Save for / }));
    expect(
      await screen.findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(attempts).toBe(2);
    expect(varInput).toHaveProperty("value", "secret-canary-771x");
    expect(document.body.textContent).not.toContain("secret-canary-771");

    mode = "ok";
    await user.click(screen.getByRole("button", { name: /^Save for / }));
    await waitFor(() => {
      expect(
        screen.queryByText(
          "You no longer have access to change these settings.",
        ),
      ).toBeNull();
    });

    showEnv();
    const envInput = await screen.findByLabelText(
      "Value for OPENAI_BASE_URL on Traycer test host A",
    );
    await user.clear(envInput);
    await user.type(envInput, "secret-canary-772");

    mode = "offline";
    await user.click(await screen.findByRole("button", { name: /^Save for / }));

    expect(await screen.findByText("Connect to manage settings.")).toBeTruthy();
    expect(attempts).toBe(4);
    expect(envInput).toHaveProperty("value", "secret-canary-772");
    expect(document.body.textContent).not.toContain("secret-canary-772");
    expect(document.body.textContent).not.toContain("ECONNREFUSED");
    await user.type(envInput, "x");
    expect(screen.queryByText("Connect to manage settings.")).toBeNull();
  });
});
