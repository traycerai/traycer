import type { SettingsPanels } from "../frame";
import { Credits } from "./credits";
import { DeleteAccount } from "./delete";
import { Members } from "./members";
import { Sessions } from "./sessions";
import { UsagePanel } from "./usage";

export const accountPanels: SettingsPanels = {
  devices: Sessions,
  usage: UsagePanel,
  credits: Credits,
  "delete-account": DeleteAccount,
  members: Members,
};
