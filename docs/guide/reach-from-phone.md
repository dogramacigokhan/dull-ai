# Open Dull on your phone

## In short
Put your phone on the same Wi-Fi as the computer Dull runs on, open `{{serverUrl}}` in the phone's browser and sign in. If the page doesn't load, the computer's firewall is almost always the reason: allow Bun on your private network (step 4).

## 1. Find the server's address
- In Dull: Settings → Access → **LAN** lists the addresses of this server, each with a copy button. Use the one that starts with `192.168.`, `10.` or `172.`: that is the computer's address on your home network.
- `localhost` and `127.0.0.1` only work on the Dull computer itself, never on a phone.
- The server also prints its addresses in its window when it starts.

## 2. Open it on the phone
1. Connect the phone to the **same Wi-Fi** as the Dull computer (not mobile data, not a guest network).
2. Open the browser (Safari on iPhone, Chrome on Android) and type the whole address, including `http://` and the port: `{{serverUrl}}`.
3. Sign in with your password. Let the browser save it; the phone stays signed in.

## 3. Put it on the Home Screen (optional)
- **iPhone / iPad** (Safari): tap the Share button → **Add to Home Screen** → Add. It then opens full screen, like an app.
- **Android** (Chrome): tap ⋮ → **Add to Home screen** (or **Install app**).

## 4. Let it through the firewall (on the Dull computer)
### Windows
1. The first time the server starts, Windows asks whether **Bun** may communicate on networks. Tick **Private networks**, leave Public unticked, and click **Allow**.
2. Check that your home network counts as private: Settings → Network & internet → Wi-Fi (or Ethernet) → your network → **Network profile type: Private network**. On a "Public" network Windows blocks the phone even if you allowed Bun.
3. Missed the question or clicked Cancel: Start menu → search "Allow an app through Windows Firewall" → **Change settings** → find **bun** (there can be two lines; tick both) → tick **Private** → OK. Not in the list: **Allow another app…** → Browse → `bun.exe` (usually in `C:\Users\<you>\.bun\bin`).

### macOS
1. When macOS asks whether **bun** may accept incoming network connections, click **Allow**.
2. Missed it: System Settings → Network → **Firewall** → Options… → find bun → **Allow incoming connections**. If the firewall is off, there is nothing to do.

### Linux
Most desktop Linux installs have no firewall switched on. If yours does:
- ufw (Ubuntu, Mint): `sudo ufw allow {{port}}/tcp`
- firewalld (Fedora): `sudo firewall-cmd --permanent --add-port={{port}}/tcp && sudo firewall-cmd --reload`

Your router keeps the internet out as long as you never forward this port to the computer (see [Keep Dull safe](security.md)).

## If it doesn't work
- **The page never loads (times out)**: check the phone really is on the same Wi-Fi, not a guest network (guest networks usually stop devices from seeing each other). Turn off a VPN app on the phone while at home. Then check step 4 again.
- **Test on the Dull computer itself**: open the same address there (the `192.168…` one, not localhost). If it fails there too, the server only listens on the computer itself (it was started with `DULL_HOST=127.0.0.1`) or isn't running.
- **It worked before and stopped**: the computer probably got a new address from the router. See [Keep the same address](fixed-address.md).
- **"No password yet" on the phone**: create the password on the Dull computer first. See [Your password](password.md).
- **Away from home**: see [Use Dull away from home](away-from-home.md).
