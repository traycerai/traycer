import "./sandbox-shape-sheet.test-setup";
import { describe, expect, it, vi } from "vitest";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import {
  CATALOGUE,
  GIB,
  READY_SENTENCE,
  USE_THIS_SHAPE,
  autoSizingAlternateRegion,
  autoSizingCatalogue,
  autoSizingCatalogueWithRegions,
  autoSizingListedNoRatesCatalogue,
  autoSizingScalarNoRatesCatalogue,
  catalogueWithShapes,
  userSubscription,
  userWith,
  idleAndRestingLine,
  state,
} from "./sandbox-shape-sheet.test-fixtures";
import {
  renderSheet,
  renderSheetWithInitialShape,
} from "./sandbox-shape-sheet.test-render";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import { fireEvent, screen, within } from "@testing-library/react";

describe("<SandboxShapeSheet />", () => {
  it("prices a selected nonfirst region from its unit rates", () => {
    const [provider] = autoSizingCatalogue().providers;
    const [east] = provider.regions;
    state.catalogueInUse = autoSizingCatalogueWithRegions([
      east,
      autoSizingAlternateRegion(),
    ]);
    renderSheet(vi.fn());

    fireEvent.click(screen.getByRole("combobox", { name: "Sandbox region" }));
    fireEvent.click(screen.getByRole("option", { name: "US West" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    expect(
      screen.getByRole("option", {
        name: "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.15–$1.61/h",
      }).textContent,
    ).toBe("2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.15–$1.61/h");
    expect(
      screen.getByRole("option", {
        name: "4 vCPU · 8 GB, grows to 16 vCPU · 64 GB · $0.29–$1.61/h",
      }).textContent,
    ).toBe("4 vCPU · 8 GB, grows to 16 vCPU · 64 GB · $0.29–$1.61/h");
  });

  function expectNoRatesDiskQuote(
    catalogue: SandboxCatalogue,
    listedText: string,
  ): void {
    state.catalogueInUse = catalogue;
    renderSheet(vi.fn());

    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    expect(screen.getByRole("option", { name: listedText }).textContent).toBe(
      listedText,
    );

    fireEvent.change(disk, { target: { value: "30" } });
    const unpricedText = "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB";
    expect(screen.getByRole("option", { name: unpricedText }).textContent).toBe(
      unpricedText,
    );
  }

  it("shows a listed no-rates offer at 50 GB and no price for an unlisted 30 GB disk", () => {
    expectNoRatesDiskQuote(
      autoSizingListedNoRatesCatalogue(),
      "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.50/h",
    );
  });

  it("shows a scalar exact no-rates quote at 50 GB and no price at 30 GB", () => {
    expectNoRatesDiskQuote(
      autoSizingScalarNoRatesCatalogue(),
      "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14/h",
    );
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
    pricedLabel: string | null,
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

    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(disk.getAttribute("min")).toBe(String(min));
    expect(disk.getAttribute("max")).toBe(String(max));
    fireEvent.change(disk, { target: { value: diskGb } });
    const problemLine = screen.queryByTestId("sandbox-shape-sheet-problem");
    if (pricedLabel === null) {
      expect(problemLine?.textContent).toBe(
        `Disk must be between ${min} and ${max} GB.`,
      );
    } else {
      expect(problemLine).toBeNull();
    }
    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));

    if (pricedLabel === null) {
      const labels = screen
        .getAllByRole("option")
        .map((option) => option.textContent);
      for (const label of labels) expect(label).not.toContain("/h");
    } else {
      expect(
        screen.getByRole("option", { name: pricedLabel }).textContent,
      ).toBe(pricedLabel);
    }
  }

  it.each(["5", "", "201", "30.5"])(
    "names the disk bounds and omits growing option rates when the disk input is invalid (%s GB)",
    (diskGb) => {
      expectDiskInput(diskGb, 10, 200, null);
    },
  );

  it.each([
    {
      diskGb: "19",
      pricedLabel: null,
    },
    {
      diskGb: "101",
      pricedLabel: null,
    },
    {
      diskGb: "20",
      pricedLabel: "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.13–$1.44/h",
    },
    {
      diskGb: "100",
      pricedLabel: "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.45/h",
    },
  ])(
    "uses narrower catalogue disk bounds for $diskGb GB",
    ({ diskGb, pricedLabel }) => {
      expectDiskInput(diskGb, 20, 100, pricedLabel);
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
    expect(size.textContent).toContain("2 vCPU · 4 GB · 20 GB");
    expect(size.textContent).not.toContain("$");
    expect(size.textContent).not.toContain("Suspend keeps memory");
    expect(screen.getByText("Suspend keeps memory")).toBeTruthy();
    fireEvent.click(size);
    expect(
      screen.getByRole("option", { name: /4 vCPU · 8 GB · 40 GB/ }).textContent,
    ).toContain("$0.08/h");
    expect(
      screen.getByRole("option", { name: /2 vCPU · 4 GB · 20 GB/ }).textContent,
    ).not.toContain("$");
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
        context={{
          audience: "private",
          reachHost: null,
          unmovedComputer: null,
        }}
        onUseShape={() => undefined}
      />,
    );

    expect(
      screen.getByRole("combobox", { name: "Size" }).textContent,
    ).toContain("4 vCPU · 8 GB · 40 GB · from $0.08/h");
    expect(screen.getByText(idleAndRestingLine(2, 120))).toBeDefined();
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
          regions: [
            {
              ...provider.regions[0],
              pricing: {
                vcpuHourMillicredits: 50,
                memoryGbHourMillicredits: 25,
                diskGbHourMillicredits: 1,
                suspendedMemoryGbHourMillicredits: 30,
                awakeDiskGbHourMillicredits: 2,
                multiplier: 1,
              },
            },
          ],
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
        context={{
          audience: "private",
          reachHost: null,
          unmovedComputer: null,
        }}
        onUseShape={onUseShape}
      />,
    );
    expect(
      screen.getByRole("combobox", { name: "Size" }).textContent,
    ).toContain("4 vCPU · 8 GB · 40 GB · $0.48/h");
    expect(
      screen.getByTestId("sandbox-shape-sheet-readiness").textContent,
    ).toBe(READY_SENTENCE);
    expect(
      screen.getByTestId("sandbox-shape-sheet-price").textContent,
    ).toContain("$0.48 an hour while awake");
    const use = screen.getByRole("button", { name: USE_THIS_SHAPE });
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
    fireEvent.click(
      screen.getByRole("option", { name: /4 vCPU · 8 GB · 40 GB/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));

    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 4,
      memoryMb: 8 * GIB,
      diskMb: 40 * GIB,
    });
  });
});
