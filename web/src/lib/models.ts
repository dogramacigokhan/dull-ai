import type { ModelChoice, ModelOption } from "@shared/types";

// Model names as the owner reads them: "Opus", "Opus · xhigh". The list (AppState.models) can be empty for ~1s
// after the server boots; then plain aliases are capitalised.

/** "opus" → the server's display name for it, else "Opus"; full ids stay as they are. */
export function modelName(model: string, options: readonly ModelOption[]): string {
  const option = options.find((o) => o.value === model);
  if (option) return option.label;
  return /^[a-z]+$/.test(model) ? model[0]!.toUpperCase() + model.slice(1) : model;
}

/** "Opus · xhigh", "Sonnet". */
export function modelLabel(choice: ModelChoice, options: readonly ModelOption[]): string {
  const name = modelName(choice.model, options);
  return choice.effort ? `${name} · ${choice.effort}` : name;
}

/**
 * A model id as the SDK reports it in usage: "claude-opus-5-5" → "Opus 5.5", "claude-haiku-4-5-20251001" → "Haiku 4.5";
 * anything else (an alias, an older id) as modelName shows it.
 */
export function usageModelName(model: string, options: readonly ModelOption[]): string {
  const m = /^claude-([a-z]+)-(\d+(?:-\d{1,2})*)(?:-\d{8})?(?:\[1m\])?$/.exec(model);
  if (!m) return modelName(model, options);
  const [, family = "", version = ""] = m;
  return `${family[0]!.toUpperCase()}${family.slice(1)} ${version.replaceAll("-", ".")}`;
}
