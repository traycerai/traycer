import type { ReactNode } from "react";
import { CreditRemedy } from "@/components/buying/credit-remedy";
import { Button } from "@/components/ui/button";
import { useOpenBillingPage } from "@/hooks/buying/use-buying-offer";
import { useConfigurationBillingUrl } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { ADD_CREDITS_LINK } from "@/lib/sandboxes/sandbox-strings";

export function AddCreditsLink(props: {
  readonly configuration: StageConfiguration;
  readonly testId: string;
}): ReactNode {
  const billingUrl = useConfigurationBillingUrl(props.configuration);
  const openBillingPage = useOpenBillingPage();
  const offered = useOffersAddCredits(props.configuration);
  if (!offered) return null;
  return (
    <CreditRemedy>
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        data-testid={props.testId}
        onClick={(event) => openBillingPage(billingUrl, event)}
      >
        {ADD_CREDITS_LINK}
      </Button>
    </CreditRemedy>
  );
}
