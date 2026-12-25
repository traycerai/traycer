import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { UncheckedCommandLine } from "@/components/chat/segments/unchecked-command-line";

afterEach(() => {
  cleanup();
});

describe("UncheckedCommandLine", () => {
  it("names the command the host's notice reports, and opens downward to it whole", () => {
    const command =
      "python3 -c \"import subprocess; subprocess.run(['date'])\"";
    render(
      <UncheckedCommandLine
        findUnitId="segment:notice"
        message={`Traycer did not check this command before it ran: ${command}`}
      />,
    );

    const line = screen.getByRole("button", { expanded: false });
    expect(line.textContent).toContain("Ran unchecked");
    expect(line.textContent).toContain(command);
    expect(line.textContent).not.toContain("did not check");

    fireEvent.click(line);

    expect(line.getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(
      line.getAttribute("aria-controls") ?? "",
    );
    expect(details?.hasAttribute("inert")).toBe(false);
    expect(details?.querySelector("pre")?.textContent).toBe(command);
  });
});
