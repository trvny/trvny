"use strict";

const $ = (id) => document.getElementById(id);
const audio = $("stream");
const button = $("play-button");
const icon = $("play-icon");
const title = $("track-title");
const artist = $("track-artist");
const album = $("track-album");
const artwork = $("artwork");
const backdrop = $("art-backdrop");
const placeholder = $("art-placeholder");
const status = $("stream-status");
const label = $("play-label");
const queue = $("queue");
const volume = $("volume");

audio.volume = Number(volume.value) / 100;
let current = null;
let clockSkew = 0;
let previousSignature = "";

function clock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const value = Math.floor(seconds);
  return String(Math.floor(value / 60)).padStart(2, "0") + ":" +
    String(value % 60).padStart(2, "0");
}

function updateProgress() {
  if (!current || !current.startedAt || !current.duration) {
    $("time-label").textContent = "--:-- / --:--";
    $("progress-fill").style.width = "0%";
    return;
  }
  const start = Date.parse(current.startedAt);
  const elapsed = Math.max(0, (Date.now() + clockSkew - start) / 1000);
  const total = Number(current.duration);
  if (!Number.isFinite(start) || !Number.isFinite(total) || total <= 0) return;
  $("progress-fill").style.width = Math.min(100, elapsed / total * 100) + "%";
  $("time-label").textContent = clock(Math.min(elapsed, total)) + " / " + clock(total);
}

function updateQueue(items) {
  queue.replaceChildren();
  if (!items || !items.length) {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.className = "queue-entry";
    span.textContent = "Fresh shuffle after this track";
    li.append(span);
    queue.append(li);
    return;
  }
  items.forEach((item, index) => {
    const li = document.createElement("li");
    const number = document.createElement("span");
    number.className = "queue-count";
    number.textContent = String(index + 1).padStart(2, "0");
    const entry = document.createElement("span");
    entry.className = "queue-entry";
    const name = document.createElement("strong");
    name.textContent = item?.title || "Unknown track";
    const by = document.createElement("small");
    by.textContent = item?.artist || "Radio Bartek";
    entry.append(name, by);
    li.append(number, entry);
    queue.append(li);
  });
}

function mediaControls() {
  if (!("mediaSession" in navigator)) return;
  const play = () => startPlayback();
  const pause = () => stopPlayback();
  for (const [action, callback] of [["play", play], ["pause", pause], ["stop", pause]]) {
    try { navigator.mediaSession.setActionHandler(action, callback); } catch {}
  }
}

function updateMediaSession(song, coverFailed = false) {
  if (!("mediaSession" in navigator) || !("MediaMetadata" in window)) return;
  const cover = !coverFailed && song.cover ? new URL(song.cover, location.href).href : "";
  navigator.mediaSession.metadata = new MediaMetadata({
    title: song.title || "Radio Bartek",
    artist: song.artist || "Live broadcast",
    album: song.album || "Radio Bartek",
    artwork: cover ? [{ src: cover, sizes: "600x600", type: cover.endsWith(".png") ? "image/png" : "image/jpeg" }] :
      [{ src: "/logo.png?v=20261215", sizes: "512x512", type: "image/png" }],
  });
}

function showSong(song) {
  title.textContent = song.title || "Untitled";
  artist.textContent = song.artist || "Unknown artist";
  album.textContent = song.album || "Radio Bartek";
  const src = song.cover || "";
  artwork.hidden = !src;
  backdrop.hidden = !src;
  placeholder.hidden = Boolean(src);
  if (src) {
    artwork.src = src;
    backdrop.src = src;
  } else {
    artwork.removeAttribute("src");
    backdrop.removeAttribute("src");
  }
  document.title = (song.title || "Live") + " · Radio Bartek";
  updateMediaSession(song);
}

artwork.addEventListener("error", () => {
  artwork.hidden = true;
  backdrop.hidden = true;
  placeholder.hidden = false;
  if (current) updateMediaSession(current, true);
});

async function refresh() {
  try {
    const response = await fetch("/api/now.json", { cache: "no-store" });
    if (!response.ok) throw new Error("No live metadata");
    const data = await response.json();
    if (data.updatedAt) clockSkew = Date.parse(data.updatedAt) - Date.now();
    if (!data.song) {
      title.textContent = "Waiting for the next track";
      artist.textContent = "The station is online";
      return;
    }
    current = data.song;
    const signature = [data.song.title, data.song.artist, data.song.startedAt].join("|");
    if (signature !== previousSignature) {
      showSong(data.song);
      updateQueue(data.next);
      previousSignature = signature;
    }
    updateProgress();
  } catch {
    if (!current) {
      title.textContent = "Signal detected";
      artist.textContent = "Metadata temporarily unavailable";
    }
  }
}

function refreshTransport() {
  const playing = !audio.paused && !audio.ended;
  button.classList.toggle("playing", playing);
  icon.textContent = playing ? "Ⅱ" : "▶";
  button.setAttribute("aria-label", playing ? "Stop live radio" : "Play live radio");
  label.textContent = playing ? "Listening live" : "Listen live";
  if (playing) {
    status.textContent = "Connected to the shared broadcast";
  } else if (status.textContent === "Connected to the shared broadcast") {
    status.textContent = "Tap to rejoin the live broadcast";
  }
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  }
}

async function startPlayback() {
  try {
    // Reconnect rather than resume a stale buffered position.
    if (!audio.getAttribute("src")) audio.src = "/radiobartek.mp3";
    status.textContent = "Connecting...";
    await audio.play();
    refreshTransport();
  } catch {
    status.textContent = "Could not connect. Tap to retry.";
    refreshTransport();
  }
}

function stopPlayback() {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  refreshTransport();
}

button.addEventListener("click", () => {
  if (audio.paused) startPlayback();
  else stopPlayback();
});
volume.addEventListener("input", () => {
  audio.volume = Number(volume.value) / 100;
});
audio.addEventListener("play", refreshTransport);
audio.addEventListener("playing", refreshTransport);
audio.addEventListener("pause", refreshTransport);
audio.addEventListener("error", () => {
  status.textContent = "Stream interrupted. Tap to retry.";
  refreshTransport();
});

mediaControls();
refresh();
setInterval(refresh, 8000);
setInterval(updateProgress, 1000);
