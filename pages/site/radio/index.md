# TRAVNY Radio

> Live, experimental Internet-only music station from the TRAVNY hub. Continuous shuffled MP3 stream with track metadata and album artwork.

Canonical information page: https://bartek.lol/radio/
Main hub player: https://bartek.lol/#radio

Playback continues across hub pages with the radio dock, including GitHubowa Kraina.
The history lists tracks received for the selected station during this tab session.
Start playback manually. Reloads and visits to another host open a new player.
Standalone player: https://radio.bartek.lol/
Direct stream: https://radio.bartek.lol/radio.mp3

## Stream

- Format: MP3 (audio/mpeg), original source bitrate (CBR or VBR; varies by track).
- Playout: always-on shuffled library using Ezstream MP3 passthrough and Icecast distribution. No live transcoding or loudness processing.
- Service: Internet-only. No terrestrial broadcast frequency.
- The hub defaults to TRAVNY Radio; Radio Paradise, Trójka, Czwórka and BBC Radio 1 remain available in the station picker.
- Playback requires a user gesture in browsers that prevent autoplay.

## Now-playing APIs

Hub API (normalized; public, read-only):
https://bartek.lol/api/radio-station?station=travny

Successful responses use JSON fields `title`, `artist`, `album`, `cover`, and `kind` (`track`). The cover URL is an HTTPS image hosted by the radio server, or an empty string if unavailable. A temporary upstream failure returns HTTP 502 with `{"error":"metadata_unavailable"}`. Successful hub responses are edge-cacheable for five seconds; do not interpret them as sample-accurate synchronization.

Radio source API (richer state and queue):
https://radio.bartek.lol/api/now.json

A direct `https://radio.bartek.lol/*` request is redirected to the radio server's `*.ts.net` host. For audio players that dislike redirects, use https://travny-radio.taild44c6c.ts.net/radio.mp3 directly.

The canonical station information and structured data live at https://bartek.lol/radio/. The audio and source metadata live on the radio server. The hub adapter normalizes existing metadata, not a second now-playing database.

## WebMCP

Browser-native agents can call `get_travny_radio_now` on TRAVNY hub pages that support `document.modelContext.registerTool`. The tool uses the fixed same-origin hub API and returns the current track plus stream and player links. No arbitrary URL input, filesystem access, playback control or radio administration. Browsers without WebMCP can use the public GET API instead.

## Discovery

- Site LLM guide: https://bartek.lol/llms.txt
- Full machine-readable guide: https://bartek.lol/llms-full.txt
- Sitemap: https://bartek.lol/sitemap.xml
- Website source: https://github.com/trvny/trvny/tree/main/pages

## VM operations

The public hub repository owns the radio frontend and API adapter, not the Google Cloud VM configuration. The commands below help discover the actual deployed services before changing them. Do not treat example service or directory names as confirmed production settings. Do not commit credentials, licensed music, private VM addresses or access tokens.

### Locate and connect

Google Cloud project: `travny`. Identify the actual zone and instance from Google Cloud Console (Compute Engine > VM instances) or:

```sh
gcloud config set project travny
gcloud compute instances list --format='table(name,zone,status,machineType)'
gcloud compute ssh VM_NAME --zone ZONE
```

Replace `VM_NAME` and `ZONE` with values returned by the listing. Confirm the login and environment before proceeding:

```sh
hostnamectl
cat /etc/os-release
systemctl list-units --type=service --all | grep -Ei 'icecast|ezstream|radio'
sudo ss -lntp
```

The live source is exposed via `travny-radio.taild44c6c.ts.net`; the public alias `radio.bartek.lol` redirects to it. Public URLs do not establish which services, paths or OS release exist on the VM.

### Find the active music library and AutoDJ configuration

```sh
systemctl list-unit-files | grep -Ei 'icecast|ezstream|radio'
ps auxww | grep -Ei '[e]zstream|[i]cecast|[r]adio'
sudo systemctl cat SERVICE_NAME
sudo systemctl show SERVICE_NAME -p User -p ExecStart -p WorkingDirectory
```

Use the discovered unit name for `SERVICE_NAME`. Inspect the service's configuration and playlist references. Record the *verified* library directory, playlist file, service names, config location, ownership and mount points in an access-controlled operational inventory. Keep secrets and private playlists out of the public repo. Avoid copying sample paths from guides directly to the production VM.

### Add tracks safely

1. Confirm library and playlist paths from the running unit/config. Take a backup or snapshot of the playlist and inventory.
2. Stage new, properly licensed MP3 files outside the live library. Compare content hashes against existing songs; avoid duplicates even when filenames differ. Check streams and tags with `ffprobe`.
3. Copy only missing files to the confirmed library, preserving service-user ownership and permissions. Update the actual playlist using the server's existing playlist-generation workflow. Avoid recursive overwrites or deletion based solely on a partial local folder.
4. Validate playlist entries and permissions. If reload is supported, use the discovered unit's documented reload command; otherwise perform a controlled restart during a suitable window. Verify live stream and now-playing metadata after the change.

Example checks, run after choosing the correct directory:

```sh
find MUSIC_DIR -type f -iname '*.mp3' -print0 | xargs -0 -r sha256sum
ffprobe -v error -show_entries format=duration,bit_rate -of default=noprint_wrappers=1 TRACK.mp3
curl -fsS https://radio.bartek.lol/api/now.json
curl -fsSI https://radio.bartek.lol/radio.mp3
```

A HEAD response alone does not prove sustained streaming. Test audio playback in a real client.

### Patching and recovery

Before OS updates, confirm distribution, available disk, snapshots/backups, service status and the current playlist. For Debian/Ubuntu systems only:

```sh
sudo apt update
apt list --upgradable
sudo apt upgrade
sudo systemctl --failed
sudo journalctl -u SERVICE_NAME -n 100 --no-pager
```

Do not issue `dist-upgrade`, `full-upgrade` or change the Debian release without a dedicated migration plan, backup and rollback. Recheck streaming, metadata, service startup and logs after ordinary updates. A reboot should be planned, not assumed safe.

### Incident checks

```sh
sudo systemctl status SERVICE_NAME --no-pager
sudo journalctl -u SERVICE_NAME --since '30 minutes ago' --no-pager
df -h
df -i
free -h
curl -fsS https://radio.bartek.lol/api/now.json
curl -fsS 'https://bartek.lol/api/radio-station?station=travny'
```

If the station is unavailable, distinguish VM/service failure from Tailscale/HTTPS routing or hub API adapter failure. Restore the last known-good playlist/configuration before attempting broad changes. Google Cloud VM snapshots/backups and the music library are **not** included in the GitHub repository backup workflow.

### Operational inventory still to confirm on the VM

Instance/zone, OS release, systemd unit names, active config paths, music/playlist directories, storage mounts, playlist generation process, rotation/backup policy, and restart/reload method. Once verified, replace this discovery checklist with concrete commands in this same guide; do not create a second canonical operator manual.
