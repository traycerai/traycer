import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentConfigurationItem,
  EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { canonicalEnvOverrideKey } from "@traycer/protocol/host/environment/env-override-key";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { ConfigurationVariableEditor } from "@/components/settings/environment/configuration-variable-editor";
import { ConfigurationOsPicker } from "@/components/settings/environment/configuration-os-picker";
import { useConfigurationItemWrites } from "@/components/settings/environment/configuration-item-writes";
import { useConfigurationProviderItemsQuery } from "@/hooks/environment/team/use-provider-items-query";
import { useConfigurationVariablesQuery } from "@/hooks/environment/team/use-variables-query";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { PhoneTheme } from "@/components/settings/__tests__/phone-theme";
import {
  installPhoneViewport,
  restorePhoneViewport,
} from "@/components/settings/__tests__/phone-viewport";
import {
  authnAnswer,
  configurationItem,
  mountTeamPage,
  poolSource,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

afterEach(() => {
  cleanup();
  restorePhoneViewport();
  resetTeamPageHarness();
});

function VariableEditor(): ReactNode {
  const [os, setOs] = useState<EnvironmentOs>("any");
  const query = useConfigurationVariablesQuery();
  const writes = useConfigurationItemWrites(query, () => undefined);
  return (
    <>
      <ConfigurationOsPicker value={os} onChange={setOs} />
      <ConfigurationVariableEditor
        items={query.data ?? []}
        kind="variable"
        os={os}
        providerId={null}
        writes={writes}
        renderDetails={() => null}
      />
    </>
  );
}

function ControlledVariableEditor(): ReactNode {
  const [os, setOs] = useState<EnvironmentOs>("any");
  const [source, setSource] = useState(() => poolSource("editor"));
  return (
    <ConfigurationSourceContext.Provider value={source}>
      <button type="button" onClick={() => setSource(poolSource("viewer"))}>
        Set Viewer role
      </button>
      <ControlledVariableEditorContents os={os} onOsChange={setOs} />
    </ConfigurationSourceContext.Provider>
  );
}

function ControlledShellSettingsPanel(): ReactNode {
  const [source, setSource] = useState(() => poolSource("editor"));
  return (
    <ConfigurationSourceContext.Provider value={source}>
      <button type="button" onClick={() => setSource(poolSource("viewer"))}>
        Set Viewer role
      </button>
      <button type="button" onClick={() => setSource(poolSource("editor"))}>
        Set Editor role
      </button>
      <ShellSettingsPanel />
    </ConfigurationSourceContext.Provider>
  );
}

function ControlledVariableEditorContents(props: {
  readonly os: EnvironmentOs;
  readonly onOsChange: (os: EnvironmentOs) => void;
}): ReactNode {
  const query = useConfigurationVariablesQuery();
  const writes = useConfigurationItemWrites(query, () => undefined);
  return (
    <>
      <ConfigurationOsPicker value={props.os} onChange={props.onOsChange} />
      <ConfigurationVariableEditor
        items={query.data ?? []}
        kind="variable"
        os={props.os}
        providerId={null}
        writes={writes}
        renderDetails={() => null}
      />
    </>
  );
}

function ProviderVariableEditor(props: {
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const [os, setOs] = useState<EnvironmentOs>("any");
  const query = useConfigurationProviderItemsQuery();
  const writes = useConfigurationItemWrites(query, props.onOutcome);
  return (
    <>
      <ConfigurationOsPicker value={os} onChange={setOs} />
      <ConfigurationVariableEditor
        items={query.data ?? []}
        kind="env_override"
        os={os}
        providerId="claude"
        writes={writes}
        renderDetails={() => null}
      />
    </>
  );
}

function renderEditor(
  source: ConfigurationSource,
  handlers: Parameters<typeof mountTeamPage>[1],
) {
  const harness = mountTeamPage(source, handlers);
  render(
    <ConfigurationSourceContext.Provider value={source}>
      <VariableEditor />
    </ConfigurationSourceContext.Provider>,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

function renderProviderEditor(
  handlers: Parameters<typeof mountTeamPage>[1],
  onOutcome:
    | ((result: EnvironmentConfigurationItemWriteResponse) => void)
    | undefined,
) {
  const source = poolSource("editor");
  const harness = mountTeamPage(source, handlers);
  render(
    <ConfigurationSourceContext.Provider value={source}>
      <ProviderVariableEditor onOutcome={onOutcome ?? (() => undefined)} />
    </ConfigurationSourceContext.Provider>,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

describe("Variables and shells service variables", () => {
  it("lists service variables and saves an edited value at its listed revision", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "any",
      value: { value: "development" },
      revision: 6,
    });
    const harness = renderEditor(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [item] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 7,
      }),
    });
    const value = await screen.findByRole("textbox", {
      name: "Value for NODE_ENV",
    });
    expect(value).toHaveProperty("value", "development");
    expect(harness.paramsOf("environment.configuration.items")).toEqual(
      expect.arrayContaining([{ environmentId: "env-a" }]),
    );
    await userEvent.clear(value);
    await userEvent.type(value, "production");
    fireEvent.blur(value);

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 6,
          from: null,
        },
      ]);
    });
  });

  it("adds an unset for a name inherited from the host", async () => {
    const harness = renderEditor(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 1,
      }),
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(screen.getByLabelText("New variable name"), "FOO");
    await userEvent.click(screen.getByLabelText("New variable value action"));
    await userEvent.click(await screen.findByRole("option", { name: "Unset" }));
    expect(screen.getByLabelText("New variable value")).toHaveProperty(
      "disabled",
      true,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ key: "FOO", value: { value: null } }),
      ]);
    });
  });

  it("saves Unset as a mask even when the previous value was empty", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "GEMINI_API_KEY",
      os: "any",
      value: { value: "" },
      revision: 3,
    });
    const harness = renderEditor(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [item] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 4,
      }),
    });
    const action = await screen.findByRole("combobox", {
      name: "Value for GEMINI_API_KEY action",
    });
    await userEvent.click(action);
    await userEvent.click(await screen.findByRole("option", { name: "Unset" }));
    fireEvent.blur(action);
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "variable",
          key: "GEMINI_API_KEY",
          os: "any",
          value: { value: null },
          revision: 3,
          from: null,
        },
      ]);
    });
  });

  it("shows duplicate names with OS labels under All OSs and saves Linux to its own target", async () => {
    const linux = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "linux",
      value: { value: "linux-value" },
      revision: 3,
    });
    const windows = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "windows",
      value: { value: "windows-value" },
      revision: 8,
    });
    const harness = renderEditor(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [linux, windows] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 9,
      }),
    });
    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "All operating systems" }),
    );

    const names = await screen.findAllByRole("textbox", {
      name: "Name for NODE_ENV",
    });
    const rows = names.map((name) => name.closest("li"));
    expect(rows).toHaveLength(2);
    const linuxRow = rows[0];
    expect(linuxRow).not.toBeNull();
    if (linuxRow === null) throw new Error("Linux variable row is missing");
    const windowsRow = rows[1];
    expect(windowsRow).not.toBeNull();
    if (windowsRow === null) throw new Error("Windows variable row is missing");
    expect(within(linuxRow).getByText("Linux")).toBeTruthy();
    expect(within(windowsRow).getByText("Windows")).toBeTruthy();
    expect(
      within(linuxRow).getByRole("textbox", { name: "Value for NODE_ENV" }),
    ).toHaveProperty("value", "linux-value");
    expect(
      within(windowsRow).getByRole("textbox", { name: "Value for NODE_ENV" }),
    ).toHaveProperty("value", "windows-value");
    const linuxValue = within(linuxRow).getByRole("textbox", {
      name: "Value for NODE_ENV",
    });
    await userEvent.clear(linuxValue);
    await userEvent.type(linuxValue, "linux-updated");
    fireEvent.blur(linuxValue);
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "variable",
          key: "NODE_ENV",
          os: "linux",
          value: { value: "linux-updated" },
          revision: 3,
          from: null,
        },
      ]);
    });
  });

  it("saves a Windows variable to its Windows address", async () => {
    const windows = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "windows",
      value: { value: "windows-value" },
      revision: 8,
    });
    const harness = renderEditor(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [windows] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 9,
      }),
    });

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Windows" }),
    );
    const value = await screen.findByRole("textbox", {
      name: "Value for NODE_ENV",
    });
    await userEvent.clear(value);
    await userEvent.type(value, "windows-updated");
    fireEvent.blur(value);

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "variable",
          key: "NODE_ENV",
          os: "windows",
          value: { value: "windows-updated" },
          revision: 8,
          from: null,
        },
      ]);
    });
  });

  it("keeps a held Linux Add visible and retryable from Windows", async () => {
    const linux = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "linux",
      value: { value: "before" },
      revision: 8,
    });
    let items = [linux];
    let failReadback = false;
    let itemReads = 0;
    const puts: unknown[] = [];
    const writeGate = Promise.withResolvers<void>();
    const writeStarted = Promise.withResolvers<void>();
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => {
        itemReads += 1;
        if (failReadback) throw new Error("readback unavailable");
        return { items };
      },
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      async (request) => {
        puts.push(request.body);
        writeStarted.resolve();
        await writeGate.promise;
        items = [
          configurationItem({
            ...linux,
            value: { value: "after" },
            revision: 10,
          }),
        ];
        return authnAnswer(200, { item: null, replayed: false, revision: 10 });
      },
    );
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <ShellSettingsPanel />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    expect(screen.queryByText("Linux:")).toBeNull();
    await screen.findByRole("textbox", { name: "Value for NODE_ENV" });
    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: "Linux" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "NODE_ENV",
    );
    await userEvent.type(screen.getByLabelText("New variable value"), "after");
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await writeStarted.promise;

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "All operating systems" }),
    );
    await waitFor(() => {
      expect(screen.getAllByRole("status")).toHaveLength(1);
      expect(screen.getByRole("status").textContent).toContain(
        "NODE_ENV · Adding",
      );
    });
    expect(screen.queryByText("Linux:")).toBeNull();
    const linuxRow = screen.getByText("Linux").closest("li");
    expect(linuxRow).not.toBeNull();
    if (linuxRow === null) throw new Error("Linux variable row is missing");
    expect(within(linuxRow).getByRole("status").textContent).toContain(
      "NODE_ENV · Adding",
    );

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Windows" }),
    );
    const windowsAdd = await screen.findByRole("button", {
      name: "Add a variable",
    });
    expect(windowsAdd).toHaveProperty("disabled", true);
    const pendingLine = screen.getByText("Linux:").parentElement;
    expect(pendingLine).not.toBeNull();
    if (pendingLine === null) throw new Error("Linux save status is missing");
    expect(pendingLine.textContent).toContain("NODE_ENV · Adding");
    expect(within(pendingLine).getAllByRole("status")).toHaveLength(1);

    const cachedReadCount = itemReads;
    items = [];
    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "All operating systems" }),
    );
    await waitFor(() => {
      const linuxRow = screen.getByText("Linux").closest("li");
      expect(linuxRow).not.toBeNull();
      if (linuxRow === null) throw new Error("Cached Linux row is missing");
      expect(within(linuxRow).getByRole("status").textContent).toContain(
        "NODE_ENV · Adding",
      );
    });
    expect(itemReads).toBe(cachedReadCount);
    expect(screen.queryByText("Linux:")).toBeNull();

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Windows" }),
    );
    const windowsHeldLine = screen.getByText("Linux:").parentElement;
    expect(windowsHeldLine).not.toBeNull();
    if (windowsHeldLine === null)
      throw new Error("Linux save status disappeared before acceptance");
    expect(windowsHeldLine.textContent).toContain("NODE_ENV · Adding");

    failReadback = true;
    await act(async () => {
      writeGate.resolve();
      await waitFor(() => expect(itemReads).toBeGreaterThan(1));
    });
    await waitFor(() => {
      expect(windowsHeldLine.textContent).toContain(
        "Saved, but latest settings haven't refreshed.",
      );
      expect(
        within(windowsHeldLine).getByRole("button", { name: "Retry" }),
      ).toBeTruthy();
    });

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "All operating systems" }),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Value for NODE_ENV")).toHaveProperty(
        "value",
        "after",
      );
      expect(screen.queryByText("Linux:")).toBeNull();
      const refreshStatus = screen
        .getAllByRole("status")
        .find((status) =>
          status.textContent.includes(
            "Saved, but latest settings haven't refreshed.",
          ),
        );
      expect(refreshStatus).not.toBeUndefined();
      if (refreshStatus === undefined)
        throw new Error("The held Linux write refresh status is missing");
      expect(
        within(refreshStatus).getAllByRole("button", { name: "Retry" }),
      ).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(2);
    });

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Windows" }),
    );
    const windowsPendingLine = screen.getByText("Linux:").parentElement;
    expect(windowsPendingLine).not.toBeNull();
    if (windowsPendingLine === null)
      throw new Error("Linux retry status is missing on Windows");
    expect(windowsPendingLine.textContent).toContain(
      "Saved, but latest settings haven't refreshed.",
    );
    expect(
      within(windowsPendingLine).getByRole("button", { name: "Retry" }),
    ).toBeTruthy();
    const readsBeforeRetry = itemReads;
    failReadback = false;
    await userEvent.click(
      within(windowsPendingLine).getByRole("button", { name: "Retry" }),
    );
    await waitFor(() => expect(itemReads).toBeGreaterThan(readsBeforeRetry));
    await waitFor(() => expect(screen.queryByText("Linux:")).toBeNull());
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      key: "NODE_ENV",
      os: "linux",
      value: { value: "after" },
      revision: null,
    });
    expect(harness.paramsOf("environment.configuration.items")).toEqual(
      expect.arrayContaining([{ environmentId: "env-a" }]),
    );
  });

  it("saves an OS-specific value from a service variable's phone sheet", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "linux",
      value: { value: "linux-before" },
      revision: 4,
    });
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items: [item] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 5,
      }),
    });
    installPhoneViewport(639);
    render(
      <PhoneTheme>
        <ConfigurationSourceContext.Provider value={source}>
          <VariableEditor />
        </ConfigurationSourceContext.Provider>
      </PhoneTheme>,
      { wrapper: harness.Wrapper },
    );

    const preview = await screen.findByRole("button", {
      hidden: true,
      name: (accessibleName) =>
        accessibleName.includes("NODE_ENV") &&
        accessibleName.includes("linux-before"),
    });
    await userEvent.click(preview);
    const dialog = await screen.findByRole("dialog");
    const value = within(dialog).getByLabelText("Value for NODE_ENV");
    expect(value.tagName).toBe("TEXTAREA");
    await userEvent.clear(value);
    await userEvent.type(value, "linux-after");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Save for this team" }),
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "variable",
          key: "NODE_ENV",
          os: "linux",
          value: { value: "linux-after" },
          revision: 4,
          from: null,
        },
      ]);
    });
  });

  it("closes a phone sheet and blocks its actions when Editor becomes Viewer", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "any",
      value: { value: "development" },
      revision: 4,
    });
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items: [item] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 5,
      }),
      "environment.configuration.items.delete": () => ({
        outcome: "saved",
        revision: 5,
      }),
    });
    installPhoneViewport(639);
    render(
      <PhoneTheme>
        <ControlledVariableEditor />
      </PhoneTheme>,
      { wrapper: harness.Wrapper },
    );

    const preview = await screen.findByRole("button", {
      hidden: true,
      name: (accessibleName) =>
        accessibleName.includes("NODE_ENV") &&
        accessibleName.includes("development"),
    });
    await userEvent.click(preview);
    const dialog = await screen.findByRole("dialog");
    const save = within(dialog).getByRole("button", {
      name: "Save for this team",
    });
    const remove = within(dialog).getByRole("button", {
      name: "Remove NODE_ENV",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Set Viewer role", hidden: true }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(save);
    fireEvent.click(remove);
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual(
      [],
    );
  });

  it("keeps an unsubmitted Any OS add draft off another selected OS", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [] }),
    });
    render(<ControlledVariableEditor />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(screen.getByLabelText("New variable name"), "DRAFT");
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "draft-value",
    );

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: "Linux" }));

    expect(screen.getByLabelText("New variable name")).toHaveProperty(
      "value",
      "",
    );
    expect(screen.getByLabelText("New variable value")).toHaveProperty(
      "value",
      "",
    );
    expect(screen.queryByRole("region", { name: "DRAFT" })).toBeNull();
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
  });

  it("drops an old refused add draft after renaming and reading back the successful retry", async () => {
    let items: EnvironmentConfigurationItem[] = [];
    const puts: unknown[] = [];
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items }),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        if (puts.length === 1) throw new Error("write unavailable");
        items = [
          configurationItem({
            kind: "variable",
            key: "NEW_NAME",
            os: "any",
            value: { value: "draft-value" },
            revision: 2,
          }),
        ];
        return authnAnswer(200, { item: null, replayed: false, revision: 2 });
      },
    );
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <VariableEditor />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "OLD_NAME",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "draft-value",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await screen.findByRole("alert");
    await userEvent.clear(screen.getByLabelText("New variable name"));
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "NEW_NAME",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );

    await waitFor(() => {
      expect(screen.queryByLabelText("New variable name")).toBeNull();
      expect(screen.queryByRole("region", { name: "OLD_NAME" })).toBeNull();
      expect(
        screen.getByRole("textbox", { name: "Value for NEW_NAME" }),
      ).toHaveProperty("value", "draft-value");
    });
    expect(puts).toMatchObject([
      { key: "OLD_NAME", revision: null },
      { key: "NEW_NAME", revision: null },
    ]);
  });

  it("preserves a refused Add draft on a saved address while an unrelated Add saves", async () => {
    const saved = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "any",
      value: { value: "saved-value" },
      revision: 3,
    });
    let items = [saved];
    const puts: unknown[] = [];
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items }),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        if (puts.length === 1)
          return authnAnswer(409, {
            code: "revision_conflict",
            current: {
              kind: "variable",
              key: "NODE_ENV",
              os: "any",
              value: { value: "saved-value" },
              revision: 3,
              updatedAt: 2,
              writtenBy: { source: "live", hostId: null, hostName: null },
            },
          });
        items = [
          saved,
          configurationItem({
            kind: "variable",
            key: "UNRELATED",
            os: "any",
            value: { value: "other-value" },
            revision: 1,
          }),
        ];
        return authnAnswer(200, { item: null, replayed: false, revision: 1 });
      },
    );
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <VariableEditor />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "NODE_ENV",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "held-value",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );

    await screen.findByRole("textbox", { name: "Name for NODE_ENV" });
    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: "Value for NODE_ENV" }),
      ).toHaveProperty("value", "held-value");
    });
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "UNRELATED",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "other-value",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("textbox", { name: "Value for NODE_ENV" }),
      ).toHaveProperty("value", "held-value");
      expect(
        screen.getByRole("textbox", { name: "Value for UNRELATED" }),
      ).toHaveProperty("value", "other-value");
    });
    expect(puts).toMatchObject([
      { key: "NODE_ENV", os: "any", revision: null },
      { key: "UNRELATED", os: "any", revision: null },
    ]);
  });

  it("keeps two refused Adds through a blank cancel and pins the open draft as rows change", async () => {
    const firstSaved = configurationItem({
      kind: "variable",
      key: "FIRST_NAME",
      os: "any",
      value: { value: "service-first" },
      revision: 1,
    });
    let items: EnvironmentConfigurationItem[] = [];
    const puts: unknown[] = [];
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items }),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        if (puts.length === 1) {
          items = [firstSaved];
          return authnAnswer(409, {
            code: "revision_conflict",
            current: {
              kind: "variable",
              key: "FIRST_NAME",
              os: "any",
              value: { value: "service-first" },
              revision: 1,
              updatedAt: 2,
              writtenBy: { source: "live", hostId: null, hostName: null },
            },
          });
        }
        return authnAnswer(409, { code: "revision_conflict", current: null });
      },
    );
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <VariableEditor />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "FIRST_NAME",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "held-first",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Value for FIRST_NAME")).toHaveProperty(
        "value",
        "held-first",
      );
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "SECOND_NAME",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "held-second",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(puts).toHaveLength(2);
      expect(screen.getByLabelText("New variable name")).toHaveProperty(
        "value",
        "SECOND_NAME",
      );
    });
    expect(screen.getByLabelText("New variable value")).toHaveProperty(
      "value",
      "held-second",
    );

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: "Linux" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    expect(screen.getByLabelText("New variable name")).toHaveProperty(
      "value",
      "",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Discard variable" }),
    );
    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "All operating systems" }),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Value for FIRST_NAME")).toHaveProperty(
        "value",
        "held-first",
      );
      expect(screen.getByLabelText("New variable name")).toHaveProperty(
        "value",
        "SECOND_NAME",
      );
      expect(screen.getByLabelText("New variable value")).toHaveProperty(
        "value",
        "held-second",
      );
    });

    items = [];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    const selectedName = await screen.findByLabelText("New variable name");
    expect(selectedName).toHaveProperty("value", "SECOND_NAME");
    const selectedValue = screen.getByLabelText("New variable value");
    await userEvent.type(selectedValue, "-edited");
    expect(screen.getByLabelText("New variable name")).toHaveProperty(
      "value",
      "SECOND_NAME",
    );
    expect(screen.getByLabelText("New variable value")).toHaveProperty(
      "value",
      "held-second-edited",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Discard variable" }),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("New variable name")).toHaveProperty(
        "value",
        "FIRST_NAME",
      );
      expect(screen.getByLabelText("New variable value")).toHaveProperty(
        "value",
        "held-first",
      );
    });
    expect(screen.queryByLabelText("Value for FIRST_NAME")).toBeNull();
    expect(puts).toMatchObject([
      { key: "FIRST_NAME", os: "any", revision: null },
      { key: "SECOND_NAME", os: "any", revision: null },
    ]);
  });

  it("does not replace or discard a fresh Add when its held address becomes available", async () => {
    const saved = configurationItem({
      kind: "variable",
      key: "HELD_NAME",
      os: "any",
      value: { value: "service-value" },
      revision: 1,
    });
    let items: EnvironmentConfigurationItem[] = [];
    const puts: unknown[] = [];
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items }),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        if (puts.length === 1) {
          items = [saved];
          return authnAnswer(409, {
            code: "revision_conflict",
            current: {
              kind: "variable",
              key: "HELD_NAME",
              os: "any",
              value: { value: "service-value" },
              revision: 1,
              updatedAt: 2,
              writtenBy: { source: "live", hostId: null, hostName: null },
            },
          });
        }
        return authnAnswer(409, { code: "revision_conflict", current: null });
      },
    );
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <VariableEditor />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "HELD_NAME",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "held-value",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(screen.getByLabelText("Value for HELD_NAME")).toHaveProperty(
        "value",
        "held-value",
      );
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "FRESH_NAME",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "fresh-value",
    );
    items = [];
    await act(async () => {
      await harness.queryClient.refetchQueries();
    });
    expect(screen.getByLabelText("New variable name")).toHaveProperty(
      "value",
      "FRESH_NAME",
    );
    expect(screen.getByLabelText("New variable value")).toHaveProperty(
      "value",
      "fresh-value",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(puts).toHaveLength(2);
      expect(screen.getByLabelText("New variable name")).toHaveProperty(
        "value",
        "FRESH_NAME",
      );
      expect(screen.getByLabelText("New variable value")).toHaveProperty(
        "value",
        "fresh-value",
      );
    });

    const discardRefusedFreshAdd = screen.getByRole("button", {
      name: "Discard variable",
    });
    await waitFor(() =>
      expect(discardRefusedFreshAdd).toHaveProperty("disabled", false),
    );
    await userEvent.click(discardRefusedFreshAdd);
    await waitFor(() => {
      expect(screen.getByLabelText("New variable name")).toHaveProperty(
        "value",
        "HELD_NAME",
      );
      expect(screen.getByLabelText("New variable value")).toHaveProperty(
        "value",
        "held-value",
      );
    });
    expect(puts).toMatchObject([
      { key: "HELD_NAME", os: "any", revision: null },
      { key: "FRESH_NAME", os: "any", revision: null },
    ]);
  });

  it("keeps an edited refused Add value when switching OS away from and back to its held address", async () => {
    const puts: unknown[] = [];
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items: [] }),
    });
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/items/variable",
      (request) => {
        puts.push(request.body);
        return authnAnswer(409, { code: "revision_conflict", current: null });
      },
    );
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <VariableEditor />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    await userEvent.type(
      screen.getByLabelText("New variable name"),
      "HELD_NAME",
    );
    await userEvent.type(
      screen.getByLabelText("New variable value"),
      "initial-value",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply variable" }),
    );

    const name = await screen.findByLabelText("New variable name");
    fireEvent.change(name, { target: { value: "EDITED_NAME" } });
    const value = screen.getByLabelText("New variable value");
    await userEvent.clear(value);
    await userEvent.type(value, "edited-value");
    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: "Linux" }));
    expect(screen.queryByLabelText("New variable value")).toBeNull();

    await userEvent.click(
      screen.getByRole("combobox", { name: "Operating system" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "All operating systems" }),
    );

    expect(await screen.findByLabelText("New variable name")).toHaveProperty(
      "value",
      "HELD_NAME",
    );
    expect(screen.getByLabelText("New variable value")).toHaveProperty(
      "value",
      "edited-value",
    );
    expect(puts).toHaveLength(1);
  });

  it("keeps a phone Remove sheet open while waiting and places refusal feedback inside it", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "NODE_ENV",
      os: "any",
      value: { value: "development" },
      revision: 4,
    });
    let rejectDelete: ((reason: Error) => void) | undefined;
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items: [item] }),
    });
    harness.cloudResponses.set(
      "DELETE /api/v3/environments/env-a/items/variable",
      () =>
        new Promise((_resolve, reject) => {
          rejectDelete = reject;
        }),
    );
    installPhoneViewport(639);
    render(
      <PhoneTheme>
        <ConfigurationSourceContext.Provider value={source}>
          <VariableEditor />
        </ConfigurationSourceContext.Provider>
      </PhoneTheme>,
      { wrapper: harness.Wrapper },
    );
    const preview = await screen.findByRole("button", {
      hidden: true,
      name: (accessibleName) =>
        accessibleName.includes("NODE_ENV") &&
        accessibleName.includes("development"),
    });
    await userEvent.click(preview);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove NODE_ENV" }),
    );

    expect(await within(dialog).findByText(/Removing/)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);
    const rejectHeldDelete = rejectDelete;
    if (rejectHeldDelete === undefined)
      throw new Error("The phone Remove request was not held");
    const feedback = within(dialog).findByRole("alert");
    act(() => rejectHeldDelete(new Error("delete refused")));

    const alert = await feedback;
    expect(alert.textContent).not.toBe("");
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      harness.cloudRequests.filter(
        (request) =>
          request.method === "DELETE" &&
          new URL(request.url).pathname ===
            "/api/v3/environments/env-a/items/variable",
      ),
    ).toEqual([
      expect.objectContaining({
        body: { key: "NODE_ENV", os: "any", revision: 4, upload: null },
      }),
    ]);
  });

  it("saves a provider variable beneath its provider key at the listed revision", async () => {
    const item = configurationItem({
      kind: "env_override",
      key: "claude:ANTHROPIC_BASE_URL",
      os: "any",
      value: { value: "https://old.example" },
      revision: 7,
    });
    const harness = renderProviderEditor(
      {
        "environment.configuration.items": () => ({ items: [item] }),
        "environment.configuration.items.put": () => ({
          outcome: "saved",
          revision: 8,
        }),
      },
      undefined,
    );

    const value = await screen.findByRole("textbox", {
      name: "Value for ANTHROPIC_BASE_URL",
    });
    await userEvent.clear(value);
    await userEvent.type(value, "https://new.example");
    fireEvent.blur(value);

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "env_override",
          key: "claude:ANTHROPIC_BASE_URL",
          os: "any",
          value: { value: "https://new.example" },
          revision: 7,
          from: null,
        },
      ]);
    });
  });

  describe("a Claude Code variable under the old claude-code key form", () => {
    const BASE_URL = "ANTHROPIC_BASE_URL";
    const canonicalRow = configurationItem({
      kind: "env_override",
      key: `claude:${BASE_URL}`,
      os: "any",
      value: { value: "https://shadowed.example" },
      revision: 4,
    });
    const oldFormRow = configurationItem({
      kind: "env_override",
      key: `claude-code:${BASE_URL}`,
      os: "any",
      value: { value: "https://winner.example" },
      revision: 9,
    });

    it("shows an old-form variable once and edits it at its stored key and revision", async () => {
      const harness = renderProviderEditor(
        {
          "environment.configuration.items": () => ({ items: [oldFormRow] }),
          "environment.configuration.items.put": () => ({
            outcome: "saved",
            revision: 10,
          }),
        },
        undefined,
      );

      const value = await screen.findByRole("textbox", {
        name: `Value for ${BASE_URL}`,
      });
      await userEvent.clear(value);
      await userEvent.type(value, "https://new.example");
      fireEvent.blur(value);

      await waitFor(() => {
        expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
          [
            expect.objectContaining({
              key: `claude-code:${BASE_URL}`,
              revision: 9,
              value: { value: "https://new.example" },
            }),
          ],
        );
      });
    });

    it("shows both key forms at one OS once, as the higher revision, and edits that row", async () => {
      const harness = renderProviderEditor(
        {
          "environment.configuration.items": () => ({
            items: [canonicalRow, oldFormRow],
          }),
          "environment.configuration.items.put": () => ({
            outcome: "saved",
            revision: 10,
          }),
        },
        undefined,
      );

      const value = await screen.findByRole("textbox", {
        name: `Value for ${BASE_URL}`,
      });
      expect(value).toHaveProperty("value", "https://winner.example");
      await userEvent.clear(value);
      await userEvent.type(value, "https://new.example");
      fireEvent.blur(value);

      await waitFor(() => {
        expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
          [
            expect.objectContaining({
              key: `claude-code:${BASE_URL}`,
              revision: 9,
            }),
          ],
        );
      });
    });

    it("sends one delete for the winning row when both key forms exist", async () => {
      let items = [canonicalRow, oldFormRow];
      const harness = renderProviderEditor(
        {
          "environment.configuration.items": () => ({ items }),
          "environment.configuration.items.delete": (params) => {
            const target = canonicalEnvOverrideKey(params.key);
            items = items.filter(
              (item) => canonicalEnvOverrideKey(item.key) !== target,
            );
            return { outcome: "saved", revision: 10 };
          },
        },
        undefined,
      );

      await userEvent.click(
        await screen.findByRole("button", { name: `Remove ${BASE_URL}` }),
      );

      await waitFor(() => {
        expect(
          screen.queryByRole("textbox", { name: `Value for ${BASE_URL}` }),
        ).toBeNull();
      });
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toEqual([
        expect.objectContaining({
          key: `claude-code:${BASE_URL}`,
          os: "any",
          revision: 9,
        }),
      ]);
      expect(items).toEqual([]);
    });

    it("refuses adding a Claude Code variable already present under the old form at the same OS and attaches the draft to it", async () => {
      const existingRow = configurationItem({
        kind: "env_override",
        key: `claude-code:${BASE_URL}`,
        os: "any",
        value: { value: "https://old.example" },
        revision: 7,
      });
      let items = [existingRow];
      const onOutcome =
        vi.fn<(result: EnvironmentConfigurationItemWriteResponse) => void>();
      const harness = renderProviderEditor(
        {
          "environment.configuration.items": () => ({ items }),
          "environment.configuration.items.put": (params) => {
            items = [{ ...existingRow, value: params.value, revision: 8 }];
            return { outcome: "saved", revision: 8 };
          },
        },
        onOutcome,
      );

      await userEvent.click(
        await screen.findByRole("button", { name: "Add a variable" }),
      );
      await userEvent.type(
        screen.getByLabelText("New variable name"),
        BASE_URL,
      );
      await userEvent.type(
        screen.getByLabelText("New variable value"),
        "https://draft.example",
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Apply variable" }),
      );

      expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
        [],
      );
      expect(onOutcome).toHaveBeenCalledExactlyOnceWith({
        outcome: "conflict",
        current: {
          revision: 7,
          changedBy: null,
          changedAt: existingRow.updatedAt,
        },
        refusedAt: "key",
      });
      expect(screen.queryByLabelText("New variable name")).toBeNull();
      const rowValue = screen.getByRole("textbox", {
        name: `Value for ${BASE_URL}`,
      });
      expect(rowValue).toHaveProperty("value", "https://draft.example");

      fireEvent.blur(rowValue);

      await waitFor(() => {
        expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
          [
            {
              environmentId: "env-a",
              kind: "env_override",
              key: `claude-code:${BASE_URL}`,
              os: "any",
              value: { value: "https://draft.example" },
              revision: 7,
              from: null,
            },
          ],
        );
      });
    });

    it("attaches the refusal draft to the visible old-form winner when both forms exist", async () => {
      const onOutcome =
        vi.fn<(result: EnvironmentConfigurationItemWriteResponse) => void>();
      const harness = renderProviderEditor(
        {
          "environment.configuration.items": () => ({
            items: [canonicalRow, oldFormRow],
          }),
        },
        onOutcome,
      );

      await userEvent.click(
        await screen.findByRole("button", { name: "Add a variable" }),
      );
      await userEvent.type(
        screen.getByLabelText("New variable name"),
        BASE_URL,
      );
      await userEvent.type(
        screen.getByLabelText("New variable value"),
        "https://draft.example",
      );
      const readsBefore = harness.paramsOf(
        "environment.configuration.items",
      ).length;
      await userEvent.click(
        screen.getByRole("button", { name: "Apply variable" }),
      );

      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.items").length,
        ).toBeGreaterThan(readsBefore);
      });
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
        [],
      );
      expect(onOutcome).toHaveBeenCalledExactlyOnceWith({
        outcome: "conflict",
        current: {
          revision: 9,
          changedBy: null,
          changedAt: oldFormRow.updatedAt,
        },
        refusedAt: "key",
      });
      expect(
        screen.getByRole("textbox", { name: `Value for ${BASE_URL}` }),
      ).toHaveProperty("value", "https://draft.example");
    });

    it("keeps a failed edit on screen when a later save under the other form takes over, then sends it there once told", async () => {
      const edited = configurationItem({
        kind: "env_override",
        key: `claude-code:${BASE_URL}`,
        os: "any",
        value: { value: "https://old.example" },
        revision: 4,
      });
      const later = configurationItem({
        kind: "env_override",
        key: `claude:${BASE_URL}`,
        os: "any",
        value: { value: "https://later.example" },
        revision: 5,
      });
      const alsoLater = configurationItem({
        kind: "env_override",
        key: "claude:ALSO_LATER",
        os: "any",
        value: { value: "yes" },
        revision: 5,
      });
      let items = [edited];
      const puts: unknown[] = [];
      const onOutcome =
        vi.fn<(result: EnvironmentConfigurationItemWriteResponse) => void>();
      const harness = renderProviderEditor(
        { "environment.configuration.items": () => ({ items }) },
        onOutcome,
      );
      harness.cloudResponses.set(
        "PUT /api/v3/environments/env-a/items/env_override",
        (request) => {
          puts.push(request.body);
          if (puts.length > 1) {
            return authnAnswer(200, {
              item: null,
              replayed: false,
              revision: 6,
            });
          }
          items = [edited, later, alsoLater];
          return authnAnswer(500, { code: "internal" });
        },
      );
      const valueInput = (): HTMLElement =>
        screen.getByRole("textbox", { name: `Value for ${BASE_URL}` });

      await screen.findByRole("textbox", { name: `Value for ${BASE_URL}` });
      fireEvent.change(valueInput(), {
        target: { value: "https://draft.example" },
      });
      fireEvent.blur(valueInput());
      await waitFor(() => expect(puts).toHaveLength(1));
      await harness.queryClient.refetchQueries();
      await screen.findByRole("textbox", { name: "Value for ALSO_LATER" });

      expect(valueInput()).toHaveProperty("value", "https://draft.example");
      expect(
        screen.getAllByRole("textbox", { name: `Value for ${BASE_URL}` }),
      ).toHaveLength(1);

      fireEvent.blur(valueInput());
      await waitFor(() =>
        expect(onOutcome).toHaveBeenCalledExactlyOnceWith({
          outcome: "conflict",
          current: {
            revision: 5,
            changedBy: null,
            changedAt: later.updatedAt,
          },
          refusedAt: "key",
        }),
      );
      expect(puts).toHaveLength(1);
      expect(valueInput()).toHaveProperty("value", "https://draft.example");

      fireEvent.blur(valueInput());
      await waitFor(() => expect(puts).toHaveLength(2));
      expect(puts).toMatchObject([
        { key: `claude-code:${BASE_URL}`, revision: 4 },
        {
          key: `claude:${BASE_URL}`,
          revision: 5,
          value: { value: "https://draft.example" },
        },
      ]);
    });

    it("allows adding the same Claude Code variable name at a different OS under claude:", async () => {
      const existingRow = configurationItem({
        kind: "env_override",
        key: `claude-code:${BASE_URL}`,
        os: "any",
        value: { value: "https://any.example" },
        revision: 7,
      });
      const onOutcome =
        vi.fn<(result: EnvironmentConfigurationItemWriteResponse) => void>();
      const harness = renderProviderEditor(
        {
          "environment.configuration.items": () => ({ items: [existingRow] }),
          "environment.configuration.items.put": () => ({
            outcome: "saved",
            revision: 8,
          }),
        },
        onOutcome,
      );

      await screen.findByRole("textbox", { name: `Value for ${BASE_URL}` });
      await userEvent.click(
        screen.getByRole("combobox", { name: "Operating system" }),
      );
      await userEvent.click(
        await screen.findByRole("option", { name: "Linux" }),
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "Add a variable" }),
      );
      await userEvent.type(
        screen.getByLabelText("New variable name"),
        BASE_URL,
      );
      await userEvent.type(
        screen.getByLabelText("New variable value"),
        "https://linux.example",
      );
      await userEvent.click(
        screen.getByRole("button", { name: "Apply variable" }),
      );

      await waitFor(() => {
        expect(harness.paramsOf("environment.configuration.items.put")).toEqual(
          [
            {
              environmentId: "env-a",
              kind: "env_override",
              key: `claude:${BASE_URL}`,
              os: "linux",
              value: { value: "https://linux.example" },
              revision: null,
              from: null,
            },
          ],
        );
      });
      expect(onOutcome).toHaveBeenCalledWith({
        outcome: "saved",
        revision: 8,
        refusedAt: null,
      });
    });
  });

  it("locks the Name input on saved variables while keeping new draft row names editable", async () => {
    const item = configurationItem({
      kind: "variable",
      key: "OLD_NAME",
      os: "any",
      value: { value: "keep-me" },
      revision: 4,
    });
    const harness = renderEditor(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [item] }),
    });
    const name = await screen.findByRole("textbox", {
      name: "Name for OLD_NAME",
    });
    expect(name).toHaveProperty("disabled", true);
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);

    await userEvent.click(
      screen.getByRole("button", { name: "Add a variable" }),
    );
    const draftName = screen.getByRole("textbox", {
      name: "New variable name",
    });
    expect(draftName).toHaveProperty("disabled", false);
  });

  it("shows a Viewer the listed value without variable write controls", async () => {
    renderEditor(poolSource("viewer"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "variable",
            key: "NODE_ENV",
            os: "any",
            value: { value: "production" },
            revision: 2,
          }),
        ],
      }),
    });

    expect(await screen.findByText("production")).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "Value for NODE_ENV" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a variable" })).toBeNull();
  });

  it("shows a saved key-shaped value as text", async () => {
    const keyLikeValue = "sk-ant-fixture1234567890example";
    const harness = renderEditor(poolSource("editor"), {
      "environment.configuration.items": () => ({
        items: [
          configurationItem({
            kind: "variable",
            key: "ANTHROPIC_API_KEY",
            os: "any",
            value: { value: keyLikeValue },
            revision: 1,
          }),
        ],
      }),
    });

    const value = await screen.findByRole("textbox", {
      name: "Value for ANTHROPIC_API_KEY",
    });
    expect(value).toHaveProperty("value", keyLikeValue);
    await userEvent.clear(value);
    await userEvent.type(value, `${keyLikeValue}-updated`);
    fireEvent.blur(value);
    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "variable",
          key: "ANTHROPIC_API_KEY",
          os: "any",
          value: { value: `${keyLikeValue}-updated` },
          revision: 1,
          from: null,
        },
      ]);
    });
  });

  it("saves a service shell without calling either host shell setter", async () => {
    const shell = configurationItem({
      kind: "shell",
      key: "shell",
      os: "any",
      value: { path: "/bin/zsh", args: [] },
      revision: 2,
    });
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items: [shell] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 3,
      }),
    });
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <ShellSettingsPanel />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    const shellPath = await screen.findByRole("textbox", {
      name: "Shell path",
    });
    fireEvent.change(shellPath, { target: { value: "/bin/fish" } });
    await userEvent.click(
      screen.getByRole("button", { name: "Save for this team" }),
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "shell",
          key: "shell",
          os: "any",
          value: { path: "/bin/fish", args: [] },
          revision: 2,
          from: null,
        },
      ]);
    });
    expect(harness.paramsOf("config.env.set")).toEqual([]);
    expect(harness.paramsOf("config.shell.set")).toEqual([]);
  });

  it("shows saved shell settings while read-only and restores the unsaved draft when editing returns", async () => {
    const shell = configurationItem({
      kind: "shell",
      key: "shell",
      os: "any",
      value: { path: "/bin/zsh", args: ["-l"] },
      revision: 2,
    });
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.configuration.items": () => ({ items: [shell] }),
    });
    render(<ControlledShellSettingsPanel />, { wrapper: harness.Wrapper });

    const shellPath = await screen.findByRole("textbox", {
      name: "Shell path",
    });
    fireEvent.change(shellPath, { target: { value: "/bin/fish" } });
    await userEvent.click(screen.getByRole("button", { name: "＋ flag" }));
    const newFlag = screen.getByRole("textbox", { name: "New shell flag" });
    await userEvent.type(newFlag, "--norc");
    await userEvent.keyboard("{Enter}");
    expect(screen.getByText("--norc")).toBeTruthy();

    await userEvent.click(
      screen.getByRole("button", { name: "Set Viewer role" }),
    );
    expect(await screen.findByText("/bin/zsh -l")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Shell path" })).toBeNull();
    expect(screen.queryByText("--norc")).toBeNull();

    await userEvent.click(
      screen.getByRole("button", { name: "Set Editor role" }),
    );
    const restoredPath = await screen.findByRole("textbox", {
      name: "Shell path",
    });
    expect(restoredPath).toHaveProperty("value", "/bin/fish");
    expect(screen.getByText("--norc")).toBeTruthy();
    expect(screen.getByText("-l")).toBeTruthy();
    expect(harness.paramsOf("environment.configuration.items.put")).toEqual([]);
  });

  it("saves a shell from the empty service state at a create address", async () => {
    const source = poolSource("editor");
    const harness = mountTeamPage(source, {
      "environment.configuration.items": () => ({ items: [] }),
      "environment.configuration.items.put": () => ({
        outcome: "saved",
        revision: 1,
      }),
    });
    render(
      <ConfigurationSourceContext.Provider value={source}>
        <ShellSettingsPanel />
      </ConfigurationSourceContext.Provider>,
      { wrapper: harness.Wrapper },
    );

    const shellPath = await screen.findByRole("textbox", {
      name: "Shell path",
    });
    expect(shellPath).toHaveProperty("value", "");
    expect(
      screen.getByRole("button", { name: "Save for this team" }),
    ).toHaveProperty("disabled", true);
    fireEvent.change(shellPath, { target: { value: "/bin/fish" } });
    await userEvent.click(
      screen.getByRole("button", { name: "Save for this team" }),
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        {
          environmentId: "env-a",
          kind: "shell",
          key: "shell",
          os: "any",
          value: { path: "/bin/fish", args: [] },
          revision: null,
          from: null,
        },
      ]);
    });
    expect(harness.paramsOf("config.env.set")).toEqual([]);
    expect(harness.paramsOf("config.shell.set")).toEqual([]);
  });
});
