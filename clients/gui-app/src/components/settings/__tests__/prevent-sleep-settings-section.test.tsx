/**
 * The setting's only consumer, `PreventSleepController`, holds an OS power-save
 * blocker through the desktop power bridge, so the row exists only in a shell
 * that has one.
 *
 * It is one row of General ▸ Agents: the component returns the row alone and
 * the panel draws the group, so hiding the row does not leave a heading over
 * an empty card.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { PreventSleepSettingsSection } from "@/components/settings/prevent-sleep-settings-section";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

afterEach(cleanup);

describe("PreventSleepSettingsSection", () => {
  it("renders nothing in a shell without the desktop power bridge", () => {
    const { container } = render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <PreventSleepSettingsSection />
      </RunnerHostProvider>,
    );
    expect(container.childElementCount).toBe(0);
  });

  it("renders the toggle as a row without its own group heading on desktop", () => {
    const desktop = Object.assign(createFakeRunnerHost({}), {
      power: { setSleepBlocked: () => Promise.resolve() },
    });
    render(
      <RunnerHostProvider runnerHost={desktop}>
        <PreventSleepSettingsSection />
      </RunnerHostProvider>,
    );
    expect(
      screen.getByRole("switch", { name: "Prevent sleep while running" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("heading", { level: 2, name: "Running agents" }),
    ).toBeNull();
  });
});
