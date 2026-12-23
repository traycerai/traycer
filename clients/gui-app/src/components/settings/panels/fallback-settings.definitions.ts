import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

export const FALLBACK = defineSettingsSection("fallback", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Model routing",
    description:
      "What Traycer tries when a rate limit or another provider problem interrupts your agent.",
    keywords: [
      // "fallback" and "failover" stay in the index on purpose: they were the
      // shipped name and are what the category calls this, so muscle memory
      // and a developer's first guess both still land on the page.
      "fallback",
      "failover",
      "routing",
      "route",
      "automatic",
      "rate limit",
      "usage limit",
      "limit reached",
      "session limit",
      "switch account",
      "switch model",
      "backup model",
      "recovery",
      "retry",
      "outage",
      "wait for reset",
      "tier",
      "equivalent models",
      "test a model",
      "reset",
    ],
  },
});
