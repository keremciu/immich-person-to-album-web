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
- **Large-removal safety check:** with *Remove my unmatched photos*, a sync that would remove ten or more photos **and** more than half of the album is skipped and reported instead of run. This catches a wrong date or a reset face recognition. Tick *Allow removing more than half of the album* when you really mean it.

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

### Coming from the original project

This project is configured only through the editor. To import an existing `config.json`, put it in the `/data` volume (the container's `node` user, UID 1000, needs write access; do not use a single-file bind mount, because the editor saves by renaming a new file into place). The editor then shows its accounts and rules. The old `CONFIG` environment variable and a read-only `config.json` mount are not supported; for a JSON-only setup use [the original project](https://github.com/alangrainger/immich-person-to-album).

### How rules behave

- Photos are only ever added to an album, never removed, unless you tick *Remove my unmatched photos* (see below).
- You can create two rules for the same album to combine different people or date ranges.
- Dates filter when the photo was **taken**, not when it was uploaded.
- *Nobody else in the photo* only counts faces that Immich has assigned to a person. Unassigned faces and hidden people do not block a photo.
- **One album per year** splits the date range at January 1 UTC. Leave the end date blank to include new years automatically. Only years with matching photos create an album. Each run reuses a **unique, exactly named album owned by that account**; albums shared with you are not adopted, and duplicate names are reported instead of guessing. If you rename the template, a new album is created; old albums are never renamed or deleted.

### Removing photos that no longer match

Tick *Remove my unmatched photos from this album* on a rule to keep its album in sync. This is useful after you fix a wrongly tagged face.

- The API key also needs the `albumAsset.delete` and `user.read` permissions. `user.read` is used to find out which
  user the API key belongs to, so that photos added to the album by other users are left alone.
- **Any of your photos in the album that do not match the link are removed, including photos you added by hand.**
  Comments and likes on a removed photo may be lost.
- Photos that other users added to a shared album are never removed.
- If several links point at the same album, a photo is removed only when it matches none of them.
- If a person ID in the album's links has no photos at all (for example, after you merge two people), nothing is
  removed and a warning is logged. Choose the person again in the editor.
- Photos that only fail the `noOtherPeople` check are not removed.
- If a sync would remove ten or more photos that are more than half of the album, it is skipped and reported. Tick *Allow removing more than half of the album* to allow it. The check needs the `album.read` permission; without it nothing is removed.

### Create an API key

1. Open Immich on desktop
2. Click on your profile picture
3. Click **Account Settings**
4. Go to API Keys
5. Click **New API Key**
6. Give it a name
7. Grant `asset.read` and `albumAsset.create` for syncing. Add `person.read` and `album.read` for editor discovery. Add `person.statistics` and `album.read` for the rule health and album details in the previews and results; the sync still works without them, but removing unmatched photos also needs `album.read`. Following a shared series needs `album.read` but **not** `album.create`; creating owned yearly albums needs both. Add `albumAsset.delete` and `user.read` if you tick *Remove my unmatched photos*.
8. Click **Create**
9. Copy the new API key into the editor.

### People without a name

Faces you haven't named in Immich appear in the editor as `Unnamed (<id>)`. To work out who one is, open that person in Immich (Explore → People → click the face) and compare the ID at the end of the URL, `/people/<id>`. Naming the person in Immich first is easier.

## Troubleshooting

Make sure you can access your Immich API from inside the `immich-person-to-album` container. Run this command from outside the container, making sure to replace the address with your Immich server address:

```bash
docker exec immich-person-to-album sh -c "wget -qO- http://192.168.0.20:2283/api/server/ping"
```

It will return `{"res":"pong"}` if Immich is accessible to the `immich-person-to-album` container.

## Acknowledgements

This project is a fork of [alangrainger/immich-person-to-album](https://github.com/alangrainger/immich-person-to-album) by Alan Grainger. The syncing logic and the idea of keeping person albums up to date come from that project, and it is used here under its [AGPL-3.0 license](./LICENSE). This fork adds the web editor, previews, rule health checks and sync results.

Alan's project in turn thanks https://github.com/ajb3932/immich-partner-sharing for the original idea and some of the README text.
