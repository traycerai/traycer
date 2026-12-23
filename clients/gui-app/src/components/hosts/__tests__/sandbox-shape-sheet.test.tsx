import "./sandbox-shape-sheet.test-setup";
import { describe, expect, it, vi } from "vitest";
import {
  AUTO_SIZING_RUNGS,
  CATALOGUE,
  GIB,
  READY_SENTENCE,
  SERVED_MS,
  USE_THIS_SHAPE,
  CHANGE_LABEL,
  autoSizingCatalogue,
  catalogueWithShapes,
  durationSentence,
  growingWithFixedSiblingCatalogue,
  mixedLadderCatalogue,
  servedReadiness,
  shortPriceLabel,
  SANDBOXES_CANT_BE_CREATED,
  idleAndRestingLine,
  state,
} from "./sandbox-shape-sheet.test-fixtures";
import {
  renderSheet,
  renderSheetWithInitialShape,
} from "./sandbox-shape-sheet.test-render";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { expectFocusRingInset } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";

describe("<SandboxShapeSheet />", () => {
  it.each([
    { warm: 2, measured: SERVED_MS, text: READY_SENTENCE },
    { warm: 0, measured: SERVED_MS, text: durationSentence(SERVED_MS) },
    { warm: null, measured: SERVED_MS, text: durationSentence(SERVED_MS) },
    { warm: 0, measured: null, text: null },
    { warm: 0, measured: undefined, text: null },
  ])(
    "renders the sentence a served warm count $warm and duration $measured read as",
    ({ warm, measured, text }) => {
      state.catalogueInUse = servedReadiness({
        warm,
        coldCreateMeasuredMs: measured,
      });
      renderSheet(vi.fn());
      const line = screen.queryByTestId("sandbox-shape-sheet-readiness");
      if (text === null) expect(line).toBeNull();
      else expect(line?.textContent).toBe(text);
    },
  );

  it.each([
    { name: "refetching", state: { isSuccess: true, isFetching: true } },
    {
      name: "errored on its last read",
      state: { isSuccess: false, isFetching: false },
    },
  ])(
    "shows no readiness while the query is $name, though it still holds a sentence",
    ({ state: readinessQueryState }) => {
      state.catalogueInUse = servedReadiness({
        warm: 2,
        coldCreateMeasuredMs: SERVED_MS,
      });
      state.readinessState = readinessQueryState;
      renderSheet(vi.fn());
      expect(screen.queryByTestId("sandbox-shape-sheet-readiness")).toBeNull();
    },
  );

  it("renders all three billed hourly rates for the selected shape", () => {
    const [provider] = CATALOGUE.providers;
    state.catalogueInUse = {
      providers: [
        {
          ...provider,
          regions: [
            {
              ...provider.regions[0],
              pricing: {
                vcpuHourMillicredits: 50,
                memoryGbHourMillicredits: 25,
                diskGbHourMillicredits: 0.5,
                suspendedMemoryGbHourMillicredits: 30,
                awakeDiskGbHourMillicredits: 2,
                multiplier: 1.25,
              },
            },
          ],
        },
      ],
    };
    renderSheet(vi.fn());
    const price = screen.getByTestId("sandbox-shape-sheet-price");
    expect(price.textContent).toContain("$0.30 an hour while awake");
    expect(price.textContent).toContain(
      `Suspended: ${shortPriceLabel(163)} · Stopped: ${shortPriceLabel(13)}`,
    );
  });

  it("labels resting rates as From when older pricing only quotes the smallest shape", () => {
    renderSheet(vi.fn());
    expect(
      screen.getByTestId("sandbox-shape-sheet-price").textContent,
    ).toContain(
      `From Suspended: ${shortPriceLabel(4)} · Stopped: ${shortPriceLabel(2)}`,
    );
  });

  it("insets focusable controls inside the shape form scroll area", () => {
    renderSheet(vi.fn());

    const scroller = screen
      .getByTestId("sandbox-shape-sheet")
      .querySelector("div.overflow-y-auto");
    if (scroller === null) throw new Error("expected the shape form scroller");
    expectFocusRingInset(scroller, ["-m-1", "p-1"]);
  });

  it("says a cleared resting period keeps the sandbox, not the period it opened with", () => {
    renderWithQueryClient(
      <SandboxShapeSheet
        open
        onOpenChange={() => undefined}
        configuration={{ kind: "personal" }}
        defaults={null}
        initialShape={{
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: 10_080,
        }}
        initialName=""
        context={{
          audience: "private",
          reachHost: null,
          unmovedComputer: null,
        }}
        onUseShape={() => undefined}
      />,
    );
    expect(screen.getByText(idleAndRestingLine(30, 10_080))).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: CHANGE_LABEL }));
    expect(
      screen.getByText("Time until destruction after suspension or stop"),
    ).toBeDefined();
    fireEvent.change(screen.getByTestId("sandbox-shape-sheet-resting"), {
      target: { value: "" },
    });

    expect(screen.getByText(idleAndRestingLine(30, null))).toBeDefined();
  });
  it("introduces the sheet the same way for Personal and a team", () => {
    const intro = "Used for this sandbox and remembered for your next one.";
    for (const configuration of [
      { kind: "personal" },
      { kind: "team", teamId: "team-1", teamName: "Acme" },
    ] as const) {
      renderWithQueryClient(
        <SandboxShapeSheet
          open
          onOpenChange={() => undefined}
          configuration={configuration}
          defaults={null}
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
        document.getElementById(
          screen.getByRole("dialog").getAttribute("aria-describedby") ?? "",
        )?.textContent,
      ).toBe(intro);
      cleanup();
    }
  });

  it("does not describe empty-catalogue guidance as a remembered choice", () => {
    state.catalogueInUse = { providers: [] };
    renderSheet(vi.fn());

    expect(screen.getByText(SANDBOXES_CANT_BE_CREATED)).toBeDefined();
    expect(
      screen.queryByText(
        "Used for this sandbox and remembered for your next one.",
      ),
    ).toBeNull();
  });

  it("offers a provider's listed shapes in one Size list with the default selected", () => {
    state.catalogueInUse = catalogueWithShapes();
    renderSheet(vi.fn());

    expect(screen.queryByTestId("sandbox-shape-sheet-cpus")).toBeNull();
    expect(screen.queryByTestId("sandbox-shape-sheet-memory")).toBeNull();
    expect(screen.queryByTestId("sandbox-shape-sheet-disk")).toBeNull();
    const size = screen.getByRole("combobox", { name: "Size" });
    expect(size.textContent).toContain("2 vCPU · 4 GB · 20 GB · from $0.08/h");
    expect(size.textContent).not.toContain("Suspend keeps memory");
    expect(screen.getByText("Suspend keeps memory")).toBeTruthy();
    fireEvent.click(size);
    expect(
      screen.getByRole("option", { name: /1 vCPU · 1 GB · 10 GB/ }).textContent,
    ).toContain("$0.08/h");
    expect(
      screen.getByRole("option", { name: /1 vCPU · 1 GB · 10 GB/ }).textContent,
    ).not.toContain("from ");
    expect(
      screen.getByRole("option", { name: /4 vCPU · 8 GB · 40 GB/ }).textContent,
    ).toContain("from $0.08/h");
  });

  it("shows growing Linux starts and their disk-based prices, keeping a chosen disk across sizes", () => {
    state.catalogueInUse = autoSizingCatalogue();
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(disk.getAttribute("min")).toBe("10");
    expect(disk.getAttribute("max")).toBe("200");
    expect(disk.getAttribute("step")).toBe("1");
    expect(disk.value).toBe("50");

    const size = screen.getByRole("combobox", { name: "Size" });
    expect(size.textContent).toContain(
      "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44/h",
    );
    expect(
      screen.getByTestId("sandbox-shape-sheet-resting-price").textContent,
    ).toBe("Suspended: $0.01/h · Stopped: $0.01/h");
    fireEvent.click(size);
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44/h",
      "4 vCPU · 8 GB, grows to 16 vCPU · 64 GB · $0.26–$1.44/h",
      "8 vCPU · 16 GB, grows to 16 vCPU · 64 GB · $0.52–$1.44/h",
      "8 vCPU · 32 GB, grows to 16 vCPU · 64 GB · $0.73–$1.44/h",
      "16 vCPU · 32 GB, grows to 16 vCPU · 64 GB · $1.03–$1.44/h",
      "16 vCPU · 64 GB · $1.44/h",
    ]);

    fireEvent.change(disk, { target: { value: "200" } });
    expect(
      screen.getByRole("option", {
        name: "4 vCPU · 8 GB, grows to 16 vCPU · 64 GB · $0.28–$1.47/h",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("option", { name: "16 vCPU · 64 GB · $1.47/h" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("option", {
        name: "4 vCPU · 8 GB, grows to 16 vCPU · 64 GB · $0.28–$1.47/h",
      }),
    );
    expect(disk.value).toBe("200");

    fireEvent.change(disk, { target: { value: "30" } });
    expect(disk.value).toBe("30");
    expect(
      screen.getByTestId("sandbox-shape-sheet-price").textContent,
    ).toContain("$0.26–$1.44 an hour while awake");
    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 4,
      memoryMb: 8 * GIB,
      diskMb: 30 * GIB,
    });
  });

  it("quotes and selects a fixed Size option beside the same growing start", () => {
    const base = autoSizingCatalogue();
    const [provider] = base.providers;
    const growing = AUTO_SIZING_RUNGS[0];
    state.catalogueInUse = {
      ...base,
      providers: [
        {
          ...provider,
          shapes: [
            growing,
            {
              cpus: growing.cpus,
              memoryMb: growing.memoryMb,
              diskMb: 80 * GIB,
              default: false,
            },
          ],
        },
      ],
    };
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    const size = screen.getByRole("combobox", { name: "Size" });
    fireEvent.click(size);
    const fixedOption = screen.getByRole("option", {
      name: /2 vCPU · 4 GB · 80 GB/,
    });
    expect(fixedOption.textContent).toContain("$0.13/h");
    fireEvent.click(fixedOption);
    expect(size.textContent).toContain("2 vCPU · 4 GB · 80 GB · $0.13/h");
    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 80 * GIB,
    });
  });

  it.each([true, false])(
    "offers one exact duplicate Size option and keeps the first-listed quote (growing first: %s)",
    (growingFirst) => {
      state.catalogueInUse = growingWithFixedSiblingCatalogue({
        fixedDiskGb: 50,
        fixedAwakeMc: 100,
        growingFirst,
      });
      const onUseShape = vi.fn();
      renderSheet(onUseShape);

      fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
      const [option] = screen.getAllByRole("option");
      expect(screen.getAllByRole("option")).toHaveLength(1);
      expect(option.textContent).toContain("$0.10/h");
      if (growingFirst) expect(option.textContent).toContain("grows to");
      else expect(option.textContent).toContain("50 GB");
      fireEvent.click(option);
      fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
      expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
        cpus: 2,
        memoryMb: 4 * GIB,
        diskMb: 50 * GIB,
      });
    },
  );

  it("keeps a remembered growing size selected beside its fixed sibling", () => {
    state.catalogueInUse = growingWithFixedSiblingCatalogue({
      fixedDiskGb: 50,
      fixedAwakeMc: 100,
      growingFirst: false,
    });
    const onUseShape = vi.fn();
    renderSheetWithInitialShape(onUseShape, {
      os: "linux",
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 80 * GIB,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    });

    const size = screen.getByRole("combobox", { name: "Size" });
    expect(size.textContent).toContain(
      "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.45/h",
    );
    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(disk.value).toBe("80");

    fireEvent.click(size);
    const initialOptions = screen.getAllByRole("option");
    const initialOptionLabels = initialOptions.map(
      (option) => option.textContent,
    );
    expect(initialOptions).toHaveLength(2);
    expect(new Set(initialOptionLabels).size).toBe(2);
    const fixedOption = screen.getByRole("option", {
      name: /2 vCPU · 4 GB · 50 GB · \$0\.10\/h/,
    });
    fireEvent.click(fixedOption);

    expect(screen.queryByRole("spinbutton", { name: "Disk (GB)" })).toBeNull();
    expect(size.textContent).toContain("2 vCPU · 4 GB · 50 GB · $0.10/h");
    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 50 * GIB,
    });

    fireEvent.click(size);
    const returnOptions = screen.getAllByRole("option");
    expect(returnOptions).toHaveLength(2);
    expect(
      new Set(returnOptions.map((option) => option.textContent)).size,
    ).toBe(2);
    fireEvent.click(screen.getByRole("option", { name: /grows to/ }));
    const restoredDisk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(restoredDisk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(restoredDisk.value).toBe("80");
    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
    expect(onUseShape.mock.calls[1]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 80 * GIB,
    });
  });

  it("omits a shadowed rung after selecting its fixed sibling", () => {
    const base = growingWithFixedSiblingCatalogue({
      fixedDiskGb: 50,
      fixedAwakeMc: 100,
      growingFirst: false,
    });
    const [provider] = base.providers;
    const shapes = provider.shapes;
    if (shapes === null) throw new Error("Expected listed size rungs");
    const [fixed, growing50] = shapes;
    state.catalogueInUse = {
      ...base,
      providers: [
        {
          ...provider,
          shapes: [
            fixed,
            growing50,
            {
              ...growing50,
              diskMb: 60 * GIB,
              default: false,
              grows: { cpus: 8, memoryMb: 32 * GIB },
            },
          ],
        },
      ],
    };
    const onUseShape = vi.fn();
    renderSheetWithInitialShape(onUseShape, {
      os: "linux",
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 80 * GIB,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    });

    const size = screen.getByRole("combobox", { name: "Size" });
    expect(size.textContent).toContain("grows to 16 vCPU · 64 GB");
    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(disk.value).toBe("80");
    fireEvent.click(size);
    fireEvent.click(
      screen.getByRole("option", { name: /2 vCPU · 4 GB · 50 GB/ }),
    );
    expect(screen.queryByRole("spinbutton", { name: "Disk (GB)" })).toBeNull();
    expect(size.textContent).toContain("2 vCPU · 4 GB · 50 GB · $0.10/h");

    fireEvent.click(size);

    const optionLabels = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(optionLabels).toHaveLength(2);
    expect(optionLabels[0]).toContain("2 vCPU · 4 GB · 50 GB");
    expect(optionLabels[1]).toContain("grows to 16 vCPU · 64 GB");

    fireEvent.click(
      screen.getByRole("option", { name: /grows to 16 vCPU · 64 GB/ }),
    );
    const restoredDisk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(restoredDisk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(restoredDisk.value).toBe("80");
    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 80 * GIB,
    });
  });

  it("keeps an in-progress disk edit mounted through a fixed sibling and submits the larger value", () => {
    state.catalogueInUse = growingWithFixedSiblingCatalogue({
      fixedDiskGb: 20,
      fixedAwakeMc: 222,
      growingFirst: true,
    });
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    disk.focus();
    fireEvent.change(disk, { target: { value: "" } });
    fireEvent.change(disk, { target: { value: "20" } });
    expect(screen.getByRole("spinbutton", { name: "Disk (GB)" })).toBe(disk);
    expect(document.activeElement).toBe(disk);
    expect(disk.value).toBe("20");
    fireEvent.change(disk, { target: { value: "200" } });
    expect(screen.getByRole("spinbutton", { name: "Disk (GB)" })).toBe(disk);
    expect(document.activeElement).toBe(disk);
    expect(disk.value).toBe("200");

    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 200 * GIB,
    });
  });

  it("resolves a committed disk to its matching fixed sibling", () => {
    state.catalogueInUse = growingWithFixedSiblingCatalogue({
      fixedDiskGb: 20,
      fixedAwakeMc: 222,
      growingFirst: true,
    });
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    fireEvent.change(disk, { target: { value: "20" } });
    expect(screen.getByRole("spinbutton", { name: "Disk (GB)" })).toBe(disk);
    fireEvent.blur(disk);
    expect(screen.queryByRole("spinbutton", { name: "Disk (GB)" })).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Size" }).textContent,
    ).toContain("2 vCPU · 4 GB · 20 GB · $0.22/h");
    fireEvent.click(screen.getByRole("button", { name: USE_THIS_SHAPE }));
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({ diskMb: 20 * GIB });
  });

  it("keeps the growing rung's 50 GB disk when the provider default is 60 GB", () => {
    const base = autoSizingCatalogue();
    const [provider] = base.providers;
    state.catalogueInUse = {
      ...base,
      providers: [
        {
          ...provider,
          shape: { ...provider.shape, diskDefaultMb: 60 * GIB },
        },
      ],
    };
    renderSheet(vi.fn());

    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(disk.value).toBe("50");
    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    expect(
      screen.getByRole("option", {
        name: "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44/h",
      }).textContent,
    ).toBe("2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44/h");
  });

  it("keeps a chosen growing disk through a fixed rung and back", () => {
    state.catalogueInUse = mixedLadderCatalogue(50, 50);
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    const useShape = screen.getByRole("button", { name: USE_THIS_SHAPE });
    const startingDisk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(startingDisk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    fireEvent.change(startingDisk, { target: { value: "30" } });
    fireEvent.blur(startingDisk);
    const chosenDisk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(chosenDisk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(chosenDisk.value).toBe("30");
    expect(useShape.hasAttribute("disabled")).toBe(false);
    fireEvent.click(useShape);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 30 * GIB,
    });

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    fireEvent.click(
      screen.getByRole("option", { name: /4 vCPU · 8 GB · 50 GB/ }),
    );
    expect(screen.queryByRole("spinbutton", { name: "Disk (GB)" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(useShape.hasAttribute("disabled")).toBe(false);
    fireEvent.click(useShape);
    expect(onUseShape.mock.calls[1]?.[0]).toMatchObject({
      cpus: 4,
      memoryMb: 8 * GIB,
      diskMb: 50 * GIB,
    });

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    const restoredGrowingOption = screen.getByRole("option", {
      name: "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.13–$1.44/h",
    });
    fireEvent.click(restoredGrowingOption);
    const restoredDisk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(restoredDisk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(restoredDisk.value).toBe("30");
    expect(useShape.hasAttribute("disabled")).toBe(false);
    fireEvent.click(useShape);
    expect(onUseShape.mock.calls[2]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 30 * GIB,
    });
  });

  it("uses the growing rung's disk when switching from fixed without a saved growing disk", () => {
    state.catalogueInUse = mixedLadderCatalogue(60, 70);
    const onUseShape = vi.fn();
    renderSheetWithInitialShape(onUseShape, {
      os: "linux",
      cpus: 4,
      memoryMb: 8 * GIB,
      diskMb: 60 * GIB,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    });

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    const defaultGrowingOption = screen.getByRole("option", {
      name: "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB · $0.14–$1.44/h",
    });
    fireEvent.click(defaultGrowingOption);
    const disk = screen.getByRole("spinbutton", { name: "Disk (GB)" });
    if (!(disk instanceof HTMLInputElement)) {
      throw new Error("Expected Disk (GB) to be an input");
    }
    expect(disk.value).toBe("50");
    const useShape = screen.getByRole("button", { name: USE_THIS_SHAPE });
    expect(useShape.hasAttribute("disabled")).toBe(false);
    fireEvent.click(useShape);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 50 * GIB,
    });
  });
});
