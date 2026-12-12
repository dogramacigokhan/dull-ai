import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

/**
 * The mock's .info + .info-tip: an (i) that explains a setting in one or two sentences. A popover, so a tap
 * opens it on phones too (a hover tooltip wouldn't).
 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={label}
        className="relative inline-grid size-5 flex-none cursor-help place-items-center rounded-full align-middle text-ink-3 [--icon:15px] after:absolute after:-inset-3 after:content-[''] hover:text-ink"
      >
        <Info aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={8}
        className="z-70 w-max max-w-60 gap-0 rounded-sm bg-primary px-3 py-2 text-[12.5px] leading-[1.4] font-medium text-on-primary shadow-lg ring-0"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
