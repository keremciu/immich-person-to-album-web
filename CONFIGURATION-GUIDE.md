# Share yearly Immich albums with your partner

Use **two rules in one running instance**: your rule creates albums like `Family 2025`; your partner's rule adds matching photos from their library to those same albums. Only the owner creates albums. Neither person needs to edit JSON.

## 1. Open the editor

**Option A — SSH tunnel (default, most secure).** The editor listens only on the CT's loopback. Run this **on your Mac**, replacing `CT_IP` with the Debian CT's address, not the Proxmox host's:

```bash
ssh -N -L 3300:127.0.0.1:3000 deploy@CT_IP
```

Leave that terminal open and visit **<http://localhost:3300>**.

**Option B — directly on your LAN.** On the CT, add your CT's LAN IP to `.env` next to `docker-compose.yml`, then recreate the container:

```bash
echo 'EDITOR_BIND=192.168.8.12' >> .env
docker compose up -d
```

Then visit **<http://192.168.8.12:3000>** from any device on your network. This uses plain HTTP, so the password and API keys are not encrypted in transit. Use it only on a trusted home LAN with a long unique password, reserve a fixed IP for the CT, and never port-forward it. To go back to the tunnel, delete the `EDITOR_BIND` line and run `docker compose up -d` again.

Sign in as `admin` with the password configured as `CONFIG_UI_PASSWORD`. This is the editor login, not an Immich login.

Each person needs an Immich API key from their own **Account Settings > API Keys**:

| Account | Permissions for this guide |
|---|---|
| Yours (owner) | `asset.read`, `person.read`, `album.read`, `albumAsset.create`, `album.create` |
| Partner (contributor) | `asset.read`, `person.read`, `album.read`, `albumAsset.create` |

## 2. Create the yearly albums under your account

1. In **Connection**, select **New account** (or your saved account). Enter an **Account label**, the **Immich server URL** reachable from the container, and **your** API key. Don't use the editor URL as the Immich URL.
2. Click **Load albums and people**, then **+ Add rule**.
3. Set **Destination** to **One album per year** and **Yearly album name** to `Family {year}`. Type `{year}` literally.
4. For **Start (inclusive)**, enter the earliest date to include, e.g. `2020-01-01`. Leave **End (optional)** blank to include new years. To test just 2025, use `2025-01-01` through `2025-12-31`. The rule uses the UTC date the photo was **taken**, not the upload date.
5. Under **Include people**, choose faces from your library. Hold Command on Mac or Ctrl on Windows/Linux to select several. Choose **Any included person** for photos containing at least one of them, or **All included people** for photos of them together.
6. Leave **Remove my unmatched photos** unchecked: the rule will only add photos. Click **Save configuration**, then **Sync saved rules now**.

**Check in Immich:** a matching photo taken in 2025 should appear in `Family 2025`. An empty year does not create an album. If you already own one album with that exact name, the rule reuses it.

## 3. Let your partner contribute to the same albums

1. **In Immich**, share each yearly album you want your partner to contribute to. Give them the **editor** role, not viewer. Share at least one before the next step so the series appears in the picker.
2. **In the configuration editor**, choose **New account** for your partner, enter their label and API key, then click **Load albums and people**.
3. Click **+ Add rule**. For **Destination**, choose **Follow a shared yearly series**, then pick **`Family {year}` under your name**. Do not select **One album per year** on this account: that would create a separate set of albums.
4. Under **Include people**, select the faces from **your partner's library**. Leave both dates blank to include all shared years. Leave unmatched removal off.
5. Click **Save configuration**, then **Sync saved rules now**. Check a photo from your partner's library with a known capture year: it should appear in the same album as yours.

## When a new year arrives

When your rule creates `Family 2027`, share it with your partner as an editor in Immich. Their existing rule picks it up on the next sync. **No new configuration rule is needed**, but sharing is never changed automatically. If only your partner has matching photos for a year, you can create that year's album yourself and share it.

You can close the browser (and the SSH tunnel, if you use it) when finished. The **Instance schedule (cron)** applies to both accounts and keeps running in the CT.

## If something doesn't appear

- **The shared series isn't listed:** select your partner's account and click **Load albums and people** again after sharing. Confirm the role is editor and the album name contains exactly one four-digit year, as in `Family 2025`.
- **Photos aren't added:** check the capture date, the faces selected under that account, and the match setting. If the owner has two eligible albums with the same name, resolve the duplicate; the sync won't guess.
- **Check the last sync:** the result appears under each rule in the editor. Click **Check rules** for a preview that changes nothing. The full log is available in the CT, from the Compose project directory, with `docker compose logs --tail=50`. Saving a rule doesn't immediately run it; click **Sync saved rules now** or wait for the schedule.
- **A person "no longer exists":** Immich gives people new IDs when you re-run facial recognition for all assets, and merging people retires an ID. Click **Check rules** and use the suggested replacement, or choose the person again.
