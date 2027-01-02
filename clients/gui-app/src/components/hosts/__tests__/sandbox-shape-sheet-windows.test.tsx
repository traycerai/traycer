import "./sandbox-shape-sheet.test-setup";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { StageSize } from "@/lib/sandboxes/sandbox-stage-model";
import type { SandboxShapeRung } from "@traycer/protocol/host/sandbox-control";
import {
  CATALOGUE,
  GIB,
  LADDER,
  USE_THESE_SETTINGS,
  NO_DESKTOP_ON_WINDOWS,
  autoSizingCatalogue,
  catalogueWithShapes,
  costCell,
  periodField,
  sizeOption,
  teamSubscription,
  userSubscription,
  userWith,
  state,
} from "./sandbox-shape-sheet.test-fixtures";
import { renderSheet } from "./sandbox-shape-sheet.test-render";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import { fireEvent, screen, within } from "@testing-library/react";

describe("<SandboxShapeSheet />", () => {
  describe("switching to Windows", () => {
    const WINDOWS_LADDER: readonly SandboxShapeRung[] = [
      { cpus: 1, memoryMb: 4 * GIB, diskMb: 10 * GIB, default: false },
      { cpus: 2, memoryMb: 8 * GIB, diskMb: 20 * GIB, default: true },
    ];

    function withWindowsProvider(): void {
      const [linux] = CATALOGUE.providers;
      state.catalogueInUse = {
        providers: [
          { ...linux, shapes: LADDER },
          {
            ...linux,
            provider: "gce-windows",
            os: ["windows"],
            shapes: WINDOWS_LADDER,
            regions: [
              {
                id: "us",
                label: "United States",
                fromPriceMcPerHour: {
                  awakeMc: 252,
                  suspendedMc: 4,
                  stoppedMc: 2,
                },
                pricing: {
                  vcpuHourMillicredits: 136.2,
                  memoryGbHourMillicredits: 16.2,
                  diskGbHourMillicredits: 0.108,
                  multiplier: 1.25,
                },
              },
            ],
          },
        ],
      };
      state.authUser = userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      );
    }

    function systemButton(name: "Linux" | "Windows"): HTMLElement {
      return within(screen.getByRole("group", { name: "System" })).getByRole(
        "button",
        { name },
      );
    }

    function switchToWindows(): void {
      fireEvent.click(systemButton("Windows"));
    }

    it("changes nothing when the pressed system is pressed again", () => {
      withWindowsProvider();
      renderSheet(vi.fn());
      fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
      fireEvent.click(screen.getByRole("option", { name: /4 vCPU · 8 GB/ }));
      expect(systemButton("Linux").getAttribute("aria-pressed")).toBe("true");
      expect(systemButton("Windows").getAttribute("aria-pressed")).toBe(
        "false",
      );

      fireEvent.click(systemButton("Linux"));

      expect(screen.getByRole("combobox", { name: "Size" }).textContent).toBe(
        "4 vCPU · 8 GB",
      );
    });

    it("keeps the Windows region and size as offered, priced at the billed rate", () => {
      withWindowsProvider();
      renderSheet(vi.fn());

      switchToWindows();

      expect(
        screen.getByRole("combobox", { name: "Region" }).textContent,
      ).toContain("United States");
      const size = screen.getByRole("combobox", { name: "Size" });
      expect(size.textContent).toBe("2 vCPU · 8 GB");
      expect(costCell("Awake")).toBe("Awake$0.50/h");
      expect(costCell("Paid from")).toBe("Paid fromYour credits");
      fireEvent.click(size);
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual([
        sizeOption("1 vCPU · 4 GB", "10 GB disk", "$0.25/h"),
        sizeOption("2 vCPU · 8 GB", "20 GB disk", "$0.50/h"),
      ]);
    });

    it("says Windows has no desktop or Computer Use as soon as Windows is picked, before anything is staged", () => {
      withWindowsProvider();
      const onUseShape = vi.fn();
      renderSheet(onUseShape);
      expect(screen.queryByText(NO_DESKTOP_ON_WINDOWS)).toBeNull();

      switchToWindows();

      expect(screen.getByText(NO_DESKTOP_ON_WINDOWS)).toBeDefined();
      expect(onUseShape).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));

      expect(onUseShape).toHaveBeenCalledTimes(1);
      expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({ os: "windows" });
    });

    it("drops the Windows limitation again when Linux is picked back", () => {
      withWindowsProvider();
      renderSheet(vi.fn());
      switchToWindows();
      expect(screen.getByText(NO_DESKTOP_ON_WINDOWS)).toBeDefined();

      fireEvent.click(systemButton("Linux"));

      expect(screen.queryByText(NO_DESKTOP_ON_WINDOWS)).toBeNull();
    });
  });

  it("names the only offered system as text, with nothing to switch", () => {
    renderSheet(vi.fn());

    expect(screen.getByText("Linux")).toBeDefined();
    expect(screen.queryByRole("group", { name: "System" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Linux" })).toBeNull();
  });

  describe("opening on Windows with a staged region", () => {
    function renderWindowsSheet(region: string) {
      const [linux, windows] = state.catalogueInUse.providers;
      const [us] = windows.regions;
      state.catalogueInUse = {
        providers: [
          linux,
          {
            ...windows,
            regions: [us, { ...us, id: "eu", label: "Europe" }],
          },
        ],
      };
      renderWithQueryClient(
        <SandboxShapeSheet
          open
          onOpenChange={() => undefined}
          configuration={{ kind: "personal" }}
          defaults={null}
          initialShape={{
            os: "windows",
            cpus: 2,
            memoryMb: 8 * GIB,
            diskMb: 20 * GIB,
            region,
            idleMinutes: 30,
            destroyAfterRestingMinutes: 10_080,
          }}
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
    }

    function openWithWindowsProvider(region: string): void {
      // Reuse the Windows provider the switch tests build.
      const [linux] = CATALOGUE.providers;
      state.catalogueInUse = {
        providers: [
          { ...linux, shapes: LADDER },
          {
            ...linux,
            provider: "gce-windows",
            os: ["windows"],
            shapes: [
              {
                cpus: 2,
                memoryMb: 8 * GIB,
                diskMb: 20 * GIB,
                default: true,
              },
            ],
            regions: [
              {
                id: "us",
                label: "United States",
                fromPriceMcPerHour: {
                  awakeMc: 252,
                  suspendedMc: 4,
                  stoppedMc: 2,
                },
                pricing: {
                  vcpuHourMillicredits: 136.2,
                  memoryGbHourMillicredits: 16.2,
                  diskGbHourMillicredits: 0.108,
                  multiplier: 1.25,
                },
              },
            ],
          },
        ],
      };
      state.authUser = userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      );
      renderWindowsSheet(region);
    }

    it("says Windows has no desktop or Computer Use when the sheet opens on Windows", () => {
      openWithWindowsProvider("us");

      expect(screen.getByText(NO_DESKTOP_ON_WINDOWS)).toBeDefined();
    });

    it("opens with a region selected and a price when the staged region is not offered", () => {
      openWithWindowsProvider("us-east");

      expect(
        screen.getByRole("combobox", { name: "Region" }).textContent,
      ).not.toBe("");
      expect(costCell("Awake")).toContain("/h");
    });

    it("keeps a staged region that is offered", () => {
      openWithWindowsProvider("eu");

      expect(
        screen.getByRole("combobox", { name: "Region" }).textContent,
      ).toContain("Europe");
    });
  });

  describe("price box", () => {
    function withPersonalCredits(totalPlanCredits: number): void {
      state.authUser = userWith(
        userSubscription({
          totalPlanCredits,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [],
      );
      const priceMcPerHour = { awakeMc: 210, suspendedMc: 4, stoppedMc: 2 };
      state.catalogueInUse = {
        providers: [
          {
            ...CATALOGUE.providers[0],
            regions: [
              {
                id: "us-east",
                label: "US East",
                fromPriceMcPerHour: priceMcPerHour,
                pricing: null,
                shapePrices: [
                  {
                    cpus: 2,
                    memoryMb: 4 * GIB,
                    diskMb: 20 * GIB,
                    priceMcPerHour,
                  },
                ],
              },
            ],
          },
        ],
      };
    }

    it("follows the price clause with Add credits at a short balance", () => {
      withPersonalCredits(0);
      renderSheet(vi.fn());

      const box = screen.getByTestId("sandbox-shape-sheet-price");
      expect(box.textContent).toContain(
        "Not enough credits. $0.21 more starts this sandbox for an hour.",
      );
      const link = within(box).getByTestId("sandbox-shape-sheet-add-credits");
      expect(link.textContent).toBe("Add credits ↗");
      expect(
        screen
          .getByRole("button", { name: USE_THESE_SETTINGS })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    it("asks for the team's credits at a short team balance", () => {
      withPersonalCredits(0);
      state.teamBalancesMc.set("team-1", 0);
      state.authUser = {
        ...userWith(
          userSubscription({
            totalPlanCredits: 0,
            consumedFromPlan: 0,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 0,
          }),
          [teamSubscription(0)],
        ),
      };
      renderWithQueryClient(
        <SandboxShapeSheet
          open
          onOpenChange={() => undefined}
          configuration={{ kind: "team", teamId: "team-1", teamName: "acme" }}
          defaults={null}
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

      expect(
        screen.getByTestId("sandbox-shape-sheet-price").textContent,
      ).toContain(
        "acme's credits are short $0.21. $0.21 more starts this sandbox for an hour.",
      );
      expect(costCell("Paid from")).toBe("Paid fromacme's credits");
    });

    it.each(BUYING_CASES)(
      "names the missing amount and offers the top-up only where said: $name",
      (buyingCase) => {
        onTestFinished(leaveBuyingCase);
        const appStorefront = enterBuyingCase(buyingCase);
        withPersonalCredits(0);
        renderWithQueryClient(
          <RunnerHostContext value={createFakeRunnerHost({ appStorefront })}>
            <SandboxShapeSheet
              open
              onOpenChange={() => undefined}
              configuration={{ kind: "personal" }}
              defaults={null}
              initialShape={null}
              initialName=""
              initialAccount={null}
              chatAccount={null}
              context={{ audience: "private", reachHost: null }}
              onUseShape={() => undefined}
            />
          </RunnerHostContext>,
        );

        const box = screen.getByTestId("sandbox-shape-sheet-price");
        const priced =
          "Not enough credits. $0.21 more starts this sandbox for an hour.";
        expect(box.textContent).toContain(
          {
            link: `${priced}Add credits ↗`,
            words: `${priced}You can add credit on our website.`,
            nothing: "Not enough credits to start this sandbox for an hour.",
          }[buyingCase.offer],
        );
        expect(
          within(box).queryByTestId("sandbox-shape-sheet-add-credits") !== null,
        ).toBe(buyingCase.offer === "link");
      },
    );

    it("offers no Add credits when the balance covers the price", () => {
      withPersonalCredits(1_000);
      renderSheet(vi.fn());

      expect(screen.getByTestId("sandbox-shape-sheet-price")).toBeDefined();
      expect(
        screen.queryByTestId("sandbox-shape-sheet-add-credits"),
      ).toBeNull();
    });
  });

  describe("the shape the readiness query is asked about", () => {
    /**
     * The distinct sizes asked about in order; a repeat of the last is one
     * question. The sheet hands over its whole shape, of which only the size
     * is what the query keys on.
     */
    function questions(): StageSize[] {
      const asked: StageSize[] = [];
      for (const shape of state.readinessAsked) {
        if (shape === null) continue;
        const size: StageSize = {
          os: shape.os,
          region: shape.region,
          cpus: shape.cpus,
          memoryMb: shape.memoryMb,
          diskMb: shape.diskMb,
        };
        const last = asked.at(-1);
        if (last !== undefined && JSON.stringify(last) === JSON.stringify(size))
          continue;
        asked.push(size);
      }
      return asked;
    }

    function type(testId: string, value: string): HTMLElement {
      const input = screen.getByTestId(testId);
      fireEvent.change(input, { target: { value } });
      return input;
    }

    it("asks nothing new while a number is typed, then asks once about the last valid value on blur", () => {
      renderSheet(vi.fn());
      expect(questions().map((shape) => shape.cpus)).toEqual([2]);

      type("sandbox-shape-sheet-cpus", "3");
      const input = type("sandbox-shape-sheet-cpus", "4");

      expect(questions().map((shape) => shape.cpus)).toEqual([2]);
      expect(screen.queryByTestId("sandbox-shape-sheet-readiness")).toBeNull();

      fireEvent.blur(input);

      expect(questions().map((shape) => shape.cpus)).toEqual([2, 4]);
    });

    it("holds readiness while the disk is edited, then asks with the committed disk", () => {
      state.catalogueInUse = autoSizingCatalogue();
      renderSheet(vi.fn());
      expect(questions().map((shape) => shape.diskMb)).toEqual([50 * GIB]);

      const disk = type("sandbox-shape-sheet-disk", "30");
      expect(questions().map((shape) => shape.diskMb)).toEqual([50 * GIB]);
      expect(screen.queryByTestId("sandbox-shape-sheet-readiness")).toBeNull();

      fireEvent.blur(disk);

      expect(questions().map((shape) => shape.diskMb)).toEqual([
        50 * GIB,
        30 * GIB,
      ]);
    });

    it("asks about a typed number on Enter without a blur", () => {
      renderSheet(vi.fn());

      const input = type("sandbox-shape-sheet-memory", "8");
      expect(questions().map((shape) => shape.memoryMb)).toEqual([4096]);

      fireEvent.keyDown(input, { key: "Enter" });

      expect(questions().map((shape) => shape.memoryMb)).toEqual([4096, 8192]);
    });

    it("asks about a picked region at once", () => {
      const [provider] = CATALOGUE.providers;
      const [us] = provider.regions;
      state.catalogueInUse = {
        providers: [
          { ...provider, regions: [us, { ...us, id: "eu", label: "Europe" }] },
        ],
      };
      renderSheet(vi.fn());

      fireEvent.click(screen.getByRole("combobox", { name: "Region" }));
      fireEvent.click(screen.getByRole("option", { name: "Europe" }));

      expect(questions().map((shape) => shape.region)).toEqual([
        "us-east",
        "eu",
      ]);
    });

    it("asks about a picked size at once", () => {
      state.catalogueInUse = catalogueWithShapes();
      renderSheet(vi.fn());

      fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
      fireEvent.click(screen.getByRole("option", { name: /4 vCPU · 8 GB/ }));

      expect(questions().map((shape) => shape.cpus)).toEqual([2, 4]);
    });

    it("asks nothing new when the name or an idle period is edited", () => {
      renderSheet(vi.fn());

      type("sandbox-shape-sheet-name", "My sandbox");
      const resting = periodField("Destroy when asleep for");
      fireEvent.change(resting, { target: { value: "5" } });
      fireEvent.blur(resting);

      expect(questions().map((shape) => shape.cpus)).toEqual([2]);
    });
  });
});
