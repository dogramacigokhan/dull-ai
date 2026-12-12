import type { Usage } from "@shared/types";
import { SettingRow } from "./SettingRow";

/** Settings → About → Claude login: the plan of this computer's login. */
export function ClaudeLoginRow({ usage }: { usage: Usage }) {
  return (
    <SettingRow
      title="Claude login"
      end={<span>{usage.plan ? `${usage.plan} plan` : "—"} · this computer</span>}
    />
  );
}
