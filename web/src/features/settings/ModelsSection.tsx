import type { EffortLevel, ModelChoice, ModelOption, ModelRole, Settings, Usage } from "@shared/types";
import { CodeXml, Diff, FileText, ListChecks, Sparkles, Telescope, WandSparkles } from "lucide-react";
import { InfoTip } from "@/components/InfoTip";
import { NativeSelect } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Slot } from "@/ext";
import { modelLabel, modelName } from "@/lib/models";
import { useUpdateSettings } from "./api";
import { PlanHighUsage } from "./HighUsageRow";
import { effortsFor, isPolicy, modelValues, POLICY, ROLES, withModel } from "./model";
import { Group, SettingRow } from "./SettingRow";

const ROLE_ICON = {
  coordinator: Sparkles,
  coding: CodeXml,
  research: Telescope,
  mechanical: Diff,
  suggest: ListChecks,
  assist: WandSparkles,
  summary: FileText,
} as const;

/**
 * Settings → Models: model + effort per role (owner's policy shown; usage never changes a model), and whether
 * "Pick a routine" asks AI automatically.
 */
export function ModelsSection({
  models,
  options,
  usage,
  autoAskAi,
}: {
  models: Settings["models"];
  options: readonly ModelOption[];
  usage: Usage;
  autoAskAi: boolean;
}) {
  const update = useUpdateSettings();
  const save = (role: ModelRole, choice: ModelChoice) => update.mutate({ models: { [role]: choice } });

  return (
    <Group id="g-models" title="Models">
      {ROLES.map(({ role, title, sub }) => {
        const choice = models[role];
        const efforts = effortsFor(choice.model, options);
        const policy = isPolicy(role, choice);
        return (
          <SettingRow
            key={role}
            icon={ROLE_ICON[role]}
            tone={role === "coordinator" ? "accent" : undefined}
            title={title}
            sub={
              !policy
                ? `Policy: ${modelLabel(POLICY[role], options)}`
                : role === "suggest" && autoAskAi
                  ? "On every new task (Ask AI automatically)"
                  : sub
            }
            stack
            end={
              <>
                <NativeSelect
                  pill
                  aria-label={`${title} model`}
                  value={choice.model}
                  disabled={update.isPending}
                  onChange={(e) => save(role, withModel(choice, e.target.value, options))}
                >
                  {modelValues(choice.model, options).map((value) => (
                    <option key={value} value={value}>
                      {modelName(value, options)}
                    </option>
                  ))}
                </NativeSelect>
                {efforts && (
                  <NativeSelect
                    pill
                    aria-label={`${title} effort`}
                    value={choice.effort ?? ""}
                    disabled={update.isPending}
                    onChange={(e) =>
                      save(role, {
                        model: choice.model,
                        ...(e.target.value ? { effort: e.target.value as EffortLevel } : {}),
                      })
                    }
                  >
                    <option value="">default</option>
                    {efforts.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </NativeSelect>
                )}
                {!policy && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={update.isPending}
                    onClick={() => save(role, POLICY[role])}
                  >
                    Use policy
                  </Button>
                )}
              </>
            }
          />
        );
      })}
      <SettingRow
        icon={Sparkles}
        title={
          <>
            Ask AI automatically
            <InfoTip label="What asking AI automatically does">
              On: every new task asks the routine-pick model when you tap Pick a routine. Off: you get the
              instant best match, and AI runs only when you tap Ask AI.
            </InfoTip>
          </>
        }
        sub="Spends tokens on every new task"
        end={
          <Switch
            aria-label="Ask AI automatically"
            checked={autoAskAi}
            disabled={update.isPending}
            onCheckedChange={(on) => update.mutate({ autoAskAi: on })}
          />
        }
      />
      <Slot name="settings.usageLine" usage={usage} fallback={<PlanHighUsage usage={usage} />} />
    </Group>
  );
}
