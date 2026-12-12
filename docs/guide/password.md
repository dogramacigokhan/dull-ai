# Your password

## In short
Dull has one password. You create it once, **on the computer Dull runs on**, at `http://localhost:{{port}}`; then you sign in with it on your phone and other devices. Forgot it: delete `auth.json` in the secrets folder and create a new one the same way.

## Create it (first run)
1. On the Dull computer, open `http://localhost:{{port}}` in a browser.
2. Let the browser suggest a strong password and save it, then click **Create password**.
3. On your phone or another computer, open the server's address (see [Open Dull on your phone](reach-from-phone.md)) and sign in. The browser can fill in the saved password; the device stays signed in.

Why only on that computer: anyone on your network can open the sign-in page, so the very first password may only be set by someone sitting at the Dull computer.

## The Dull computer has no screen (headless)
Create the password through an SSH tunnel: it makes the server's port look local on your laptop.
1. On your laptop: `ssh -L {{port}}:localhost:{{port}} <you>@<server address>` and keep that window open.
2. On the laptop, open `http://localhost:{{port}}` and create the password.
3. Close the SSH window. From now on sign in at the server's normal address.

## Change it
Settings → Access → Password → **Change**. Every other signed-in device is signed out and needs the new password.

## Forgot it
1. On the Dull computer, open the secrets folder (Settings → About shows it on a signed-in device; by default `creds/dull` in your home folder).
2. Delete the file `auth.json` there. This also signs out every device.
3. Open `http://localhost:{{port}}` on the Dull computer and create a new password.

Nothing else is lost: tasks, projects, paired computers and Pushover keys stay.

## If it doesn't work
- **"No password yet" on the phone**: create it on the Dull computer first (above).
- **The Dull computer shows "No password yet" too**: open exactly `http://localhost:{{port}}` (not the `192.168…` address).
- **It asks you to wait**: after 5 wrong passwords in 5 minutes a device has to wait a few minutes.
