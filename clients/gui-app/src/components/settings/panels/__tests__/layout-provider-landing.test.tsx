import {
  clickOpenUsage,
  expectLandedOnShow,
  expectStillWaiting,
  litRows,
  providerRow,
  run,
  setUpProviderLanding,
  watched,
} from "@/components/settings/panels/__tests__/provider-landing-fixture";
import { Settings } from "@/components/settings/panels/__tests__/provider-landing-settings";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { openAppearanceSection } from "@/components/settings/__tests__/settings-surface-fixture";
import {
  listedProvider,
  watchedScope,
} from "@/components/settings/panels/__tests__/held-provider-list";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

setUpProviderLanding();

describe("an Open Usage and resources link that waits for the watched host", () => {
  it("lands on that provider's row once the list names it", async () => {
    render(<Settings first="providers" />);
    clickOpenUsage();
    expectStillWaiting();

    run.held.release([listedProvider()]);

    await waitFor(() => {
      expect(litRows()).toEqual([providerRow()]);
    });
    expect(providerRow()?.contains(document.activeElement)).toBe(true);
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
  });

  it("lands on the Usage limits Show switch when the list has no such provider", async () => {
    render(<Settings first="providers" />);
    clickOpenUsage();
    expectStillWaiting();

    run.held.release([]);

    await expectLandedOnShow();
    expect(providerRow()).toBeNull();
  });

  it("lands on the Usage limits Show switch when the list fails", async () => {
    render(<Settings first="providers" />);
    clickOpenUsage();
    expectStillWaiting();

    run.held.reject(new Error("providers.list failed"));

    await expectLandedOnShow();
  });

  // A picked host that is not ready mounts no provider read at all; the host
  // the app follows keeps its read mounted, and pending, while it is away.
  it.each([
    { host: "a picked host", hasExplicitPick: true },
    { host: "the host the app follows", hasExplicitPick: false },
  ])(
    "lands on the Usage limits Show switch when $host cannot be reached",
    async ({ hasExplicitPick }) => {
      watched.hasExplicitPick = hasExplicitPick;
      watched.scope = watchedScope("connecting", null);
      const view = render(<Settings first="providers" />);
      clickOpenUsage();
      expectStillWaiting();

      watched.scope = watchedScope("unreachable", null);
      view.rerender(<Settings first="providers" />);

      await expectLandedOnShow();
    },
  );

  it("lands nothing when another area is picked while the list is still out", async () => {
    const user = userEvent.setup();
    render(<Settings first="providers" />);
    clickOpenUsage();
    expectStillWaiting();

    await user.click(screen.getByRole("tab", { name: /^Composer/ }));
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();

    run.held.release([listedProvider()]);
    await waitFor(() => {
      expect(providerRow()).not.toBeNull();
    });

    expect(litRows()).toEqual([]);
    expect(openAppearanceSection()).toBe("Composer");
  });

  it("drops the wait when Settings closes, so the next open lands nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const view = render(<Settings first="providers" />);
    clickOpenUsage();
    expectStillWaiting();

    view.unmount();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    vi.useRealTimers();
    run.held.release([listedProvider()]);
    render(<Settings first="appearance" />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Layout" }));

    await waitFor(() => {
      expect(providerRow()).not.toBeNull();
    });
    expect(litRows()).toEqual([]);
    expect(openAppearanceSection()).toBe("Layout presets");
  });
});
