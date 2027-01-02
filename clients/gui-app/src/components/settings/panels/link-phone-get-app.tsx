import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { LINK_PHONE } from "@/components/settings/panels/link-phone.definitions";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@/components/ui/button";
import { useOpenLink } from "@/lib/links/open-link";

const STORES = [
  {
    row: LINK_PHONE.definitions.iphone,
    url: "https://apps.apple.com/app/traycer/id6800259174",
  },
  {
    row: LINK_PHONE.definitions.android,
    url: "https://play.google.com/store/apps/details?id=ai.traycer.app.android",
  },
];

/** For a person who has no mobile app to scan the code with yet. */
export function LinkPhoneGetApp(): ReactNode {
  const openLink = useOpenLink();
  return (
    <SettingsGroup
      group={LINK_PHONE.definitions.getApp}
      showTitle
      tone="default"
      dataTestId="link-phone-get-app"
      fill={false}
    >
      {STORES.map(({ row, url }) => (
        <SettingsRow
          key={url}
          row={row}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Get the app for ${row.label}`}
              onClick={(event) => void openLink(url, "app", event)}
            >
              Get the app
              <ExternalLink aria-hidden />
            </Button>
          }
        />
      ))}
    </SettingsGroup>
  );
}
