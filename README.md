# Immich automatic Person -> Album (with web UI)

> **This is a fork of [alangrainger/immich-person-to-album](https://github.com/alangrainger/immich-person-to-album)**,
> which provides the core idea and the syncing logic. The original is configured by hand-editing `config.json`.
> This fork adds a password-protected **browser editor** so you can pick people and albums from your Immich server
> and manage rules without touching JSON.
>
> **Why a separate repo?** The editor changes how the app is configured and run (it now includes an HTTP server,
> a persistent config volume and a different Docker setup), so I'm maintaining it independently rather than
> altering the original project's behavior. If you prefer the JSON-only approach, use the original.

![The Album rules editor: connect an Immich account, then add person rules](./screenshot.jpg)

*The web editor. Enter your Immich URL and API key, load your albums and people, then add rules.*

Automatically add people (faces) to an album and keep that album up-to-date. You can then share that automatic person-album 
with another user (for example, a shared album of your children).

You can arbitrarily add any face/person to any album. So you could make a "Family" album which contains all your family 
members and is automatically updated.

Each album can match people with `AND` logic (for example, only photos with both of your children together) or `OR`
logic (photos with any of them). You can also exclude people, or only allow photos with nobody else in them.

You can use API keys from any number of Immich users, so the one Docker container can handle doing automatic
albums for all your users.

**Requires Immich v3.2 or later.** If you are on an older Immich server, use image tag `1.0.2`.

## Setup

### Configure in the browser

1. From this checkout, set `CONFIG_UI_PASSWORD` to a strong private password in a `.env` file next to [docker-compose.yml](./docker-compose.yml).
2. Run `docker compose up --build -d`. Open **http://localhost:3000** and sign in as `admin` with that password.
3. Enter the Immich server URL **as seen from the container** (not `localhost`), an account label, and that user's API key. Click **Load albums and people**.
4. Add a rule. Pick people and either an existing album or **One album per year**. For example, give it the name `Family {year}` and start date `2021-01-01`.
5. Click **Check rules (preview, no changes)** to see what each rule would add or remove and whether anything needs fixing.
6. **Save configuration**, then **Sync saved rules now** or wait for the next scheduled run. Results appear under each rule. Use **New account** to add another user's key and rules.

### Checking and results

- **Preview:** *Check rules* runs your current, even unsaved, rules against Immich without changing anything. Each rule shows how many photos it would add and remove, and each destination album's current photo count, date range and sharing state. A rule that would create a yearly album says so.
- **Rule health:** the check, and every sync, reports a person who no longer exists in Immich, a person with no photos, and an album that was deleted or can't be read. Immich creates new person IDs when you re-run facial recognition for all assets, and merging people retires an ID. The editor saves each person's name with the rule, so after such a change it offers a one-click replacement when exactly one person has that name.
- **Last sync:** the result of the latest run is shown under each rule and kept in `/data/status.json`. Results are hidden for an account once its rules are saved with changes, until the next sync.
- **Large-removal safety check:** with *Remove my unmatched photos*, a sync that would remove ten or more photos **and** more than half of the album is skipped and reported instead of run. This catches a wrong date or a reset face recognition. Tick *Allow removing more than half of the album* (`allowLargeRemoval`) when you really mean it.

The editor writes `/data/config.json` in a named volume. It survives container replacement; back up the volume and protect it because it contains API keys in plain text. Keys are not sent back to the browser. Rule and schedule changes apply without restarting; a sync already in progress finishes with its original configuration. The cron schedule is shared by all accounts.

Only a trusted admin should have access. **By default Compose publishes the editor on loopback only**, so you reach it through an SSH tunnel.

To open it directly on your home network instead, set the machine's LAN IP in `.env` and recreate the container:

```dotenv
EDITOR_BIND=192.168.8.12
```

Then visit `http://192.168.8.12:3000`. The editor uses HTTP Basic authentication **without TLS**, so the admin password and any API key you paste cross the network unencrypted. Only do this on a trusted LAN, use a long unique password, never forward the port to the internet, and give the host a fixed or reserved IP (the container will not start if the bound address disappears). Docker publishes ports around most host firewalls (`ufw`), so restrict access at your router or in the Proxmox firewall if needed. For access from outside your LAN, use an SSH tunnel, a VPN, or an HTTPS reverse proxy.

### Resource limits

The Compose file keeps the container small and contained: 0.5 CPU, 512 MB memory (no swap), a 384 MB Node heap, 64 processes, rotated logs (3 × 10 MB), a read-only root filesystem (only the `/data` volume is writable), no Linux capabilities, and `no-new-privileges`. At idle it uses roughly 20–60 MB. A first sync of a very large library is the heaviest case: the sync keeps only the IDs it needs, and a 100,000-photo backfill peaked at about 345 MB in testing. If you have far more photos per rule, raise `mem_limit` and `--max-old-space-size` together. Inside a Proxmox LXC, Docker applies these limits within the container's own limits, so also check the CT's memory allocation.

### Two accounts contributing to the same yearly albums

For a step-by-step walkthrough, see [Share yearly Immich albums with your partner](./CONFIGURATION-GUIDE.md).

1. On the owner's account, use **One album per year** as usual. In Immich, share at least one of those albums (e.g. `Family 2025`) with the contributor as an **editor**.
2. In the configuration UI, select the contributor's account, **Load albums and people**, and add a rule. Choose **Follow a shared yearly series**. Pick `Family {year}` from the intended owner and select people from the contributor's library.
3. Save once. Each sync uses the photo's UTC capture year to find the corresponding editable album. For example, once `Family 2026` is shared with the contributor, the same rule picks it up. Leave the dates blank to include past and future shared albums, or set bounds to narrow the matches.

The picker recognizes names containing exactly one four-digit number (not part of a longer number). It groups by exact name pattern **and owner ID**. An owned, view-only or differently owned album is never used by this rule. If two editable albums from that owner have the same matching name, the rule reports the ambiguity instead of writing to either. It never creates an album or changes anyone's access; the owner still controls which years to share.

### Headless configuration (existing deployments)

Omit `CONFIG_UI_PASSWORD` and the port mapping to run the scheduler without a web server. The existing read-only file mount and inline `CONFIG` are still supported. For example:

```yaml
services:
  immich-person-to-album:
    image: alangrainger/immich-person-to-album:latest
    restart: always
    volumes:
      - ./config.json:/data/config.json:ro
```

1. Next to your `docker-compose.yml` file, put a copy of [config.json.example](./data/config.json.example) named `config.json`.
2. Edit the `config.json` file as required.

### ...or via Inline configuration

Alternatively, you can add the configuration inline in your `docker-compose.yml` file instead of the `volumes` section, like this:

```yaml
    environment:
      CONFIG: |
        {
          "immichServer": "http://192.168.0.20:2283",
          "schedule": "*/30 * * * *",
          "users": [
            {
              "apiKey": "XXXXXXXXXX",
              "personLinks": [
                {
                  "description": "Joe and Anna together",
                  "albumId": "ZZZZZZZZZZ",
                  "personIds": ["YYYYYYYYYY", "WWWWWWWWWW"],
                  "logic": "AND",
                  "noOtherPeople": true
                }
              ]
            }
          ]
        }
```

For migration to the editor, place your existing JSON at `config.json` in a **writable directory** mounted at `/data` (the container's `node` user, UID 1000, needs write access). Do not use a single-file bind mount: the editor saves by renaming a new file into place. Remove inline `CONFIG` before enabling the editor.

### Person link options

| Field | Required | Default | Meaning |
|---|---|---|---|
| `albumId` | Unless yearly | | The existing album to add photos to. |
| `yearlyAlbumName` | Instead of `albumId` | | Name template containing `{year}`, e.g. `Family {year}`. Requires `dateFrom`. |
| `sharedSeries` | Instead of `albumId` or `yearlyAlbumName` | | Follow editable shared albums, e.g. `{"ownerId":"OWNER_ID","template":"Family {year}"}`. The editor fills in both values. |
| `dateFrom` | Only for `yearlyAlbumName` | | Inclusive start of the Immich capture-time (`takenAt`) range, in UTC. Optional for existing albums and shared series. |
| `dateTo` | No | | Inclusive calendar day (`YYYY-MM-DD`), or **exclusive** exact UTC timestamp (e.g. `2025-01-01T12:00:00Z`). |
| `personIds` | Yes | | A list of one or more person IDs. |
| `logic` | With 2+ people | | `AND` needs every person in the photo. `OR` needs at least one of them. Required when `personIds` has more than one person. |
| `excludePersonIds` | No | `[]` | Photos containing any of these people are not added. |
| `noOtherPeople` | No | `false` | When `true`, photos containing anyone not in `personIds` are not added. |
| `removeUnmatched` | No | `false` | When `true`, photos that no longer match are removed from the album. See below. |
| `allowLargeRemoval` | No | `false` | Lets `removeUnmatched` remove ten or more photos that are more than half of the album in one sync. Otherwise that removal is skipped and reported. |
| `people` | No | | Maps person IDs to the names they had when the editor saved the rule, e.g. `{"ID":"Anna"}`. Only the editor uses it, to find people again after a reset. |
| `description` | No | | Text shown in the log. |

- The old single `personId` field still works.
- You can point two links at the same album to combine different rules.
- `noOtherPeople` only counts faces that have been assigned to a person. Unnamed faces and hidden people do not block a photo.
- Photos are only ever added to an album, never removed, unless you set `removeUnmatched`.
- Either date bound can be omitted for an existing album. For all of 2024, use `2024-01-01` through `2024-12-31`. Dates filter when the asset was taken, not when it was uploaded.
- An owned yearly rule (`yearlyAlbumName`) splits the selected range at January 1 UTC. Leave the end blank to include new years automatically. Only years with matches create an album. Each run reuses a **unique, exactly named album owned by that account**; shared-with-me albums are not adopted. Duplicate owned names are reported instead of guessing. A rename or template change can cause a new album to be created; old albums are not renamed or deleted.

### Removing photos that no longer match

Set `"removeUnmatched": true` on a link to keep its album in sync. This is useful after you fix a wrongly tagged face.

- The API key also needs the `albumAsset.delete` and `user.read` permissions. `user.read` is used to find out which
  user the API key belongs to, so that photos added to the album by other users are left alone.
- **Any of your photos in the album that do not match the link are removed, including photos you added by hand.**
  Comments and likes on a removed photo may be lost.
- Photos that other users added to a shared album are never removed.
- If several links point at the same album, a photo is removed only when it matches none of them.
- If a person ID in the album's links has no photos at all (for example, after you merge two people), nothing is
  removed and a warning is logged. Fix the person ID in your config.
- Photos that only fail the `noOtherPeople` check are not removed.
- If a sync would remove ten or more photos that are more than half of the album, it is skipped and reported. Set `"allowLargeRemoval": true` to allow it. The check needs the `album.read` permission; without it nothing is removed.

### Create an API key

1. Open Immich on desktop
2. Click on your profile picture
3. Click **Account Settings**
4. Go to API Keys
5. Click **New API Key**
6. Give it a name
7. Grant `asset.read` and `albumAsset.create` for syncing. Add `person.read` and `album.read` for editor discovery. Add `person.statistics` and `album.read` for the rule health and album details in the previews and results; the sync still works without them, but `removeUnmatched` also needs `album.read`. Following a shared series needs `album.read` but **not** `album.create`; creating owned yearly albums needs both. Add `albumAsset.delete` and `user.read` if you enable `removeUnmatched`.
8. Click **Create**
9. Copy the new API key into the editor or your headless configuration.

### Get your person and album IDs

Person IDs: 

- Immich → Explore → People → Click person → Copy ID from URL
- Example URL: http://your-server/people/f3437c84-83f9-4e84-9640-0dcd12efd08e
- Person ID: f3437c84-83f9-4e84-9640-0dcd12efd08e

Album IDs:

- Immich → Albums → Click album → Copy ID from URL
- Example URL: http://your-server/albums/ff85e8c5-32e6-49e0-a0ad-e4dd7ef66bce
- Album ID: ff85e8c5-32e6-49e0-a0ad-e4dd7ef66bce

## Troubleshooting

Make sure you can access your Immich API from inside the `immich-person-to-album` container. Run this command from outside the container, making sure to replace the address with your Immich server address:

```bash
docker exec immich-person-to-album sh -c "wget -qO- http://192.168.0.20:2283/api/server/ping"
```

It will return `{"res":"pong"}` if Immich is accessible to the `immich-person-to-album` container.

## Acknowledgements

Thanks to https://github.com/ajb3932/immich-partner-sharing for the idea and for some of the readme text.

The only reason for making this project is that at time of release, the above project [hadn't been updated](https://github.com/ajb3932/immich-partner-sharing/issues/4) to support Immich 2.x.
