# Use Dull away from home

## In short
Install **Tailscale** (a free private network app) on the Dull computer, your phone and any paired computers, all signed in to the same account. Then open Dull at the computer's Tailscale address, from anywhere. Never open a port on your router for Dull.

## Why not just open a port?
Dull talks plain HTTP: on your home network that is fine, but over the internet anyone on the way could read your password and everything Dull shows, and anyone who finds the port can try to sign in. Dull can start agents that run commands on your computers, so it must never face the open internet. A private network app like Tailscale connects only your own devices, encrypted, without opening anything on the router.

## Set up Tailscale
1. Create a free account at [tailscale.com](https://tailscale.com) (sign in with Google, Microsoft, Apple or GitHub).
2. Install Tailscale and sign in with that same account on:
   - **the Dull computer**: Windows and macOS from tailscale.com/download (macOS also from the App Store); Linux: `curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`.
   - **your phone**: Tailscale from the App Store or Google Play. Turn it on.
   - **every paired computer** that should work away from home too.
3. Find the Dull computer's Tailscale address: in the Tailscale app (or at login.tailscale.com → Machines) it is listed with a `100.x.y.z` address and a name. Settings → Access → **Away from home** in Dull lists the `100.` address as well, once Tailscale runs.
4. On the phone, with Tailscale on, open `http://<that 100.x.y.z address>:{{port}}`, or `http://<its name>:{{port}}` (MagicDNS, on by default in new accounts). Add it to the Home Screen like the home address.

Tailscale's addresses never change, so the Tailscale address works at home too. If you keep using the home address at home, you get two Home Screen icons: one for home, one for away.

## Paired computers away from home
Give the runner both addresses, the home one first and the Tailscale one second: it tries them in order. See "Paired computers" in [Keep the same address](fixed-address.md).

## Optional: HTTPS with Tailscale Serve
Inside Tailscale everything is already encrypted, so plain HTTP is fine. If you want a proper `https://` address (some browser features need it, such as push notifications on an iPhone: see [Notifications](notifications.md)):
1. In the Tailscale admin console → DNS: turn on **MagicDNS** and **HTTPS Certificates**.
2. On the Dull computer: `tailscale serve --bg {{port}}`.
3. Open `https://<computer name>.<your tailnet>.ts.net` (the command prints it; the very first visit can take a few seconds while the certificate is made). Dull notices HTTPS and marks its sign-in cookie secure by itself.

Stop it with `tailscale serve reset`.

## Other VPNs
Any VPN that puts your phone on your home network works the same way (Twingate, WireGuard on your router, ZeroTier). Use the address that VPN gives the Dull computer.

## If it doesn't work
- **Doesn't load away from home**: Tailscale must be on (connected) on the phone and the Dull computer, signed in to the same account.
- **Loads by `100.` address but not by name**: MagicDNS is off; turn it on in the admin console → DNS, or use the address.
- **Firewall**: Windows treats the Tailscale network as its own network; if the phone can't connect, allow Bun on that network too (see the firewall step in [Open Dull on your phone](reach-from-phone.md)).
- **Work laptop or phone**: a company VPN can block Tailscale; ask, or use a personal device.
