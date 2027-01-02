import {
  UNCONFIRMED,
  isOn,
  shown,
  settle,
  press,
  item,
  savedAt,
  openSavedProfiles,
} from "./environment-account-switch-saves-support";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  openProfileMenu,
  profileRowSwitch,
  profileTriggerName,
} from "./team-providers-test-support";

describe("a saved profile list's switches", () => {
  it("moves the pressed row at once and saves another row while it is out", async () => {
    const page = await openSavedProfiles();
    openProfileMenu(profileTriggerName("Work", false));

    press("Work");
    expect(shown("Work")).toBe(false);
    expect(profileRowSwitch("Home")).toHaveProperty("disabled", false);
    press("Home");
    expect(shown("Home")).toBe(false);

    await waitFor(() =>
      expect(page.sent()).toEqual([
        { key: "claude:work", enabled: false, revision: 4 },
        { key: "claude:home", enabled: false, revision: 9 },
      ]),
    );
    page.list.items = [
      item("claude:work", "Work", 5, false),
      item("claude:home", "Home", 10, false),
    ];
    await page.answer(1, savedAt(10));
    await page.answer(0, savedAt(5));

    expect(shown("Work")).toBe(false);
    expect(shown("Home")).toBe(false);
  });

  it("sends a row pressed off then on one write at a time, the second on the first's revision", async () => {
    const page = await openSavedProfiles();
    openProfileMenu(profileTriggerName("Work", false));

    press("Work");
    await waitFor(() => expect(page.writes).toHaveLength(1));
    press("Work");
    expect(shown("Work")).toBe(true);
    // Home's later write going out shows a second Work write had its chance.
    press("Home");
    await waitFor(() => expect(page.writes).toHaveLength(2));
    expect(page.writes[1].request.key).toBe("claude:home");

    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.writes).toHaveLength(3));
    expect(page.sent()[2]).toEqual({
      key: "claude:work",
      enabled: true,
      revision: 5,
    });
    page.list.items = [
      item("claude:work", "Work", 6, true),
      item("claude:home", "Home", 9, true),
    ];
    await page.answer(2, savedAt(6));

    expect(shown("Work")).toBe(true);
  });

  it("sends no second write for a row pressed off, on and off during the save", async () => {
    const page = await openSavedProfiles();

    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });
    fireEvent.click(toggle());
    await waitFor(() => expect(page.writes).toHaveLength(1));
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(true);
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(false);

    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    expect(isOn(toggle())).toBe(false);
    expect(page.writes).toHaveLength(1);
  });

  it.each([
    {
      outcome: "refused",
      answerWith: (
        answer: PromiseWithResolvers<EnvironmentConfigurationItemWriteResponse>,
      ) =>
        answer.resolve({
          outcome: "conflict",
          current: { revision: 4, changedBy: "Grace", changedAt: 2 },
        }),
      lines: [],
    },
    {
      outcome: "not answered",
      answerWith: (
        answer: PromiseWithResolvers<EnvironmentConfigurationItemWriteResponse>,
      ) => answer.reject(new Error("The service did not answer.")),
      lines: [[UNCONFIRMED]],
    },
  ])(
    "returns the row and drops the remembered press when the save is $outcome",
    async ({ answerWith, lines }) => {
      const page = await openSavedProfiles();
      const toggle = () =>
        screen.getByRole("switch", { name: "Allow agents to use Work" });

      fireEvent.click(toggle());
      await waitFor(() => expect(page.writes).toHaveLength(1));
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect(isOn(toggle())).toBe(false);

      const reads = page.list.reads;
      await settle(() => answerWith(page.writes[0].answer));
      await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

      await waitFor(() => expect(isOn(toggle())).toBe(true));
      expect(vi.mocked(toast.error).mock.calls.map(([line]) => [line])).toEqual(
        lines,
      );
      expect(page.writes).toHaveLength(1);
    },
  );

  it("does not send a waiting press once its sign-in has ended", async () => {
    const page = await openSavedProfiles();
    const toggle = () =>
      screen.getByRole("switch", { name: "Allow agents to use Work" });

    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(false);
    await waitFor(() => expect(page.writes).toHaveLength(1));
    fireEvent.click(toggle());
    expect(isOn(toggle())).toBe(true);
    page.signIn.reenter();
    page.list.items = [item("claude:work", "Work", 5, false)];
    const reads = page.list.reads;
    await page.answer(0, savedAt(5));
    await waitFor(() => expect(page.list.reads).toBeGreaterThan(reads));

    await waitFor(() => expect(isOn(toggle())).toBe(false));
    expect(page.writes).toHaveLength(1);
  });
});
