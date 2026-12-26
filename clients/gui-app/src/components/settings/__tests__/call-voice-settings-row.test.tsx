/** The voice a person picks for calls, from the voices the server offers. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceSelectionCapability } from "@traycer-clients/shared/host-client/voice-sessions";
import { CallVoiceSettingsRow } from "@/components/settings/voice-settings-section";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

const server = vi.hoisted(() => ({
  available: true,
  voiceSelection: null as VoiceSelectionCapability | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    hostId: "host-1",
    auth: {
      getVoiceAvailability: () =>
        Promise.resolve({
          kind: "ok",
          available: server.available,
          voiceSelection: server.voiceSelection,
        }),
    },
  }),
}));

const OFFERED: VoiceSelectionCapability = {
  version: 1,
  defaultVoice: "marin",
  voices: ["alloy", "cedar", "marin"],
  exactVoiceRenewal: true,
};

function renderRow(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CallVoiceSettingsRow />
    </QueryClientProvider>,
  );
  return client;
}

function voiceControl(): Promise<HTMLElement> {
  return screen.findByRole("combobox", { name: "Voice for calls" });
}

async function openList(): Promise<void> {
  fireEvent.keyDown(await voiceControl(), { key: "ArrowDown" });
}

function pick(option: string): void {
  const item = screen.getByRole("option", { name: option });
  fireEvent.focus(item);
  fireEvent.keyDown(item, { key: "Enter" });
}

beforeEach(() => {
  server.available = true;
  server.voiceSelection = OFFERED;
  useSettingsStore.setState({ callVoice: null });
  useAuthStore.setState({ status: "signed-in" });
});

afterEach(() => {
  cleanup();
  useSettingsStore.setState({ callVoice: null });
  useAuthStore.setState({ status: "signed-out" });
});

describe("CallVoiceSettingsRow", () => {
  it("lists the default and every offered voice, and stores the one chosen", async () => {
    renderRow();
    expect((await voiceControl()).textContent).toBe("Default (Marin)");

    await openList();
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Default (Marin)", "Alloy", "Cedar", "Marin"]);
    pick("Cedar");

    expect(useSettingsStore.getState().callVoice).toBe("cedar");
    expect((await voiceControl()).textContent).toBe("Cedar");

    await openList();
    pick("Default (Marin)");

    expect(useSettingsStore.getState().callVoice).toBeNull();
  });

  it.each([
    { server: "offers no choice of voice", available: true, offered: null },
    { server: "offers no calls", available: false, offered: OFFERED },
  ])("is not drawn while the server $server", async (answer) => {
    server.available = answer.available;
    server.voiceSelection = answer.offered;
    const client = renderRow();

    await waitFor(() => {
      expect(client.getQueryCache().getAll()[0]?.state.status).toBe("success");
    });

    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("keeps a chosen voice the server no longer offers, and says which speaks instead", async () => {
    useSettingsStore.setState({ callVoice: "verse" });
    renderRow();

    expect((await voiceControl()).textContent).toBe("Verse (unavailable)");
    expect(
      screen.getByText("Verse isn't available now, so calls use Marin."),
    ).not.toBeNull();
    expect(useSettingsStore.getState().callVoice).toBe("verse");
  });
});
