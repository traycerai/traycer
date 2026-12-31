import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createAppQueryClient } from "@/lib/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  IRunnerHost,
  TraycerDetectedShell,
  TraycerShellProbeResult,
} from "@traycer-clients/shared/platform/runner-host";
import {
  MockRunnerHost,
  MockTraycerCli,
} from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ShellProgramCombobox } from "@/components/settings/panels/shell/shell-program-combobox";
import { bridgeShellProbeSource } from "@/components/settings/panels/shell/use-bridge-shell-config-controller";

// Spy on the toast boundary so a Browse rejection can be asserted to route
// through it (and NOT surface as an unhandled promise rejection).
const toastSpy = vi.fn();
vi.mock("@/lib/runner-error-toast", () => ({
  toastFromRunnerError: (error: unknown, fallback: string): void => {
    toastSpy(error, fallback);
  },
}));

afterEach(() => {
  cleanup();
  toastSpy.mockReset();
});

const ZSH: TraycerDetectedShell = {
  name: "zsh",
  path: "/bin/zsh",
  isDefault: true,
  source: "detected",
  missing: false,
};

function makeHost(configure: ((cli: MockTraycerCli) => void) | undefined): {
  readonly host: IRunnerHost;
  readonly cli: MockTraycerCli;
} {
  const cli = new MockTraycerCli();
  configure?.(cli);
  const host = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: cli,
  });
  return { host, cli };
}

function renderCombobox(props: {
  readonly onAdd: ((path: string) => void) | undefined;
  readonly configure: ((cli: MockTraycerCli) => void) | undefined;
}) {
  const { host, cli } = makeHost(props.configure);
  const queryClient = createAppQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={host}>
        <ShellProgramCombobox
          value="/bin/zsh"
          synthesised={false}
          shells={[ZSH]}
          probeSource={bridgeShellProbeSource(cli)}
          disabled={false}
          onSelect={() => undefined}
          onAdd={props.onAdd ?? (() => undefined)}
          onRemove={() => undefined}
          onUseSystemDefault={() => undefined}
          onRefresh={() => undefined}
          refreshing={false}
        />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  return cli;
}

function openPopover(): void {
  fireEvent.click(screen.getAllByRole("button")[0]);
}

describe("adversarial: Add-a-shell race conditions", () => {
  it("does not add on Enter pressed before the probe has resolved (pre-debounce)", () => {
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        cli.probeFs = new Map([["/usr/local/bin/nu", true]]);
      },
    });
    openPopover();
    const input = screen.getByRole("textbox", { name: "Add a shell by path" });
    // Type a valid path and immediately hit Enter, before the 250ms debounce +
    // probe can mark it green. `canAdd` must still be false.
    fireEvent.change(input, { target: { value: "/usr/local/bin/nu" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAdd).not.toHaveBeenCalled();
    // The ⏎ button is disabled until a fresh green probe.
    const addButton = screen.getByRole("button", { name: "Add this shell" });
    expect(addButton).toHaveProperty("disabled", true);
  });

  it("does not add the previous path's green probe after the input changes to a new path", async () => {
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        // A is executable; B exists but is not executable.
        cli.probeFs = new Map([
          ["/usr/local/bin/nu", true],
          ["/etc/hosts", false],
        ]);
      },
    });
    openPopover();
    const input = screen.getByRole("textbox", { name: "Add a shell by path" });

    // A goes green.
    fireEvent.change(input, { target: { value: "/usr/local/bin/nu" } });
    await screen.findByText("✓ found · executable");

    // Quickly switch to B and press Enter before B's probe resolves. The guard
    // The old probe cannot authorize the new value, so
    // neither A (no longer in the input) nor B (unproven) may be added.
    fireEvent.change(input, { target: { value: "/etc/hosts" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("Browse of a non-executable file leaves it in the input (amber) and does not add", async () => {
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        cli.pickedProgramFile = "/etc/hosts";
        cli.probeFs = new Map([["/etc/hosts", false]]);
      },
    });
    openPopover();
    fireEvent.click(await screen.findByText("Browse…"));
    // The path lands in the input, the amber "not executable" hint shows, and
    // nothing is added.
    await screen.findByText("found, but not executable");
    expect(onAdd).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: "Add a shell by path" });
    expect((input as HTMLInputElement).value).toBe("/etc/hosts");
  });

  it("does not report a cancelled Browse probe when typing another path", async () => {
    const picked = Promise.withResolvers<TraycerShellProbeResult>();
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        cli.pickedProgramFile = "/opt/picked";
        cli.probeFs = new Map([["/opt/typed", true]]);
        vi.spyOn(cli, "shellProbe").mockReturnValueOnce(picked.promise);
      },
    });
    openPopover();
    fireEvent.click(await screen.findByText("Browse…"));
    const input = await screen.findByDisplayValue("/opt/picked");
    fireEvent.change(input, { target: { value: "/opt/typed" } });
    picked.resolve({ exists: true, executable: true });
    await screen.findByText("✓ found · executable");
    expect(toastSpy).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("Browse rejection routes through the toast boundary with no unhandled rejection", async () => {
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        cli.pickShellProgramFile = () =>
          Promise.reject(new Error("dialog exploded"));
      },
    });
    openPopover();
    fireEvent.click(await screen.findByText("Browse…"));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledTimes(1));
    expect(toastSpy.mock.calls[0]?.[1]).toBe("Failed to browse for a shell");
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("Browse of an executable file adds it outright", async () => {
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        cli.pickedProgramFile = "/usr/local/bin/nu";
        cli.probeFs = new Map([["/usr/local/bin/nu", true]]);
      },
    });
    openPopover();
    fireEvent.click(await screen.findByText("Browse…"));
    await waitFor(() =>
      expect(onAdd).toHaveBeenCalledWith("/usr/local/bin/nu"),
    );
  });

  it("re-probes a path that became executable after its first Browse", async () => {
    const onAdd = vi.fn();
    const files = new Map<string, boolean>();
    const cli = renderCombobox({
      onAdd,
      configure: (instance) => {
        instance.pickedProgramFile = "/opt/new-shell";
        instance.probeFs = files;
      },
    });
    const probe = vi.spyOn(cli, "shellProbe");
    openPopover();
    fireEvent.click(await screen.findByText("Browse…"));
    await screen.findByText("not found on this computer");
    expect(probe).toHaveBeenCalledTimes(1);

    files.set("/opt/new-shell", true);
    fireEvent.click(screen.getByText("Browse…"));

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("/opt/new-shell"));
  });

  it("checks a newly installed shell after clearing and immediately pasting the same path", async () => {
    const files = new Map<string, boolean>();
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        cli.probeFs = files;
      },
    });
    openPopover();
    const input = screen.getByRole("textbox", { name: "Add a shell by path" });
    const path = "/opt/new-shell";
    fireEvent.change(input, { target: { value: path } });
    await screen.findByText("not found on this computer");
    files.set(path, true);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: path } });
    await screen.findByText("✓ found · executable");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAdd).toHaveBeenCalledWith(path);
  });

  it("does not add when the probe reports the path is missing entirely", async () => {
    const onAdd = vi.fn();
    renderCombobox({
      onAdd,
      configure: (cli) => {
        cli.probeFs = new Map(); // nothing exists
      },
    });
    openPopover();
    const input = screen.getByRole("textbox", { name: "Add a shell by path" });
    fireEvent.change(input, { target: { value: "/does/not/exist" } });
    await screen.findByText("not found on this computer");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAdd).not.toHaveBeenCalled();
  });
});
