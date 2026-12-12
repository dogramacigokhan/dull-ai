# Notifications

## In short
Two ways, use either or both:
- **Pushover**: a separate app on the phone (free for 30 days, then a one-time purchase per phone platform). Paste its API token and your user key into Settings → Notifications.
- **Push to your iPhone without an extra app**: Dull's own Home Screen app gets the notifications. It needs an `https://` address for Dull (Tailscale Serve gives one), then a switch in Settings → Notifications → Push to this device.

Both follow the same **When to notify** choices. Turn Pushover off with its switch any time; the keys stay.

## A. Pushover

### 1. Get the Pushover keys
1. Install **Pushover** on your phone (App Store or Google Play) and create an account in the app or at [pushover.net](https://pushover.net).
2. Sign in at pushover.net. Your **User Key** is shown on the first page; copy it.
3. On the same page, under "Your Applications", click **Create an Application/API Token**. Name it `Dull`, accept the terms and click **Create Application**. Copy its **API Token/Key**.

### 2. Add them to Dull
1. Settings → Notifications · Pushover → App token + user key → **Set up**.
2. Paste the API token into **App token** and the user key into **User key**, then **Save keys**. The server keeps them in its secrets folder and never shows them again.
3. Tap **Send test**: your phone should ring within seconds.

### 3. Set the Link base
A Pushover notification's "Open task" link starts with the Link base. Set it to the address you open Dull at on your phone, e.g. `{{serverUrl}}` at home, or the Tailscale address if you want links to work away from home too (see [Use Dull away from home](away-from-home.md)). Without it, the links can't open Dull. (Push to the iPhone doesn't need it: tapping one opens the task inside the app.)

## B. Push to your iPhone (no extra app)
Needs iOS 16.4 or later.

### 1. Give Dull an https address
An iPhone gets push only from an `https://` address. The easy way is Tailscale Serve (Tailscale on the Dull computer and the phone; see [Use Dull away from home](away-from-home.md)):
1. In the Tailscale admin console → DNS: turn on **MagicDNS** and **HTTPS Certificates**.
2. On the Dull computer: `tailscale serve --bg {{port}}`. It prints the address, like `https://<computer name>.<your tailnet>.ts.net`.

Details: "Optional: HTTPS with Tailscale Serve" in [Use Dull away from home](away-from-home.md).

### 2. Add it to the Home Screen
Open that https address in **Safari** on the iPhone and sign in, then Share → **Add to Home Screen**. This icon replaces the old `http://` one: a different address is a separate app, so you sign in once more and can delete the old icon.

### 3. Turn it on
Open Dull **from that icon** → Settings → Notifications → Push to this device → turn on **This iPhone** → **Allow**.

### 4. Test it
Tap **Send test**: the iPhone should show it within seconds.

### Computers
Chrome, Edge and Safari on a computer work the same: open Dull at `http://localhost:{{port}}` on the Dull computer itself, or at the https address anywhere, then turn on its switch in the same place (it is named after the computer and browser, e.g. **This Mac · Safari**). Every device that is on is listed there; remove one with its bin button.

## C. Choose what rings
Under **When to notify**, pick per event (needs you, failed, done, milestones):
- **High**: rings, even in quiet hours.
- **Normal**: rings.
- **Quiet**: arrives without a sound. iPhone push can't be silent: it still rings, so use a Focus to mute it.

**Quiet hours** keep everything but High silent at night.

## If it doesn't work
- **Pushover's test fails with an error**: a key is wrong; set them up again (a token has 30 characters, a user key too).
- **Pushover's test says sent, but nothing arrives**: open the Pushover app on the phone once and allow its notifications in the phone's settings.
- **"Open task" opens nothing (Pushover)**: check the Link base; the phone must be able to open that address.
- **Settings shows the steps instead of the switch**: the page is `http://` or a Safari tab. Open the https address from its Home Screen icon.
- **"Blocked"**: notifications were refused once. iPhone: Settings → Notifications → Dull → Allow Notifications. Computer: the site's settings in the browser (the lock or tune icon next to the address).
- **The iPhone test says sent, but nothing arrives**: check Focus and Settings → Notifications → Dull; turn the switch off and on again.
- **A device shows an error in red**: its push service refused the last push. Turn push off and on again on that device, or remove it.
