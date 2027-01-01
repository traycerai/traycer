import "./sandbox-shape-sheet.test-setup";
import { describe, expect, it, vi } from "vitest";
import {
  AUTO_SIZING_RUNGS,
  CATALOGUE,
  GIB,
  READY_SENTENCE,
  SERVED_MS,
  USE_THESE_SETTINGS,
  GROWS_LINE,
  autoSizingCatalogue,
  catalogueWithShapes,
  costCell,
  diskField,
  expectPeriod,
  periodField,
  sizeOption,
  durationSentence,
  growingWithFixedSiblingCatalogue,
  mixedLadderCatalogue,
  servedReadiness,
  SANDBOXES_CANT_BE_CREATED,
  state,
} from "./sandbox-shape-sheet.test-fixtures";
import {
  renderSheet,
  renderSheetWithInitialShape,
} from "./sandbox-shape-sheet.test-render";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import { fireEvent, screen } from "@testing-library/react";
import { expectFocusRingInset } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";

describe("<SandboxShapeSheet />", () => {
  it("offers 12 hours on Linux, keeps deletion separate and sends the chosen program period", () => {
    state.catalogueInUse = { ...CATALOGUE, keepProgramsMaxMinutes: 10080 };
    const onUseShape = vi.fn();
    renderSheetWithInitialShape(onUseShape, {
      os: "linux",
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: null,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 1440,
    });
    const picker = screen.getByTestId("sandbox-shape-sheet-programs");
    expect(picker.textContent).toContain("12 hours");
    expect(
      screen.getByText("After 12 hours, only files are kept."),
    ).toBeTruthy();
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: "72 hours" }));
    expect(
      screen.getByText("Scheduled deletion limits this sleep to 1 day."),
    ).toBeTruthy();
    const use = screen.getByRole("button", { name: USE_THESE_SETTINGS });
    fireEvent.click(use);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      keepProgramsMinutes: 4320,
      destroyAfterRestingMinutes: 1440,
    });
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("Custom duration"), {
      target: { value: "169" },
    });
    expect(use.hasAttribute("disabled")).toBe(true);
  });

  it("omits program settings without the server capability", () => {
    const onUseShape = vi.fn();
    renderSheet(onUseShape);
    expect(screen.queryByTestId("sandbox-shape-sheet-programs")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
    expect(onUseShape.mock.calls[0]?.[0]).not.toHaveProperty(
      "keepProgramsMinutes",
    );
  });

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
    expect(costCell("Awake")).toBe("Awake$0.30/h");
    expect(costCell("Asleep")).toBe(
      "AsleepSuspended $0.16/h · Stopped $0.01/h",
    );
    expect(costCell("Paid from")).toBe("Paid fromYour credits");
  });

  it("shows one asleep rate, as from and under a cent, when older pricing only quotes the smallest shape", () => {
    renderSheet(vi.fn());
    expect(costCell("Asleep")).toBe(
      "Asleepfrom under $0.01/hsuspended or stopped",
    );
  });

  it.each([
    {
      testId: "sandbox-shape-sheet-cpus",
      value: "17",
      message: "vCPU must be between 1 and 16.",
    },
    {
      testId: "sandbox-shape-sheet-memory",
      value: "17",
      message: "With 2 vCPU, memory must be between 2 GB and 16 GB.",
    },
  ])(
    "says why $value is refused under its own field ($testId)",
    ({ testId, value, message }) => {
      renderSheet(vi.fn());
      const field = screen.getByTestId(testId);

      fireEvent.change(field, { target: { value } });

      const alert = screen.getByRole("alert");
      expect(alert.textContent).toBe(message);
      expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    },
  );

  it("insets focusable controls inside the shape form scroll area", () => {
    renderSheet(vi.fn());

    const scroller = screen
      .getByTestId("sandbox-shape-sheet")
      .querySelector("div.overflow-y-auto");
    if (scroller === null) throw new Error("expected the shape form scroller");
    expectFocusRingInset(scroller, ["-mx-1", "-mt-1", "px-1", "pt-1"]);
  });

  it("opens each period on the largest unit that divides it and saves never as null", () => {
    const onUseShape = vi.fn();
    renderSheetWithInitialShape(onUseShape, {
      os: "linux",
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: null,
      region: "us-east",
      idleMinutes: 3_600,
      destroyAfterRestingMinutes: 10_080,
    });
    expectPeriod("Suspend when idle for", "60", "hours");
    expectPeriod("Destroy when asleep for", "7", "days");

    const use = screen.getByRole("button", { name: USE_THESE_SETTINGS });
    fireEvent.click(use);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      idleMinutes: 3_600,
      destroyAfterRestingMinutes: 10_080,
    });

    fireEvent.click(
      screen.getByRole("combobox", { name: "Destroy when asleep for unit" }),
    );
    fireEvent.click(screen.getByRole("option", { name: "never" }));
    expect(periodField("Destroy when asleep for").disabled).toBe(true);
    fireEvent.click(use);
    expect(onUseShape.mock.calls[1]?.[0]).toMatchObject({
      destroyAfterRestingMinutes: null,
    });
  });

  it("opens a stored idle time of 0 as an empty number of minutes to fill in", () => {
    const onUseShape = vi.fn();
    renderSheetWithInitialShape(onUseShape, {
      os: "linux",
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: null,
      region: "us-east",
      idleMinutes: 0,
      destroyAfterRestingMinutes: 10_080,
    });
    const idle = periodField("Suspend when idle for");
    expect(idle.disabled).toBe(false);
    expectPeriod("Suspend when idle for", "", "minutes");
    expect(screen.getByRole("alert").textContent).toBe("Enter a whole number.");
    const use = screen.getByRole("button", { name: USE_THESE_SETTINGS });
    expect(use.hasAttribute("disabled")).toBe(true);

    fireEvent.change(idle, { target: { value: "10" } });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(use.hasAttribute("disabled")).toBe(false);
    fireEvent.click(use);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({ idleMinutes: 10 });
  });

  it.each([
    {
      label: "Suspend when idle for",
      value: "1",
      message: "At least 2 minutes.",
    },
    {
      label: "Destroy when asleep for",
      value: "",
      message: "Enter a whole number.",
    },
  ])(
    "refuses '$value' under $label and does not save it",
    ({ label, value, message }) => {
      renderSheet(vi.fn());
      const field = periodField(label);

      fireEvent.change(field, { target: { value } });

      const alert = screen.getByRole("alert");
      expect(alert.textContent).toBe(message);
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")).toBe(alert.id);
      expect(
        screen
          .getByRole("button", { name: USE_THESE_SETTINGS })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );

  it.each([
    { configuration: { kind: "personal" } as const, disclosure: null },
    {
      configuration: {
        kind: "team",
        teamId: "team-1",
        teamName: "Acme",
      } as const,
      disclosure:
        "Everyone in Acme can use it; another member's agent can read what yours can.",
    },
  ])(
    "shows a $configuration.kind private sandbox only the sentences that apply to it",
    ({ configuration, disclosure }) => {
      renderWithQueryClient(
        <SandboxShapeSheet
          open
          onOpenChange={() => undefined}
          configuration={configuration}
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
      const dialog = screen.getByRole("dialog");
      expect(
        document.getElementById(dialog.getAttribute("aria-describedby") ?? "")
          ?.textContent,
      ).toBe(
        "Created when you start it or send a message. Remembered for your next sandbox.",
      );
      expect(screen.queryByText(/^Everyone in /)?.textContent ?? null).toBe(
        disclosure,
      );
      expect(dialog.textContent).not.toContain(
        "Storage while it's suspended or stopped",
      );
      expect(dialog.textContent).not.toContain("visible to everyone");
    },
  );

  it("describes both ways to create the sandbox when the team needs credits", () => {
    state.teamBalancesMc.set("team-1", 0);
    renderWithQueryClient(
      <SandboxShapeSheet
        open
        onOpenChange={() => undefined}
        configuration={{ kind: "team", teamId: "team-1", teamName: "Acme" }}
        defaults={null}
        initialShape={null}
        initialName=""
        initialAccount={null}
        chatAccount={null}
        context={{ audience: "private", reachHost: null }}
        onUseShape={() => undefined}
      />,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain(
      "Created when you start it or send a message.",
    );
    expect(dialog.textContent).toContain("Remembered for your next sandbox.");
    expect(dialog.textContent).not.toContain(
      "Created when you send your message.",
    );
  });

  it("does not describe empty-catalogue guidance as a remembered choice", () => {
    state.catalogueInUse = { providers: [] };
    renderSheet(vi.fn());

    expect(screen.getByText(SANDBOXES_CANT_BE_CREATED)).toBeDefined();
    expect(screen.queryByText(/Remembered for your next sandbox/)).toBeNull();
  });

  it("offers a provider's listed shapes in one Size list with the default selected", () => {
    state.catalogueInUse = catalogueWithShapes();
    renderSheet(vi.fn());

    expect(screen.queryByTestId("sandbox-shape-sheet-cpus")).toBeNull();
    expect(screen.queryByTestId("sandbox-shape-sheet-memory")).toBeNull();
    expect(diskField().disabled).toBe(true);
    expect(diskField().value).toBe("20");
    expect(screen.getByText("Set by the size.")).toBeDefined();
    const size = screen.getByRole("combobox", { name: "Size" });
    expect(size.textContent).toBe("2 vCPU · 4 GB");
    expect(screen.getByText("Suspend keeps memory")).toBeTruthy();
    fireEvent.click(size);
    expect(
      screen.getByRole("option", { name: /1 vCPU · 1 GB/ }).textContent,
    ).toBe(sizeOption("1 vCPU · 1 GB", "10 GB disk", "$0.08/h"));
    expect(
      screen.getByRole("option", { name: /4 vCPU · 8 GB/ }).textContent,
    ).toBe(sizeOption("4 vCPU · 8 GB", "40 GB disk", "from $0.08/h"));
  });

  it("shows a fixed listed size's disk, and no disk for a size that grows", () => {
    state.catalogueInUse = mixedLadderCatalogue(80, 50);
    renderSheet(vi.fn());

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      sizeOption("2 vCPU · 4 GB", GROWS_LINE, "$0.14–$1.44/h"),
      sizeOption("4 vCPU · 8 GB", "80 GB disk", "$0.26/h"),
    ]);
  });

  it("shows growing Linux starts and their disk-based prices, keeping a chosen disk across sizes", () => {
    state.catalogueInUse = autoSizingCatalogue();
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    const disk = diskField();
    expect(disk.getAttribute("min")).toBe("10");
    expect(disk.getAttribute("max")).toBe("200");
    expect(disk.getAttribute("step")).toBe("1");
    expect(disk.value).toBe("50");

    const size = screen.getByRole("combobox", { name: "Size" });
    expect(size.textContent).toBe("2 vCPU · 4 GB");
    expect(screen.getByText(GROWS_LINE)).toBeDefined();
    expect(costCell("Awake")).toBe("Awake$0.14–$1.44/hmore as it grows");
    expect(costCell("Asleep")).toBe("Asleep$0.01/hsuspended or stopped");
    fireEvent.click(size);
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      sizeOption("2 vCPU · 4 GB", GROWS_LINE, "$0.14–$1.44/h"),
      sizeOption("4 vCPU · 8 GB", GROWS_LINE, "$0.26–$1.44/h"),
      sizeOption("8 vCPU · 16 GB", GROWS_LINE, "$0.52–$1.44/h"),
      sizeOption("8 vCPU · 32 GB", GROWS_LINE, "$0.73–$1.44/h"),
      sizeOption("16 vCPU · 32 GB", GROWS_LINE, "$1.03–$1.44/h"),
      sizeOption("16 vCPU · 64 GB", null, "$1.44/h"),
    ]);

    fireEvent.change(disk, { target: { value: "200" } });
    const larger = sizeOption("4 vCPU · 8 GB", GROWS_LINE, "$0.28–$1.47/h");
    expect(screen.getByRole("option", { name: larger })).toBeTruthy();
    expect(
      screen.getByRole("option", {
        name: sizeOption("16 vCPU · 64 GB", null, "$1.47/h"),
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: larger }));
    expect(disk.value).toBe("200");

    fireEvent.change(disk, { target: { value: "30" } });
    expect(disk.value).toBe("30");
    expect(costCell("Awake")).toContain("$0.26–$1.44/h");
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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
      name: sizeOption("2 vCPU · 4 GB", "80 GB disk", "$0.13/h"),
    });
    fireEvent.click(fixedOption);
    expect(size.textContent).toBe("2 vCPU · 4 GB");
    expect(diskField().value).toBe("80");
    expect(costCell("Awake")).toBe("Awake$0.13/h");
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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
      expect(option.textContent).toBe(
        sizeOption(
          "2 vCPU · 4 GB",
          growingFirst ? GROWS_LINE : "50 GB disk",
          "$0.10/h",
        ),
      );
      fireEvent.click(option);
      fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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
    expect(screen.getByText(GROWS_LINE)).toBeDefined();
    expect(costCell("Awake")).toContain("$0.14–$1.45/h");
    const disk = diskField();
    expect(disk.value).toBe("80");

    fireEvent.click(size);
    const initialOptions = screen.getAllByRole("option");
    const initialOptionLabels = initialOptions.map(
      (option) => option.textContent,
    );
    expect(initialOptions).toHaveLength(2);
    expect(new Set(initialOptionLabels).size).toBe(2);
    fireEvent.click(
      screen.getByRole("option", {
        name: sizeOption("2 vCPU · 4 GB", "50 GB disk", "$0.10/h"),
      }),
    );

    expect(diskField()).toBe(disk);
    expect(disk.disabled).toBe(true);
    expect(disk.value).toBe("50");
    expect(screen.getByText("Set by the size.")).toBeDefined();
    expect(costCell("Awake")).toBe("Awake$0.10/h");
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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
    fireEvent.click(screen.getByRole("option", { name: /Grows to/ }));
    expect(disk.disabled).toBe(false);
    expect(disk.value).toBe("80");
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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
    expect(screen.getByText(GROWS_LINE)).toBeDefined();
    const disk = diskField();
    expect(disk.value).toBe("80");
    fireEvent.click(size);
    fireEvent.click(
      screen.getByRole("option", {
        name: sizeOption("2 vCPU · 4 GB", "50 GB disk", "$0.10/h"),
      }),
    );
    expect(disk.disabled).toBe(true);
    expect(disk.value).toBe("50");
    expect(costCell("Awake")).toBe("Awake$0.10/h");

    fireEvent.click(size);

    const optionLabels = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(optionLabels).toHaveLength(2);
    expect(optionLabels[0]).toBe(
      sizeOption("2 vCPU · 4 GB", "50 GB disk", "$0.10/h"),
    );
    expect(optionLabels[1]).toContain(GROWS_LINE);

    fireEvent.click(screen.getByRole("option", { name: /Grows to/ }));
    expect(disk.value).toBe("80");
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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

    const disk = diskField();
    disk.focus();
    fireEvent.change(disk, { target: { value: "" } });
    fireEvent.change(disk, { target: { value: "20" } });
    expect(diskField()).toBe(disk);
    expect(disk.disabled).toBe(false);
    expect(document.activeElement).toBe(disk);
    expect(disk.value).toBe("20");
    fireEvent.change(disk, { target: { value: "200" } });
    expect(diskField()).toBe(disk);
    expect(document.activeElement).toBe(disk);
    expect(disk.value).toBe("200");

    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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

    const disk = diskField();
    fireEvent.change(disk, { target: { value: "20" } });
    fireEvent.blur(disk);
    expect(diskField()).toBe(disk);
    expect(disk.disabled).toBe(true);
    expect(disk.value).toBe("20");
    expect(screen.getByText("Set by the size.")).toBeDefined();
    expect(costCell("Awake")).toBe("Awake$0.22/h");
    fireEvent.click(screen.getByRole("button", { name: USE_THESE_SETTINGS }));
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

    const disk = diskField();
    expect(disk.value).toBe("50");
    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    expect(screen.getAllByRole("option")[0].textContent).toBe(
      sizeOption("2 vCPU · 4 GB", GROWS_LINE, "$0.14–$1.44/h"),
    );
  });

  it("keeps a chosen growing disk through a fixed rung and back", () => {
    state.catalogueInUse = mixedLadderCatalogue(50, 50);
    const onUseShape = vi.fn();
    renderSheet(onUseShape);

    const useShape = screen.getByRole("button", { name: USE_THESE_SETTINGS });
    const disk = diskField();
    fireEvent.change(disk, { target: { value: "30" } });
    fireEvent.blur(disk);
    expect(disk.value).toBe("30");
    expect(useShape.hasAttribute("disabled")).toBe(false);
    fireEvent.click(useShape);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 30 * GIB,
    });

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    fireEvent.click(screen.getByRole("option", { name: /4 vCPU · 8 GB/ }));
    expect(disk.disabled).toBe(true);
    expect(disk.value).toBe("50");
    expect(useShape.hasAttribute("disabled")).toBe(false);
    fireEvent.click(useShape);
    expect(onUseShape.mock.calls[1]?.[0]).toMatchObject({
      cpus: 4,
      memoryMb: 8 * GIB,
      diskMb: 50 * GIB,
    });

    fireEvent.click(screen.getByRole("combobox", { name: "Size" }));
    fireEvent.click(
      screen.getByRole("option", {
        name: sizeOption("2 vCPU · 4 GB", GROWS_LINE, "$0.13–$1.44/h"),
      }),
    );
    expect(disk.value).toBe("30");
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
    fireEvent.click(
      screen.getByRole("option", {
        name: sizeOption("2 vCPU · 4 GB", GROWS_LINE, "$0.14–$1.44/h"),
      }),
    );
    const disk = diskField();
    expect(disk.value).toBe("50");
    const useShape = screen.getByRole("button", { name: USE_THESE_SETTINGS });
    expect(useShape.hasAttribute("disabled")).toBe(false);
    fireEvent.click(useShape);
    expect(onUseShape.mock.calls[0]?.[0]).toMatchObject({
      cpus: 2,
      memoryMb: 4 * GIB,
      diskMb: 50 * GIB,
    });
  });
});
