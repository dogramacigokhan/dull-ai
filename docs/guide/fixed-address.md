# Keep the same address

## In short
Your router hands out the addresses on your network and can give the Dull computer a new one, for example after a restart. Then your phone's bookmark and paired computers can't find Dull. Fix it once: reserve the address in the router (option A), or use a name that never changes (B or C).

## Why the address changes
When a device joins your network, the router lends it an address for a while (this is called **DHCP**). Most of the time a device gets the same address back, but not always: after a router restart, a long time switched off, or when the router runs short of addresses.

## Option A: reserve the address in your router (recommended)
1. **Find the computer's address and MAC address.** The MAC address is a fixed hardware ID of the network adapter, like `a4:83:e7:12:34:56`; the router recognises the computer by it.
   - Windows: open PowerShell or Command Prompt and run `ipconfig /all`. Under your Wi-Fi or Ethernet adapter, note **IPv4 Address** and **Physical Address**, and **Default Gateway** (that is the router).
   - macOS: System Settings → Wi-Fi (or Network → Ethernet) → **Details…** next to your network. The TCP/IP tab shows the IP address and the **Router**; the Hardware tab shows the MAC address.
   - Linux: `ip -4 addr` (the `inet` line of your adapter, e.g. `wlan0` or `enp3s0`), `ip link` (its `link/ether` value is the MAC address) and `ip route | grep default` (the router).
2. **Open the router's page.** In a browser on the same network, open the router's address, for example `http://192.168.1.1` or `http://192.168.0.1`. The login is often printed on a sticker on the router. Some routers (mesh systems such as Eero, Deco or Google/Nest Wifi) are set up in their phone app instead.
3. **Find the reservation setting.** Its name depends on the router: "DHCP reservation", "Address reservation", "Static lease", "Fixed IP" or "Always use this IP address". It is usually under LAN, DHCP or the list of connected devices.
4. **Reserve the address**: pick the computer by its MAC address (or its name in the device list), keep the address it has now, and save.
5. Restart the computer once (or turn its Wi-Fi off and on) so it picks up the reservation.

## Option B: a name instead of a number (`.local`)
Computers can announce a name on the local network, such as `my-mac.local`. The address behind it may change; the name doesn't.
- **macOS**: Settings → Access already lists `http://<name>.local:{{port}}`. The name is in System Settings → General → Sharing → **Local hostname**.
- **Linux**: works when Avahi runs (it does on most desktops). Use `http://<hostname>.local:{{port}}`, where `hostname` prints the name.
- **Windows**: answers to `.local` names too, but not reliably on every network and phone; prefer option A or C.

iPhones and Macs handle `.local` names; Android phones and Windows computers don't always. Test on each device.

## Option C: a Tailscale name
With Tailscale, every device gets a fixed address (`100.x.y.z`) and a name, e.g. `http://my-pc:{{port}}` (Tailscale calls this MagicDNS). Neither changes, at home or away. See [Use Dull away from home](away-from-home.md).

## Option D: a fixed address set on the computer
You can also type the address into the computer's own network settings (Windows: Settings → Network & internet → your adapter → IP assignment → Edit → Manual; macOS: Details… → TCP/IP → Configure IPv4: **Using DHCP with manual address**; Linux: your network settings → IPv4 → Manual).

Careful: pick an address **outside the range the router hands out** (see its DHCP settings), or the router may later give the same address to another device, and both lose their connection. Option A avoids that, so prefer it.

## Paired computers: give them more than one address
A paired computer's runner keeps a list of server addresses and tries them in order, so it can use the home address first and the Tailscale one when away. On that computer, `dull-runner status` shows its **Home** folder; edit `config.json` there, for example `"urls": ["http://192.168.1.20:{{port}}", "http://100.101.102.103:{{port}}"]`, then restart the runner: run `dull-runner service install` again, or restart that computer.

## If it doesn't work
- The router page doesn't open: check the gateway address from step 1 and that you are on that router's network (not a guest network).
- No reservation setting: some internet-provider routers hide it. Use option B or C instead.
- After a reservation the address is still different: the computer kept its old lease; restart it, or the router.
