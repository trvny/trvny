# Radio Bartek

> Live MP3 · original source bitrate (CBR/VBR) · shuffled AutoDJ · track metadata and artwork.

Canonical player and information page: https://bartek.lol/radio/
Main hub player: https://bartek.lol/#radio

The station page and hub share the same inline player; playback continues across hub pages with the radio dock, including GitHubowa Kraina.
The history lists tracks received for the selected station during this tab session.
Start playback manually. Reloads and visits to another host open a new player.
Standalone player: https://radio.bartek.lol/
Direct stream: https://radio.bartek.lol/radiobartek.mp3 (`/radio.mp3` still works)

## Stream

- Format: MP3 (audio/mpeg), original source bitrate (CBR or VBR; varies by track).
- Playout: always-on shuffled library using Ezstream MP3 passthrough and Icecast distribution. No live transcoding or loudness processing.
- In-stream metadata: ICY `StreamTitle` (artist - title) and `StreamUrl` (cover image), like Radio Paradise. Sent by the web status service; ezstream's own updates are off.
- Service: Internet-only. No terrestrial broadcast frequency.
- The hub defaults to Radio Bartek; Radio Paradise, Trójka, Czwórka and BBC Radio 1 remain available in the station picker.
- Playback requires a user gesture in browsers that prevent autoplay.

## Now-playing APIs

Hub API (normalized; public, read-only):
https://bartek.lol/api/radio-station?station=travny

Successful responses use JSON fields `title`, `artist`, `album`, `cover`, and `kind` (`track`). The cover URL is an HTTPS image hosted by the radio server, or an empty string if unavailable. A temporary upstream failure returns HTTP 502 with `{"error":"metadata_unavailable"}`. Successful hub responses are edge-cacheable for five seconds; do not interpret them as sample-accurate synchronization.

Radio source API (richer state and queue):
https://radio.bartek.lol/api/now.json

A direct `https://radio.bartek.lol/*` request is redirected to the radio server's `*.ts.net` host. For audio players that dislike redirects, use https://radio-bartek.taild44c6c.ts.net/radiobartek.mp3 directly.

The canonical station information and structured data live at https://bartek.lol/radio/. The audio and source metadata live on the radio server. The hub adapter normalizes existing metadata, not a second now-playing database.

## WebMCP

Browser-native agents can call `get_travny_radio_now` on TRAVNY hub pages that support `document.modelContext.registerTool`. The tool uses the fixed same-origin hub API and returns the current track plus stream and player links. No arbitrary URL input, filesystem access, playback control or radio administration. Browsers without WebMCP can use the public GET API instead.

## Discovery

- Site LLM guide: https://bartek.lol/llms.txt
- Full machine-readable guide: https://bartek.lol/llms-full.txt
- Sitemap: https://bartek.lol/sitemap.xml
- Website source: https://github.com/trvny/trvny/tree/main/pages

## VM operations

Verified on 2026-12-21. GCP project `travny`, Compute Engine instance `radio-bartek` (only the boot disk
is still named `travny-radio`), zone `us-central1-a`, machine type `e2-micro`. Debian 13 (trixie). Direct SSH timed out; IAP SSH worked. VM-side code/configuration is not deployed by the hub Worker; a copy without secrets is in
[`stuff/radio-vm`](https://github.com/trvny/trvny/tree/main/stuff/radio-vm).

### Connect

From an authenticated Google Cloud CLI:

```sh
gcloud compute ssh radio-bartek --project=travny --zone=us-central1-a --tunnel-through-iap
```

Or Compute Engine > VM instances > radio-bartek > SSH (authorized account). Do not open public SSH/firewall access just to bypass IAP.

### Service and path map

| Concern | Actual location |
| --- | --- |
| MP3 library (flat directory) | `/srv/radio/music` |
| Catalog, rotation, sync state | `/srv/radio/{catalog,rotation,sync-state}.json` |
| Cover cache, quarantined files | `/srv/radio/{artwork,quarantine}/` |
| Playout | `radio-bartek.service`, `/usr/local/bin/radio-bartek-playout.py` |
| Drive import | `radio-bartek-sync.service`, `/usr/local/bin/radio-bartek-sync.py` |
| Sync timer | `radio-bartek-sync.timer` (daily, 05:00 Europe/Warsaw) |
| Sync lock, Python venv | `/srv/radio/sync.lock`, `/opt/radio-bartek-venv/` |
| Web status publisher | `radio-bartek-web-status.service`, `/usr/local/bin/radio-bartek-web-status.py` |
| Public server files | `/var/www/radio-bartek/` (generated JSON and artwork) |
| Icecast | `icecast2.service`, `/etc/icecast2/icecast.xml` |
| HTTPS and routing | `nginx.service`, `tailscaled.service` |

Radio scripts and state run as user `radio`. Custom systemd units under `/etc/systemd/system/`. Credentials remain on the VM. Never publish environment file contents, source-folder identifiers, private IPs, SSH keys, or the MP3 library. The old `playlist.ffcat` is not the active AutoDJ rotation; Python refreshes the shuffled cycle at track boundaries.

### Add tracks via Drive

The Drive folder is an inbox: upload licensed MP3s, wait for the import, then delete them from Drive.
The sync only adds. It never removes a track because it is gone from Drive.

- The folder is checked once a day. To import right after an upload, start a run (if one is already
  going, let it finish first: a second start only joins it):
  `gcloud compute ssh radio-bartek --project=travny --zone=us-central1-a --tunnel-through-iap --command 'sudo systemctl start radio-bartek-sync.service'`
- `safeToDelete` in <https://radio.bartek.lol/api/now.json> lists the files still in Drive that are
  already in the library, as of the last run (published a few seconds after it ends). Delete only what
  is listed, and nothing uploaded since that run started. One run imports up to 40 tracks.
- Same content as an existing track: skipped. Same name, different content: replaces the track
  (old file kept in quarantine for 14 days).
- Downloads stop when less than 2 GiB would stay free; the unit then fails and the files stay in Drive.

Run by hand:

```sh
sudo -u radio /usr/bin/flock -n /srv/radio/sync.lock \
  /opt/radio-bartek-venv/bin/python /usr/local/bin/radio-bartek-sync.py --dry-run
sudo systemctl start radio-bartek-sync.service
sudo journalctl -u radio-bartek-sync.service -n 100 --no-pager
```

### Remove a track

On the VM, move it out of the library and rebuild the catalog; playout notices at the next track:

```sh
sudo -u radio mkdir -p /srv/radio/quarantine/manual
sudo -u radio mv "/srv/radio/music/TRACK.mp3" /srv/radio/quarantine/manual/
sudo -u radio /usr/bin/flock -n /srv/radio/sync.lock \
  /opt/radio-bartek-venv/bin/python /usr/local/bin/radio-bartek-sync.py --reindex-only
```

For individual staged MP3 validation: `ffprobe -v error -show_streams -show_format -of json TRACK.mp3`.

### System updates

Debian 13, not the old Debian 12 image. Before updating, review disk headroom and package changes, verify VM/config backup and current service health.

```sh
cat /etc/os-release
df -h /
sudo apt update
apt list --upgradable
sudo apt upgrade
sudo systemctl --failed
```

Review config-file prompts; preserve local Icecast/radio settings. No unattended release migration or reboot. Avoid touching the Python venv without a tested dependency/rollback plan. After patching verify status and audio. Only restart services if needed; playout restart interrupts listeners.

### Diagnostics and recovery

```sh
systemctl status radio-bartek.service radio-bartek-web-status.service icecast2.service nginx.service tailscaled.service --no-pager
sudo journalctl -u radio-bartek.service -u radio-bartek-web-status.service -u icecast2.service --since '30 minutes ago' --no-pager
sudo journalctl -u radio-bartek-sync.service -n 100 --no-pager
systemctl is-enabled radio-bartek-sync.timer
df -h /srv/radio
free -h
curl -fsSL --max-time 10 https://radio.bartek.lol/api/now.json
curl -fsSIL --max-time 10 https://radio.bartek.lol/radiobartek.mp3
curl -fsS --max-time 10 'https://bartek.lol/api/radio-station?station=travny'
```

HEAD checks HTTP only; listen in a real client to verify sustained audio. Source healthy but hub API fails: inspect Worker adapter, not library. Origin fails: inspect VM services, disk, Icecast, nginx and Tailscale. Sync fails: leave current playout alone; the files are still in Drive. For config recovery use the last known-good backup; retain permissions and restart only affected services. The GitHub backup protects repository history, **not** VM disks or media. Confirm separate VM recovery coverage before risky changes.
