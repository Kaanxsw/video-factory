(() => {
  'use strict';

  /* ==================== CONSTANTS & STORAGE KEYS ==================== */
  const STORAGE = {
    LIKES: 'kaedra_likes_v1',
    CUSTOM_PLAYLISTS: 'kaedra_custom_playlists_v1',
    EXTRA_TRACKS: 'kaedra_extra_tracks_v1',
    RECENT: 'kaedra_recent_v1',
    PREFS: 'kaedra_prefs_v1',
  };

  const LIKED_PLAYLIST_ID = '__liked__';
  const DEFAULT_COVER = './icons/icon-512.png';
  const YT_WINDOW_MAX = 100;

  const HERO_TINTS = [
    '#1f4e35',
    '#293a59',
    '#4c2348',
    '#522b1e',
    '#1e3f52',
    '#3b2c54',
  ];

  /* ==================== STATE ==================== */
  const state = {
    basePlaylists: [],
    customPlaylists: [],
    extraTracks: {}, // { [playlistId]: Track[] }
    likedIds: [],
    recentIds: [],
    trackById: new Map(),

    // Navigation
    route: { view: 'home', playlistId: null },
    history: [],
    searchQuery: '',
    searchFilter: 'all',
    libraryFilter: 'all',
    playlistFilter: '',

    // Playback
    activePlaylistId: null,
    activeContextName: 'Kaedra Music',
    queue: [], // Track[]
    queueIndex: -1,
    originalQueue: [], // Track[] before shuffle
    currentTrack: null,
    isPlaying: false,
    usingBackup: false,
    shuffle: false,
    repeatMode: 'off', // 'off' | 'all' | 'one'
    volume: 100,
    muted: false,
    isSeeking: false,
    consecutiveErrors: 0,

    // Sleep Timer
    sleepMode: null, // null | 'time' | 'track_end'
    sleepEndTime: 0,
    sleepStopPending: false,

    // YouTube Player (Playlist Queue Mode)
    ytPlayer: null,
    ytReady: false,
    ytLoaded: false,
    ytWindow: [], // Array<{ queueIndex, track, videoId, useBackup }>
    ytWindowIndex: -1,
    ytWindowShuffled: false,
    ytNativeShuffle: false,
    backupOverrideIds: new Set(),
    expectedVideoId: null,
    expectedUntil: 0,
    isRecentering: false,
    pendingPlay: null,
    stuckTimer: null,

    // Modal state
    selectedPlColor: 'linear-gradient(135deg,#1DB954,#0d4d25)',
    menuTrack: null,
    menuPlaylistId: null,
    fetchedYtMeta: null,
  };

  /* ==================== HELPERS ==================== */
  const $ = (id) => document.getElementById(id);

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      console.warn('localStorage kayıt hatası:', err);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function formatTotalDuration(tracks) {
    const totalMs = tracks.reduce((acc, t) => acc + (t.durationMs || 0), 0);
    const totalMin = Math.round(totalMs / 60000);
    if (totalMin < 60) return `${totalMin} dk`;
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h} sa ${m} dk` : `${h} sa`;
  }

  function normalizeText(str) {
    return String(str || '')
      .replace(/İ/g, 'i')
      .replace(/I/g, 'i')
      .replace(/ı/g, 'i')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function getGreeting() {
    const h = new Date().getHours();
    if (h >= 5 && h < 12) return 'Günaydın';
    if (h >= 12 && h < 18) return 'İyi günler';
    if (h >= 18 && h < 23) return 'İyi akşamlar';
    return 'İyi geceler';
  }

  function extractYouTubeId(input) {
    if (!input) return null;
    const trimmed = input.trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
    const patterns = [
      /[?&]v=([a-zA-Z0-9_-]{11})/,
      /youtu\.be\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
      /youtube\.com\/live\/([a-zA-Z0-9_-]{11})/,
    ];
    for (const re of patterns) {
      const m = trimmed.match(re);
      if (m) return m[1];
    }
    return null;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function setSliderProgress(input, pct) {
    if (!input) return;
    const clamped = Math.max(0, Math.min(100, pct));
    input.style.setProperty('--pct', `${clamped}%`);
  }

  /* ==================== DATA MODEL ==================== */
  function rebuildTrackIndex() {
    state.trackById.clear();
    for (const pl of state.basePlaylists) {
      for (const t of pl.tracks) {
        if (!state.trackById.has(t.id)) state.trackById.set(t.id, t);
      }
      const extras = state.extraTracks[pl.id] || [];
      for (const t of extras) {
        state.trackById.set(t.id, t);
      }
    }
    for (const pl of state.customPlaylists) {
      for (const t of pl.tracks || []) {
        state.trackById.set(t.id, t);
      }
    }
    const likedExtras = state.extraTracks[LIKED_PLAYLIST_ID] || [];
    for (const t of likedExtras) {
      state.trackById.set(t.id, t);
    }
  }

  function getLikedTracks() {
    const tracks = [];
    const seen = new Set();
    for (const id of state.likedIds) {
      if (seen.has(id)) continue;
      const t = state.trackById.get(id);
      if (t) {
        seen.add(id);
        tracks.push(t);
      }
    }
    return tracks;
  }

  function getAllPlaylists() {
    const likedTracks = getLikedTracks();
    const likedPlaylist = {
      id: LIKED_PLAYLIST_ID,
      name: 'Beğenilen Şarkılar',
      description: 'Kalp koyduğun tüm favori parçaların burada saklanır.',
      owner: 'Sen',
      cover: null,
      isLiked: true,
      isCustom: false,
      tint: '#3c2585',
      tracks: likedTracks,
    };

    const builtins = state.basePlaylists.map((pl, idx) => {
      const extras = state.extraTracks[pl.id] || [];
      return {
        ...pl,
        isLiked: false,
        isCustom: false,
        tint: HERO_TINTS[idx % HERO_TINTS.length],
        tracks: [...extras, ...pl.tracks],
      };
    });

    const customs = state.customPlaylists.map((pl, idx) => ({
      ...pl,
      owner: 'Sen',
      isLiked: false,
      isCustom: true,
      tint: HERO_TINTS[(idx + 2) % HERO_TINTS.length],
      tracks: pl.tracks || [],
    }));

    return [likedPlaylist, ...builtins, ...customs];
  }

  function getPlaylistById(id) {
    return getAllPlaylists().find((p) => p.id === id) || null;
  }

  function isLiked(trackId) {
    return state.likedIds.includes(trackId);
  }

  function toggleLike(track) {
    if (!track) return;
    const idx = state.likedIds.indexOf(track.id);
    if (idx >= 0) {
      state.likedIds.splice(idx, 1);
      showToast('Beğenilen Şarkılardan çıkarıldı');
    } else {
      state.likedIds.unshift(track.id);
      state.trackById.set(track.id, track);
      showToast('Beğenilen Şarkılara eklendi');
    }
    saveJSON(STORAGE.LIKES, state.likedIds);
    syncPlayerLikeButtons();
    renderSidebarPlaylists();
    if (state.route.view === 'playlist' && state.route.playlistId === LIKED_PLAYLIST_ID) {
      renderCurrentView();
    } else {
      // Update heart icon in visible track rows without full re-render
      document.querySelectorAll(`.row-like-btn[data-track-id="${CSS.escape(track.id)}"]`).forEach((btn) => {
        btn.classList.toggle('liked', isLiked(track.id));
      });
    }
  }

  function recordRecent(trackId) {
    state.recentIds = [trackId, ...state.recentIds.filter((id) => id !== trackId)].slice(0, 24);
    saveJSON(STORAGE.RECENT, state.recentIds);
  }

  function savePrefs() {
    saveJSON(STORAGE.PREFS, {
      volume: state.volume,
      shuffle: state.shuffle,
      repeatMode: state.repeatMode,
      lastTrackId: state.currentTrack?.id || null,
      lastPlaylistId: state.activePlaylistId,
    });
  }

  /* ==================== YOUTUBE AUDIO ENGINE (PLAYLIST QUEUE MODE) ==================== */
  function resolveVideoForTrack(track) {
    if (!track) return { videoId: '', useBackup: false };
    const hasDistinctBackup = Boolean(track.backupYoutubeId && track.backupYoutubeId !== track.youtubeId);
    const useBackup = hasDistinctBackup && state.backupOverrideIds.has(track.id);
    const videoId = useBackup
      ? track.backupYoutubeId
      : (track.youtubeId || track.backupYoutubeId || '');
    return { videoId, useBackup };
  }

  /**
   * Builds a sliding window of up to YT_WINDOW_MAX (100) tracks centered around
   * centerQueueIndex, wrapping around the start/end of state.queue so Previous
   * and Next are ALWAYS populated even on the very first or last song.
   */
  function buildYouTubeWindow(centerQueueIndex) {
    const N = state.queue.length;
    if (N === 0) return { items: [], startIndex: 0 };

    const safeCenter = ((centerQueueIndex % N) + N) % N;
    const makeEntry = (qIdx) => {
      const track = state.queue[qIdx];
      const { videoId, useBackup } = resolveVideoForTrack(track);
      return { queueIndex: qIdx, track, videoId, useBackup };
    };

    if (N === 1) {
      const single = makeEntry(0);
      return { items: single.videoId ? [single] : [], startIndex: 0 };
    }

    if (N === 2) {
      // Place center track in the middle so both Prev and Next exist in YouTube playlist
      const other = (safeCenter + 1) % 2;
      const items = [makeEntry(other), makeEntry(safeCenter), makeEntry(other)].filter((x) => x.videoId);
      const startIndex = items.length === 3 ? 1 : 0;
      return { items, startIndex };
    }

    const winSize = Math.min(N, YT_WINDOW_MAX);
    const before = Math.floor((winSize - 1) / 2); // 49 for 100-item window
    const after = winSize - 1 - before;           // 50 for 100-item window
    const items = [];
    let startIndex = 0;

    for (let offset = -before; offset <= after; offset++) {
      const qIdx = ((safeCenter + offset) % N + N) % N;
      const entry = makeEntry(qIdx);
      if (!entry.videoId) continue;
      if (offset === 0) startIndex = items.length;
      items.push(entry);
    }

    return { items, startIndex };
  }

  function initYTPlayer() {
    if (state.ytPlayer || !window.YT || !window.YT.Player) return;
    const origin = window.location.origin && window.location.origin.startsWith('http')
      ? window.location.origin
      : undefined;

    state.ytPlayer = new window.YT.Player('yt-player', {
      width: '240',
      height: '240',
      playerVars: {
        autoplay: 1,
        controls: 0,
        disablekb: 1,
        fs: 0,
        iv_load_policy: 3,
        modestbranding: 1,
        playsinline: 1,
        rel: 0,
        ...(origin ? { origin } : {}),
      },
      events: {
        onReady: () => {
          state.ytReady = true;
          try {
            state.ytPlayer.setVolume(state.muted ? 0 : state.volume);
          } catch {}
          if (state.pendingPlay) {
            const p = state.pendingPlay;
            state.pendingPlay = null;
            loadQueueWindow(p.queueIndex, p.startSeconds, p.autoplay);
          }
        },
        onStateChange: onYTStateChange,
        onError: onYTError,
      },
    });
  }

  window.onYouTubeIframeAPIReady = () => {
    initYTPlayer();
  };

  function clearStuckWatchdog() {
    if (state.stuckTimer) {
      clearTimeout(state.stuckTimer);
      state.stuckTimer = null;
    }
  }

  function startStuckWatchdog(trackSnapshot, wasBackup) {
    clearStuckWatchdog();
    state.stuckTimer = setTimeout(() => {
      if (!state.currentTrack || state.currentTrack.id !== trackSnapshot.id) return;
      if (!state.ytPlayer || typeof state.ytPlayer.getPlayerState !== 'function') return;
      const ytState = state.ytPlayer.getPlayerState();
      // If still unstarted (-1) or cued (5) after 12s, attempt backup failover
      if (ytState === -1 || ytState === 5) {
        if (!wasBackup && trackSnapshot.backupYoutubeId && trackSnapshot.backupYoutubeId !== trackSnapshot.youtubeId) {
          state.backupOverrideIds.add(trackSnapshot.id);
          showToast('Yedek kaynağa geçiliyor...');
          loadQueueWindow(state.queueIndex, 0, true);
        } else {
          handleTrackUnplayable();
        }
      }
    }, 12000);
  }

  function loadQueueWindow(centerQueueIndex, startSeconds = 0, autoplay = true) {
    const { items, startIndex } = buildYouTubeWindow(centerQueueIndex);
    if (!items.length) {
      handleTrackUnplayable();
      return;
    }

    state.ytWindow = items;
    state.ytWindowIndex = startIndex;
    state.ytWindowShuffled = state.shuffle;
    state.ytNativeShuffle = false;

    const activeEntry = items[startIndex];
    state.usingBackup = activeEntry.useBackup;
    updateSourceIndicator();

    if (!state.ytReady || !state.ytPlayer || typeof state.ytPlayer.loadPlaylist !== 'function') {
      state.pendingPlay = { queueIndex: centerQueueIndex, startSeconds, autoplay };
      initYTPlayer();
      return;
    }

    clearStuckWatchdog();
    state.ytLoaded = true;
    state.expectedVideoId = activeEntry.videoId;
    state.expectedUntil = Date.now() + 2600;

    const videoIds = items.map((it) => it.videoId);
    const safeStartSec = Number.isFinite(startSeconds) && startSeconds > 0 ? Math.floor(startSeconds) : 0;

    try {
      if (autoplay) {
        state.ytPlayer.loadPlaylist(videoIds, startIndex, safeStartSec);
        state.ytPlayer.setVolume(state.muted ? 0 : state.volume);
        startStuckWatchdog(activeEntry.track, activeEntry.useBackup);
      } else if (typeof state.ytPlayer.cuePlaylist === 'function') {
        state.ytPlayer.cuePlaylist(videoIds, startIndex, safeStartSec);
      }
      if (typeof state.ytPlayer.setLoop === 'function') state.ytPlayer.setLoop(true);
      if (typeof state.ytPlayer.setShuffle === 'function') state.ytPlayer.setShuffle(false);
    } catch (err) {
      console.error('YouTube loadPlaylist hatası:', err);
      onYTError({ data: 150 });
    }
  }

  /**
   * Reads player.getVideoData().video_id & getPlaylistIndex() to keep the app UI,
   * active track highlight, cover, duration, and Media Session in sync whenever
   * the user presses Next/Prev from the OS/Brave notification panel or a track
   * auto-advances while the screen is locked.
   */
  function syncTrackFromYouTubePlayer(ytStateCode = null) {
    if (!state.ytPlayer || !state.ytLoaded) return;

    let ytVid = '';
    let ytIdx = -1;
    try {
      ytVid = state.ytPlayer.getVideoData?.()?.video_id || '';
      ytIdx = typeof state.ytPlayer.getPlaylistIndex === 'function'
        ? state.ytPlayer.getPlaylistIndex()
        : -1;
    } catch {
      return;
    }
    if (!ytVid) return;

    const YTState = window.YT?.PlayerState;
    // Ignore stale transitional video_id briefly while a manual loadPlaylist/next/prev switches
    if (state.expectedVideoId) {
      if (ytVid === state.expectedVideoId) {
        state.expectedVideoId = null;
        state.expectedUntil = 0;
      } else if (Date.now() < state.expectedUntil && ytStateCode !== YTState?.PLAYING) {
        return;
      } else {
        state.expectedVideoId = null;
        state.expectedUntil = 0;
      }
    }

    // Resolve matched track from ytWindow (exact index first, then nearest videoId match)
    let matchedWinIdx = -1;
    let matchedEntry = null;

    if (
      !state.ytNativeShuffle &&
      Number.isInteger(ytIdx) &&
      ytIdx >= 0 &&
      ytIdx < state.ytWindow.length &&
      state.ytWindow[ytIdx].videoId === ytVid
    ) {
      matchedWinIdx = ytIdx;
      matchedEntry = state.ytWindow[ytIdx];
    } else {
      // Find closest matching entry in ytWindow (also works when ytNativeShuffle reorders indices)
      let bestDist = Infinity;
      for (let i = 0; i < state.ytWindow.length; i++) {
        const item = state.ytWindow[i];
        if (item.videoId === ytVid || item.track.youtubeId === ytVid || item.track.backupYoutubeId === ytVid) {
          const dist = Math.abs(i - Math.max(0, state.ytWindowIndex));
          if (dist < bestDist) {
            bestDist = dist;
            matchedWinIdx = i;
            matchedEntry = item;
          }
        }
      }
    }

    let matchedTrack = matchedEntry?.track || null;
    let matchedQueueIdx = matchedEntry ? matchedEntry.queueIndex : -1;
    let matchedUseBackup = matchedEntry ? matchedEntry.useBackup : false;

    // Fallback search across full queue or entire library if not in current window
    if (!matchedTrack) {
      const qIdx = state.queue.findIndex((t) => t.youtubeId === ytVid || t.backupYoutubeId === ytVid);
      if (qIdx >= 0) {
        matchedQueueIdx = qIdx;
        matchedTrack = state.queue[qIdx];
        matchedUseBackup = matchedTrack.backupYoutubeId === ytVid && matchedTrack.youtubeId !== ytVid;
      } else {
        for (const t of state.trackById.values()) {
          if (t.youtubeId === ytVid || t.backupYoutubeId === ytVid) {
            matchedTrack = t;
            matchedUseBackup = t.backupYoutubeId === ytVid && t.youtubeId !== ytVid;
            break;
          }
        }
      }
    }

    if (!matchedTrack) return;

    const trackChanged = !state.currentTrack || state.currentTrack.id !== matchedTrack.id;
    const queueIdxChanged = matchedQueueIdx >= 0 && matchedQueueIdx !== state.queueIndex;
    const winIdxChanged = matchedWinIdx >= 0 && matchedWinIdx !== state.ytWindowIndex;

    if (matchedWinIdx >= 0) state.ytWindowIndex = matchedWinIdx;
    if (matchedQueueIdx >= 0) state.queueIndex = matchedQueueIdx;
    state.usingBackup = matchedUseBackup;

    if (trackChanged || queueIdxChanged || winIdxChanged) {
      state.currentTrack = matchedTrack;
      if (trackChanged) {
        recordRecent(matchedTrack.id);
        savePrefs();
      }
      updateTrackMetaUI(matchedTrack);
      highlightActiveTrackRows();
      renderSidebarPlaylists();
      updateMediaSession(state.isPlaying);

      // Immediately refresh duration display for the new track
      const dur = getDurationSafe();
      $('dp-time-dur').textContent = formatDuration(dur);
      $('np-time-dur').textContent = formatDuration(dur);

      // If playlist exceeds 100 tracks and we reached the sliding window edge, re-center seamlessly
      if (
        trackChanged &&
        state.queue.length > YT_WINDOW_MAX &&
        !state.ytNativeShuffle &&
        !state.isRecentering &&
        matchedWinIdx >= 0 &&
        (matchedWinIdx <= 1 || matchedWinIdx >= state.ytWindow.length - 2)
      ) {
        state.isRecentering = true;
        const curSec = getCurrentTimeSafe();
        loadQueueWindow(state.queueIndex, curSec > 1 ? curSec : 0, state.isPlaying);
        setTimeout(() => { state.isRecentering = false; }, 1800);
      }
    }
  }

  function onYTStateChange(event) {
    const YTState = window.YT?.PlayerState;
    if (!YTState) return;

    // Handle "stop at end of track" sleep timer even if YouTube already auto-cued next track
    if (state.sleepStopPending && (event.data === YTState.PLAYING || event.data === YTState.BUFFERING)) {
      state.sleepStopPending = false;
      try { state.ytPlayer?.pauseVideo(); } catch {}
      state.isPlaying = false;
      updatePlayStateUI();
      updateMediaSession(false);
      return;
    }

    // Always sync active track metadata with YouTube's actual video_id on state transitions
    if (
      event.data === YTState.PLAYING ||
      event.data === YTState.BUFFERING ||
      event.data === YTState.PAUSED ||
      event.data === YTState.CUED ||
      event.data === YTState.UNSTARTED
    ) {
      syncTrackFromYouTubePlayer(event.data);
    }

    if (event.data === YTState.PLAYING) {
      clearStuckWatchdog();
      state.consecutiveErrors = 0;
      state.isPlaying = true;
      try { state.ytPlayer?.setLoop(true); } catch {}
      updatePlayStateUI();
      updateMediaSession(true);
    } else if (event.data === YTState.PAUSED) {
      clearStuckWatchdog();
      state.isPlaying = false;
      updatePlayStateUI();
      updateMediaSession(false);
    } else if (event.data === YTState.ENDED) {
      clearStuckWatchdog();
      if (state.sleepMode === 'track_end') {
        clearSleepTimer();
        state.sleepStopPending = true;
        try { state.ytPlayer?.pauseVideo(); } catch {}
        state.isPlaying = false;
        updatePlayStateUI();
        updateMediaSession(false);
        showToast('Uyku zamanlayıcısı: Şarkı bitti, oynatma durduruldu.');
        return;
      }
      if (state.repeatMode === 'one' && state.ytPlayer) {
        try {
          if (state.ytWindowIndex >= 0 && typeof state.ytPlayer.playVideoAt === 'function') {
            state.ytPlayer.playVideoAt(state.ytWindowIndex);
          } else {
            state.ytPlayer.seekTo(0, true);
            state.ytPlayer.playVideo();
          }
        } catch {}
      }
      // Otherwise let YouTube's native playlist seamlessly auto-advance to the next track
      // (keeps background / lock-screen playback alive; syncTrackFromYouTubePlayer updates UI).
    }
  }

  function onYTError(event) {
    clearStuckWatchdog();
    syncTrackFromYouTubePlayer();
    console.warn('YouTube Player Hatası:', event?.data, 'Track:', state.currentTrack?.title);
    const track = state.currentTrack;
    if (!track) return;

    // Step 1: Failover to backup YouTube ID inside the playlist window if not yet tried
    if (!state.usingBackup && track.backupYoutubeId && track.backupYoutubeId !== track.youtubeId) {
      state.backupOverrideIds.add(track.id);
      showToast('Yedek kaynağa geçiliyor...');
      loadQueueWindow(state.queueIndex, 0, true);
      return;
    }

    // Step 2: Skip to next track
    handleTrackUnplayable();
  }

  function handleTrackUnplayable() {
    state.consecutiveErrors += 1;
    if (state.consecutiveErrors >= 5 || state.queue.length <= 1) {
      state.isPlaying = false;
      updatePlayStateUI();
      showToast('Oynatma başlatılamadı. İnternet bağlantını kontrol edip tekrar dokun.');
      return;
    }
    showToast('Kaynak açılamadı, sıradaki şarkıya geçiliyor...');
    playNext(true, true);
  }

  /* ==================== MEDIA SESSION API (LOCK SCREEN CONTROLS) ==================== */
  function updateMediaSession(isPlayingNow) {
    const track = state.currentTrack;
    if (!track) return;

    document.title = isPlayingNow
      ? `${track.title} • ${track.artist} | Kaedra Music`
      : 'Kaedra Music';

    if (!('mediaSession' in navigator)) return;

    const artUrl = track.coverLarge || track.cover || new URL(DEFAULT_COVER, window.location.href).href;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || state.activeContextName || 'Kaedra Music',
        artwork: [
          { src: artUrl, sizes: '96x96', type: 'image/jpeg' },
          { src: artUrl, sizes: '192x192', type: 'image/jpeg' },
          { src: artUrl, sizes: '300x300', type: 'image/jpeg' },
          { src: artUrl, sizes: '512x512', type: 'image/jpeg' },
        ],
      });
      navigator.mediaSession.playbackState = isPlayingNow ? 'playing' : 'paused';
      registerMediaSessionHandlers();
    } catch (err) {
      console.warn('MediaSession metadata hatası:', err);
    }
  }

  function registerMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    const bind = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    };
    bind('play', () => togglePlayPause(true));
    bind('pause', () => togglePlayPause(false));
    bind('previoustrack', () => playPrev());
    bind('nexttrack', () => playNext(false));
    bind('seekbackward', (d) => seekBy(-(d?.seekOffset || 10)));
    bind('seekforward', (d) => seekBy(d?.seekOffset || 10));
    bind('seekto', (d) => {
      if (d && Number.isFinite(d.seekTime) && state.ytPlayer?.seekTo) {
        state.ytPlayer.seekTo(d.seekTime, true);
      }
    });
    bind('stop', () => togglePlayPause(false));
  }

  function updateMediaSessionPosition(pos, dur) {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const safePos = Math.max(0, Math.min(pos, dur));
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: 1.0,
        position: safePos,
      });
    } catch {}
  }

  /* ==================== PLAYBACK CONTROLS ==================== */
  function shuffleArray(arr, pinnedTrack = null) {
    const rest = pinnedTrack ? arr.filter((t) => t.id !== pinnedTrack.id) : [...arr];
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    return pinnedTrack ? [pinnedTrack, ...rest] : rest;
  }

  function playFromList(tracks, startIndex, playlistId, contextName, forceShuffle = null) {
    if (!tracks || !tracks.length) {
      showToast('Bu listede henüz şarkı yok.');
      return;
    }

    if (forceShuffle !== null) {
      state.shuffle = forceShuffle;
      updateShuffleRepeatUI();
    }

    state.activePlaylistId = playlistId;
    state.activeContextName = contextName || 'Kaedra Music';
    state.originalQueue = [...tracks];

    let chosenTrack;
    if (state.shuffle) {
      chosenTrack = forceShuffle === true
        ? tracks[Math.floor(Math.random() * tracks.length)]
        : tracks[Math.max(0, Math.min(startIndex, tracks.length - 1))];
      state.queue = shuffleArray(tracks, chosenTrack);
      state.queueIndex = 0;
    } else {
      state.queue = [...tracks];
      state.queueIndex = Math.max(0, Math.min(startIndex, tracks.length - 1));
      chosenTrack = state.queue[state.queueIndex];
    }

    playTrackAtQueueIndex(state.queueIndex, true);
  }

  function playTrackAtQueueIndex(index, resetErrors = true) {
    if (index < 0 || index >= state.queue.length) return;
    state.sleepStopPending = false;
    state.queueIndex = index;
    const track = state.queue[index];
    state.currentTrack = track;
    state.isPlaying = true;
    if (resetErrors) state.consecutiveErrors = 0;

    recordRecent(track.id);
    savePrefs();
    updateTrackMetaUI(track);
    updatePlayStateUI();
    updateMediaSession(true);
    loadQueueWindow(index, 0, true);
    highlightActiveTrackRows();
    renderSidebarPlaylists();
  }

  function togglePlayPause(forcePlay = null) {
    if (!state.currentTrack) {
      const firstPl = state.basePlaylists[0];
      if (firstPl && firstPl.tracks.length) {
        playFromList(getPlaylistById(firstPl.id).tracks, 0, firstPl.id, firstPl.name);
      }
      return;
    }

    state.sleepStopPending = false;

    // First play after page reload (restored track wasn't loaded into YT playlist yet)
    if (!state.ytReady || !state.ytPlayer || !state.ytLoaded) {
      state.isPlaying = true;
      updatePlayStateUI();
      updateMediaSession(true);
      loadQueueWindow(Math.max(0, state.queueIndex), 0, true);
      return;
    }

    const shouldPlay = forcePlay !== null ? forcePlay : !state.isPlaying;
    try {
      if (shouldPlay) {
        state.ytPlayer.playVideo();
        state.isPlaying = true;
      } else {
        state.ytPlayer.pauseVideo();
        state.isPlaying = false;
      }
      updatePlayStateUI();
      updateMediaSession(state.isPlaying);
    } catch {
      loadQueueWindow(Math.max(0, state.queueIndex), 0, true);
    }
  }

  function playNext(autoAdvance = false, fromError = false) {
    if (!state.queue.length) return;
    state.sleepStopPending = false;
    if (!fromError) state.consecutiveErrors = 0;

    if (state.ytReady && state.ytPlayer && state.ytLoaded) {
      // When YouTube's native shuffle is active, let YouTube pick the next shuffled video directly
      if (state.ytNativeShuffle && typeof state.ytPlayer.nextVideo === 'function') {
        state.ytPlayer.nextVideo();
        return;
      }

      const nextWinIdx = state.ytWindowIndex + 1;
      const safeInsideWindow =
        state.queue.length <= YT_WINDOW_MAX
          ? nextWinIdx < state.ytWindow.length
          : nextWinIdx < state.ytWindow.length - 1;

      if (safeInsideWindow && state.ytWindow[nextWinIdx] && typeof state.ytPlayer.nextVideo === 'function') {
        const nextEntry = state.ytWindow[nextWinIdx];
        state.ytWindowIndex = nextWinIdx;
        state.queueIndex = nextEntry.queueIndex;
        state.currentTrack = nextEntry.track;
        state.usingBackup = nextEntry.useBackup;
        state.isPlaying = true;
        state.expectedVideoId = nextEntry.videoId;
        state.expectedUntil = Date.now() + 2600;

        recordRecent(nextEntry.track.id);
        savePrefs();
        updateTrackMetaUI(nextEntry.track);
        updatePlayStateUI();
        updateMediaSession(true);
        highlightActiveTrackRows();
        renderSidebarPlaylists();
        state.ytPlayer.nextVideo();
        startStuckWatchdog(nextEntry.track, nextEntry.useBackup);
        return;
      }
    }

    const nextIdx = (state.queueIndex + 1) % state.queue.length;
    playTrackAtQueueIndex(nextIdx, !fromError);
  }

  function playPrev() {
    if (!state.queue.length) return;
    state.sleepStopPending = false;
    const currentSec = getCurrentTimeSafe();
    if (currentSec > 3 && state.ytPlayer?.seekTo) {
      state.ytPlayer.seekTo(0, true);
      return;
    }

    state.consecutiveErrors = 0;

    if (state.ytReady && state.ytPlayer && state.ytLoaded) {
      if (state.ytNativeShuffle && typeof state.ytPlayer.previousVideo === 'function') {
        state.ytPlayer.previousVideo();
        return;
      }

      const prevWinIdx = state.ytWindowIndex - 1;
      const safeInsideWindow =
        state.queue.length <= YT_WINDOW_MAX
          ? prevWinIdx >= 0
          : prevWinIdx >= 1;

      if (safeInsideWindow && state.ytWindow[prevWinIdx] && typeof state.ytPlayer.previousVideo === 'function') {
        const prevEntry = state.ytWindow[prevWinIdx];
        state.ytWindowIndex = prevWinIdx;
        state.queueIndex = prevEntry.queueIndex;
        state.currentTrack = prevEntry.track;
        state.usingBackup = prevEntry.useBackup;
        state.isPlaying = true;
        state.expectedVideoId = prevEntry.videoId;
        state.expectedUntil = Date.now() + 2600;

        recordRecent(prevEntry.track.id);
        savePrefs();
        updateTrackMetaUI(prevEntry.track);
        updatePlayStateUI();
        updateMediaSession(true);
        highlightActiveTrackRows();
        renderSidebarPlaylists();
        state.ytPlayer.previousVideo();
        startStuckWatchdog(prevEntry.track, prevEntry.useBackup);
        return;
      }
    }

    const prevIdx = (state.queueIndex - 1 + state.queue.length) % state.queue.length;
    playTrackAtQueueIndex(prevIdx, true);
  }

  function seekBy(deltaSec) {
    if (!state.ytPlayer?.seekTo) return;
    const dur = getDurationSafe();
    const cur = getCurrentTimeSafe();
    const target = Math.max(0, Math.min(dur || 9999, cur + deltaSec));
    state.ytPlayer.seekTo(target, true);
  }

  /**
   * Toggles Shuffle and synchronizes YouTube's background playlist order WITHOUT
   * interrupting the currently playing song (uses player.setShuffle whenever possible
   * so audio never stutters; only reloads at currentTime if un-shuffling a pre-shuffled window).
   */
  function toggleShuffle() {
    state.shuffle = !state.shuffle;

    if (state.queue.length > 1 && state.currentTrack) {
      if (state.shuffle) {
        state.queue = shuffleArray(state.originalQueue.length ? state.originalQueue : state.queue, state.currentTrack);
        state.queueIndex = 0;
      } else if (state.originalQueue.length) {
        state.queue = [...state.originalQueue];
        const idx = state.queue.findIndex((t) => t.id === state.currentTrack.id);
        state.queueIndex = idx >= 0 ? idx : 0;
      }

      if (state.ytReady && state.ytPlayer && state.ytLoaded) {
        if (!state.isPlaying) {
          // Paused: cue the new queue order silently at the exact current second
          loadQueueWindow(state.queueIndex, getCurrentTimeSafe(), false);
        } else if (state.shuffle) {
          // Playing + Shuffle ON: use YouTube native setShuffle(true) — ZERO audio cut!
          try {
            state.ytPlayer.setShuffle(true);
            state.ytPlayer.setLoop(true);
            state.ytNativeShuffle = true;
            // Best-effort sync of in-app queue order to YouTube's shuffled playlist order
            setTimeout(() => syncQueueOrderFromYouTube(), 250);
          } catch {
            loadQueueWindow(state.queueIndex, getCurrentTimeSafe(), true);
          }
        } else {
          // Playing + Shuffle OFF
          if (!state.ytWindowShuffled) {
            // Window was originally sequential: turning off native setShuffle restores exact order with ZERO audio cut!
            try {
              state.ytPlayer.setShuffle(false);
              state.ytPlayer.setLoop(true);
              state.ytNativeShuffle = false;
            } catch {
              loadQueueWindow(state.queueIndex, getCurrentTimeSafe(), true);
            }
          } else {
            // Window was originally pre-shuffled (e.g. started from "Karışık Çal"): reload sequential window at exact currentSec
            loadQueueWindow(state.queueIndex, getCurrentTimeSafe(), true);
          }
        }
      }
    }

    savePrefs();
    updateShuffleRepeatUI();
    showToast(state.shuffle ? 'Karışık çalma açık' : 'Karışık çalma kapalı');
  }

  function syncQueueOrderFromYouTube() {
    if (!state.ytPlayer || typeof state.ytPlayer.getPlaylist !== 'function' || !state.ytNativeShuffle) return;
    try {
      const ytList = state.ytPlayer.getPlaylist();
      const ytIdx = state.ytPlayer.getPlaylistIndex?.();
      if (!Array.isArray(ytList) || !ytList.length) return;

      // Map YouTube's shuffled video IDs back to our ytWindow entries
      const byVid = new Map();
      for (const entry of state.ytWindow) {
        if (!byVid.has(entry.videoId)) byVid.set(entry.videoId, entry);
      }
      const reorderedTracks = [];
      const seenTrackIds = new Set();
      for (const vid of ytList) {
        const entry = byVid.get(vid);
        if (entry && !seenTrackIds.has(entry.track.id)) {
          seenTrackIds.add(entry.track.id);
          reorderedTracks.push(entry.track);
        }
      }
      // Append any tracks outside the 100-item window so no song is lost from the queue
      for (const t of state.originalQueue) {
        if (!seenTrackIds.has(t.id)) {
          seenTrackIds.add(t.id);
          reorderedTracks.push(t);
        }
      }
      if (reorderedTracks.length && state.currentTrack) {
        state.queue = reorderedTracks;
        const curIdx = state.queue.findIndex((t) => t.id === state.currentTrack.id);
        state.queueIndex = curIdx >= 0 ? curIdx : 0;
        if (Number.isInteger(ytIdx) && ytIdx >= 0) state.ytWindowIndex = ytIdx;
      }
    } catch {}
  }

  function cycleRepeat() {
    const order = ['off', 'all', 'one'];
    state.repeatMode = order[(order.indexOf(state.repeatMode) + 1) % order.length];
    savePrefs();
    updateShuffleRepeatUI();
    const labels = {
      off: 'Tekrarlama kapalı',
      all: 'Tüm listeyi tekrarla',
      one: 'Bu şarkıyı tekrarla',
    };
    showToast(labels[state.repeatMode]);
  }

  function switchAudioSource() {
    if (!state.currentTrack) return;
    if (!state.currentTrack.backupYoutubeId || state.currentTrack.backupYoutubeId === state.currentTrack.youtubeId) {
      showToast('Bu şarkı için tek kaynak kayıtlı.');
      return;
    }
    const nextBackup = !state.usingBackup;
    if (nextBackup) {
      state.backupOverrideIds.add(state.currentTrack.id);
    } else {
      state.backupOverrideIds.delete(state.currentTrack.id);
    }
    showToast(nextBackup ? 'Yedek YouTube kaynağına geçildi' : 'Ana YouTube kaynağına dönüldü');
    loadQueueWindow(Math.max(0, state.queueIndex), 0, true);
  }

  function getCurrentTimeSafe() {
    try {
      return state.ytPlayer && typeof state.ytPlayer.getCurrentTime === 'function'
        ? state.ytPlayer.getCurrentTime() || 0
        : 0;
    } catch {
      return 0;
    }
  }

  function getDurationSafe() {
    try {
      const ytDur = state.ytPlayer && typeof state.ytPlayer.getDuration === 'function'
        ? state.ytPlayer.getDuration() || 0
        : 0;
      if (ytDur > 0) return ytDur;
    } catch {}
    return state.currentTrack?.durationMs ? state.currentTrack.durationMs / 1000 : 0;
  }

  /* ==================== SLEEP TIMER ==================== */
  function setSleepTimer(option) {
    if (option === '0' || option === 0) {
      clearSleepTimer();
      showToast('Uyku zamanlayıcısı kapatıldı');
      return;
    }
    if (option === 'track_end') {
      state.sleepMode = 'track_end';
      state.sleepEndTime = 0;
      showToast('Bu şarkı bitince oynatma durdurulacak');
    } else {
      const mins = Number(option);
      state.sleepMode = 'time';
      state.sleepEndTime = Date.now() + mins * 60 * 1000;
      showToast(`Uyku zamanlayıcısı ${mins} dakika ayarlandı`);
    }
    updateSleepTimerUI();
  }

  function clearSleepTimer() {
    state.sleepMode = null;
    state.sleepEndTime = 0;
    updateSleepTimerUI();
  }

  function updateSleepTimerUI() {
    const pill = $('topbar-sleep-pill');
    const pillText = $('topbar-sleep-text');
    const dpBtn = $('dp-sleep-btn');
    const npBtn = $('np-sleep-btn');
    const npLabel = $('np-sleep-label');

    if (!state.sleepMode) {
      pill?.classList.add('hidden');
      dpBtn?.classList.remove('active');
      npBtn?.classList.remove('active');
      if (npLabel) npLabel.textContent = 'Uyku Zamanlayıcısı';
      return;
    }

    let label = 'Şarkı sonu';
    if (state.sleepMode === 'time') {
      const remSec = Math.max(0, Math.ceil((state.sleepEndTime - Date.now()) / 1000));
      if (remSec <= 0) {
        clearSleepTimer();
        togglePlayPause(false);
        showToast('Uyku zamanlayıcısı doldu, müzik durduruldu.');
        return;
      }
      label = formatDuration(remSec);
    }

    pill?.classList.remove('hidden');
    if (pillText) pillText.textContent = label;
    dpBtn?.classList.add('active');
    npBtn?.classList.add('active');
    if (npLabel) npLabel.textContent = `Uyku: ${label}`;
  }

  /* ==================== UI SYNC HELPERS ==================== */
  function updateTrackMetaUI(track) {
    const cover = track.cover || DEFAULT_COVER;
    const coverLg = track.coverLarge || cover;

    // Desktop bar
    $('dp-cover').src = cover;
    $('dp-title').textContent = track.title;
    $('dp-artist').textContent = track.artist;

    // Mobile mini player
    $('mini-player').classList.remove('hidden');
    $('mini-cover').src = cover;
    $('mini-title').textContent = track.title;
    $('mini-artist').textContent = track.artist;

    // Full-screen Now Playing
    $('np-art').src = coverLg;
    $('np-backdrop').style.backgroundImage = `url("${coverLg.replace(/"/g, '%22')}")`;
    $('np-title').textContent = track.title;
    $('np-artist').textContent = track.artist;
    $('np-context-name').textContent = state.activeContextName || 'Kaedra Music';

    syncPlayerLikeButtons();
    updateSourceIndicator();
  }

  function syncPlayerLikeButtons() {
    const liked = state.currentTrack ? isLiked(state.currentTrack.id) : false;
    $('dp-like-btn')?.classList.toggle('liked', liked);
    $('mini-like-btn')?.classList.toggle('liked', liked);
    $('np-like-btn')?.classList.toggle('liked', liked);
  }

  function updateSourceIndicator() {
    const label = $('np-source-label');
    const btn = $('np-source-btn');
    if (label) label.textContent = state.usingBackup ? 'Yedek Kaynak' : 'Ana Kaynak';
    if (btn) btn.classList.toggle('active', state.usingBackup);
  }

  function updatePlayStateUI() {
    const playing = state.isPlaying;
    document.querySelectorAll('#dp-play-btn, #mini-play-btn, #np-play-btn').forEach((btn) => {
      btn.querySelector('.ic-play')?.classList.toggle('hidden', playing);
      btn.querySelector('.ic-pause')?.classList.toggle('hidden', !playing);
    });
    $('np-art-frame')?.classList.toggle('paused', !playing);

    // Update hero play button if viewing active playlist
    const heroPlayBtn = document.getElementById('playlist-hero-play-btn');
    if (heroPlayBtn && state.route.view === 'playlist') {
      const samePl = state.route.playlistId === state.activePlaylistId;
      heroPlayBtn.innerHTML = samePl && playing
        ? '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"/></svg>';
    }

    // Update equalizer animation state
    document.querySelectorAll('.eq-bars').forEach((eq) => {
      eq.classList.toggle('paused', !playing);
    });
  }

  function updateShuffleRepeatUI() {
    $('dp-shuffle-btn')?.classList.toggle('active', state.shuffle);
    $('np-shuffle-btn')?.classList.toggle('active', state.shuffle);
    document.getElementById('playlist-hero-shuffle-btn')?.classList.toggle('active', state.shuffle);

    const repeatActive = state.repeatMode !== 'off';
    const repeatOne = state.repeatMode === 'one';
    ['dp-repeat-btn', 'np-repeat-btn'].forEach((id) => {
      const btn = $(id);
      if (!btn) return;
      btn.classList.toggle('active', repeatActive);
      btn.querySelector('.repeat-one-badge')?.classList.toggle('hidden', !repeatOne);
    });
  }

  function highlightActiveTrackRows() {
    const activeId = state.currentTrack?.id;
    document.querySelectorAll('.track-row').forEach((row) => {
      const isAct = row.dataset.trackId === activeId;
      row.classList.toggle('active', isAct);
      const idxCell = row.querySelector('.track-idx');
      if (idxCell) {
        if (isAct) {
          idxCell.innerHTML = `<div class="eq-bars ${state.isPlaying ? '' : 'paused'}"><span></span><span></span><span></span><span></span></div>`;
        } else {
          idxCell.textContent = row.dataset.displayIndex || '';
        }
      }
    });
  }

  function tickProgress() {
    updateSleepTimerUI();
    syncTrackFromYouTubePlayer();
    if (!state.currentTrack || state.isSeeking) return;

    const cur = getCurrentTimeSafe();
    const dur = getDurationSafe();
    const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;

    $('dp-time-cur').textContent = formatDuration(cur);
    $('dp-time-dur').textContent = formatDuration(dur);
    $('np-time-cur').textContent = formatDuration(cur);
    $('np-time-dur').textContent = formatDuration(dur);

    const sliderVal = Math.round(pct * 10);
    const dpSeek = $('dp-seek');
    const npSeek = $('np-seek');
    if (dpSeek) {
      dpSeek.value = sliderVal;
      setSliderProgress(dpSeek, pct);
    }
    if (npSeek) {
      npSeek.value = sliderVal;
      setSliderProgress(npSeek, pct);
    }
    const miniFill = $('mini-progress-fill');
    if (miniFill) miniFill.style.width = `${pct}%`;

    if (state.isPlaying && dur > 0) {
      updateMediaSessionPosition(cur, dur);
    }
  }

  /* ==================== NAVIGATION & VIEWS ==================== */
  function navigate(view, playlistId = null, pushHistory = true) {
    if (pushHistory && (state.route.view !== view || state.route.playlistId !== playlistId)) {
      state.history.push({ ...state.route });
      if (state.history.length > 30) state.history.shift();
    }
    state.route = { view, playlistId };
    state.playlistFilter = '';
    updateNavHighlight();
    renderCurrentView();
    $('main-view').scrollTop = 0;
  }

  function goBack() {
    if (!state.history.length) return;
    const prev = state.history.pop();
    navigate(prev.view, prev.playlistId, false);
  }

  function updateNavHighlight() {
    const v = state.route.view;
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === v);
    });
    const backBtn = $('btn-history-back');
    if (backBtn) backBtn.disabled = state.history.length === 0;
    renderSidebarPlaylists();
  }

  function renderSidebarPlaylists() {
    const container = $('sidebar-playlists');
    if (!container) return;
    const playlists = getAllPlaylists();

    container.innerHTML = playlists
      .map((pl) => {
        const isActiveRoute = state.route.view === 'playlist' && state.route.playlistId === pl.id;
        const isPlayingPl = state.activePlaylistId === pl.id && state.currentTrack;
        let coverHtml;
        if (pl.isLiked) {
          coverHtml = `<div class="side-pl-cover liked-cover"><svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>`;
        } else if (pl.cover) {
          coverHtml = `<img class="side-pl-cover" src="${escapeHtml(pl.cover)}" alt="" loading="lazy" />`;
        } else {
          coverHtml = `<div class="side-pl-cover" style="background:${escapeHtml(pl.color || 'linear-gradient(135deg,#1DB954,#0d4d25)')}"><svg viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg></div>`;
        }
        return `
          <button class="side-pl-item ${isActiveRoute ? 'active' : ''} ${isPlayingPl ? 'playing' : ''}" data-open-playlist="${escapeHtml(pl.id)}">
            ${coverHtml}
            <div class="side-pl-info">
              <div class="side-pl-name">${escapeHtml(pl.name)}</div>
              <div class="side-pl-sub">Çalma Listesi • ${pl.tracks.length} şarkı</div>
            </div>
          </button>
        `;
      })
      .join('');
  }

  function renderCurrentView() {
    const container = $('view-container');
    const titleEl = $('topbar-title');
    if (!container) return;

    if (state.route.view === 'home') {
      titleEl.textContent = 'Kaedra Music';
      renderHomeView(container);
    } else if (state.route.view === 'search') {
      titleEl.textContent = 'Ara';
      renderSearchView(container);
    } else if (state.route.view === 'library') {
      titleEl.textContent = 'Kitaplığın';
      renderLibraryView(container);
    } else if (state.route.view === 'playlist') {
      const pl = getPlaylistById(state.route.playlistId);
      titleEl.textContent = pl ? pl.name : 'Çalma Listesi';
      renderPlaylistView(container, pl);
    }
  }

  /* ---- HOME VIEW ---- */
  function renderHomeView(container) {
    const playlists = getAllPlaylists();
    const recentTracks = state.recentIds
      .map((id) => state.trackById.get(id))
      .filter(Boolean)
      .slice(0, 10);

    // Quick picks from Kaedra & CAESWAG
    const spotlight = [];
    for (const pl of state.basePlaylists) {
      for (const t of pl.tracks.slice(0, 4)) {
        spotlight.push({ track: t, plId: pl.id, plName: pl.name });
      }
    }

    const quickHtml = playlists
      .slice(0, 6)
      .map((pl) => {
        let imgHtml;
        if (pl.isLiked) {
          imgHtml = `<div class="quick-card-img liked"><svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>`;
        } else if (pl.cover) {
          imgHtml = `<img class="quick-card-img" src="${escapeHtml(pl.cover)}" alt="" />`;
        } else {
          imgHtml = `<div class="quick-card-img" style="background:${escapeHtml(pl.color || '#1DB954')}"><svg viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg></div>`;
        }
        return `
          <div class="quick-card ${state.activePlaylistId === pl.id ? 'is-playing' : ''}" data-open-playlist="${escapeHtml(pl.id)}">
            ${imgHtml}
            <span class="quick-card-title">${escapeHtml(pl.name)}</span>
            <button class="quick-play-fab" data-quick-play-playlist="${escapeHtml(pl.id)}" aria-label="${escapeHtml(pl.name)} çal">
              <svg viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"/></svg>
            </button>
          </div>
        `;
      })
      .join('');

    const playlistsShelfHtml = playlists
      .map((pl) => {
        let covHtml;
        if (pl.isLiked) {
          covHtml = `<div class="media-cover-fallback" style="background:linear-gradient(135deg,#450af5,#8e8ee5 65%,#c4efd9)"><svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>`;
        } else if (pl.cover) {
          covHtml = `<img src="${escapeHtml(pl.cover)}" alt="${escapeHtml(pl.name)}" loading="lazy" />`;
        } else {
          covHtml = `<div class="media-cover-fallback" style="background:${escapeHtml(pl.color || 'linear-gradient(135deg,#1DB954,#0d4d25)')}"><svg viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg></div>`;
        }
        return `
          <div class="media-card" data-open-playlist="${escapeHtml(pl.id)}">
            <div class="media-cover-wrap">
              ${covHtml}
              <button class="card-play-fab" data-quick-play-playlist="${escapeHtml(pl.id)}" aria-label="${escapeHtml(pl.name)} çal">
                <svg viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"/></svg>
              </button>
            </div>
            <div class="media-card-title">${escapeHtml(pl.name)}</div>
            <div class="media-card-sub">${pl.tracks.length} şarkı • ${escapeHtml(pl.owner || 'Kaedra')}</div>
          </div>
        `;
      })
      .join('');

    const recentSectionHtml = recentTracks.length
      ? `
        <div class="section-header">
          <h2 class="section-title">Son Çalınanlar</h2>
        </div>
        <div class="card-shelf">
          ${recentTracks
            .map(
              (t) => `
              <div class="media-card" data-play-single="${escapeHtml(t.id)}">
                <div class="media-cover-wrap">
                  <img src="${escapeHtml(t.cover || DEFAULT_COVER)}" alt="" loading="lazy" />
                  <button class="card-play-fab" aria-label="Çal">
                    <svg viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"/></svg>
                  </button>
                </div>
                <div class="media-card-title">${escapeHtml(t.title)}</div>
                <div class="media-card-sub">${escapeHtml(t.artist)}</div>
              </div>
            `
            )
            .join('')}
        </div>
      `
      : '';

    const spotlightHtml = spotlight
      .map(
        (item) => `
        <div class="media-card" data-play-single="${escapeHtml(item.track.id)}" data-play-context-pl="${escapeHtml(item.plId)}">
          <div class="media-cover-wrap">
            <img src="${escapeHtml(item.track.cover || DEFAULT_COVER)}" alt="" loading="lazy" />
            <button class="card-play-fab" aria-label="Çal">
              <svg viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"/></svg>
            </button>
          </div>
          <div class="media-card-title">${escapeHtml(item.track.title)}</div>
          <div class="media-card-sub">${escapeHtml(item.track.artist)}</div>
        </div>
      `
      )
      .join('');

    container.innerHTML = `
      <div class="home-view">
        <h1 class="greeting-title">${getGreeting()}</h1>
        <div class="quick-grid">${quickHtml}</div>

        <div class="section-header">
          <h2 class="section-title">Çalma Listelerin</h2>
          <button class="section-link" data-nav="library">Tümünü gör</button>
        </div>
        <div class="card-shelf">${playlistsShelfHtml}</div>

        ${recentSectionHtml}

        <div class="section-header">
          <h2 class="section-title">Hemen Dinle</h2>
        </div>
        <div class="card-shelf">${spotlightHtml}</div>
      </div>
    `;
  }

  /* ---- TRACK ROWS RENDERER ---- */
  function buildTrackRowsHtml(tracks, playlistId) {
    if (!tracks.length) {
      return `
        <div class="empty-state">
          <h3>Henüz şarkı yok</h3>
          <p>Üstteki "+ Şarkı Ekle" butonuyla YouTube'dan anında şarkı ekleyebilir veya beğendiğin şarkılara kalp koyabilirsin.</p>
          <button class="btn-green" id="empty-add-song-btn">+ Şarkı Ekle</button>
        </div>
      `;
    }

    const activeId = state.currentTrack?.id;
    return tracks
      .map((t, i) => {
        const isAct = t.id === activeId;
        const liked = isLiked(t.id);
        const idxContent = isAct
          ? `<div class="eq-bars ${state.isPlaying ? '' : 'paused'}"><span></span><span></span><span></span><span></span></div>`
          : `${i + 1}`;
        return `
          <div class="track-row ${isAct ? 'active' : ''}" data-track-id="${escapeHtml(t.id)}" data-track-index="${i}" data-display-index="${i + 1}" data-playlist-id="${escapeHtml(playlistId)}">
            <div class="track-idx">${idxContent}</div>
            <div class="track-main">
              <img class="track-thumb" src="${escapeHtml(t.cover || DEFAULT_COVER)}" alt="" loading="lazy" />
              <div class="track-text">
                <div class="track-name">${escapeHtml(t.title)}</div>
                <div class="track-artist-line">
                  ${t.explicit ? '<span class="explicit-tag">E</span>' : ''}
                  <span>${escapeHtml(t.artist)}</span>
                </div>
              </div>
            </div>
            <div class="track-album">${escapeHtml(t.album || 'Single')}</div>
            <div class="track-right">
              <button class="row-btn row-like-btn ${liked ? 'liked' : ''}" data-like-track="${escapeHtml(t.id)}" data-track-id="${escapeHtml(t.id)}" aria-label="Beğen" title="Beğen">
                <svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
              </button>
              <span class="track-dur">${t.durationMs ? formatDuration(t.durationMs / 1000) : '--:--'}</span>
              <button class="row-btn row-more-btn" data-menu-track="${escapeHtml(t.id)}" data-menu-pl="${escapeHtml(playlistId)}" aria-label="Seçenekler" title="Diğer seçenekler">
                <svg viewBox="0 0 24 24"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  /* ---- PLAYLIST VIEW ---- */
  function renderPlaylistView(container, pl) {
    if (!pl) {
      container.innerHTML = `<div class="empty-state"><h3>Çalma listesi bulunamadı</h3></div>`;
      return;
    }

    const q = normalizeText(state.playlistFilter);
    const filteredTracks = q
      ? pl.tracks.filter(
          (t) =>
            normalizeText(t.title).includes(q) ||
            normalizeText(t.artist).includes(q) ||
            normalizeText(t.album).includes(q)
        )
      : pl.tracks;

    let heroCoverHtml;
    if (pl.isLiked) {
      heroCoverHtml = `<div class="playlist-hero-cover liked-cover"><svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>`;
    } else if (pl.cover) {
      heroCoverHtml = `<img class="playlist-hero-cover" src="${escapeHtml(pl.cover)}" alt="${escapeHtml(pl.name)}" />`;
    } else {
      heroCoverHtml = `<div class="playlist-hero-cover" style="background:${escapeHtml(pl.color || 'linear-gradient(135deg,#1DB954,#0d4d25)')}"><svg viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg></div>`;
    }

    const isSamePlaying = state.activePlaylistId === pl.id && state.isPlaying;
    const playSvg = isSamePlaying
      ? '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"/></svg>';

    container.innerHTML = `
      <div class="playlist-view">
        <section class="playlist-hero" style="--hero-tint:${escapeHtml(pl.tint || '#263f2f')}">
          ${heroCoverHtml}
          <div class="playlist-hero-meta">
            <span class="playlist-badge">ÇALMA LİSTESİ</span>
            <h1 class="playlist-hero-title">${escapeHtml(pl.name)}</h1>
            ${pl.description ? `<p class="playlist-hero-desc">${escapeHtml(pl.description)}</p>` : ''}
            <div class="playlist-hero-stats">
              <strong>${escapeHtml(pl.owner || 'Kaedra')}</strong>
              <span>•</span>
              <span>${pl.tracks.length} şarkı</span>
              ${pl.tracks.length ? `<span>•</span><span>${formatTotalDuration(pl.tracks)}</span>` : ''}
            </div>
          </div>
        </section>

        <section class="playlist-action-bar">
          <div class="playlist-action-left">
            <button class="hero-play-btn" id="playlist-hero-play-btn" data-hero-play="${escapeHtml(pl.id)}" aria-label="Oynat / Duraklat">
              ${playSvg}
            </button>
            <button class="hero-shuffle-btn ${state.shuffle ? 'active' : ''}" id="playlist-hero-shuffle-btn" data-hero-shuffle="${escapeHtml(pl.id)}">
              <svg viewBox="0 0 24 24"><path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>
              <span>Karışık Çal</span>
            </button>
            <button class="hero-secondary-btn" data-add-song-to="${escapeHtml(pl.id)}">+ Şarkı Ekle</button>
            ${pl.isCustom ? `<button class="hero-secondary-btn" data-delete-playlist="${escapeHtml(pl.id)}" style="color:#ff8080">Listeyi Sil</button>` : ''}
          </div>
          <div class="playlist-filter-box">
            <svg viewBox="0 0 24 24"><path d="M10.533 1.279c-5.18 0-9.407 4.14-9.407 9.279s4.226 9.279 9.407 9.279c2.234 0 4.29-.77 5.907-2.058l4.353 4.353a1 1 0 1 0 1.414-1.414l-4.344-4.344a9.157 9.157 0 0 0 2.077-5.816c0-5.14-4.226-9.28-9.407-9.28zm-7.407 9.279c0-4.006 3.302-7.28 7.407-7.28s7.407 3.274 7.407 7.28-3.302 7.279-7.407 7.279-7.407-3.273-7.407-7.28z"/></svg>
            <input type="text" class="playlist-filter-input" id="playlist-filter-input" placeholder="Bu listede ara..." value="${escapeHtml(state.playlistFilter)}" />
          </div>
        </section>

        <section class="track-list-wrap">
          <div class="track-table-head">
            <div style="text-align:center">#</div>
            <div>Başlık</div>
            <div>Albüm</div>
            <div class="th-right">Süre</div>
          </div>
          <div id="playlist-tracks-container">
            ${buildTrackRowsHtml(filteredTracks, pl.id)}
          </div>
        </section>
      </div>
    `;

    // Bind inline playlist filter without losing input focus
    const filterInput = $('playlist-filter-input');
    if (filterInput) {
      filterInput.addEventListener('input', (e) => {
        state.playlistFilter = e.target.value;
        const nq = normalizeText(state.playlistFilter);
        const list = nq
          ? pl.tracks.filter(
              (t) =>
                normalizeText(t.title).includes(nq) ||
                normalizeText(t.artist).includes(nq) ||
                normalizeText(t.album).includes(nq)
            )
          : pl.tracks;
        const listEl = $('playlist-tracks-container');
        if (listEl) listEl.innerHTML = buildTrackRowsHtml(list, pl.id);
      });
    }
  }

  /* ---- SEARCH VIEW ---- */
  function renderSearchView(container) {
    container.innerHTML = `
      <div class="search-view">
        <div class="search-bar-hero">
          <svg viewBox="0 0 24 24"><path d="M10.533 1.279c-5.18 0-9.407 4.14-9.407 9.279s4.226 9.279 9.407 9.279c2.234 0 4.29-.77 5.907-2.058l4.353 4.353a1 1 0 1 0 1.414-1.414l-4.344-4.344a9.157 9.157 0 0 0 2.077-5.816c0-5.14-4.226-9.28-9.407-9.28zm-7.407 9.279c0-4.006 3.302-7.28 7.407-7.28s7.407 3.274 7.407 7.28-3.302 7.279-7.407 7.279-7.407-3.273-7.407-7.28z"/></svg>
          <input type="text" class="search-hero-input" id="global-search-input" placeholder="Ne dinlemek istiyorsun? (şarkı, sanatçı, albüm...)" value="${escapeHtml(state.searchQuery)}" autocomplete="off" />
          <button class="search-clear-btn ${state.searchQuery ? '' : 'hidden'}" id="search-clear-btn" aria-label="Temizle">✕</button>
        </div>
        <div class="chip-row" id="search-chips">
          <button class="chip-btn ${state.searchFilter === 'all' ? 'active' : ''}" data-search-filter="all">Tümü</button>
          <button class="chip-btn ${state.searchFilter === 'tracks' ? 'active' : ''}" data-search-filter="tracks">Şarkılar</button>
          <button class="chip-btn ${state.searchFilter === 'playlists' ? 'active' : ''}" data-search-filter="playlists">Çalma Listeleri</button>
        </div>
        <div id="search-results-area"></div>
      </div>
    `;

    const input = $('global-search-input');
    const clearBtn = $('search-clear-btn');
    renderSearchResults();

    input?.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      clearBtn?.classList.toggle('hidden', !state.searchQuery);
      renderSearchResults();
    });

    clearBtn?.addEventListener('click', () => {
      state.searchQuery = '';
      if (input) {
        input.value = '';
        input.focus();
      }
      clearBtn.classList.add('hidden');
      renderSearchResults();
    });

    $('search-chips')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-search-filter]');
      if (!btn) return;
      state.searchFilter = btn.dataset.searchFilter;
      document.querySelectorAll('[data-search-filter]').forEach((b) =>
        b.classList.toggle('active', b.dataset.searchFilter === state.searchFilter)
      );
      renderSearchResults();
    });
  }

  function renderSearchResults() {
    const area = $('search-results-area');
    if (!area) return;

    const q = normalizeText(state.searchQuery.trim());
    const playlists = getAllPlaylists();

    if (!q) {
      // Browse tiles
      const tiles = [
        ...playlists.map((pl, idx) => ({
          title: pl.name,
          sub: `${pl.tracks.length} şarkı`,
          bg: ['#1DB954', '#1e3264', '#b02897', '#e13300', '#0d72ea', '#8d67ab'][idx % 6],
          plId: pl.id,
        })),
      ];
      area.innerHTML = `
        <div class="section-header"><h2 class="section-title">Hepsine göz at</h2></div>
        <div class="browse-grid">
          ${tiles
            .map(
              (t) => `
              <div class="browse-tile" style="background:${t.bg}" data-open-playlist="${escapeHtml(t.plId)}">
                <h3>${escapeHtml(t.title)}</h3>
                <span>${escapeHtml(t.sub)}</span>
              </div>
            `
            )
            .join('')}
        </div>
      `;
      return;
    }

    const matchedPlaylists = playlists.filter((p) => normalizeText(p.name).includes(q));
    const matchedTracks = [];
    const seen = new Set();
    for (const t of state.trackById.values()) {
      if (seen.has(t.id)) continue;
      if (
        normalizeText(t.title).includes(q) ||
        normalizeText(t.artist).includes(q) ||
        normalizeText(t.album).includes(q)
      ) {
        seen.add(t.id);
        matchedTracks.push(t);
      }
    }

    if (!matchedPlaylists.length && !matchedTracks.length) {
      area.innerHTML = `
        <div class="empty-state">
          <h3>"${escapeHtml(state.searchQuery)}" için sonuç bulunamadı</h3>
          <p>Farklı bir kelime deneyebilir veya YouTube linkiyle bu şarkıyı hemen ekleyebilirsin.</p>
          <button class="btn-green" id="search-empty-add">+ YouTube'dan Şarkı Ekle</button>
        </div>
      `;
      return;
    }

    let html = '';
    if ((state.searchFilter === 'all' || state.searchFilter === 'playlists') && matchedPlaylists.length) {
      html += `
        <div class="section-header"><h2 class="section-title">Çalma Listeleri</h2></div>
        <div class="card-shelf">
          ${matchedPlaylists
            .map(
              (pl) => `
              <div class="media-card" data-open-playlist="${escapeHtml(pl.id)}">
                <div class="media-cover-wrap">
                  ${
                    pl.isLiked
                      ? '<div class="media-cover-fallback" style="background:linear-gradient(135deg,#450af5,#8e8ee5 65%,#c4efd9)"><svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>'
                      : pl.cover
                      ? `<img src="${escapeHtml(pl.cover)}" alt="" loading="lazy" />`
                      : `<div class="media-cover-fallback" style="background:${escapeHtml(pl.color || '#1DB954')}"><svg viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg></div>`
                  }
                </div>
                <div class="media-card-title">${escapeHtml(pl.name)}</div>
                <div class="media-card-sub">${pl.tracks.length} şarkı</div>
              </div>
            `
            )
            .join('')}
        </div>
      `;
    }

    if ((state.searchFilter === 'all' || state.searchFilter === 'tracks') && matchedTracks.length) {
      html += `
        <div class="section-header"><h2 class="section-title">Şarkılar (${matchedTracks.length})</h2></div>
        <div id="search-track-results">${buildTrackRowsHtml(matchedTracks.slice(0, 80), '__search__')}</div>
      `;
    }

    area.innerHTML = html;
    // Keep reference to search results for click playback
    area._searchTracks = matchedTracks.slice(0, 80);
  }

  /* ---- LIBRARY VIEW ---- */
  function renderLibraryView(container) {
    const playlists = getAllPlaylists();
    const filtered = playlists.filter((pl) => {
      if (state.libraryFilter === 'liked') return pl.isLiked;
      if (state.libraryFilter === 'custom') return pl.isCustom;
      return true;
    });

    container.innerHTML = `
      <div class="library-view">
        <div class="library-header-row">
          <h1 class="greeting-title" style="margin:0">Kitaplığın</h1>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="hero-secondary-btn" id="lib-add-song-btn">+ Şarkı Ekle</button>
            <button class="btn-green" id="lib-new-playlist-btn" style="padding:8px 16px;font-size:0.82rem">+ Yeni Çalma Listesi</button>
          </div>
        </div>
        <div class="chip-row">
          <button class="chip-btn ${state.libraryFilter === 'all' ? 'active' : ''}" data-lib-filter="all">Tümü</button>
          <button class="chip-btn ${state.libraryFilter === 'liked' ? 'active' : ''}" data-lib-filter="liked">Beğenilenler</button>
          <button class="chip-btn ${state.libraryFilter === 'custom' ? 'active' : ''}" data-lib-filter="custom">Oluşturduklarım</button>
        </div>
        <div class="library-list">
          ${filtered
            .map((pl) => {
              let cov;
              if (pl.isLiked) {
                cov = `<div class="lib-row-cover liked-cover"><svg viewBox="0 0 24 24"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>`;
              } else if (pl.cover) {
                cov = `<img class="lib-row-cover" src="${escapeHtml(pl.cover)}" alt="" loading="lazy" />`;
              } else {
                cov = `<div class="lib-row-cover" style="background:${escapeHtml(pl.color || 'linear-gradient(135deg,#1DB954,#0d4d25)')}"><svg viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg></div>`;
              }
              return `
                <div class="lib-row-card" data-open-playlist="${escapeHtml(pl.id)}">
                  ${cov}
                  <div class="lib-row-info">
                    <div class="lib-row-title">${escapeHtml(pl.name)}</div>
                    <div class="lib-row-sub">Çalma Listesi • ${escapeHtml(pl.owner || 'Kaedra')} • ${pl.tracks.length} şarkı</div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  /* ==================== MODALS & SHEETS ==================== */
  function openModal(modalId) {
    $('modal-backdrop').classList.remove('hidden');
    document.querySelectorAll('.modal-card').forEach((m) => m.classList.add('hidden'));
    $(modalId)?.classList.remove('hidden');
  }

  function closeAllModals() {
    $('modal-backdrop').classList.add('hidden');
    document.querySelectorAll('.modal-card').forEach((m) => m.classList.add('hidden'));
  }

  function openAddSongModal(defaultPlaylistId = null) {
    const sel = $('input-song-playlist');
    const playlists = getAllPlaylists();
    sel.innerHTML = playlists
      .map((pl) => `<option value="${escapeHtml(pl.id)}">${escapeHtml(pl.name)}</option>`)
      .join('');
    if (defaultPlaylistId) {
      sel.value = defaultPlaylistId;
    } else if (state.route.view === 'playlist' && state.route.playlistId) {
      sel.value = state.route.playlistId;
    } else if (state.basePlaylists[0]) {
      sel.value = state.basePlaylists[0].id;
    }

    $('form-add-song').reset();
    if (defaultPlaylistId) sel.value = defaultPlaylistId;
    else if (state.route.view === 'playlist' && state.route.playlistId) sel.value = state.route.playlistId;
    $('yt-preview-box').classList.add('hidden');
    $('yt-fetch-status').textContent = 'Linki yapıştırdığında şarkı adı ve kapağı otomatik çekilir.';
    state.fetchedYtMeta = null;
    openModal('modal-add-song');
    setTimeout(() => $('input-yt-url')?.focus(), 60);
  }

  let ytFetchDebounce = null;
  async function handleYouTubeUrlInput() {
    const raw = $('input-yt-url').value.trim();
    const vid = extractYouTubeId(raw);
    const statusEl = $('yt-fetch-status');
    const previewBox = $('yt-preview-box');

    if (!vid) {
      previewBox.classList.add('hidden');
      state.fetchedYtMeta = null;
      statusEl.textContent = raw ? 'Geçerli bir YouTube linki veya 11 haneli video ID girin.' : 'Linki yapıştırdığında şarkı adı ve kapağı otomatik çekilir.';
      return;
    }

    statusEl.textContent = 'YouTube bilgisi çekiliyor...';
    const thumb = `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;

    try {
      const resp = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${vid}&format=json`);
      if (!resp.ok) throw new Error('oembed_fail');
      const data = await resp.json();
      let title = data.title || '';
      let artist = (data.author_name || 'YouTube').replace(/\s*-\s*Topic$/i, '').trim();

      // Split "Artist - Song Title" cleanly if present
      if (title.includes(' - ')) {
        const parts = title.split(' - ');
        if (parts.length >= 2 && parts[0].length < 48) {
          artist = parts[0].trim();
          title = parts.slice(1).join(' - ').trim();
        }
      }
      // Strip common video suffixes
      title = title.replace(/\s*[\(\[](Official\s*(Music\s*)?(Video|Audio|Lyric\s*Video)|Lyrics?|Audio|Sözleri|Resmi\s*Video)[\)\]]/gi, '').trim();

      state.fetchedYtMeta = { vid, title, artist, cover: data.thumbnail_url || thumb };
      $('yt-preview-img').src = state.fetchedYtMeta.cover;
      $('yt-preview-title').textContent = title;
      $('yt-preview-channel').textContent = artist;
      previewBox.classList.remove('hidden');

      if (!$('input-song-title').value) $('input-song-title').value = title;
      if (!$('input-song-artist').value) $('input-song-artist').value = artist;
      statusEl.textContent = 'Şarkı bilgisi başarıyla bulundu!';
    } catch {
      state.fetchedYtMeta = { vid, title: '', artist: '', cover: thumb };
      $('yt-preview-img').src = thumb;
      $('yt-preview-title').textContent = `Video ID: ${vid}`;
      $('yt-preview-channel').textContent = 'Başlık ve sanatçıyı aşağıya yazabilirsin';
      previewBox.classList.remove('hidden');
      statusEl.textContent = 'Video ID algılandı. Şarkı adını ve sanatçıyı girip ekleyebilirsin.';
    }
  }

  function openCreatePlaylistModal() {
    $('form-create-playlist').reset();
    openModal('modal-create-playlist');
    setTimeout(() => $('input-pl-name')?.focus(), 60);
  }

  function openSleepTimerModal() {
    document.querySelectorAll('#sleep-timer-options .sheet-item').forEach((btn) => {
      const val = btn.dataset.sleep;
      const isAct = (val === 'track_end' && state.sleepMode === 'track_end') ||
        (val === '0' && !state.sleepMode);
      btn.classList.toggle('active', isAct);
    });
    openModal('modal-sleep-timer');
  }

  function openTrackMenu(track, playlistId) {
    if (!track) return;
    state.menuTrack = track;
    state.menuPlaylistId = playlistId;

    $('track-menu-header').innerHTML = `
      <img src="${escapeHtml(track.cover || DEFAULT_COVER)}" alt="" />
      <div style="min-width:0">
        <div class="track-menu-title">${escapeHtml(track.title)}</div>
        <div class="track-menu-artist">${escapeHtml(track.artist)}</div>
      </div>
    `;

    const liked = isLiked(track.id);
    const customPls = state.customPlaylists;
    const isRemovableFromCurrent =
      (playlistId && state.customPlaylists.some((p) => p.id === playlistId)) ||
      (playlistId && (state.extraTracks[playlistId] || []).some((t) => t.id === track.id));

    let html = `
      <button class="sheet-item" data-tm-action="like">${liked ? 'Beğenilen Şarkılardan çıkar' : 'Beğenilen Şarkılara ekle'}</button>
      <button class="sheet-item" data-tm-action="queue">Sıradakine ekle</button>
      <button class="sheet-item" data-tm-action="play-backup">Yedek YouTube kaynağından çal</button>
    `;

    if (customPls.length) {
      html += `<div class="sheet-divider"></div><div class="sheet-section-label">Çalma Listene Ekle</div>`;
      html += customPls
        .map(
          (pl) => `<button class="sheet-item" data-tm-add-pl="${escapeHtml(pl.id)}">+ ${escapeHtml(pl.name)}</button>`
        )
        .join('');
    }

    html += `<div class="sheet-divider"></div><button class="sheet-item" data-tm-action="new-pl-with-track">+ Yeni çalma listesi oluştur ve ekle</button>`;

    if (isRemovableFromCurrent) {
      html += `<div class="sheet-divider"></div><button class="sheet-item danger" data-tm-action="remove-from-pl">Bu listeden kaldır</button>`;
    }

    $('track-menu-options').innerHTML = html;
    openModal('modal-track-menu');
  }

  function openQueueModal() {
    const body = $('queue-body');
    if (!state.queue.length) {
      body.innerHTML = `<div class="empty-state" style="padding:28px"><p>Sırada şarkı yok.</p></div>`;
    } else {
      const start = Math.max(0, state.queueIndex);
      const slice = state.queue.slice(start, start + 50);
      body.innerHTML = slice
        .map((t, offset) => {
          const realIdx = start + offset;
          const isCur = realIdx === state.queueIndex;
          return `
            <div class="queue-item ${isCur ? 'current' : ''}" data-queue-jump="${realIdx}">
              <img src="${escapeHtml(t.cover || DEFAULT_COVER)}" alt="" loading="lazy" />
              <div class="queue-item-meta">
                <div class="queue-item-title">${isCur ? '▶ ' : ''}${escapeHtml(t.title)}</div>
                <div class="queue-item-artist">${escapeHtml(t.artist)}</div>
              </div>
            </div>
          `;
        })
        .join('');
    }
    openModal('modal-queue');
  }

  function openNowPlaying() {
    if (!state.currentTrack) return;
    const sheet = $('now-playing-sheet');
    sheet.classList.add('open');
    sheet.setAttribute('aria-hidden', 'false');
  }

  function closeNowPlaying() {
    const sheet = $('now-playing-sheet');
    sheet.classList.remove('open');
    sheet.setAttribute('aria-hidden', 'true');
  }

  /* ==================== EVENT WIRING ==================== */
  function bindEvents() {
    // Scroll shadow on topbar
    $('main-view')?.addEventListener('scroll', (e) => {
      $('topbar')?.classList.toggle('scrolled', e.target.scrollTop > 16);
    });

    // Global click delegation for views & sidebar
    document.addEventListener('click', (e) => {
      // Navigation buttons
      const navBtn = e.target.closest('[data-nav]');
      if (navBtn) {
        navigate(navBtn.dataset.nav);
        return;
      }

      // Quick play playlist button (must be checked before data-open-playlist)
      const qPlayBtn = e.target.closest('[data-quick-play-playlist]');
      if (qPlayBtn) {
        e.stopPropagation();
        const pl = getPlaylistById(qPlayBtn.dataset.quickPlayPlaylist);
        if (pl) playFromList(pl.tracks, 0, pl.id, pl.name);
        return;
      }

      // Open playlist
      const openPl = e.target.closest('[data-open-playlist]');
      if (openPl) {
        navigate('playlist', openPl.dataset.openPlaylist);
        return;
      }

      // Play single card from Home
      const singleCard = e.target.closest('[data-play-single]');
      if (singleCard) {
        const tid = singleCard.dataset.playSingle;
        const ctxPlId = singleCard.dataset.playContextPl;
        if (ctxPlId) {
          const pl = getPlaylistById(ctxPlId);
          if (pl) {
            const idx = pl.tracks.findIndex((t) => t.id === tid);
            playFromList(pl.tracks, idx >= 0 ? idx : 0, pl.id, pl.name);
            return;
          }
        }
        const t = state.trackById.get(tid);
        if (t) playFromList([t], 0, '__single__', 'Son Çalınanlar');
        return;
      }

      // Playlist Hero Play
      const heroPlay = e.target.closest('[data-hero-play]');
      if (heroPlay) {
        const plId = heroPlay.dataset.heroPlay;
        if (state.activePlaylistId === plId && state.currentTrack) {
          togglePlayPause();
        } else {
          const pl = getPlaylistById(plId);
          if (pl) playFromList(pl.tracks, 0, pl.id, pl.name);
        }
        return;
      }

      // Playlist Hero Shuffle
      const heroShuffle = e.target.closest('[data-hero-shuffle]');
      if (heroShuffle) {
        const plId = heroShuffle.dataset.heroShuffle;
        const pl = getPlaylistById(plId);
        if (pl && pl.tracks.length) {
          playFromList(pl.tracks, 0, pl.id, pl.name, true);
          showToast(`${pl.name} karışık çalınıyor`);
        }
        return;
      }

      // Add song to specific playlist
      const addToBtn = e.target.closest('[data-add-song-to]');
      if (addToBtn) {
        openAddSongModal(addToBtn.dataset.addSongTo);
        return;
      }

      // Delete custom playlist
      const delPlBtn = e.target.closest('[data-delete-playlist]');
      if (delPlBtn) {
        const plId = delPlBtn.dataset.deletePlaylist;
        const pl = state.customPlaylists.find((p) => p.id === plId);
        if (pl && confirm(`"${pl.name}" çalma listesini silmek istiyor musun?`)) {
          state.customPlaylists = state.customPlaylists.filter((p) => p.id !== plId);
          saveJSON(STORAGE.CUSTOM_PLAYLISTS, state.customPlaylists);
          rebuildTrackIndex();
          showToast('Çalma listesi silindi');
          navigate('library');
        }
        return;
      }

      // Empty state buttons
      if (e.target.closest('#empty-add-song-btn') || e.target.closest('#search-empty-add') || e.target.closest('#lib-add-song-btn')) {
        openAddSongModal();
        return;
      }
      if (e.target.closest('#lib-new-playlist-btn')) {
        openCreatePlaylistModal();
        return;
      }

      // Library filter chips
      const libFilter = e.target.closest('[data-lib-filter]');
      if (libFilter) {
        state.libraryFilter = libFilter.dataset.libFilter;
        renderCurrentView();
        return;
      }

      // Track Row Like
      const rowLike = e.target.closest('[data-like-track]');
      if (rowLike) {
        e.stopPropagation();
        const t = state.trackById.get(rowLike.dataset.likeTrack);
        if (t) toggleLike(t);
        return;
      }

      // Track Row Menu (...)
      const rowMore = e.target.closest('[data-menu-track]');
      if (rowMore) {
        e.stopPropagation();
        const t = state.trackById.get(rowMore.dataset.menuTrack);
        if (t) openTrackMenu(t, rowMore.dataset.menuPl);
        return;
      }

      // Track Row Click -> Play
      const row = e.target.closest('.track-row');
      if (row) {
        const tid = row.dataset.trackId;
        const plId = row.dataset.playlistId;
        if (plId === '__search__') {
          const area = $('search-results-area');
          const list = area?._searchTracks || [];
          const idx = list.findIndex((t) => t.id === tid);
          if (list.length) playFromList(list, idx >= 0 ? idx : 0, '__search__', 'Arama Sonuçları');
        } else {
          const pl = getPlaylistById(plId);
          if (pl) {
            const idx = pl.tracks.findIndex((t) => t.id === tid);
            playFromList(pl.tracks, idx >= 0 ? idx : 0, pl.id, pl.name);
          }
        }
        return;
      }

      // Close modal buttons
      if (e.target.closest('[data-close-modal]') || e.target === $('modal-backdrop')) {
        closeAllModals();
        return;
      }

      // Queue item jump
      const qItem = e.target.closest('[data-queue-jump]');
      if (qItem) {
        playTrackAtQueueIndex(Number(qItem.dataset.queueJump));
        closeAllModals();
        return;
      }
    });

    // Header & Sidebar static buttons
    $('brand-home-btn')?.addEventListener('click', () => navigate('home'));
    $('btn-history-back')?.addEventListener('click', goBack);
    $('topbar-add-song-btn')?.addEventListener('click', () => openAddSongModal());
    $('side-add-song-btn')?.addEventListener('click', () => openAddSongModal());
    $('topbar-new-playlist-btn')?.addEventListener('click', openCreatePlaylistModal);
    $('side-new-playlist-btn')?.addEventListener('click', openCreatePlaylistModal);
    $('topbar-sleep-pill')?.addEventListener('click', openSleepTimerModal);

    // Player controls (Desktop + Mini + Now Playing)
    $('dp-play-btn')?.addEventListener('click', () => togglePlayPause());
    $('mini-play-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePlayPause();
    });
    $('np-play-btn')?.addEventListener('click', () => togglePlayPause());

    $('dp-prev-btn')?.addEventListener('click', playPrev);
    $('np-prev-btn')?.addEventListener('click', playPrev);
    $('dp-next-btn')?.addEventListener('click', () => playNext(false));
    $('np-next-btn')?.addEventListener('click', () => playNext(false));

    $('dp-shuffle-btn')?.addEventListener('click', toggleShuffle);
    $('np-shuffle-btn')?.addEventListener('click', toggleShuffle);
    $('dp-repeat-btn')?.addEventListener('click', cycleRepeat);
    $('np-repeat-btn')?.addEventListener('click', cycleRepeat);

    $('dp-like-btn')?.addEventListener('click', () => toggleLike(state.currentTrack));
    $('mini-like-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleLike(state.currentTrack);
    });
    $('np-like-btn')?.addEventListener('click', () => toggleLike(state.currentTrack));

    // Open / Close Full-Screen Now Playing
    $('mini-player-open')?.addEventListener('click', openNowPlaying);
    $('dp-open-nowplaying')?.addEventListener('click', openNowPlaying);
    $('dp-expand-btn')?.addEventListener('click', openNowPlaying);
    $('np-close-btn')?.addEventListener('click', closeNowPlaying);
    $('np-options-btn')?.addEventListener('click', () => {
      if (state.currentTrack) openTrackMenu(state.currentTrack, state.activePlaylistId);
    });

    // Swipe down to close Now Playing on tablet/mobile
    let touchStartY = 0;
    const npSheet = $('now-playing-sheet');
    npSheet?.addEventListener('touchstart', (e) => {
      if (e.target.closest('input[type="range"]')) return;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });
    npSheet?.addEventListener('touchend', (e) => {
      if (!touchStartY) return;
      const dy = e.changedTouches[0].clientY - touchStartY;
      touchStartY = 0;
      if (dy > 90) closeNowPlaying();
    }, { passive: true });

    // Sleep timer & Queue & Source buttons
    $('dp-sleep-btn')?.addEventListener('click', openSleepTimerModal);
    $('np-sleep-btn')?.addEventListener('click', openSleepTimerModal);
    $('dp-queue-btn')?.addEventListener('click', openQueueModal);
    $('np-queue-btn')?.addEventListener('click', openQueueModal);
    $('np-source-btn')?.addEventListener('click', switchAudioSource);

    // Seek sliders
    ['dp-seek', 'np-seek'].forEach((id) => {
      const slider = $(id);
      if (!slider) return;
      slider.addEventListener('input', () => {
        state.isSeeking = true;
        const pct = Number(slider.value) / 10;
        setSliderProgress(slider, pct);
        const dur = getDurationSafe();
        const previewSec = (pct / 100) * dur;
        $('dp-time-cur').textContent = formatDuration(previewSec);
        $('np-time-cur').textContent = formatDuration(previewSec);
      });
      slider.addEventListener('change', () => {
        const pct = Number(slider.value) / 10;
        const dur = getDurationSafe();
        if (dur > 0 && state.ytPlayer?.seekTo) {
          state.ytPlayer.seekTo((pct / 100) * dur, true);
        }
        state.isSeeking = false;
      });
    });

    // Volume
    const volSlider = $('dp-volume');
    if (volSlider) {
      volSlider.value = state.volume;
      setSliderProgress(volSlider, state.volume);
      volSlider.addEventListener('input', () => {
        state.volume = Number(volSlider.value);
        state.muted = state.volume === 0;
        setSliderProgress(volSlider, state.volume);
        try { state.ytPlayer?.setVolume(state.volume); } catch {}
        savePrefs();
      });
    }
    $('dp-mute-btn')?.addEventListener('click', () => {
      state.muted = !state.muted;
      const v = state.muted ? 0 : state.volume || 80;
      if (volSlider) {
        volSlider.value = v;
        setSliderProgress(volSlider, v);
      }
      try { state.ytPlayer?.setVolume(v); } catch {}
    });

    // Add Song form
    $('input-yt-url')?.addEventListener('input', () => {
      clearTimeout(ytFetchDebounce);
      ytFetchDebounce = setTimeout(handleYouTubeUrlInput, 350);
    });
    $('form-add-song')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const rawUrl = $('input-yt-url').value.trim();
      const vid = extractYouTubeId(rawUrl);
      if (!vid) {
        showToast('Lütfen geçerli bir YouTube linki girin.');
        return;
      }
      const title = $('input-song-title').value.trim();
      const artist = $('input-song-artist').value.trim();
      const targetPlId = $('input-song-playlist').value;

      const cover = state.fetchedYtMeta?.cover || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`;
      const newTrack = {
        id: `yt_${vid}_${Date.now().toString(36)}`,
        title,
        artist,
        album: 'YouTube',
        cover,
        coverLarge: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
        durationMs: 0,
        explicit: false,
        youtubeId: vid,
        backupYoutubeId: vid,
      };

      if (targetPlId === LIKED_PLAYLIST_ID) {
        if (!state.extraTracks[LIKED_PLAYLIST_ID]) state.extraTracks[LIKED_PLAYLIST_ID] = [];
        state.extraTracks[LIKED_PLAYLIST_ID].unshift(newTrack);
        state.likedIds.unshift(newTrack.id);
        saveJSON(STORAGE.EXTRA_TRACKS, state.extraTracks);
        saveJSON(STORAGE.LIKES, state.likedIds);
      } else {
        const customPl = state.customPlaylists.find((p) => p.id === targetPlId);
        if (customPl) {
          customPl.tracks.unshift(newTrack);
          saveJSON(STORAGE.CUSTOM_PLAYLISTS, state.customPlaylists);
        } else {
          if (!state.extraTracks[targetPlId]) state.extraTracks[targetPlId] = [];
          state.extraTracks[targetPlId].unshift(newTrack);
          saveJSON(STORAGE.EXTRA_TRACKS, state.extraTracks);
        }
      }

      rebuildTrackIndex();
      renderSidebarPlaylists();
      closeAllModals();
      showToast(`"${title}" listeye eklendi!`);
      navigate('playlist', targetPlId);
    });

    // Create Playlist form
    $('pl-color-swatches')?.addEventListener('click', (e) => {
      const sw = e.target.closest('.swatch');
      if (!sw) return;
      state.selectedPlColor = sw.dataset.color;
      document.querySelectorAll('#pl-color-swatches .swatch').forEach((s) =>
        s.classList.toggle('active', s === sw)
      );
    });

    $('form-create-playlist')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('input-pl-name').value.trim();
      const desc = $('input-pl-desc').value.trim();
      if (!name) return;

      const newPl = {
        id: `pl_${Date.now().toString(36)}`,
        name,
        description: desc,
        color: state.selectedPlColor,
        tracks: [],
      };
      if (state.menuTrack && state._attachTrackOnCreate) {
        newPl.tracks.push(state.menuTrack);
        state._attachTrackOnCreate = false;
      }

      state.customPlaylists.unshift(newPl);
      saveJSON(STORAGE.CUSTOM_PLAYLISTS, state.customPlaylists);
      rebuildTrackIndex();
      renderSidebarPlaylists();
      closeAllModals();
      showToast(`"${name}" çalma listesi oluşturuldu`);
      navigate('playlist', newPl.id);
    });

    // Sleep timer options
    $('sleep-timer-options')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sleep]');
      if (!btn) return;
      setSleepTimer(btn.dataset.sleep);
      closeAllModals();
    });

    // Track menu actions
    $('track-menu-options')?.addEventListener('click', (e) => {
      const track = state.menuTrack;
      if (!track) return;

      const addPlBtn = e.target.closest('[data-tm-add-pl]');
      if (addPlBtn) {
        const pl = state.customPlaylists.find((p) => p.id === addPlBtn.dataset.tmAddPl);
        if (pl) {
          if (pl.tracks.some((t) => t.id === track.id)) {
            showToast('Bu şarkı zaten listede var');
          } else {
            pl.tracks.unshift(track);
            saveJSON(STORAGE.CUSTOM_PLAYLISTS, state.customPlaylists);
            rebuildTrackIndex();
            renderSidebarPlaylists();
            showToast(`"${pl.name}" listesine eklendi`);
          }
        }
        closeAllModals();
        return;
      }

      const actBtn = e.target.closest('[data-tm-action]');
      if (!actBtn) return;
      const act = actBtn.dataset.tmAction;

      if (act === 'like') {
        toggleLike(track);
        closeAllModals();
      } else if (act === 'queue') {
        if (!state.queue.length) {
          playFromList([track], 0, '__queue__', 'Sıradaki');
        } else {
          state.queue.splice(state.queueIndex + 1, 0, track);
          if (state.ytLoaded && !state.isPlaying) {
            loadQueueWindow(state.queueIndex, getCurrentTimeSafe(), false);
          }
          showToast('Sıradakine eklendi');
        }
        closeAllModals();
      } else if (act === 'play-backup') {
        state.backupOverrideIds.add(track.id);
        if (!state.currentTrack || state.currentTrack.id !== track.id) {
          state.currentTrack = track;
          state.queue = [track];
          state.queueIndex = 0;
          updateTrackMetaUI(track);
        }
        loadQueueWindow(Math.max(0, state.queueIndex), 0, true);
        showToast('Yedek kaynaktan çalınıyor...');
        closeAllModals();
      } else if (act === 'new-pl-with-track') {
        state._attachTrackOnCreate = true;
        openCreatePlaylistModal();
      } else if (act === 'remove-from-pl') {
        const plId = state.menuPlaylistId;
        const customPl = state.customPlaylists.find((p) => p.id === plId);
        if (customPl) {
          customPl.tracks = customPl.tracks.filter((t) => t.id !== track.id);
          saveJSON(STORAGE.CUSTOM_PLAYLISTS, state.customPlaylists);
        } else if (state.extraTracks[plId]) {
          state.extraTracks[plId] = state.extraTracks[plId].filter((t) => t.id !== track.id);
          saveJSON(STORAGE.EXTRA_TRACKS, state.extraTracks);
        }
        rebuildTrackIndex();
        renderSidebarPlaylists();
        renderCurrentView();
        showToast('Şarkı listeden kaldırıldı');
        closeAllModals();
      }
    });

    // Sync immediately when returning from locked screen / background tab
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        syncTrackFromYouTubePlayer();
      }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAllModals();
        closeNowPlaying();
        return;
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.code === 'ArrowRight' && e.shiftKey) {
        playNext(false);
      } else if (e.code === 'ArrowLeft' && e.shiftKey) {
        playPrev();
      } else if (e.code === 'ArrowRight') {
        seekBy(5);
      } else if (e.code === 'ArrowLeft') {
        seekBy(-5);
      }
    });
  }

  /* ==================== BOOTSTRAP ==================== */
  async function init() {
    // Load persisted user state
    state.likedIds = loadJSON(STORAGE.LIKES, []);
    state.customPlaylists = loadJSON(STORAGE.CUSTOM_PLAYLISTS, []);
    state.extraTracks = loadJSON(STORAGE.EXTRA_TRACKS, {});
    state.recentIds = loadJSON(STORAGE.RECENT, []);
    const prefs = loadJSON(STORAGE.PREFS, {});
    state.volume = typeof prefs.volume === 'number' ? prefs.volume : 100;
    state.shuffle = Boolean(prefs.shuffle);
    state.repeatMode = ['off', 'all', 'one'].includes(prefs.repeatMode) ? prefs.repeatMode : 'off';

    bindEvents();
    registerMediaSessionHandlers();
    updateShuffleRepeatUI();

    // Register Service Worker (relative path for GitHub Pages subpath safety)
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker
        .register('./sw.js?v=2')
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    }

    // Load bundled playlists.json
    try {
      const res = await fetch('./playlists.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.basePlaylists = Array.isArray(data.playlists) ? data.playlists : [];
    } catch (err) {
      console.error('playlists.json yüklenemedi:', err);
      $('view-container').innerHTML = `
        <div class="empty-state">
          <h3>Liste verisi yüklenemedi</h3>
          <p>playlists.json dosyasına erişilemedi. Sayfayı yenilemeyi deneyin.</p>
        </div>
      `;
      return;
    }

    rebuildTrackIndex();
    renderSidebarPlaylists();
    navigate('home', null, false);

    // Restore last played track metadata in player bar (paused until user taps play)
    if (prefs.lastTrackId && state.trackById.has(prefs.lastTrackId)) {
      const lastTrack = state.trackById.get(prefs.lastTrackId);
      const lastPl = prefs.lastPlaylistId ? getPlaylistById(prefs.lastPlaylistId) : null;
      state.currentTrack = lastTrack;
      state.activePlaylistId = lastPl ? lastPl.id : null;
      state.activeContextName = lastPl ? lastPl.name : 'Kaedra Music';
      if (lastPl && lastPl.tracks.length) {
        state.originalQueue = [...lastPl.tracks];
        state.queue = [...lastPl.tracks];
        const idx = state.queue.findIndex((t) => t.id === lastTrack.id);
        state.queueIndex = idx >= 0 ? idx : 0;
      } else {
        state.queue = [lastTrack];
        state.queueIndex = 0;
      }
      updateTrackMetaUI(lastTrack);
      updatePlayStateUI();
    }

    // Initialize YT player if API already loaded
    if (window.YT && window.YT.Player) {
      initYTPlayer();
    }

    // Progress & sleep timer loop
    setInterval(tickProgress, 500);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
