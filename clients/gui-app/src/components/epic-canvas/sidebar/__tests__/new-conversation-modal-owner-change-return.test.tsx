import { testState } from "./new-conversation-modal-test-mocks";
import { expect, it, onTestFinished, vi } from "vitest";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { openModalWindow } from "./new-conversation-modal-desktop-window";
import { putOnlyRequester } from "@/lib/composer/__tests__/file-attachment-fixtures";
import type {
  LandingPlacement,
  LandingPlacementTarget,
} from "@/lib/composer/landing-placement";

// Keep the query policy's symbol identity through the renderer import.
vi.mock("@/lib/query/condition-poll-episode-coordinator", (importOriginal) =>
  importOriginal(),
);

vi.mock("@/lib/composer/landing-placement", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/composer/landing-placement")
  >()),
  resolveLandingPlacement: (target: LandingPlacementTarget): LandingPlacement =>
    target.resolvedHostId === null || target.client === null
      ? { kind: "refused", message: "no host" }
      : { kind: "ready", hostId: target.resolvedHostId, client: target.client },
}));

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

const LINE = "This computer has a new owner, so your message wasn't sent.";

/** `answer`: what the desktop says of the draft in place of giving it back. */
it.each([
  {
    how: "is back in the New bot box",
    answer: null,
    text: "send this once",
    left: false,
  },
  {
    how: "is still held by the desktop",
    answer: "held",
    text: null,
    left: false,
  },
  {
    how: "is still on its way to Drafts",
    answer: "displaced",
    text: null,
    left: false,
  },
  { how: "was cleared meanwhile", answer: "cleared", text: null, left: false },
  { how: "may have arrived", answer: null, text: null, left: true },
] as const)(
  "says a new owner stopped the message only when it is back: it $how",
  async ({ answer, text, left }) => {
    window.localStorage.clear();
    shown.lines.length = 0;
    testState.createChat.mockClear();
    testState.client = putOnlyRequester(testState.putBlob);
    const main = await DesktopStateTestMain.create();
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    onTestFinished(async () => {
      await ledger.close();
      await main.close();
    });
    const modal = await openModalWindow(
      main,
      {
        install: async () => {
          const port = await import("@/lib/persist/landing-sends-port");
          const { landingSends } = ledger.openWindow("w2");
          port.installDesktopLandingSends({
            ...landingSends,
            call: (request: LandingSendsRequest): LandingSendsResponse =>
              answer !== null && request.kind === "refuse-chat-draft-send"
                ? { kind: "chat-draft-send-settled", returned: answer }
                : landingSends.call(request),
          });
        },
      },
      onTestFinished,
    );
    const directory =
      await import("@/lib/sandboxes/__tests__/sandbox-host-directory-fixture");
    onTestFinished(directory.resetHostDirectoryRows);
    const ownedBy = (team: { id: string; name: string } | null): void =>
      directory.installHostDirectoryRows([
        directory.sandboxHostEntry("host-a", team),
      ]);
    ownedBy(null);
    await modal.act(async () => {
      modal.typeAuthor("send this once");
      await main.flush();
    });
    const created = Promise.withResolvers<CreateChatResponseV12>();
    testState.createChat.mockReturnValueOnce(created.promise);
    await modal.submit();
    expect(testState.createChat.mock.calls[0][0]).toMatchObject({
      hostId: "host-a",
      hostOwner: { kind: "user" },
    });

    const { HostRequestAbortedError } =
      await import("@traycer-clients/shared/host-transport/host-messenger");
    await modal.act(async () => {
      ownedBy({ id: "team-1", name: "Team" });
      created.reject(
        new HostRequestAbortedError({
          method: "epic.createChat",
          message: "Withdrawn before dispatch",
          requestId: "held-back",
          mayHaveDispatched: left,
        }),
      );
      await created.promise.catch(() => undefined);
    });
    await modal.act(() => main.flush());

    expect(modal.draftText()).toBe(text);
    expect(shown.lines).toEqual(text === null ? [] : [LINE]);
  },
);
