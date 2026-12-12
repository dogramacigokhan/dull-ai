import { attachmentUrl, isImage, sizeText } from "@shared/attachments";
import { CircleAlert, LoaderCircle, RotateCw, X } from "lucide-react";
import type { PendingFile } from "@/lib/attachments";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { FILE_ICON, fileKind } from "./fileIcon";

/**
 * The files about to go out (the composer, the New task form; d-0096): photos as small rounded thumbnails, other
 * files as chips (icon, name, size). A spinner while one uploads; a failed one is red-tinted with Retry; every one has
 * a Remove button. A ready one opens in a new tab on a tap. `wrap` lays them out in rows (a form); else one row that
 * scrolls sideways (the composer stays short).
 */
export function AttachmentTray({
  items,
  onRemove,
  onRetry,
  wrap,
  className,
}: {
  items: PendingFile[];
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
  wrap?: boolean;
  className?: string;
}) {
  if (items.length === 0) return null;
  return (
    <ul
      aria-label="Attached files"
      className={cn(
        "flex gap-2 py-1.5",
        wrap ? "flex-wrap" : "scrollbar-none overflow-x-auto overflow-y-hidden",
        className,
      )}
    >
      {items.map((item) => (
        <li key={item.key} className="flex min-w-0 flex-none">
          {isImage(item) ? (
            <ImageChip item={item} onRemove={onRemove} onRetry={onRetry} />
          ) : (
            <FileChip item={item} onRemove={onRemove} onRetry={onRetry} />
          )}
        </li>
      ))}
    </ul>
  );
}

type ChipProps = { item: PendingFile; onRemove: (key: string) => void; onRetry: (key: string) => void };

const readyUrl = (item: PendingFile) => (item.status === "ready" ? attachmentUrl(item.attachment) : null);

function ImageChip({ item, onRemove, onRetry }: ChipProps) {
  const src = item.preview ?? readyUrl(item);
  const url = readyUrl(item);
  const image = src && <img src={src} alt={item.name} decoding="async" className="size-full object-cover" />;
  return (
    <div className="relative size-13 flex-none">
      <div className="size-full overflow-hidden rounded-[12px] bg-fill">
        {url ? (
          <a href={url} target="_blank" rel="noopener" className="block size-full">
            {image}
          </a>
        ) : (
          image
        )}
        {item.status === "uploading" && (
          <span className="absolute inset-0 grid place-items-center rounded-[12px] bg-[color-mix(in_oklab,var(--surface)_55%,transparent)] text-ink [--icon:20px]">
            <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
            <span className="sr-only">Uploading {item.name}</span>
          </span>
        )}
        {item.status === "failed" && (
          <button
            type="button"
            aria-label={`Retry ${item.name}`}
            onClick={() => onRetry(item.key)}
            className="absolute inset-0 grid place-items-center rounded-[12px] bg-[color-mix(in_oklab,var(--red)_42%,transparent)] text-ink [--icon:20px]"
          >
            <RotateCw aria-hidden />
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label={`Remove ${item.name}`}
        onClick={() => onRemove(item.key)}
        // a 20px mark in the corner, a 40px hit area around it
        className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-[color-mix(in_oklab,var(--primary)_72%,transparent)] text-on-primary [--icon:12px] after:absolute after:-inset-2.5 after:content-['']"
      >
        <X aria-hidden strokeWidth={2.5} />
      </button>
    </div>
  );
}

function FileChip({ item, onRemove, onRetry }: ChipProps) {
  const Icon =
    item.status === "uploading"
      ? LoaderCircle
      : item.status === "failed"
        ? CircleAlert
        : FILE_ICON[fileKind(item)];
  const url = readyUrl(item);
  const body = (
    <>
      <Icon
        aria-hidden
        className={cn(
          item.status === "uploading" && "text-ink-3 motion-safe:animate-spin",
          item.status === "failed" ? "text-red-ink" : "text-ink-2",
        )}
      />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[13px] leading-tight font-[550] text-ink">{item.name}</span>
        <span className={cn("num text-[11.5px]", item.status === "failed" ? "text-red-ink" : "text-ink-3")}>
          {item.status === "uploading"
            ? "Uploading…"
            : item.status === "failed"
              ? "Failed"
              : sizeText(item.size)}
        </span>
      </span>
    </>
  );
  return (
    <div
      className={cn(
        "flex h-13 max-w-[240px] min-w-0 items-center gap-1 rounded-[12px] pr-1 pl-2.5 [--icon:20px]",
        item.status === "failed" ? "bg-[color-mix(in_oklab,var(--red)_13%,transparent)]" : "bg-fill",
      )}
    >
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener"
          className="flex min-w-0 flex-1 items-center gap-2 self-stretch"
        >
          {body}
        </a>
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-2">{body}</span>
      )}
      {item.status === "failed" && (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`Retry ${item.name}`}
          onClick={() => onRetry(item.key)}
          className="text-red-ink [--icon:16px]"
        >
          <RotateCw aria-hidden />
        </Button>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={`Remove ${item.name}`}
        onClick={() => onRemove(item.key)}
        className="text-ink-3 [--icon:16px]"
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
