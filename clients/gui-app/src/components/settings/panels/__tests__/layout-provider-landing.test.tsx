import {
  clickOpenUsage,
  expectLandedOnShow,
  expectStillWaiting,
  litRows,
  providerRow,
  run,
  setUpProviderLanding,
} from "@/components/settings/panels/__tests__/provider-landing-fixture";
import { Settings } from "@/components/settings/panels/__tests__/provider-landing-settings";
import { render, waitFor } from "@testing-library/react";

import { describe, expect, it } from "vitest";

import { listedProvider } from "@/components/settings/panels/__tests__/held-provider-list";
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
});
