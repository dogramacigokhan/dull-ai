import { useQueryClient } from "@tanstack/react-query";
import { Copy, Globe, KeyRound, LogOut, Wifi, type LucideIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { GuideLink, HelpButton } from "@/components/guide/HelpButton";
import { IconChip } from "@/components/IconChip";
import { Button } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";
import { copyOrSelect } from "@/lib/copy";
import { addressKind, rankUrls } from "@/lib/setup";
import { PasswordPanel } from "./PasswordPanel";
import { Group } from "./SettingRow";

/**
 * Settings → Access: the addresses phones and computers reach this server at (LAN, then VPN ones under Away from
 * home), each with a copy button, the password and sign-out. The "?" and the links open the setup guides.
 */
export function AccessSection({ urls }: { urls: readonly string[] }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [passwordOpen, setPasswordOpen] = useState(false);
  const ranked = rankUrls(urls);
  const vpn = ranked.filter((u) => addressKind(u) === "vpn");
  const lan = ranked.filter((u) => addressKind(u) === "lan" || addressKind(u) === "other");

  async function signOut() {
    try {
      await api.logout();
    } catch (e) {
      toast.error(errorMessage(e));
      return;
    }
    client.removeQueries();
    void navigate("/login", { replace: true });
  }

  return (
    <Group
      id="g-access"
      title={
        <>
          Access
          <HelpButton guide="reach-from-phone" />
        </>
      }
    >
      <AccessRow icon={Wifi} title="LAN">
        {/* An older server, or one listening on a single address, lists none: this page's address then. */}
        {(lan.length > 0 ? lan : [window.location.origin]).map((url) => (
          <AddressLine key={url} url={url} />
        ))}
        <span>
          <GuideLink guide="fixed-address">Keep the same address</GuideLink>
        </span>
      </AccessRow>
      <AccessRow icon={Globe} title="Away from home">
        {vpn.map((url) => (
          <AddressLine key={url} url={url} />
        ))}
        <span>
          {vpn.length > 0 ? "Through Tailscale" : "Through a VPN such as Tailscale"} ·{" "}
          <GuideLink guide="away-from-home">{vpn.length > 0 ? "How it works" : "Set it up"}</GuideLink>
        </span>
      </AccessRow>
      <AccessRow
        icon={KeyRound}
        title={
          <>
            Password
            <HelpButton guide="security" />
          </>
        }
        end={
          <Button size="sm" onClick={() => setPasswordOpen(true)}>
            Change
          </Button>
        }
      >
        <span>
          Changing it signs out every other device · <GuideLink guide="password">Forgot it?</GuideLink>
        </span>
      </AccessRow>
      <PasswordPanel open={passwordOpen} onOpenChange={setPasswordOpen} />
      <button
        type="button"
        onClick={() => void signOut()}
        className="relative flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-(--dur-1) [--row-inset:58px] hover:bg-fill"
      >
        <IconChip icon={LogOut} tone="red" size="sm" />
        <span className="text-[15px] font-[550] text-red-ink">Sign out of this device</span>
      </button>
    </Group>
  );
}

/** A setting row whose lines wrap (addresses, a guide link): icon, title, the lines under it, a control at the end. */
function AccessRow({
  icon,
  title,
  end,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  end?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="relative flex min-h-14 min-w-0 items-start gap-3 px-4 py-3 [--row-inset:58px]">
      <IconChip icon={icon} size="sm" className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-[13px] leading-[1.4] text-ink-3">
        <span className="flex items-center gap-1.5 text-[15px] font-[550] text-ink">{title}</span>
        {children}
      </div>
      {end && <span className="flex flex-none items-center self-center">{end}</span>}
    </div>
  );
}

/** One address in mono with a copy button (on plain http, where copying fails, the address gets selected). */
function AddressLine({ url }: { url: string }) {
  const ref = useRef<HTMLElement>(null);
  return (
    <span className="-my-0.5 flex min-w-0 items-center gap-1.5">
      <code ref={ref} className="min-w-0 truncate font-mono text-[13px] text-ink-2 select-all">
        {url}
      </code>
      <Button
        size="icon-sm"
        aria-label={`Copy ${url}`}
        className="-my-1 flex-none"
        onClick={() => void copyOrSelect(url, ref.current, "address")}
      >
        <Copy aria-hidden />
      </Button>
    </span>
  );
}
