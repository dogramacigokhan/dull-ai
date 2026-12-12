import type { Usage } from "@shared/types";
import { Gauge, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { InfoTip } from "@/components/InfoTip";
import type { Tone } from "@/components/status";
import { Tag } from "@/components/Tag";
import { dayClock, percent } from "@/lib/format";
import { usageRows } from "@/lib/usage";
import { useNow } from "@/lib/useNow";
import { SettingRow } from "./SettingRow";

/** Settings → Models → High usage: the row itself. `tone`: the week's (neutral shows amber); `sub`: its line. */
export function HighUsageRow({ tone, sub }: { tone: Tone; sub?: ReactNode }) {
  return (
    <SettingRow
      icon={Gauge}
      tone={tone === "neutral" ? "amber" : tone}
      title="High usage"
      sub={sub}
      end={
        <>
          <Tag icon={TriangleAlert}>Warn only</Tag>
          <InfoTip label="What warn only means">
            Shows a warning colour and the reset time. Never switches model.
          </InfoTip>
        </>
      }
    />
  );
}

/** The High usage row of the Claude login: "This week 61% · resets Mon 09:00". */
export function PlanHighUsage({ usage }: { usage: Usage }) {
  const now = useNow(60_000);
  // The weekly window (S5 Usage.windows); no figure once its reset time has passed.
  const week = usageRows(usage, now).find((r) => r.key === "seven_day");
  return (
    <HighUsageRow
      tone={week?.tone ?? "neutral"}
      sub={
        week?.fraction != null ? (
          <>
            This week <span className="num">{percent(week.fraction)}</span>
            {week.resetsAt && (
              <>
                {" "}
                · resets <span className="num">{dayClock(week.resetsAt, now)}</span>
              </>
            )}
          </>
        ) : undefined
      }
    />
  );
}
