import { Toaster as Sonner, type ToasterProps } from "sonner";
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react";
import { DESKTOP, useMediaQuery } from "@/lib/useMediaQuery";

// Mock .toast: neutral (primary) pill, top on phone (clear of sheets and the tab bar), bottom on desktop.
const Toaster = ({ ...props }: ToasterProps) => {
  const desktop = useMediaQuery(DESKTOP);
  return (
    <Sonner
      position={desktop ? "bottom-center" : "top-center"}
      mobileOffset={{ top: "calc(var(--safe-t) + 12px)" }}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--primary)",
          "--normal-text": "var(--on-primary)",
          "--normal-border": "transparent",
          "--border-radius": "var(--radius-xl)",
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { toast: "!shadow-lg !font-sans !text-[14px] !font-medium" } }}
      {...props}
    />
  );
};

export { Toaster };
