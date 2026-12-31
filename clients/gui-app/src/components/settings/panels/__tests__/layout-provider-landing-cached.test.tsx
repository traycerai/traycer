import {
  clickOpenUsage,
  expectLandedOnShow,
  expectStillWaiting,
  listReadStatus,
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
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  holdList,
  listedProvider,
  watchedScope,
} from "@/components/settings/panels/__tests__/held-provider-list";
import { Toaster } from "@/components/ui/sonner";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

setUpProviderLanding();

describe("an Open Usage and resources link while the page still draws a cached list", () => {
  /** The followed host's list, read once and drawn from then on. */
  async function renderWithCachedList() {
    watched.hasExplicitPick = false;
    const view = render(<Settings first="providers" />);
    run.held.release([listedProvider()]);
    await waitFor(() => {
      expect(listReadStatus()).toBe("success");
    });
    return view;
  }

  it("lands on the provider's row while the last read stands", async () => {
    await renderWithCachedList();

    clickOpenUsage();

    await waitFor(() => {
      expect(litRows()).toEqual([providerRow()]);
    });
  });

  it("lands on the Usage limits Show switch once a refetch has failed, and still draws the list", async () => {
    await renderWithCachedList();
    run.held = holdList();
    run.held.reject(new Error("providers.list failed"));
    await act(async () => {
      await run.queryClient.refetchQueries();
    });
    expect(listReadStatus()).toBe("error");

    clickOpenUsage();

    await expectLandedOnShow();
    expect(providerRow()).not.toBeNull();
  });

  it("lands on the Usage limits Show switch once the followed host is out of reach, and still draws the list", async () => {
    const view = await renderWithCachedList();
    watched.scope = watchedScope("unreachable", null);
    view.rerender(<Settings first="providers" />);

    clickOpenUsage();

    await expectLandedOnShow();
    expect(providerRow()).not.toBeNull();
  });
});

describe("a preset toast that outlives the page it was raised on", () => {
  it("leaves a newer landing alone when its View changes is pressed", async () => {
    render(
      <>
        <Toaster />
        <Settings first="appearance" />
      </>,
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Layout" }));
    fireEvent.click(screen.getByRole("button", { name: /Compact/ }));
    const toast = await waitFor(() => {
      const node = document.querySelector("[data-sonner-toast]");
      if (!(node instanceof HTMLElement)) throw new Error("no toast");
      return node;
    });
    act(() => {
      getSystemTabModalApi()?.setSection("providers");
    });
    clickOpenUsage();
    expectStillWaiting();

    fireEvent.click(
      within(toast).getByRole("button", { name: "View changes" }),
    );
    expectStillWaiting();

    run.held.release([listedProvider()]);
    await waitFor(() => {
      expect(litRows()).toEqual([providerRow()]);
    });
  });
});
