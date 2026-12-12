import { Copy } from "lucide-react";
import { useRef } from "react";
import { copyOrSelect } from "@/lib/copy";
import { Button } from "./ui/button";

/** One command in a mono box with a copy button; where the browser can't copy (plain http), the text gets selected. */
export function CommandLine({ text, label }: { text: string; label: string }) {
  const ref = useRef<HTMLElement>(null);
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-md bg-fill py-1.5 pr-1.5 pl-3.5">
      <code
        ref={ref}
        data-vaul-no-drag
        className="min-w-0 flex-1 font-mono text-[13px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap select-all"
      >
        {text}
      </code>
      <Button
        size="icon-sm"
        aria-label={label}
        onClick={() => void copyOrSelect(text, ref.current, "command")}
      >
        <Copy aria-hidden />
      </Button>
    </div>
  );
}
