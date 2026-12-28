import { afterEach, beforeEach, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import type { PlaceCase } from "@/components/chat-choices/test-support/choosing-rig";
import { savesAtChosenPlace } from "@/components/chat-choices/test-support/choosing-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";

const binding = vi.hoisted(() => ({
  transportKey: "choosing-places-others-binding",
  client: { subscribeAvailabilityRecovered: () => () => undefined },
  pin: () => undefined,
  unpin: () => undefined,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientBindingFor: () => binding,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/host/stream-auth-revalidator", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-auth-revalidator")
  >()),
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

beforeEach(() => useWhatsNewStore.getState().close());
afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

const places: readonly PlaceCase[] = [
  {
    chatId: "tests",
    chatName: "Webhook tests",
    optionName: "A bot of its own",
    tab: undefined,
    place: { kind: "bot" },
    words: "Webhook tests will be a bot",
    openGroups: ["Plan the Stripe move", "Webhook handler"],
  },
  {
    chatId: "idempotency",
    chatName: "BTW - what is an idempotency key",
    optionName: "Checkout page redesign",
    tab: "A worker of",
    place: { kind: "agent", botChatId: "checkout" },
    words: "BTW - what is an idempotency key will be a worker",
    openGroups: ["Plan the Stripe move"],
  },
  {
    chatId: "load",
    chatName: "Load test",
    optionName: "Checkout page redesign",
    tab: "A thread of",
    place: { kind: "thread", botChatId: "checkout" },
    words: "Load test will be a thread",
    openGroups: [],
  },
];

it.each(places)("saves $chatName at the chosen place", savesAtChosenPlace);
