import {
  approvedSettings,
  approvedVersionRead,
  editorView,
  installSandboxSetupHooks,
  openMenu,
  queryClient,
  saveButton,
  scriptText,
  state,
  typeScript,
  versionId,
} from "./sandbox-setup-boundary-test-support";
import {
  SettingsPage,
  environmentId,
} from "./sandbox-setup-settings-page-test-support";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MacSetupTask } from "../sandbox-setup-script-box";

installSandboxSetupHooks();
const previous = "aaaaaaaa-1111-4111-8111-111111111111";
const restored = "bbbbbbbb-1111-4111-8111-111111111111";
const setup = { enabled: true, turnOnCount: 0 };
const current = {
  ...approvedSettings.approved,
  script: "brew install cocoapods",
};
const older = {
  ...current,
  versionId: previous,
  approvedAt: "2026-11-27T12:00:00.000Z",
  approvalNumber: 2,
  approver: { ...current.approver, displayName: "Priya" },
};
const approval = {
  environmentId,
  versionId: restored,
  os: "macos",
  turnOnCount: 0,
  approvalNumber: 4,
};
const footer = "Saving is free. Setup time counts toward your booking.";
const restricted = "Only editors can see the script.";
const reply = (operation: string, body: unknown, status: number) =>
  state.accountResponses.set(operation, { status, body });
const calls = (name: string) =>
  state.accountCalls.filter(({ operation }) => operation === name);
function answer(id: string, readable: boolean) {
  const { version } = approvedVersionRead();
  const status = {
    versionId: id,
    os: "macos",
    state: "approved",
    replaced: id !== versionId,
    current: false,
    approver: older.approver,
    sender: null,
    discarder: null,
  };
  reply(
    "version",
    {
      setup,
      version: readable
        ? {
            ...version,
            ...status,
            content: {
              ...version.content,
              script: id === versionId ? current.script : "echo old",
              needsSecrets: true,
            },
          }
        : status,
    },
    200,
  );
}
function choose(name: string) {
  fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
}
async function show(options: {
  editor?: boolean;
  blank?: boolean;
  target?: MacSetupTask["target"];
}) {
  const {
    editor = true,
    blank = false,
    target = { kind: "sandbox", name: "ios-app" },
  } = options;
  answer(versionId, editor);
  reply("settings", { ...approvedSettings, approved: null }, 200);
  reply(
    "macos-settings",
    {
      ...approvedSettings,
      setup,
      canEdit: editor,
      approved: blank ? null : current,
      history: blank ? [] : [current, older],
    },
    200,
  );
  const open = vi.fn();
  render(
    <QueryClientProvider client={queryClient()}>
      <SettingsPage
        shown
        macTask={{ open, target }}
        onNewTask={{ linux: null, windows: null }}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole("tab", { name: "macOS" });
  choose("macOS");
  await screen.findByText(blank ? "Not set up" : /Saved .+, /);
  return open;
}
function script() {
  return screen.getByRole("textbox", { name: "Setup script (macOS)" });
}
function box() {
  return within(screen.getByRole("region", { name: "Setup script" }));
}
function history() {
  fireEvent.click(box().getByRole("button", { name: "History" }));
}
function pickPrevious(readable: boolean) {
  answer(previous, readable);
  fireEvent.click(box().getByRole("button", { name: /by Priya/ }));
}
describe("macOS Setup", () => {
  it.each([
    [{ kind: "book" }, "You see the price before you book a Mac."],
    [{ kind: "reuse" }, "Uses your booked Mac at no extra charge."],
    [{ kind: "sandbox", name: "ios-app" }, "Opens a new task on ios-app."],
  ] as const)(
    "shows just the chosen destination for %j in blank Setup",
    async (target, detail) => {
      const open = await show({ blank: true, target });
      expect(
        box().getByText(
          "macOS sandboxes start blank until an agent sets them up.",
        ),
      ).toBeTruthy();
      expect(box().getByText(detail)).toBeTruthy();
      fireEvent.click(
        box().getByRole("button", { name: "Set up with an agent" }),
      );
      expect(open).toHaveBeenCalledOnce();
      expect(state.rebuilds).toHaveLength(0);
    },
  );
  it("offers a named task without rebuilding an image", async () => {
    const open = await show({});
    const menu = openMenu(
      box().getByRole("button", { name: "More for the macOS script" }),
    );
    const items = within(menu).getAllByRole("menuitem");
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain("Opens a new task on ios-app");
    fireEvent.click(items[0]);
    expect(open).toHaveBeenCalledOnce();
  });
  it("keeps its own draft across platform switches and saves with the Mac base and secrets", async () => {
    await show({});
    await box().findByText(footer);
    const changed = "brew install fastlane";
    typeScript(script(), changed);
    choose("Linux");
    expect(screen.queryByText(footer)).toBeNull();
    choose("macOS");
    expect(scriptText(script())).toBe(changed);
    reply("edit", approval, 200);
    fireEvent.click(saveButton());
    await waitFor(() =>
      expect(calls("edit")).toEqual([
        {
          operation: "edit",
          method: "POST",
          body: {
            environmentId,
            os: "macos",
            baseVersionId: versionId,
            turnOnCount: 0,
            script: changed,
            needsSecrets: true,
          },
        },
      ]),
    );
    expect(state.rebuilds).toHaveLength(0);
  });
  it("keeps a rejected draft until discard and reload", async () => {
    await show({});
    await box().findByText(footer);
    reply("edit", { code: "setup_out_of_date" }, 409);
    typeScript(script(), "echo changed");
    fireEvent.click(saveButton());
    const discard = await box().findByRole("button", {
      name: "Discard and reload",
    });
    expect(scriptText(script())).toBe("echo changed");
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByText(footer)).toBeNull();
    fireEvent.click(discard);
    await waitFor(() => expect(scriptText(script())).toBe(current.script));
    expect(box().queryByText("Setup changed")).toBeNull();
  });
  it("restores only the chosen Mac version against the current approval without a build or lock", async () => {
    await show({});
    history();
    expect(box().queryByRole("tab", { name: /Builds/ })).toBeNull();
    expect(
      box().getByText(/New macOS sandboxes run this version/),
    ).toBeTruthy();
    expect(
      box().queryByRole("button", { name: "Use this version" }),
    ).toBeNull();
    pickPrevious(true);
    expect(
      box().getByText(
        "Saved by Priya. If you use this version, new macOS sandboxes will run it.",
      ),
    ).toBeTruthy();
    expect(box().getAllByText("Current")).toHaveLength(1);
    expect(calls("go-back-mac")).toHaveLength(0);
    reply("go-back-mac", approval, 200);
    const latest = {
      ...current,
      versionId: restored,
      approvalNumber: 4,
      approvedAt: "2026-11-29T00:00:00.000Z",
      script: "echo old",
    };
    reply(
      "macos-settings",
      {
        ...approvedSettings,
        setup,
        approved: latest,
        history: [latest, current, older],
      },
      200,
    );
    answer(restored, true);
    const use = box().getByRole("button", { name: "Use this version" });
    fireEvent.click(use);
    fireEvent.click(use);
    await waitFor(() =>
      expect(calls("go-back-mac")).toEqual([
        {
          operation: "go-back-mac",
          method: "POST",
          body: {
            environmentId,
            versionId: previous,
            baseVersionId: versionId,
            turnOnCount: 0,
          },
        },
      ]),
    );
    await box().findByText(/New macOS sandboxes run this version/);
    expect(
      box().queryByRole("button", { name: "Use this version" }),
    ).toBeNull();
    expect(state.selectedBuilds).toEqual([]);
    expect(box().queryByText(/image|credit|build/i)).toBeNull();
  });
  it.each([true, false])(
    "keeps a member's history read only with older content readable=%s",
    async (readable) => {
      await show({ editor: false });
      expect(editorView(script()).state.readOnly).toBe(true);
      expect(box().queryByRole("button", { name: /Save|More for/ })).toBeNull();
      history();
      expect(await box().findByText(restricted)).toBeTruthy();
      choose("Script");
      const saved = () =>
        box().findByRole("textbox", { name: "Saved script (macOS)" });
      expect(scriptText(await saved())).toBe(current.script);
      pickPrevious(readable);
      if (readable) {
        const old = await saved();
        expect(scriptText(old)).toBe("echo old");
        expect(editorView(old).state.readOnly).toBe(true);
      } else {
        expect(await box().findByText(restricted)).toBeTruthy();
        expect(box().queryByRole("textbox")).toBeNull();
        choose("Changes");
        expect(box().getByText(restricted)).toBeTruthy();
      }
      expect(box().getByText("Saved by Priya.")).toBeTruthy();
      expect(
        box().queryByRole("button", { name: "Use this version" }),
      ).toBeNull();
      expect(calls("go-back-mac")).toHaveLength(0);
    },
  );
  it("leaves the setup button off a member's blank script", async () => {
    await show({ blank: true, editor: false });
    expect(box().queryByRole("button")).toBeNull();
  });
});
