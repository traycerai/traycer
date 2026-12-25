import type { AppliesTo } from "@/lib/skill-store/skill-applies-to";
import { Row } from "../../settings/controls";
import { AppliesToPicker, appliesToText } from "./AppliesTo";
import { useSkillEnvironment, useSkillPages } from "./scope";

/** Where a new skill will apply, picked in a sheet. */
export function NewAppliesTo({
  appliesTo,
  disabled,
  onApply,
}: {
  appliesTo: AppliesTo;
  disabled: boolean;
  onApply: (appliesTo: AppliesTo) => void;
}) {
  const environment = useSkillEnvironment();
  const pages = useSkillPages();
  return (
    <Row
      label="Applies to"
      value={appliesToText(appliesTo, environment)}
      disabled={disabled}
      onPress={() =>
        pages.present(
          "Applies to",
          <AppliesToPicker
            environment={environment}
            start={appliesTo}
            appliesNow={null}
            onApply={(next) => {
              onApply(next);
              pages.back();
            }}
          />,
          [0.7, 1],
        )
      }
    />
  );
}
