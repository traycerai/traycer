import "../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnvironmentProfileLaunchCommand } from "@/components/settings/environment/environment-profile-launch-command";
import type { EnvironmentProviderComputer } from "@/components/settings/environment/use-environment-provider-computers";
import {
  claudeLoginProviderRow,
  providerComputer,
  teamProviderProfile,
} from "./team-providers-test-support";

const LOCAL_HOST_ID = "host-local";
const ROW_KEY = "claude:prof-1";
const ROWS = new Map([["prof-1", ROW_KEY]]);
const COMMAND_LABEL = "Claude Code profile launch command";
const COPY_LABEL = "Copy Claude Code profile launch command";

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => "host-local",
}));

afterEach(() => {
  cleanup();
});

/** A connected computer that reports the profile with this command. */
function computerWithCommand(
  hostId: string,
  name: string,
  command: string,
): EnvironmentProviderComputer {
  return providerComputer(hostId, name, {
    native: null,
    providers: [
      {
        ...claudeLoginProviderRow(),
        profiles: [
          {
            ...teamProviderProfile({
              profileId: "prof-1",
              label: "Work",
              authStatus: "authenticated",
              personNotice: null,
              apiKeyConfigured: false,
            }),
            launchCommand: { command, shell: "posix" },
          },
        ],
      },
    ],
  });
}

function computerWithoutProfile(
  hostId: string,
  name: string,
): EnvironmentProviderComputer {
  return providerComputer(hostId, name, {
    native: null,
    providers: [claudeLoginProviderRow()],
  });
}

function renderCommand(computers: readonly EnvironmentProviderComputer[]) {
  return render(
    <EnvironmentProfileLaunchCommand
      providerId="claude-code"
      rowKey={ROW_KEY}
      profileRowsById={ROWS}
      computers={computers}
    />,
  );
}

function shownCommand(): string {
  return screen.getByLabelText(COMMAND_LABEL).textContent;
}

describe("an environment profile's terminal command", () => {
  it("defaults to the local computer's command over an earlier listed one", () => {
    renderCommand([
      computerWithCommand("host-b", "Studio", "studio-claude"),
      computerWithCommand(LOCAL_HOST_ID, "Mac mini", "local-claude"),
    ]);

    expect(shownCommand()).toBe("local-claude");
    expect(screen.getByRole("button", { name: "Host: Mac mini" })).toBeTruthy();
  });

  it("uses the local host's reported platform in the picker, not the viewer's", async () => {
    const user = userEvent.setup();
    for (const [platform, label] of [
      ["darwin-arm64", "This Mac"],
      ["win32-x64", "This computer"],
      ["linux-x64", "This computer"],
      [null, "This computer"],
    ] as const) {
      cleanup();
      const local = {
        ...computerWithCommand(LOCAL_HOST_ID, "Mac mini", "local-claude"),
        platform,
      };
      const viewer = {
        ...computerWithCommand("viewer-mac", "Viewer Mac", "viewer-claude"),
        platform: "darwin-arm64",
      };
      renderCommand([viewer, local]);

      await user.click(screen.getByRole("button", { name: "Host: Mac mini" }));
      const selectedHost = await screen.findByRole("menuitemradio", {
        name: /Mac mini/,
      });
      const viewerHost = screen.getByRole("menuitemradio", {
        name: /Viewer Mac/,
      });
      expect(selectedHost.textContent).toContain(label);
      expect(viewerHost.textContent).not.toContain("This Mac");
      expect(viewerHost.textContent).not.toContain("This computer");
    }
  });

  it("falls to another connected computer when the local one lacks the profile", () => {
    renderCommand([
      computerWithoutProfile(LOCAL_HOST_ID, "Mac mini"),
      computerWithCommand("host-b", "Studio", "studio-claude"),
    ]);

    expect(shownCommand()).toBe("studio-claude");
    expect(
      screen.getByText(
        "Run this command on Studio to open Claude Code with this profile.",
      ),
    ).toBeTruthy();
  });

  it("changes only the shown and copied command when a computer is picked", async () => {
    const user = userEvent.setup();
    const local = computerWithCommand(
      LOCAL_HOST_ID,
      "Mac mini",
      "local-claude",
    );
    const studio = computerWithCommand("host-b", "Studio", "studio-claude");
    const authorizeWrite = vi.fn(studio.authorizeWrite);
    const profilesReader = vi.fn(studio.profilesReader);
    const refetch = vi.fn(() => Promise.resolve());
    renderCommand([
      local,
      {
        ...studio,
        authorizeWrite,
        profilesReader,
        query: { ...studio.query, refetch },
      },
    ]);
    await user.click(screen.getByRole("button", { name: COPY_LABEL }));
    expect(await navigator.clipboard.readText()).toBe("local-claude");

    await user.click(screen.getByRole("button", { name: "Host: Mac mini" }));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "Studio" }),
    );

    expect(shownCommand()).toBe("studio-claude");
    expect(screen.getByRole("button", { name: "Host: Studio" })).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: /^(Copy .*|Copied)$/ }),
    );
    expect(await navigator.clipboard.readText()).toBe("studio-claude");
    expect(authorizeWrite).not.toHaveBeenCalled();
    expect(profilesReader).not.toHaveBeenCalled();
    expect(refetch).not.toHaveBeenCalled();
  });

  it("lists an offline computer as a disabled choice reading Not connected", async () => {
    renderCommand([
      computerWithCommand(LOCAL_HOST_ID, "Mac mini", "local-claude"),
      {
        ...computerWithCommand("host-c", "Laptop", "laptop-claude"),
        offline: true,
      },
    ]);

    await userEvent.click(
      screen.getByRole("button", { name: "Host: Mac mini" }),
    );
    const offline = await screen.findByRole("menuitemradio", {
      name: /Laptop/,
    });

    expect(offline.getAttribute("aria-disabled")).toBe("true");
    expect(offline.textContent).toContain("Not connected");
    expect(
      screen
        .getByRole("menuitemradio", { name: /Mac mini/ })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("names the only listed computer in place of a picker", () => {
    renderCommand([
      computerWithoutProfile(LOCAL_HOST_ID, "Mac mini"),
      computerWithCommand("host-b", "Studio", "studio-claude"),
    ]);

    expect(screen.queryByRole("button", { name: /^Host:/ })).toBeNull();
    expect(
      screen.getByText(
        "Run this command on Studio to open Claude Code with this profile.",
      ),
    ).toBeTruthy();
  });

  it("renders nothing when no connected computer has a command", () => {
    const view = renderCommand([
      computerWithoutProfile(LOCAL_HOST_ID, "Mac mini"),
      {
        ...computerWithCommand("host-c", "Laptop", "laptop-claude"),
        offline: true,
      },
    ]);

    expect(view.container.childElementCount).toBe(0);
  });
});
