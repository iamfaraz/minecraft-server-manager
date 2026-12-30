# Troubleshooting and FAQ

**Bedrock players can't join; the console mentions `TRANSPORT TYPE ERROR` or NetherNet.**
Set Settings → *Network transport* to NetherNet and restart. In Docker bridge networking, check *Advertised IP for NetherNet* (or use host networking). See [Bedrock](Bedrock.md#nethernet-and-raknet).

**A Bedrock restart says "Waiting for port 19132…".**
The previous run's connections are still closing. With the current image this happens at most once after updating Blockhost (and always on ARM hosts). It clears within 60 seconds.

**The Players tab says device info needs Bridge 1.3, or the Performance tab can't measure the tick rate.**
Update the Bridge from the notice on the Overview page, then restart the server.

**The Device column says "Not reported yet".**
The player joined before the Bridge started, or before Blockhost was restarted. Blockhost asks again when the Players tab opens (at most every 30 seconds); otherwise it appears when they rejoin or change input.

**Why can't I see a player's phone model?**
Bedrock doesn't expose it, nor any hardware details. Java servers report nothing about devices.

**Push notifications: the button is missing or says HTTPS is needed.**
Browsers only allow push on HTTPS or `localhost`. On iPhone, add Blockhost to the home screen first and open it from there.

**Discord chat bridge doesn't post game chat from Bedrock.**
Bedrock doesn't print chat to its console, so there's nothing to relay. Joins and leaves work.

**Off-site backup failed.**
Open Storage → Off-site backups and click **Test**. The error comes from rclone; check the remote name in the destination matches your `rclone.conf`.

**Java server shows as sleeping but doesn't start when I join.**
*Start again when someone joins* must be on (Schedule tab). The player is disconnected with a message; they rejoin after about a minute.

**The server ran out of memory.**
Lower the heap of other servers or raise `MCSM_MEMORY_LIMIT`. The System page shows the budget.

**Charts or text look wrong after switching theme.**
Reload the page once. If something stays unreadable in a light theme, please report which page.

**I lost my two-factor device.**
Use one of your recovery codes. For other users, the owner can reset their two-factor login under Users.
