  document.querySelectorAll('[data-radio]').forEach((root) => {
    const audio = root.querySelector('[data-audio]');
    const controls = root.querySelector('[data-controls]');
    const play = root.querySelector('[data-play]');
    const volume = root.querySelector('[data-volume]');
    const status = root.querySelector('[data-status]');
    const cover = root.querySelector('[data-cover]');
    const logo = root.querySelector('[data-station-logo]');
    const kicker = root.querySelector('[data-kicker]');
    const title = root.querySelector('[data-title]');
    const artist = root.querySelector('[data-artist]');
    const album = root.querySelector('[data-album]');
    const radioOpen = root.querySelector('[data-radio-open]');
    const radioArt = root.querySelector('[data-radio-art]');
    const picker = root.querySelector('[data-station-picker]');
    const stationNav = root.querySelector('[data-station-nav]');
    const previous = root.querySelector('[data-previous]');
    const next = root.querySelector('[data-next]');
    const position = root.querySelector('[data-position]');
    const announcement = root.querySelector('[data-announcement]');
    const swipeArea = root.querySelector('[data-swipe-area]');
    const station = root.querySelector('[data-station]');
    const mark = root.querySelector('.radio-fallback [data-mark]');
    const markLabel = root.querySelector('[data-mark-label]');
    const quality = root.querySelector('.radio-footer [data-quality]');
    const recent = root.querySelector('[data-recent]');
    const recentList = root.querySelector('[data-recent-list]');
    if (!(audio instanceof HTMLAudioElement) || !(controls instanceof HTMLElement) ||
        !(play instanceof HTMLButtonElement) || !(volume instanceof HTMLInputElement) ||
        !(status instanceof HTMLElement) || !(cover instanceof HTMLImageElement) ||
        !(logo instanceof HTMLImageElement) || !(kicker instanceof HTMLElement) ||
        !(title instanceof HTMLElement) || !(artist instanceof HTMLElement) || !(album instanceof HTMLElement) ||
        !(radioOpen instanceof HTMLElement) || !(radioArt instanceof HTMLElement) ||
        !(picker instanceof HTMLElement) || !(station instanceof HTMLSelectElement) ||
        !(stationNav instanceof HTMLElement) || !(previous instanceof HTMLButtonElement) ||
        !(next instanceof HTMLButtonElement) || !(position instanceof HTMLElement) ||
        !(announcement instanceof HTMLElement) || !(swipeArea instanceof HTMLElement) ||
        !(mark instanceof HTMLElement) || !(markLabel instanceof HTMLElement) || !(quality instanceof HTMLElement)) return;

    const tracksByStation = new Map();
    let wantsPlaying = false;
    let playbackAttempt = 0;
    let awaitingPlayback = false;
    let metadataVersion = 0;
    let timer;
    let hls;
    let hlsLoading;
    const session = globalThis.navigator?.mediaSession;
    audio.volume = Number(volume.value);

    function updateMediaSession() {
      if (!session || typeof MediaMetadata !== 'function') return;
      session.metadata = new MediaMetadata({
        title: title.textContent,
        artist: artist.textContent,
        album: album.textContent,
      });
    }
    if (session) {
      const actions = [
        ['play', () => { if (!wantsPlaying) void start(); }],
        ['pause', stop],
      ];
      for (const [action, handler] of actions) {
        try { session.setActionHandler(action, handler); } catch { /* Unsupported action */ }
      }
    }

    function showRecent(track) {
      if (!recent || !recentList) return;
      const tracks = tracksByStation.get(station.value) ?? [];
      if (track && (track.title !== tracks[0]?.title || track.artist !== tracks[0]?.artist)) {
        tracks.unshift(track);
        tracks.length = Math.min(tracks.length, 6);
        tracksByStation.set(station.value, tracks);
      }
      const earlier = track ? tracks.slice(1, 6) : tracks.slice(0, 5);
      recent.hidden = earlier.length === 0;
      recentList.replaceChildren(...earlier.map(({ title, artist }) => {
        const row = document.createElement('li');
        row.textContent = `${artist} — ${title}`;
        return row;
      }));
    }

    function showStationLogo(option) {
      logo.hidden = true;
      mark.hidden = false;
      markLabel.hidden = false;
      if (!option.dataset.logo) { logo.removeAttribute('src'); return; }
      logo.src = option.dataset.logo;
    }
    logo.addEventListener('load', () => { logo.hidden = false; mark.hidden = true; markLabel.hidden = true; });
    logo.addEventListener('error', () => { logo.hidden = true; mark.hidden = false; markLabel.hidden = false; });
    showStationLogo(station.selectedOptions[0]);

    function loadHls() {
      if (window.Hls) return Promise.resolve(window.Hls);
      if (!hlsLoading) {
        hlsLoading = new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = '/assets/vendor/hls.min.js';
          script.onload = () => window.Hls ? resolve(window.Hls) : reject(new Error('HLS unavailable'));
          script.onerror = () => { script.remove(); reject(new Error('HLS unavailable')); };
          document.head.appendChild(script);
        }).catch((error) => { hlsLoading = undefined; throw error; });
      }
      return hlsLoading;
    }
    function showPlayback(playing, message) {
      root.dataset.playing = String(playing);
      play.setAttribute('aria-pressed', String(playing));
      status.textContent = message;
      if (session && !playing) session.playbackState = 'paused';
    }
    function stop() {
      wantsPlaying = false;
      playbackAttempt += 1;
      awaitingPlayback = false;
      audio.pause();
      if (hls) { hls.destroy(); hls = undefined; }
      audio.removeAttribute('src');
      audio.load();
      showPlayback(false, 'Paused');
    }
    function fail(attempt) {
      if (wantsPlaying && attempt === playbackAttempt) {
        stop();
        showPlayback(false, 'Stream unavailable. Try again.');
      }
    }
    async function start() {
      wantsPlaying = true;
      awaitingPlayback = true;
      const attempt = ++playbackAttempt;
      if (hls) { hls.destroy(); hls = undefined; }
      const option = station.selectedOptions[0];
      showPlayback(true, 'Connecting…');
      updateMediaSession();
      if (!timer && root.closest('[data-radio-dock]:not([open])')) void refresh();
      try {
        if (option.dataset.kind === 'hls' && !audio.canPlayType('application/vnd.apple.mpegurl')) {
          const Hls = await loadHls();
          if (!wantsPlaying || attempt !== playbackAttempt) return;
          if (!Hls.isSupported()) throw new Error('HLS unsupported');
          hls = new Hls({ enableWorker: false });
          hls.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) fail(attempt); });
          const attached = new Promise((resolve) => hls.on(Hls.Events.MEDIA_ATTACHED, resolve));
          hls.loadSource(option.dataset.url);
          hls.attachMedia(audio);
          await attached;
          if (!wantsPlaying || attempt !== playbackAttempt) return;
        } else {
          audio.src = option.dataset.url;
        }
        await audio.play();
      } catch { fail(attempt); }
    }
    play.addEventListener('click', () => { if (wantsPlaying) stop(); else void start(); });
    volume.addEventListener('input', () => { audio.volume = Number(volume.value); });
    function applyStation() {
      const resume = wantsPlaying;
      stop();
      metadataVersion += 1;
      clearTimeout(timer);
      timer = undefined;
      const option = station.selectedOptions[0];
      position.textContent = `${station.selectedIndex + 1} / ${station.options.length}`;
      announcement.textContent = `Station ${station.selectedIndex + 1} of ${station.options.length}: ${option.textContent}`;
      mark.textContent = option.dataset.mark;
      markLabel.textContent = option.textContent;
      showStationLogo(option);
      kicker.textContent = 'ON AIR';
      quality.textContent = option.dataset.quality;
      title.textContent = option.textContent;
      artist.textContent = ['paradise','travny'].includes(station.value) ? 'Loading track details…' : 'Live radio';
      album.textContent = '';
      radioOpen.hidden = station.value !== 'travny';
      if (radioOpen.hidden) {
        radioArt.removeAttribute('href');
        radioArt.removeAttribute('aria-label');
      } else {
        radioArt.setAttribute('href', radioOpen.getAttribute('href'));
        radioArt.setAttribute('aria-label', 'Open Radio Bartek player in a new tab');
      }
      cover.hidden = true;
      cover.removeAttribute('src');
      showRecent();
      if (session?.metadata) updateMediaSession();
      void refresh();
      if (option.dataset.kind === 'hls' && !audio.canPlayType('application/vnd.apple.mpegurl')) void loadHls().catch(() => {});
      if (resume) void start();
    }
    station.addEventListener('change', applyStation);
    function moveStation(direction) {
      const count = station.options.length;
      if (count < 2) return;
      station.selectedIndex = (station.selectedIndex + direction + count) % count;
      applyStation();
      if (typeof swipeArea.animate === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        swipeArea.animate([{ transform:`translateX(${direction * 18}px)`, opacity:0.55 }, { transform:'translateX(0)', opacity:1 }],
          { duration:180, easing:'ease-out' });
      }
    }
    previous.addEventListener('click', () => moveStation(-1));
    next.addEventListener('click', () => moveStation(1));
    let touchStart;
    swipeArea.addEventListener('touchstart', (event) => {
      if (event.touches.length !== 1) { touchStart = undefined; return; }
      touchStart = { x:event.touches[0].clientX, y:event.touches[0].clientY };
    }, { passive:true });
    swipeArea.addEventListener('touchend', (event) => {
      const touch = event.changedTouches[0], start = touchStart;
      touchStart = undefined;
      if (!touch || !start) return;
      const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
      if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        // Suppress a synthetic link click after a horizontal swipe.
        if (event.cancelable) event.preventDefault();
        moveStation(dx < 0 ? 1 : -1);
      }
    }, { passive:false });
    swipeArea.addEventListener('touchcancel', () => { touchStart = undefined; }, { passive:true });
    audio.addEventListener('play', () => {
      awaitingPlayback = false;
      if (!wantsPlaying) {
        wantsPlaying = true;
        playbackAttempt += 1;
        if (hls) hls.startLoad();
        showPlayback(true, 'Connecting…');
      }
    });
    audio.addEventListener('pause', () => {
      if (audio.paused && wantsPlaying && !awaitingPlayback) {
        wantsPlaying = false;
        playbackAttempt += 1;
        if (hls) hls.stopLoad();
        showPlayback(false, 'Paused');
      }
    });
    audio.addEventListener('playing', () => {
      if (!wantsPlaying) return;
      if (session) session.playbackState = 'playing';
      showPlayback(true, 'Playing live');
    });
    audio.addEventListener('waiting', () => { if (wantsPlaying) showPlayback(true, 'Buffering…'); });
    audio.addEventListener('error', () => { if (wantsPlaying && audio.error) fail(playbackAttempt); });
    cover.addEventListener('load', () => {
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        cover.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      }
    });
    cover.addEventListener('error', () => { cover.hidden = true; cover.removeAttribute('src'); });
    audio.hidden = true;
    controls.hidden = false;
    picker.hidden = false;
    stationNav.hidden = false;

    async function refresh() {
      if (!wantsPlaying && (document.hidden || root.closest('[data-radio-dock]:not([open])'))) return;
      const version = ++metadataVersion;
      try {
        const endpoint = station.value === 'paradise' ? '/api/radio-now' : `/api/radio-station?station=${encodeURIComponent(station.value)}`;
        const response = await fetch(endpoint, { cache:'no-store', signal:AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error('metadata unavailable');
        const track = await response.json();
        if (version !== metadataVersion) return;
        const hasDetails = typeof track.title === 'string' && typeof track.artist === 'string';
        title.textContent = hasDetails ? track.title : station.selectedOptions[0].textContent;
        artist.textContent = hasDetails ? track.artist : 'Live radio';
        kicker.textContent = track.kind === 'recent' ? 'RECENTLY PLAYED' : 'ON AIR';
        album.textContent = track.album || '';
        if (track.cover) {
          if (cover.getAttribute('src') !== track.cover) cover.src = track.cover;
          cover.hidden = false;
        }
        else { cover.hidden = true; cover.removeAttribute('src'); }
        const isTrack = ['track', 'recent'].includes(track.kind) || station.value === 'paradise';
        showRecent(hasDetails && isTrack ? { title: track.title, artist: track.artist } : null);
      } catch {
        if (version !== metadataVersion) return;
        title.textContent = station.selectedOptions[0].textContent;
        artist.textContent = ['paradise','travny'].includes(station.value) ? 'Track details unavailable' : 'Live radio';
        kicker.textContent = 'ON AIR';
        album.textContent = '';
        cover.hidden = true;
        cover.removeAttribute('src');
        showRecent();
      } finally {
        if (version === metadataVersion) {
          clearTimeout(timer);
          if (wantsPlaying || session?.metadata) updateMediaSession();
          timer = setTimeout(() => {
            timer = undefined;
            void refresh();
          }, station.value === 'travny' ? 10000 : 30000);
        }
      }
    }
    document.addEventListener('visibilitychange', () => {
      metadataVersion += 1;
      clearTimeout(timer);
      timer = undefined;
      if (wantsPlaying || !document.hidden) void refresh();
    });
    document.addEventListener('toggle', (event) => {
      if (event.target.matches?.('[data-radio-dock][open]') && event.target.contains(root)) void refresh();
    }, true);
    let dock = root.closest('[data-radio-dock]');
    document.addEventListener('astro:page-load', () => {
      const currentDock = root.closest('[data-radio-dock]');
      if (dock !== currentDock && !currentDock && !timer) void refresh();
      dock = currentDock;
    });
    artist.textContent = 'Loading track details…';
    void refresh();
  });
