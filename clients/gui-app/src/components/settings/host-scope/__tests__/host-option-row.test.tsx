import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { HostOptionRow } from "@/components/settings/host-scope/host-option-row";

afterEach(cleanup);

describe("HostOptionRow", () => {
  it("renders a truncated choice name without adding another interactive control", () => {
    const host = hostScopeOptionFixture({ hostId: "host-a", name: "Host A" });
    const name = "Host A on the shared development team";
    const { getByText, container } = render(
      <HostOptionRow
        host={host}
        choiceName={name}
        fullName={name}
        wrapName={false}
        shortId={null}
      />,
    );

    const label = getByText(name);
    expect(label.classList.contains("truncate")).toBe(true);
    expect(label.getAttribute("title")).toBeNull();
    expect(
      container.querySelector("button, a, input, [role='button'], [tabindex]"),
    ).toBeNull();
  });
});
