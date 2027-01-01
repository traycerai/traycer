import { vi, beforeEach } from "vitest";
const transport = vi.hoisted(() => ({
  start: vi.fn<(hostId: string) => void>(),
  close: vi.fn<(hostId: string) => void>(),
  open: vi.fn(),
  closeStatus: vi.fn<() => void>(),
}));
vi.mock("@/lib/host/host-messenger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/host-messenger")>()),
  buildRawHostMessengerForTarget: ({
    target,
  }: {
    target: { hostId: string };
  }) => {
    let closed = false;
    return {
      remoteTransport: {
        session: {
          start: () => transport.start(target.hostId),
          close: () => {
            closed = true;
            transport.close(target.hostId);
          },
          isClosed: () => closed,
          terminalFatal: () => null,
        },
      },
    };
  },
}));
vi.mock("@/lib/registries/epic-session-controller", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/epic-session-controller")
  >()),
  getEpicSessionController: () => ({ openStatusTransport: transport.open }),
}));

beforeEach(() => {
  transport.start.mockReset();
  transport.close.mockReset();
  transport.open.mockReset();
  transport.closeStatus.mockReset();
});
export { transport };
