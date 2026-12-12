import type { CurationSettings } from "@shared/types";
import { ChartColumn, Clock, History, Sparkles } from "lucide-react";
import { useState } from "react";
import { NativeSelect } from "@/components/Field";
import { InfoTip } from "@/components/InfoTip";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useNow } from "@/lib/useNow";
import { useReviewRoutines, useUpdateSettings } from "./api";
import { lastReviewText, reviewTimes } from "./model";
import { ReviewStatsPanel } from "./ReviewStatsPanel";
import { Group, SettingRow } from "./SettingRow";

/**
 * Settings.curation: the Dull agent's daily routine review (docs/NESTED.md §3), a review on demand, and what the
 * reviews took and cost (Stats).
 */
export function RoutineReviewSection({ curation }: { curation: CurationSettings }) {
  const update = useUpdateSettings();
  const review = useReviewRoutines();
  const now = useNow(60_000);
  const [statsOpen, setStatsOpen] = useState(false);
  return (
    <Group
      id="g-review"
      title={
        <>
          Routine review
          <InfoTip label="What the routine review does">
            The Dull agent looks at the routines used or changed since the last review and how their tasks
            went, then improves, combines and scripts them. Its changes apply at once as new versions; Restore
            undoes one.
          </InfoTip>
        </>
      }
    >
      <SettingRow
        icon={Sparkles}
        title="Daily review by the Dull agent"
        sub="Spends tokens once a day"
        end={
          <Switch
            aria-label="Daily review by the Dull agent"
            checked={curation.enabled}
            disabled={update.isPending}
            onCheckedChange={(on) => update.mutate({ curation: { enabled: on } })}
          />
        }
      />
      <SettingRow
        icon={Clock}
        title="Review at"
        sub="Every day, this computer's time"
        end={
          <NativeSelect
            pill
            aria-label="Review at"
            value={curation.at}
            disabled={update.isPending || !curation.enabled}
            onChange={(e) => update.mutate({ curation: { at: e.target.value } })}
          >
            {reviewTimes(curation.at).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </NativeSelect>
        }
      />
      <SettingRow
        icon={History}
        title="Last review"
        sub={lastReviewText(curation.lastAt, now)}
        end={
          <Button size="sm" disabled={review.isPending} onClick={() => review.mutate()}>
            Review now
          </Button>
        }
      />
      <SettingRow
        icon={ChartColumn}
        title="Stats"
        sub="Time and tokens per review"
        end={
          <Button size="sm" onClick={() => setStatsOpen(true)}>
            Open
          </Button>
        }
      />
      <ReviewStatsPanel open={statsOpen} onOpenChange={setStatsOpen} />
    </Group>
  );
}
