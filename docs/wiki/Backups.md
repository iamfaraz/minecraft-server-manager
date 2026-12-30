# Backups

## Taking backups

On the **Backups** tab, **Back up now** takes a backup of the world or of the whole server folder. Running servers are not stopped: Blockhost freezes saving through the console (`save-off` / `save-all flush` on Java; `save hold` / `save query` on Bedrock, copying files to the exact length the server reports), so the backup is consistent and nobody is kicked.

Backups are `.tar.gz` files under `data/servers/<id>/backups/`. Download, restore or delete them from the tab.

## Schedules and retention

Under **Settings → Scheduled backups** pick how often (hourly, every 6 hours or daily), whether to back up the world or the whole server, and what to keep:

- **Keep:** the newest N scheduled backups.
- **Also keep one per day / per week:** the newest backup of each of the last N days and weeks, so you can go back a month without keeping every hourly one. Weeks start on Monday.

Backups you take by hand are never deleted automatically. For backups at an exact time of day, use a *Backup* task on the [Schedule](Schedule.md) tab.

## Restoring

- **Whole backup:** **Restore** replaces the server with the backup. The server is stopped first.
- **Single files:** the folder button on a backup lists its contents. Tick files or folders (one player's data, a config, one dimension) and restore just those. World files can only be restored while the server is stopped. If the world was renamed since, files go to the current world folder.
- **Into a new server:** in **New server**, import the world from one of an existing server's backups.

## Off-site copies

Keep copies off the machine with [rclone](https://rclone.org), which supports Backblaze B2, Amazon S3 and compatible stores, Google Drive, Dropbox, SFTP and many more. The image includes rclone. This is owner only.

1. On any computer, run `rclone config` and set up a remote (for example `b2`).
2. In Blockhost, open **Storage → Off-site backups** and paste the contents of the `rclone.conf` it wrote.
3. Enter a destination such as `b2:my-bucket/blockhost`, choose how many copies to keep there, and click **Test** (it writes, lists and deletes a small file).
4. Turn it on. New backups upload to `<destination>/<server id>/`.

Each backup shows whether its off-site copy worked, and a failed upload sends a *Backup failed* notification. **Upload** sends an older backup by hand. The Backups tab lists the off-site copies with a button to download one back so you can restore it.

The config holds your storage keys. It is kept in `data/rclone/rclone.conf` with mode 600 and never sent back to the browser.
