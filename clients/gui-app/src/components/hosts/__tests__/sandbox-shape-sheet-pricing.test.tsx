import "./sandbox-shape-sheet.test-setup";
import { describe, expect, it, vi } from "vitest";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import {
  CATALOGUE,
  GIB,
  READY_SENTENCE,
  USE_THESE_SETTINGS,
  autoSizingAlternateRegion,
  autoSizingCatalogue,
  autoSizingCatalogueWithRegions,
  autoSizingListedNoRatesCatalogue,
  autoSizingScalarNoRatesCatalogue,
  GROWS_LINE,
  catalogueWithShapes,
  costCell,
  costValue,
  diskField,
  expectPeriod,
  sizeOption,
  userSubscription,
  userWith,
  state,
} from "./sandbox-shape-sheet.test-fixtures";
import {
  renderSheet,
  renderSheetWithInitialShape,
} from "./sandbox-shape-sheet.test-render";
import {
  stagePriceLabel,
  type StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import { fireEvent, screen, within } from "@testing-library/react";

/** A region whose rates charge for disk while awake, so its size shows in the price. */
const DISK_BILLED_REGION = {
  ...CATALOGUE.providers[0].regions[0],
  pricing: {
    vcpuHourMillicredits: 50,
    memoryGbHourMillicredits: 25,
    diskGbHourMillicredits: 1,
    suspendedMemoryGbHourMillicredits: 30,
    awakeDiskGbHourMillicredits: 2,
    multiplier: 1,
  },
};

function diskBilledCatalogue(
  defaultDiskGb: number,
  maxDiskGb: number,
): SandboxCatalogue {
  const [provider] = CATALOGUE.providers;
  return {
    providers: [
      {
        ...provider,
        shape: {
          ...provider.shape,
          diskDefaultMb: defaultDiskGb * GIB,
          diskMaxMb: maxDiskGb * GIB,
        },
        regions: [DISK_BILLED_REGION],
      },
    ],
  };
}

function awakeIsDimmed(): boolean {
  return costValue("Awake").classList.contains("text-muted-foreground");
}

describe("<SandboxShapeSheet />", () => {
  it("prices a selected nonfirst region from its unit rates", () => {
    const [provider] = autoSizingCatalogue().providers;
    const [east] = provider.regions;
    state.catalogueInUse = autoSizingCatalogueWithRegions([
      east,
      autoSizingAlternateRegion(),
    ]);
    renderSheet(vi.fn());

    fireEvent.click(screen.getByRole("combobox", { name: "Region" }));
    fireEvent.click(screen.getByRole("option", { name: "US West" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    expect(
      screen
        .getAllByRole("option")
        .slice(0, 2)
        .map((option) => option.textContent),
    ).toEqual([
      sizeOption("2 vCPU · 4 GB", GROWS_LINE, "$0.15–$1.61/h"),
      sizeOption("4 vCPU · 8 GB", GROWS_LINE, "$0.29–$1.61/h"),
    ]);
  });

  function expectNoRatesDiskQuote(
    catalogue: SandboxCatalogue,
    listedPrice: string,
  ): void {
    state.catalogueInUse = catalogue;
    renderSheet(vi.fn());
    const disk = diskField();

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    const listedText = sizeOption("2 vCPU · 4 GB", GROWS_LINE, listedPrice);
    expect(screen.getByRole("option", { name: listedText }).textContent).toBe(
      listedText,
    );

    fireEvent.change(disk, { target: { value: "30" } });
    const unpricedText = sizeOption("2 vCPU · 4 GB", GROWS_LINE, null);
    expect(screen.getByRole("option", { name: unpricedText }).textContent).toBe(
      unpricedText,
    );
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(costCell("Awake")).toBe("Awake—");
    expect(costCell("Asleep")).toBe("Asleep—");
    expect(
      screen.getByTestId("sandbox-shape-sheet-price").textContent,
    ).toContain("Billed by the hour while awake · uses your credits");
    expect(
      screen
        .getByRole("button", { name: USE_THESE_SETTINGS })
        .hasAttribute("disabled"),
    ).toBe(false);
  }

  it("shows a listed no-rates offer at 50 GB and no price for an unlisted 30 GB disk", () => {
    expectNoRatesDiskQuote(autoSizingListedNoRatesCatalogue(), "$0.14–$1.50/h");
  });

  it("shows a scalar exact no-rates quote at 50 GB and no price at 30 GB", () => {
    expectNoRatesDiskQuote(autoSizingScalarNoRatesCatalogue(), "$0.14/h");
  });

  it("asks for credits without naming an amount for a larger no-rates disk", () => {
    state.catalogueInUse = autoSizingListedNoRatesCatalogue();
    state.authUser = userWith(
      userSubscription({
        totalPlanCredits: 0.1,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );
    renderSheetWithInitialShape(vi.fn(), {
      os: "linux",
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 80 * GIB,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    });

    const price = screen.getByTestId("sandbox-shape-sheet-price");
    expect(price.textContent).toContain(
      "Not enough credits to start this sandbox for an hour.",
    );
    expect(price.textContent).not.toContain("more starts");
    expect(
      within(price).getByTestId("sandbox-shape-sheet-add-credits"),
    ).toBeTruthy();
  });

  function expectDiskInput(
    diskGb: string,
    min: number,
    max: number,
    price: string | null,
  ): void {
    const base = autoSizingCatalogue();
    const [provider] = base.providers;
    state.catalogueInUse = {
      ...base,
      providers: [
        {
          ...provider,
          shape: {
            ...provider.shape,
            diskMinMb: min * GIB,
            diskMaxMb: max * GIB,
            diskDefaultMb: 50 * GIB,
          },
        },
      ],
    };
    renderSheet(vi.fn());

    const disk = diskField();
    expect(disk.getAttribute("min")).toBe(String(min));
    expect(disk.getAttribute("max")).toBe(String(max));
    fireEvent.change(disk, { target: { value: diskGb } });
    if (price === null) {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toBe(`Between ${min} and ${max} GB.`);
      expect(disk.getAttribute("aria-invalid")).toBe("true");
      expect(disk.getAttribute("aria-describedby")).toBe(alert.id);
    } else {
      expect(screen.queryByRole("alert")).toBeNull();
    }
    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));

    const [first] = screen.getAllByRole("option");
    if (price === null) {
      for (const option of screen.getAllByRole("option")) {
        expect(option.textContent).not.toContain("/h");
      }
    } else {
      expect(first.textContent).toBe(
        sizeOption("2 vCPU · 4 GB", GROWS_LINE, price),
      );
    }
  }

  it("keeps the last valid prices, dimmed, while the disk is refused, and recovers", () => {
    state.catalogueInUse = autoSizingCatalogue();
    renderSheet(vi.fn());
    const use = screen.getByRole("button", { name: USE_THESE_SETTINGS });

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    fireEvent.click(screen.getByRole("option", { name: /4 vCPU · 8 GB/ }));
    expect(costCell("Awake")).toContain("$0.26–$1.44/h");
    expect(costValue("Awake").classList.contains("text-muted-foreground")).toBe(
      false,
    );

    fireEvent.change(diskField(), { target: { value: "5" } });

    expect(use.hasAttribute("disabled")).toBe(true);
    expect(costCell("Awake")).toContain("$0.26–$1.44/h");
    expect(costValue("Awake").classList.contains("text-muted-foreground")).toBe(
      true,
    );
    expect(
      costValue("Paid from").classList.contains("text-muted-foreground"),
    ).toBe(false);

    fireEvent.change(diskField(), { target: { value: "30" } });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(use.hasAttribute("disabled")).toBe(false);
    expect(costValue("Awake").classList.contains("text-muted-foreground")).toBe(
      false,
    );
  });

  it.each(["5", "", "201", "30.5"])(
    "names the disk bounds and omits growing option rates when the disk input is invalid (%s GB)",
    (diskGb) => {
      expectDiskInput(diskGb, 10, 200, null);
    },
  );

  it.each([
    {
      diskGb: "19",
      price: null,
    },
    {
      diskGb: "101",
      price: null,
    },
    {
      diskGb: "20",
      price: "$0.13–$1.44/h",
    },
    {
      diskGb: "100",
      price: "$0.14–$1.45/h",
    },
  ])(
    "uses narrower catalogue disk bounds for $diskGb GB",
    ({ diskGb, price }) => {
      expectDiskInput(diskGb, 20, 100, price);
    },
  );

  it("leaves a size string alone when that rung is smaller than the catalogue's source shape", () => {
    const [provider] = CATALOGUE.providers;
    state.catalogueInUse = {
      providers: [
        {
          ...provider,
          shapes: [
            { cpus: 4, memoryMb: 8 * GIB, diskMb: 40 * GIB, default: false },
            { cpus: 2, memoryMb: 4 * GIB, diskMb: 20 * GIB, default: true },
          ],
        },
      ],
    };
    renderSheet(vi.fn());

    const size = screen.getByRole("combobox", { name: "Size" });
    expect(size.textContent).toBe("2 vCPU · 4 GB");
    fireEvent.click(size);
    expect(
      screen.getByRole("option", { name: /4 vCPU · 8 GB/ }).textContent,
    ).toBe(sizeOption("4 vCPU · 8 GB", "40 GB disk", "$0.08/h"));
    expect(
      screen.getByRole("option", { name: /2 vCPU · 4 GB/ }).textContent,
    ).toBe(sizeOption("2 vCPU · 4 GB", "20 GB disk", null));
  });

  it("opens on the configuration's defaults, shape and periods, when the person has no pick", () => {
    state.catalogueInUse = catalogueWithShapes();
    renderWithQueryClient(
      <SandboxShapeSheet
        open
        onOpenChange={() => undefined}
        configuration={{ kind: "personal" }}
        defaults={{
          os: "linux",
          cpus: 4,
          memoryMb: 8 * GIB,
          diskMb: 40 * GIB,
          idleMinutes: 2,
          restingMinutes: 120,
        }}
        initialShape={null}
        initialName=""
        initialAccount={null}
        chatAccount={null}
        context={{
          audience: "private",
          reachHost: null,
        }}
        onUseShape={() => undefined}
      />,
    );

    expect(screen.getByRole("combobox", { name: "Size" }).textContent).toBe(
      "4 vCPU · 8 GB",
    );
    expect(diskField().value).toBe("40");
    expect(costCell("Awake")).toBe("Awakefrom $0.08/h");
    expectPeriod("Suspend when idle for", "2", "minutes");
    expectPeriod("Destroy when asleep for", "2", "hours");
  });

  it("opens a nondefault rung with unset disk at its own geometry, price and readiness and submits it", () => {
    const [provider] = catalogueWithShapes().providers;
    state.catalogueInUse = {
      providers: [
        {
          ...provider,
          readiness: {
            request: {
              os: "linux",
              shape: { cpus: 4, memoryMb: 8192, diskMb: 40960 },
              region: "us-east",
              generationId: null,
              launchForm: {
                kind: "template",
                object: "gs://templates/platform-v1/manifest.json",
                digest: "a".repeat(64),
              },
            },
            result: { warm: 2 },
          },
          regions: [DISK_BILLED_REGION],
        },
      ],
    };
    const onUseShape = vi.fn();
    renderWithQueryClient(
      <SandboxShapeSheet
        open
        onOpenChange={() => undefined}
        configuration={{ kind: "personal" }}
        defaults={null}
        initialShape={{
          os: "linux",
          cpus: 4,
          memoryMb: 8192,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: 120,
        }}
        initialName=""
        initialAccount={null}
        chatAccount={null}
        context={{
          audience: "private",
          reachHost: null,
        }}
        onUseShape={onUseShape}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Size" }).textContent).toBe(
      "4 vCPU · 8 GB",
    );
    expect(diskField().value).toBe("40");
    expect(
      screen.getByTestId("sandbox-shape-sheet-readiness").textContent,
    ).toBe(READY_SENTENCE);
    expect(costCell("Awake")).toBe("Awake$0.48/h");
    const use = screen.getByRole("button", { name: USE_THESE_SETTINGS });
    expect(use.hasAttribute("disabled")).toBe(false);
    fireEvent.click(use);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 4,
      memoryMb: 8192,
      diskMb: 40960,
    });
  });

  it("uses the listed shape that was picked, disk included", () => {
    state.catalogueInUse = catalogueWithShapes();
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    fireEvent.click(screen.getByRole("option", { name: /4 vCPU · 8 GB/ }));
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));

    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 4,
      memoryMb: 8 * GIB,
      diskMb: 40 * GIB,
    });
  });

  it("keeps pricing the disk on show when a refresh changes the default disk", () => {
    state.catalogueInUse = diskBilledCatalogue(20, 100);
    const onUseShape =
      vi.fn<(shape: StageShape, name: string, wake: string | null) => void>();
    const { rerenderSameSheet } = renderSheet(onUseShape);
    expect(costValue("Awake").textContent).toBe("$0.24/h");

    const refreshed = diskBilledCatalogue(40, 100);
    state.catalogueInUse = refreshed;
    rerenderSameSheet();

    expect(costValue("Awake").textContent).toBe("$0.24/h");
    expect(awakeIsDimmed()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
    const [used] = onUseShape.mock.calls[0];
    expect(used.diskMb).toBe(20 * GIB);
    expect(costValue("Awake").textContent).toBe(
      stagePriceLabel(refreshed, used),
    );

    fireEvent.change(diskField(), { target: { value: "" } });

    expect(costValue("Awake").textContent).toBe("$0.24/h");
    expect(awakeIsDimmed()).toBe(true);

    fireEvent.change(diskField(), { target: { value: "40" } });
    fireEvent.change(diskField(), { target: { value: "" } });
    state.catalogueInUse = diskBilledCatalogue(60, 100);
    rerenderSameSheet();

    expect(costValue("Awake").textContent).toBe("$0.28/h");
    expect(awakeIsDimmed()).toBe(true);
  });

  it("prices a refused disk once a refresh makes it valid", () => {
    state.catalogueInUse = diskBilledCatalogue(20, 100);
    const onUseShape =
      vi.fn<(shape: StageShape, name: string, wake: string | null) => void>();
    const { rerenderSameSheet } = renderSheet(onUseShape);

    fireEvent.change(diskField(), { target: { value: "150" } });
    expect(costValue("Awake").textContent).toBe("$0.24/h");
    expect(awakeIsDimmed()).toBe(true);

    const refreshed = diskBilledCatalogue(20, 200);
    state.catalogueInUse = refreshed;
    rerenderSameSheet();

    expect(costValue("Awake").textContent).toBe("$0.50/h");
    expect(awakeIsDimmed()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
    const [used] = onUseShape.mock.calls[0];
    expect(used.diskMb).toBe(150 * GIB);
    expect(costValue("Awake").textContent).toBe(
      stagePriceLabel(refreshed, used),
    );

    fireEvent.change(diskField(), { target: { value: "" } });

    expect(costValue("Awake").textContent).toBe("$0.50/h");
    expect(awakeIsDimmed()).toBe(true);
  });
});
