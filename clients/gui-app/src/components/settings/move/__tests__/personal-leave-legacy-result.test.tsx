import { fireEvent, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AddProviderProfileDialog } from "@/components/settings/panels/add-provider-profile-dialog";
import {
  currentAuthService,
  failed,
  FOLDER,
  makeHarness,
  preview,
  providerList,
  providerProfile,
  renderSession,
  successful,
} from "./stop-sharing-session-test-support";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});

vi.mock(
  "@/components/settings/panels/add-provider-profile-dialog",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/panels/add-provider-profile-dialog")
      >();
    return {
      ...actual,
      AddProviderProfileDialog: (
        props: ComponentProps<typeof AddProviderProfileDialog>,
      ) =>
        props.targetResult?.(
          {
            kind: "target-outcome",
            state: props.state,
            existingProfileId: null,
            codeRejected: true,
            refusal: null,
            signInRecordingEnded: null,
            profileOutcome: null,
            admissionId: "folder-one",
            holderId: null,
          },
          { onSignInWithAnother: () => {}, accentColor: "#ef4444" },
        ) ?? null,
    };
  },
);

describe("Stop sharing legacy sign-in result", () => {
  it("does not show the old account as signed in after a rejected code", async () => {
    const oldProfile = providerProfile("folder-one", "Work", []);
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list")
        return successful(providerList([oldProfile]));
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      { showListAfterStop: false, showToaster: false },
      null,
    );
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-one"),
      ).getByRole("button", { name: "Sign in" }),
    );

    expect(
      await screen.findByText(
        "Sign-in did not finish. Retry when you are ready.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Signed in as/)).toBeNull();
  });
});
