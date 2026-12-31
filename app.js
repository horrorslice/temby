/* Emby for Tesla — a small, touch-friendly Emby player.
 *
 * Playback rule (the "no sound" fix):
 *   1. If the file's audio is browser-friendly (AAC, MP3, Opus...), play the raw
 *      file straight from Emby. Zero server work (same as Tsukimi).
 *   2. Otherwise (AC3, EAC3, DTS, TrueHD...), ask Emby to copy the video untouched
 *      and convert only the audio to stereo AAC. Light server work.
 *   3. If the raw file fails to play anyway, fall back to rule 2 automatically.
 */

// ---------- Settings you can tweak ----------
const OK_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac'];      // Tesla browser can play these
const OK_VIDEO = ['h264', 'vp8', 'vp9', 'av1'];                 // ...and these
const OK_CONTAINERS = ['mp4', 'm4v', 'mov', 'webm', 'mkv'];      // raw-file containers to try
const APP = { name: 'Emby for Tesla', version: '1.0', device: 'Tesla' };

// ---------- Saved login ----------
const store = {
  get: () => JSON.parse(localStorage.getItem('emby') || 'null'),
  set: (v) => localStorage.setItem('emby', JSON.stringify(v)),
  clear: () => localStorage.removeItem('emby'),
};
function deviceId() {
  let id = localStorage.getItem('emby-device');
  if (!id) { id = 'tesla-' + Math.random().toString(36).slice(2, 12); localStorage.setItem('emby-device', id); }
  return id;
}
let session = store.get();   // { server, token, userId }

// ---------- Talking to Emby ----------
function authHeader() {
  return `Emby Client="${APP.name}", Device="${APP.device}", DeviceId="${deviceId()}", Version="${APP.version}"`;
}
async function api(path, options = {}) {
  const headers = { 'X-Emby-Authorization': authHeader(), 'Content-Type': 'application/json' };
  if (session?.token) headers['X-Emby-Token'] = session.token;
  const res = await fetch(session.server + path, { ...options, headers });
  if (res.status === 401) { logout(); throw new Error('Signed out'); }
  if (!res.ok) throw new Error(`Emby error ${res.status}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}
function imageUrl(item, type = 'Primary', height = 400) {
  const id = type === 'Thumb' && item.ParentThumbItemId ? item.ParentThumbItemId
           : type === 'Primary' && !item.ImageTags?.Primary && item.SeriesId ? item.SeriesId
           : item.Id;
  return `${session.server}/Items/${id}/Images/${type}?maxHeight=${height}&quality=85`;
}

// ---------- Screens ----------
const $ = (sel) => document.querySelector(sel);
function show(id) { document.querySelectorAll('.screen').forEach((s) => (s.hidden = s.id !== id)); }

// ---------- Login ----------
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const server = f.server.value.trim().replace(/\/+$/, '');
  $('#login-error').textContent = '';
  try {
    session = { server };
    const r = await api('/Users/AuthenticateByName', {
      method: 'POST',
      body: JSON.stringify({ Username: f.user.value, Pw: f.pass.value }),
    });
    session = { server, token: r.AccessToken, userId: r.User.Id };
    store.set(session);
    startLibrary();
  } catch (err) {
    session = null;
    $('#login-error').textContent = 'Could not sign in. Check the address, username and password.';
  }
});
function logout() { store.clear(); session = null; show('login'); }
$('#logout-btn').addEventListener('click', logout);

// ---------- Library ----------
const FIELDS = 'Fields=PrimaryImageAspectRatio,ProductionYear,UserData,SeriesInfo&EnableImageTypes=Primary,Thumb,Backdrop';
let navStack = [];
let lastSearch = '';   // remembered so Back returns to your results   // for the Back button inside the library

function tile(item, wide = false) {
  const el = document.createElement('div');
  el.className = 'tile' + (wide ? ' wide' : '');
  const img = wide ? imageUrl(item, item.ImageTags?.Thumb || item.ParentThumbItemId ? 'Thumb' : 'Primary') : imageUrl(item);
  const pct = item.UserData?.PlayedPercentage;
  const sub = item.Type === 'Episode'
    ? `${item.SeriesName || ''} · S${item.ParentIndexNumber ?? '?'}E${item.IndexNumber ?? '?'}`
    : item.ProductionYear || '';
  el.innerHTML = `
    <div class="img" style="background-image:url('${img}')">
      ${pct ? `<div class="progress" style="width:${pct}%"></div>` : ''}
    </div>
    <div class="name"></div><div class="sub"></div>`;
  el.querySelector('.name').textContent = item.Name;
  el.querySelector('.sub').textContent = sub;
  el.addEventListener('click', () => openItem(item));
  return el;
}
function section(title, items, { wide = false, grid = false } = {}) {
  const wrap = document.createElement('div');
  wrap.innerHTML = `<h2 class="row-title"></h2><div class="${grid ? 'grid' : 'row'}"></div>`;
  wrap.querySelector('h2').textContent = title;
  const list = wrap.querySelector('div');
  if (!items.length) list.innerHTML = '<div class="empty">Nothing here yet.</div>';
  items.forEach((it) => list.appendChild(tile(it, wide)));
  return wrap;
}
let renderCount = 0;
async function render(builder, push = true) {
  const mine = ++renderCount;   // so a slow page can't replace a newer one
  if (push) navStack.push(builder);
  $('#back-btn').hidden = navStack.length < 2;
  const c = $('#content');
  c.innerHTML = '<div class="loading">Loading…</div>';
  try {
    const parts = await builder();
    if (mine !== renderCount) return;
    c.innerHTML = '';
    parts.forEach((p) => c.appendChild(p));
  } catch (err) {
    if (mine !== renderCount) return;
    c.innerHTML = `<div class="empty">Couldn't load: ${err.message}</div>`;
  }
  window.scrollTo(0, 0);
}
$('#back-btn').addEventListener('click', () => { navStack.pop(); render(navStack[navStack.length - 1], false); });

const pages = {
  home: async () => {
    const u = session.userId;
    const [resume, nextUp, latest] = await Promise.all([
      api(`/Users/${u}/Items/Resume?Limit=20&MediaTypes=Video&${FIELDS}`),
      api(`/Shows/NextUp?UserId=${u}&Limit=20&${FIELDS}`),
      api(`/Users/${u}/Items/Latest?Limit=20&IncludeItemTypes=Movie,Episode&${FIELDS}`),
    ]);
    return [
      section('Continue watching', resume.Items, { wide: true }),
      section('Next up', nextUp.Items, { wide: true }),
      section('Recently added', latest),
    ];
  },
  movies: async () => {
    const r = await api(`/Users/${session.userId}/Items?IncludeItemTypes=Movie&Recursive=true&SortBy=SortName&${FIELDS}`);
    return [section('Movies', r.Items, { grid: true })];
  },
  search: async () => {
    // Search box stays put; only the results underneath change as you type
    const wrap = document.createElement('div');
    wrap.innerHTML = `<input id="search-box" class="search-box" type="search" placeholder="Search movies, shows, episodes…" autocomplete="off">
                      <div id="search-results"></div>`;
    const box = wrap.querySelector('input');
    const results = wrap.querySelector('#search-results');
    let timer = null, last = '';
    box.value = lastSearch;
    const run = async () => {
      const q = box.value.trim();
      lastSearch = box.value;
      if (q === last) return;
      last = q;
      if (q.length < 2) { results.innerHTML = ''; return; }
      results.innerHTML = '<div class="loading">Searching…</div>';
      const r = await api(`/Users/${session.userId}/Items?SearchTerm=${encodeURIComponent(q)}&IncludeItemTypes=Movie,Series,Episode&Recursive=true&Limit=60&${FIELDS}`);
      if (q !== last) return;   // a newer search already started
      results.innerHTML = '';
      const movies = r.Items.filter((i) => i.Type === 'Movie');
      const shows = r.Items.filter((i) => i.Type === 'Series');
      const eps = r.Items.filter((i) => i.Type === 'Episode');
      if (!r.Items.length) results.innerHTML = '<div class="empty">No matches.</div>';
      if (shows.length) results.appendChild(section('TV shows', shows));
      if (movies.length) results.appendChild(section('Movies', movies));
      if (eps.length) results.appendChild(section('Episodes', eps, { wide: true }));
    };
    box.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 350); });
    setTimeout(() => { box.focus(); if (box.value) run(); }, 0);
    return [wrap];
  },
  tv: async () => {
    const r = await api(`/Users/${session.userId}/Items?IncludeItemTypes=Series&Recursive=true&SortBy=SortName&${FIELDS}`);
    return [section('TV shows', r.Items, { grid: true })];
  },
};
document.querySelectorAll('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
    navStack = [];
    render(pages[t.dataset.tab]);
  })
);

function openItem(item) {
  if (item.Type === 'Series') {
    render(async () => {
      const seasons = await api(`/Shows/${item.Id}/Seasons?UserId=${session.userId}&${FIELDS}`);
      return [section(item.Name, seasons.Items, { grid: true })];
    });
  } else if (item.Type === 'Season') {
    render(async () => {
      const eps = await api(`/Shows/${item.SeriesId}/Episodes?SeasonId=${item.Id}&UserId=${session.userId}&${FIELDS}`);
      return [section(`${item.SeriesName} · ${item.Name}`, eps.Items, { wide: true, grid: true })];
    });
  } else {
    play(item);
  }
}
function startLibrary() { show('library'); navStack = []; render(pages.home); }

// ---------- Player ----------
const video = $('#video');
let hls = null;
let playing = null;   // { item, source, playSessionId, method }
let progressTimer = null;

function staticUrl(item, source, ps) {
  return `${session.server}/Videos/${item.Id}/stream.${source.Container}?Static=true&MediaSourceId=${source.Id}` +
         `&DeviceId=${deviceId()}&PlaySessionId=${ps}&api_key=${session.token}`;
}
function convertUrl(item, source, ps, audioIndex, copyAudio, videoCodec) {
  const p = new URLSearchParams({
    MediaSourceId: source.Id, DeviceId: deviceId(), PlaySessionId: ps, api_key: session.token,
    VideoCodec: videoCodec, AudioCodec: 'aac', AudioStreamIndex: audioIndex,
    // Force a real stereo mix (keeps the center/dialog channel)
    AudioChannels: '2', MaxAudioChannels: '2', TranscodingMaxAudioChannels: '2', AudioBitrate: '192000',
    AllowVideoStreamCopy: 'true', AllowAudioStreamCopy: copyAudio ? 'true' : 'false',
    SegmentContainer: 'ts', BreakOnNonKeyFrames: 'true',
  });
  return `${session.server}/Videos/${item.Id}/master.m3u8?${p}`;
}

// Decide how to play this file. Returns { url, method, label }
function choosePlayback(item, source, ps) {
  const streams = source.MediaStreams || [];
  const vStream = streams.find((s) => s.Type === 'Video');
  const audios = streams.filter((s) => s.Type === 'Audio');
  const defAudio = audios.find((s) => s.Index === source.DefaultAudioStreamIndex) || audios.find((s) => s.IsDefault) || audios[0];
  const vCodec = (vStream?.Codec || '').toLowerCase();
  const videoOk = !vStream || OK_VIDEO.includes(vCodec);
  // Surround (more than 2 channels) counts as NOT ok: the Tesla browser drops the
  // center channel, which is where the dialog lives. Emby mixes it down to stereo.
  const audioOk = !defAudio ||
    (OK_AUDIO.includes((defAudio.Codec || '').toLowerCase()) && (defAudio.Channels || 2) <= 2);
  const audioInfo = defAudio ? `${(defAudio.Codec || '?').toUpperCase()} ${defAudio.Channels || '?'}ch` : 'no audio';
  const containerOk = OK_CONTAINERS.includes((source.Container || '').toLowerCase());

  if (videoOk && audioOk && containerOk) {
    return { url: staticUrl(item, source, ps), method: 'DirectPlay', label: `Original file · audio ${audioInfo}` };
  }
  const vOut = videoOk ? vCodec : 'h264';
  const label = videoOk
    ? `Original video · audio ${audioInfo} → AAC stereo · track ${defAudio?.Index} ${defAudio?.DisplayTitle || ''} (${audios.length} tracks)`
    : `Converting video (${vCodec}) — heavy on server`;
  return {
    url: convertUrl(item, source, ps, defAudio?.Index ?? 1, audioOk, vOut),
    method: videoOk ? 'DirectStream' : 'Transcode',
    label,
  };
}

const playerEl = $('#player');
let markers = {};      // { introStart, introEnd, creditsStart } in seconds
let nextEpisode = null;
let hideTimer = null;
let countdown = null;

// ----- Full screen -----
function enterFullscreen() {
  const req = playerEl.requestFullscreen || playerEl.webkitRequestFullscreen;
  if (req && !document.fullscreenElement) req.call(playerEl).catch?.(() => {});
}
function exitFullscreen() {
  const ex = document.exitFullscreen || document.webkitExitFullscreen;
  if (document.fullscreenElement || document.webkitFullscreenElement) ex?.call(document).catch?.(() => {});
}
$('#fs-btn').addEventListener('click', () =>
  document.fullscreenElement ? exitFullscreen() : enterFullscreen());

// ----- Controls show/hide (tap to show, they fade after 4s) -----
function showControls() {
  playerEl.classList.add('show-controls');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (!video.paused) playerEl.classList.remove('show-controls'); }, 4000);
}
playerEl.addEventListener('click', (e) => {
  if (!e.target.closest('button, input')) {
    playerEl.classList.contains('show-controls') ? playerEl.classList.remove('show-controls') : showControls();
  } else {
    showControls();   // tapping any button keeps controls up
  }
});

// ----- Buttons -----
$('#play-pause').addEventListener('click', () => (video.paused ? video.play() : video.pause()));
$('#skip-back').addEventListener('click', () => (video.currentTime = Math.max(0, video.currentTime - 10)));
$('#skip-fwd').addEventListener('click', () => (video.currentTime += 30));
$('#skip-intro').addEventListener('click', () => { video.currentTime = markers.introEnd; });
$('#next-ep').addEventListener('click', playNext);
$('#next-btn').addEventListener('click', playNext);
$('#close-player').addEventListener('click', closePlayer);

video.addEventListener('play', () => { playerEl.classList.add('is-playing'); showControls(); });
video.addEventListener('pause', () => { playerEl.classList.remove('is-playing'); playerEl.classList.add('show-controls'); report('/Progress'); });
video.addEventListener('waiting', () => playerEl.classList.add('loading'));
video.addEventListener('playing', () => playerEl.classList.remove('loading'));
video.addEventListener('ended', () => { if (nextEpisode) startCountdown(); else closePlayer(); });

// ----- Seek bar and times -----
const fmt = (sec) => {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};
const duration = () => (isFinite(video.duration) && video.duration) || (playing?.source.RunTimeTicks || 0) / 1e7;
let dragging = false;
const seekEl = $('#seek');
function setBar(frac) {
  frac = Math.min(1, Math.max(0, frac || 0));
  $('#seek-fill').style.width = frac * 100 + '%';
  $('#seek-thumb').style.left = frac * 100 + '%';
}
function fracFromEvent(e) {
  const r = seekEl.getBoundingClientRect();
  return (e.clientX - r.left) / r.width;
}
seekEl.addEventListener('pointerdown', (e) => {
  dragging = true; seekEl.classList.add('dragging'); seekEl.setPointerCapture(e.pointerId);
  const f = fracFromEvent(e); setBar(f); $('#time-cur').textContent = fmt(f * duration());
  showControls();
});
seekEl.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const f = fracFromEvent(e); setBar(f); $('#time-cur').textContent = fmt(f * duration());
  showControls();
});
seekEl.addEventListener('pointerup', (e) => {
  if (!dragging) return;
  dragging = false; seekEl.classList.remove('dragging');
  video.currentTime = Math.min(1, Math.max(0, fracFromEvent(e))) * duration();
});

// Move the bar every screen frame for a smooth slide (timeupdate only fires ~4x a second)
(function smooth() {
  if (playing && !dragging && duration()) {
    setBar(video.currentTime / duration());
    const b = video.buffered;
    if (b.length) $('#seek-buffer').style.width = (b.end(b.length - 1) / duration()) * 100 + '%';
  }
  requestAnimationFrame(smooth);
})();

video.addEventListener('timeupdate', () => {
  const t = video.currentTime, d = duration();
  if (!dragging) $('#time-cur').textContent = fmt(t);
  $('#time-total').textContent = fmt(d);

  // Skip intro: show while inside the intro
  $('#skip-intro').hidden = !(markers.introEnd && t >= (markers.introStart || 0) && t < markers.introEnd - 1);

  // Next episode: show once credits start (or last 45 seconds)
  const creditsAt = markers.creditsStart || (d ? d - 45 : Infinity);
  $('#next-ep').hidden = !(nextEpisode && t >= creditsAt);
});

// ----- Intro/credits markers + next episode (looked up from Emby) -----
async function loadExtras(item) {
  markers = {}; nextEpisode = null;
  try {
    const full = await api(`/Users/${session.userId}/Items/${item.Id}?Fields=Chapters`);
    for (const ch of full.Chapters || []) {
      const sec = ch.StartPositionTicks / 1e7;
      if (ch.MarkerType === 'IntroStart') markers.introStart = sec;
      if (ch.MarkerType === 'IntroEnd') markers.introEnd = sec;
      if (ch.MarkerType === 'CreditsStart') markers.creditsStart = sec;
    }
  } catch {}
  if (item.Type === 'Episode' && item.SeriesId) {
    try {
      const r = await api(`/Shows/${item.SeriesId}/Episodes?UserId=${session.userId}&StartItemId=${item.Id}&Limit=2&${FIELDS}`);
      nextEpisode = r.Items.find((e) => e.Id !== item.Id) || null;
    } catch {}
  }
  $('#next-btn').hidden = !nextEpisode;   // always-on Next button in the control bar
}

function startCountdown() {
  let n = 8;
  const btn = $('#next-ep');
  btn.hidden = false;
  playerEl.classList.add('show-controls');
  clearInterval(countdown);
  const tick = () => {
    btn.querySelector('.label').textContent = `Next episode in ${n}`;
    if (n-- <= 0) playNext();
  };
  tick();
  countdown = setInterval(tick, 1000);
}

async function playNext() {
  const next = nextEpisode;
  if (!next) return;
  stopPlayback();
  play(next);
}

// ----- Start / stop -----
async function play(item) {
  show('player');
  enterFullscreen();   // must happen right after the tap
  playerEl.classList.add('loading', 'show-controls');
  $('#next-ep .label').textContent = 'Next episode';
  setBar(0); $('#seek-buffer').style.width = '0';
  $('#next-ep').hidden = true;
  $('#skip-intro').hidden = true;
  $('#next-btn').hidden = true;
  $('#player-title').textContent = item.SeriesName
    ? `${item.SeriesName} · S${item.ParentIndexNumber ?? '?'}E${item.IndexNumber ?? '?'} · ${item.Name}` : item.Name;
  $('#play-mode').textContent = '';
  $('#time-cur').textContent = '0:00';
  $('#time-total').textContent = item.RunTimeTicks ? fmt(item.RunTimeTicks / 1e7) : '';

  const [info] = await Promise.all([
    api(`/Items/${item.Id}/PlaybackInfo?UserId=${session.userId}`, { method: 'POST', body: '{}' }),
    loadExtras(item),
  ]);
  const source = info.MediaSources[0];
  const ps = info.PlaySessionId;
  const startSec = (item.UserData?.PlaybackPositionTicks || 0) / 1e7;
  const choice = choosePlayback(item, source, ps);
  playing = { item, source, playSessionId: ps, method: choice.method };

  const load = (c) => {
    $('#play-mode').textContent = c.label;
    playing.method = c.method;
    if (hls) { hls.destroy(); hls = null; }
    if (c.url.includes('.m3u8') && window.Hls?.isSupported()) {
      hls = new Hls({ startPosition: startSec });
      hls.loadSource(c.url);
      hls.attachMedia(video);
    } else {
      video.src = c.url;
      video.addEventListener('loadedmetadata', () => { if (startSec) video.currentTime = startSec; }, { once: true });
    }
    video.play().catch(() => {});
  };

  // Rule 3: raw file failed? Retry with audio conversion.
  video.onerror = () => {
    if (playing?.method === 'DirectPlay') {
      const streams = source.MediaStreams || [];
      const a = streams.find((s) => s.Index === source.DefaultAudioStreamIndex) || streams.find((s) => s.Type === 'Audio');
      const v = streams.find((s) => s.Type === 'Video');
      const vc = OK_VIDEO.includes((v?.Codec || '').toLowerCase()) ? v.Codec.toLowerCase() : 'h264';
      load({ url: convertUrl(item, source, ps, a?.Index ?? 1, false, vc), method: 'DirectStream', label: 'Original video · audio → AAC (fallback)' });
    }
  };

  load(choice);
  report('');
  clearInterval(progressTimer);
  progressTimer = setInterval(() => report('/Progress'), 10000);
}

function report(kind) {
  if (!playing) return;
  api(`/Sessions/Playing${kind}`, {
    method: 'POST',
    body: JSON.stringify({
      ItemId: playing.item.Id, MediaSourceId: playing.source.Id, PlaySessionId: playing.playSessionId,
      PlayMethod: playing.method, PositionTicks: Math.floor(video.currentTime * 1e7),
      IsPaused: video.paused, CanSeek: true,
    }),
  }).catch(() => {});
}

function stopPlayback() {
  clearInterval(progressTimer);
  clearInterval(countdown);
  report('/Stopped');
  if (playing && playing.method !== 'DirectPlay') {
    api(`/Videos/ActiveEncodings?DeviceId=${deviceId()}&PlaySessionId=${playing.playSessionId}`, { method: 'DELETE' }).catch(() => {});
  }
  if (hls) { hls.destroy(); hls = null; }
  video.onerror = null;
  video.removeAttribute('src'); video.load();
  playing = null;
}

function closePlayer() {
  stopPlayback();
  exitFullscreen();
  show('library');
  render(navStack[navStack.length - 1] || pages.home, false);   // refresh progress bars
}

// ---------- Start ----------
if (session?.token) startLibrary(); else show('login');
