import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { press, settled } from "./environment-connectors-plain-row-support";
import {
  declaredServer,
  hostMcpServer,
  negotiateMethods,
} from "./mcp-skills-test-support";
import {
  controlTeamSignIn,
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";

type ToolToggles = Record<string, Record<string, boolean>>;
type ItemPutHandler = NonNullable<
  MockHandlerMap<HostRpcRegistry>["environment.configuration.items.put"]
>;

const codex = providerIdToGuiHarnessId("codex");
const claude = providerIdToGuiHarnessId("claude-code");

function mcpHandlers(
  toggles: ToolToggles,
  itemPut: ItemPutHandler,
): MockHandlerMap<HostRpcRegistry> {
  return {
    ...handlers({
      servers: () => [
        declaredServer({
          serverId: "srv-1",
          name: "github",
          item: {
            key: "github",
            revision: 4,
            toolToggles: toggles,
            offFor: [],
          },
        }),
      ],
      hostServers: [],
      hostServersByProvider: {
        codex: [hostMcpServer("github", ["search", "open"])],
        "claude-code": [hostMcpServer("github", ["search"])],
        opencode: [hostMcpServer("github", ["search"])],
      },
    }),
    "environment.configuration.items.put": itemPut,
  };
}

function mountToolsPage(
  toggles: ToolToggles,
  itemPut: ItemPutHandler,
): { harness: TeamPageHarness; page: RenderResult } {
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    mcpHandlers(toggles, itemPut),
  );
  const page = render(<EnvironmentMcpServersPage />, {
    wrapper: withRouter(harness),
  });
  return { harness, page };
}

function undoAction(message: string): () => void {
  const call = vi.mocked(toast).mock.calls.at(-1);
  if (call === undefined)
    throw new Error("The accepted write shows its toast.");
  const [toastMessage, options] = call;
  expect(toastMessage).toBe(message);
  const action = options?.action;
  if (
    typeof action !== "object" ||
    action === null ||
    !("label" in action) ||
    action.label !== "Undo" ||
    !("onClick" in action) ||
    typeof action.onClick !== "function"
  ) {
    throw new Error("The bulk tool toast has an Undo action.");
  }
  const button = render(
    <button onClick={action.onClick}>Undo</button>,
  ).getByRole("button", { name: "Undo" });
  return () => {
    fireEvent.click(button);
  };
}

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(toast.dismiss).mockClear();
});

describe("Undo for bulk MCP tool changes", () => {
  it.each<{ pressName: string; toggles: ToolToggles; message: string }>([
    {
      pressName: "Disable all",
      toggles: {
        [codex]: { search: true, open: false },
        [claude]: { search: false },
        "unseen-provider": { oldTool: false },
      },
      message: "All github tools turned off",
    },
    {
      pressName: "Enable all",
      toggles: {
        [codex]: { search: false, open: false },
        [claude]: { search: false },
        "unseen-provider": { oldTool: true },
      },
      message: "All github tools turned on",
    },
  ])(
    "$pressName waits for acceptance and restores the exact stored toggles at its returned revision",
    async ({ pressName, toggles, message }) => {
      negotiateMethods(ALL_METHODS);
      const accepted = Promise.withResolvers<{
        outcome: "saved";
        revision: number;
      }>();
      let count = 0;
      const { harness, page } = mountToolsPage(toggles, () => {
        count += 1;
        return count === 1
          ? accepted.promise
          : { outcome: "saved", revision: 6 };
      });

      await press("github", "Tools");
      await screen.findByRole("switch", { name: "github Open" });
      await settled(harness);
      fireEvent.click(screen.getByRole("button", { name: pressName }));
      await waitFor(() => {
        expect(
          harness.paramsOf("environment.configuration.items.put"),
        ).toHaveLength(1);
      });
      expect(toast).not.toHaveBeenCalled();
      accepted.resolve({ outcome: "saved", revision: 5 });
      await settled(harness);

      const undo = undoAction(message);
      page.unmount();
      undo();
      await settled(harness);

      const writes = harness.paramsOf("environment.configuration.items.put");
      expect(writes).toHaveLength(2);
      expect(writes[0]).toMatchObject({ revision: 4 });
      expect(writes[1]).toMatchObject({ revision: 5 });
      expect(writes[1]).toHaveProperty("value.toolToggles", toggles);
    },
  );

  it("offers only the last queued bulk press and keeps the intervening switch on Undo", async () => {
    negotiateMethods(ALL_METHODS);
    const first = Promise.withResolvers<{
      outcome: "saved";
      revision: number;
    }>();
    let count = 0;
    const { harness, page } = mountToolsPage({}, () => {
      count += 1;
      return count === 1
        ? first.promise
        : { outcome: "saved", revision: 4 + count };
    });
    await press("github", "Tools");
    await screen.findByRole("switch", { name: "github Open" });
    await settled(harness);
    fireEvent.click(screen.getByRole("button", { name: "Disable all" }));
    fireEvent.click(screen.getByRole("switch", { name: "github Open" }));
    fireEvent.click(screen.getByRole("button", { name: "Enable all" }));
    page.unmount();
    first.resolve({ outcome: "saved", revision: 5 });
    await settled(harness);
    expect(toast).toHaveBeenCalledTimes(1);
    undoAction("All github tools turned on")();
    await settled(harness);
    const writes = harness.paramsOf("environment.configuration.items.put");
    expect(writes).toHaveLength(3);
    expect(writes[2]).toMatchObject({
      revision: 6,
      value: {
        toolToggles: {
          [codex]: { open: true, search: false },
          [claude]: { search: false },
        },
      },
    });
  });

  it.each(["open", "closed"])(
    "reports an Undo conflict once with Settings %s",
    async (settings) => {
      negotiateMethods(ALL_METHODS);
      let count = 0;
      const { harness, page } = mountToolsPage(
        { [codex]: { search: true }, "unseen-provider": { oldTool: false } },
        () => {
          count += 1;
          return count === 1
            ? { outcome: "saved", revision: 5 }
            : {
                outcome: "conflict",
                current: { revision: 6, changedBy: "Teammate", changedAt: 2 },
              };
        },
      );

      await press("github", "Tools");
      await setupConnectorUser().click(
        await screen.findByRole("button", { name: "Disable all" }),
      );
      await settled(harness);
      const undo = undoAction("All github tools turned off");
      if (settings === "closed") page.unmount();
      undo();
      await settled(harness);

      if (settings === "closed") {
        expect(toast.error).toHaveBeenCalledExactlyOnceWith(
          "Couldn't save these settings.",
        );
      } else {
        expect(
          await screen.findByText("Changed by Teammate a moment ago"),
        ).toBeTruthy();
        expect(toast.error).not.toHaveBeenCalled();
      }
      expect(harness.paramsOf("environment.configuration.items.put")).toEqual([
        expect.objectContaining({ revision: 4 }),
        expect.objectContaining({ revision: 5 }),
      ]);
    },
  );

  it.each([
    "tool press",
    "Turn off",
    "Remove",
    "account change",
    "environment change",
  ])("retires an old Undo after %s", async (change) => {
    negotiateMethods(ALL_METHODS);
    const { harness, page } = mountToolsPage(
      { [codex]: { search: true } },
      () => ({ outcome: "saved", revision: 5 }),
    );
    await press("github", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Disable all" }),
    );
    await settled(harness);
    const undo = undoAction("All github tools turned off");

    if (change === "tool press") {
      await setupConnectorUser().click(
        screen.getByRole("switch", { name: "github Search" }),
      );
      await settled(harness);
    } else if (change === "Turn off" || change === "Remove") {
      fireEvent.keyDown(
        screen.getByRole("button", { name: "More for github" }),
        { key: "Enter" },
      );
      const item = screen.getByRole("menuitem", { name: change });
      await waitFor(() =>
        expect(item.hasAttribute("aria-disabled")).toBe(false),
      );
      fireEvent.click(item);
      if (change === "Remove") {
        const remove = await screen.findByRole("button", {
          name: "Remove server",
        });
        await waitFor(() => expect(remove).toHaveProperty("disabled", false));
        fireEvent.click(remove);
      }
      await settled(harness);
    } else if (change === "account change") {
      controlTeamSignIn(harness).switchTo("another-test-user");
      page.rerender(<EnvironmentMcpServersPage />);
    } else {
      page.unmount();
      const picks = useSettingsEnvironmentPickStore;
      const previous = picks.getState().pick;
      act(() =>
        picks.getState().setPick({ kind: "team", environmentId: "env-b" }),
      );
      act(() => picks.getState().setPick(previous));
    }
    expect(toast.dismiss).toHaveBeenCalled();
    const writeCount = harness.paramsOf(
      "environment.configuration.items.put",
    ).length;
    undo();
    await settled(harness);
    expect(
      harness.paramsOf("environment.configuration.items.put"),
    ).toHaveLength(writeCount);
  });

  it("does not offer Undo when the bulk write is refused", async () => {
    negotiateMethods(ALL_METHODS);
    const { harness } = mountToolsPage({ [codex]: { search: true } }, () => ({
      outcome: "conflict",
      current: { revision: 5, changedBy: "Teammate", changedAt: 2 },
    }));

    await press("github", "Tools");
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Disable all" }),
    );
    await settled(harness);

    expect(toast).not.toHaveBeenCalled();
  });
});
