import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { HarnessModelTrigger } from "@/components/home/pickers/harness-model-trigger";

afterEach(cleanup);

it("names a remembered initial only as the last known sign-in", () => {
  const button = (live: boolean) => (
    <HarnessModelTrigger
      selection={{ harnessId: "claude", modelSlug: "m", profileId: null }}
      label="Model"
      reasoningLabel={null}
      reasoningStep={null}
      reasoningIndicator="bars"
      serviceTierLabel={null}
      serviceTierActive={false}
      ultracode={null}
      maxModeRequired={false}
      profileLabel={live ? "Current" : null}
      profileAccentDot={
        live ? { profileId: "a", label: "Current", accentColor: null } : null
      }
      lastSignIn={live ? null : { initial: "L", color: "#ff0099" }}
      isLoading={false}
      disabled={false}
      labelDisplay="responsive"
    />
  );
  const { rerender } = render(button(false));
  const trigger = screen.getByRole("button", { name: /last known sign-in/i });
  expect(trigger.textContent).toContain("L");
  expect(trigger.getAttribute("title")).toBeNull();
  expect.soft(trigger.hasAttribute("lastsignin")).toBe(false);
  rerender(button(true));
  const current = screen.getByRole("button", { name: /Current/ });
  expect(current.getAttribute("aria-label")).not.toMatch(/last known/i);
  expect.soft(current.hasAttribute("profilelabel")).toBe(false);
  expect.soft(current.hasAttribute("profileaccentdot")).toBe(false);
});
