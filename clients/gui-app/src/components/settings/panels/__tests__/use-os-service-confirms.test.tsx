import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OsServiceSectionProps } from "@/components/settings/panels/host-overview-os-service-section";
import { useOsServiceConfirms } from "@/components/settings/panels/use-os-service-confirms";

const SERVICE: OsServiceSectionProps = {
  hostName: "build-box",
  description: "Registered with launchd.",
  manifestLine: null,
  degrade: null,
  canRegister: true,
  registerBlockedReason: null,
  foregroundRun: false,
  canDeregister: true,
  nothingToDeregister: false,
  registerPending: false,
  deregisterPending: false,
  busy: false,
  settledBusy: false,
  settledBusySessionCount: null,
  settledBusyBreakdown: null,
  onRegister: vi.fn(),
  onDeregister: vi.fn(),
};

function Confirms(props: {
  readonly service: OsServiceSectionProps;
}): ReactNode {
  const confirms = useOsServiceConfirms(props.service);
  return (
    <>
      <button type="button" onClick={confirms.askRegister}>
        ask register
      </button>
      <button type="button" onClick={confirms.askDeregister}>
        ask deregister
      </button>
      {confirms.dialogs}
    </>
  );
}

afterEach(cleanup);

describe("useOsServiceConfirms", () => {
  it.each(["ask register", "ask deregister"])(
    "closes what %s opened for good once the host stops answering for its service",
    (ask) => {
      const { rerender } = render(<Confirms service={SERVICE} />);
      fireEvent.click(screen.getByRole("button", { name: ask }));
      expect(screen.getByRole("dialog")).toBeDefined();

      rerender(<Confirms service={{ ...SERVICE, degrade: "unsupported" }} />);
      expect(screen.queryByRole("dialog")).toBeNull();
      rerender(<Confirms service={SERVICE} />);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );
});
