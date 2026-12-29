import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  requestBotChoice,
  subscribeBotChoice,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

function ask(): void {
  requestBotChoice({
    environmentId: "env-a",
    catalogueId: "sentry",
    addToBot: true,
    act: useSettingsEnvironmentPickStore.getState().acts,
  });
}

describe("subscribeBotChoice", () => {
  const stops: Array<() => void> = [];

  /** How often the choice of a bot was opened for one service's button. */
  function listen(environmentId: string, catalogueId: string | null) {
    const open = vi.fn();
    stops.push(subscribeBotChoice(environmentId, catalogueId, open));
    return open;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    vi.useRealTimers();
    useConnectorsPageStore.setState({ requested: null, botChoice: null });
    useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  });

  it.each([
    { when: "that is already waiting", before: true },
    { when: "made later", before: false },
  ])("opens once for a request $when", ({ before }) => {
    if (before) ask();
    const open = listen("env-a", "sentry");
    if (!before) ask();

    useConnectorsPageStore.setState({ requested: null });
    const later = listen("env-a", "sentry");

    expect(open).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
  });

  it.each([
    ["another environment", "env-b", "sentry"],
    ["another service", "env-a", "slack"],
    ["a service with no id", "env-a", null],
  ])("stays closed for %s and keeps the request", (_label, env, service) => {
    const other = listen(env, service);
    ask();
    const own = listen("env-a", "sentry");

    expect(other).not.toHaveBeenCalled();
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("stays closed after a later pick of the person's", () => {
    ask();

    useSettingsEnvironmentPickStore.getState().setPick(null);

    expect(listen("env-a", "sentry")).not.toHaveBeenCalled();
  });

  it.each([
    { after: 9_999, opens: 1 },
    { after: 10_000, opens: 0 },
  ])("opens $opens time(s) $after ms after the ask", ({ after, opens }) => {
    ask();

    vi.advanceTimersByTime(after);

    expect(listen("env-a", "sentry")).toHaveBeenCalledTimes(opens);
  });
});
