import type { DesktopPlatformBridge } from "./desktop-runner-host";

export function followSoftwareCompositing(
  preferences: Pick<
    DesktopPlatformBridge["systemPreferences"],
    "getAccessibilityTheme" | "onAccessibilityThemeChange"
  >,
): void {
  const apply = (software: boolean | undefined): void => {
    document.documentElement.toggleAttribute(
      "data-software-compositing",
      software === true,
    );
  };
  // A GPU restart can overtake the window's initial read.
  let updated = false;
  preferences.onAccessibilityThemeChange((theme) => {
    updated = true;
    apply(theme.softwareCompositing);
  });
  void preferences.getAccessibilityTheme().then(
    (theme) => {
      if (!updated) apply(theme.softwareCompositing);
    },
    () => {
      /* Keep the default until a GPU report arrives. */
    },
  );
}
