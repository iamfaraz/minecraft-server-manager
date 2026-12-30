# Notifications and push

The **Notifications** page (owner) sends alerts to Discord, ntfy, any webhook, or straight to your phone or browser.

## Events

| Group | Event | On by default |
| --- | --- | --- |
| Servers | Crashed | Yes |
| Servers | Out of memory | Yes |
| Servers | Started, Stopped | No |
| Performance | Lag | Yes |
| Performance | Lag over | No |
| Players | Player joined, Player left | No |
| Backups | Backup done | No |
| Backups | Backup failed (including off-site uploads) | Yes |
| Updates | Update available | No |
| Schedule | Task ran | No |
| Schedule | Task failed | Yes |

The **Recent events** list on the page shows the latest alerts, whether or not a channel was set up.

## Channels

Click **Add channel**, choose the kind, the events and, optionally, which servers.

- **Discord:** paste a channel webhook URL (Channel settings → Integrations → Webhooks).
- **ntfy:** a topic URL such as `https://ntfy.sh/my-secret-topic` (or your own ntfy server); install the ntfy app and subscribe to the topic.
- **Webhook:** any URL; Blockhost POSTs a JSON body with the alert.
- **Browser push:** see below.

**Test** sends a sample alert. A channel that keeps failing shows the last error.

## Push notifications on your phone or computer

1. Open Blockhost over **HTTPS** (or on `localhost`); browsers only allow push there. Put it behind a reverse proxy with a certificate, or use a tunnel such as Tailscale.
2. On a phone, install the app first (iPhone: Share → *Add to Home Screen*; Android: menu → *Install app*) and open it from the home screen.
3. Under **Notifications → Push notifications on this device**, click **Turn on for this browser** and allow notifications.

The device appears as a *Browser push* channel, named after the browser and system, with the default events; edit it to choose others. Tapping a notification opens the server's page. **Turn off** removes it. A device that unsubscribes (for example after clearing site data) is turned off automatically.

Push messages are encrypted for each device (RFC 8291) and signed with keys Blockhost makes on first use and keeps in `data/vapid.json`.
