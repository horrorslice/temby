/* Music: plays songs from a Navidrome server.
 *
 * How it avoids long waits:
 *   1. "Smaller" asks Navidrome for a 320k MP3 of big lossless files (FLAC etc.).
 *      "Original FLAC" plays the untouched file. Songs that are already MP3/AAC are never converted.
 *   2. While a song plays, the next few download completely, one at a time, and are kept
 *      in the browser. Those start right away, even with a weak signal.
 *   3. If a song stalls, it reconnects and carries on from the same spot.
 */
(() => {
  // ---------- Settings you can tweak ----------
  const SONGS_AHEAD = 3;                 // how many upcoming songs to download
  const MAX_SAVED = 1_000_000_000;       // keep at most about 1 GB of songs
  const SMALLER_KBPS = 320;              // MP3 quality for "Smaller"
  const STALL_SECONDS = 10;              // reconnect if a playing song freezes this long
  const FIRST_LOAD_SECONDS = 60;         // ...but give a song this long to start
  const MIXES = 5;                       // how many daily mixes
  const MIX_SONGS = 50;                  // songs in each one
  const LOSSLESS = ['flac', 'alac', 'wav', 'aiff', 'aif', 'ape', 'wv', 'dsf', 'dff'];

  // ---------- Small helpers ----------
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  const all = (sel) => document.querySelectorAll(sel);
  const el = (cls, text, tag = 'div') => { const n = document.createElement(tag); n.className = cls; if (text != null) n.textContent = text; return n; };
  const icon = (body, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
  const LINE = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const ICONS = {
    play: icon('<path d="M8 5.5v13l11-6.5z" fill="currentColor"/>', 'i-play'),
    pause: icon('<rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor"/>', 'i-pause'),
    prev: icon('<path d="M18 5.5v13l-9-6.5zM4.5 5.5H7v13H4.5z" fill="currentColor"/>'),
    next: icon('<path d="M6 5.5v13l9-6.5zM17 5.5h2.5v13H17z" fill="currentColor"/>'),
    shuffle: icon(`<path d="M3 7h3.5L16 17h5M3 17h3.5l3-3.2M13 10.2 16 7h5M18.5 4.5 21 7l-2.5 2.5M18.5 14.5 21 17l-2.5 2.5" ${LINE}/>`),
    back: icon(`<path d="M15.5 4.5 8 12l7.5 7.5" ${LINE}/>`),
    heart: icon('<path d="M12 20S4 15 4 9.3C4 6.800 6 5 8.200 5 9.800 5 11.200 5.900 12 7.200 12.800 5.900 14.200 5 15.800 5 18 5 20 6.800 20 9.300 20 15 12 20 12 20z" fill="currentColor"/>'),
  };
  const shuffled = (list) => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };

  // Keep only what the player needs from a song
  const slim = ({ id, title, artist, album, coverArt, duration, suffix, bitRate, size }) =>
    ({ id, title, artist, album, coverArt, duration, suffix, bitRate, size });

  // ---------- Talking to Navidrome ----------
  let account = read('navidrome', null);   // { server, user, token, salt }: never the password
  const url = (method, params = {}) => {
    const p = new URLSearchParams({ u: account.user, t: account.token, s: account.salt, v: '1.16.1', c: 'Temby', f: 'json' });
    for (const [k, v] of Object.entries(params)) p.set(k, v);
    return `${account.server}/rest/${method}.view?${p}`;
  };
  async function ask(method, params) {
    const res = await fetch(url(method, params));
    if (!res.ok) throw new Error(`Navidrome error ${res.status}`);
    const r = (await res.json())['subsonic-response'];
    if (r?.status === 'ok') return r;
    if (r?.error?.code === 40) { account = null; localStorage.removeItem('navidrome'); throw new Error('please open Music again and sign in'); }
    throw new Error(r?.error?.message || 'unexpected answer from Navidrome');
  }
  const artUrl = (id, size) => url('getCoverArt', { id, size });
  const setArt = (node, id, size) => { node.style.backgroundImage = id && account ? `url("${artUrl(id, size)}")` : ''; };

  async function signIn(server, username, password) {
    server = server.trim().replace(/\/+$/, '').replace(/\/app(\/.*)?$/, '');
    if (!/^https?:\/\//i.test(server)) server = 'https://' + server;
    if (location.protocol === 'https:' && /^http:/i.test(server)) throw new Error('The address needs to start with https://');
    let res;
    try {
      res = await fetch(server + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    } catch { throw new Error("Couldn't reach Navidrome at that address."); }
    if (res.status === 401) throw new Error('Wrong username or password.');
    const r = await res.json().catch(() => null);
    if (!res.ok || !r?.subsonicToken) throw new Error("That address answered, but it doesn't look like Navidrome.");
    account = { server, user: r.username || username, token: r.subsonicToken, salt: r.subsonicSalt };
    write('navidrome', account);
  }
  function signOut() {
    stop();
    account = null;
    ['navidrome', 'music-queue', 'music-saved', 'music-mixes'].forEach((k) => localStorage.removeItem(k));
    saved = {}; memory.clear(); mixes = null;
    window.caches?.delete(CACHE);
    render(pages.music, false);
  }

  // ---------- Quality ----------
  let quality = localStorage.getItem('music-quality') === 'original' ? 'original' : 'smaller';
  const mustConvert = new Set();   // originals this browser turned out not to play
  const isBig = (s) => LOSSLESS.includes((s.suffix || '').toLowerCase()) || s.bitRate > 400;
  const converts = (s) => mustConvert.has(s.id) || (quality === 'smaller' && isBig(s));
  const streamUrl = (s, from = 0) => url('stream', converts(s)
    ? { id: s.id, format: 'mp3', maxBitRate: SMALLER_KBPS, ...(from ? { timeOffset: from } : {}) }
    : { id: s.id, format: 'raw' });

  function drawSwitch(node) {
    node.innerHTML = '';
    for (const [id, name] of [['smaller', 'Smaller'], ['original', 'Original FLAC']]) {
      const b = el(quality === id ? 'on' : '', name, 'button');
      b.addEventListener('click', () => setQuality(id));
      node.appendChild(b);
    }
  }
  function setQuality(id) {
    if (id === quality) return;
    const before = current && converts(current.song);
    quality = id;
    localStorage.setItem('music-quality', id);
    all('.m-switch').forEach(drawSwitch);
    cancelDownload();
    if (current && converts(current.song) !== before) load(index, position(), wanted);
    drawQueue();
  }

  // ---------- Saved songs ----------
  const CACHE = 'temby-music';
  let saved = read('music-saved', {});   // key -> { size, at }
  const memory = new Map();              // used only if the browser refuses to save
  const keyOf = (s) => `${location.origin}/saved-music/${converts(s) ? 'mp3' : 'raw'}/${encodeURIComponent(account?.server)}/${encodeURIComponent(s.id)}`;
  const isReady = (s) => { const k = keyOf(s); return !!saved[k] || memory.has(k); };

  async function getSaved(song) {
    const key = keyOf(song);
    if (memory.has(key)) return memory.get(key);
    if (!saved[key]) return null;
    try {
      const hit = await (await caches.open(CACHE)).match(key);
      if (hit) { if (saved[key]) saved[key].at = Date.now(); write('music-saved', saved); return await hit.blob(); }
    } catch {}
    delete saved[key]; write('music-saved', saved);   // the browser cleared it
    return null;
  }
  async function keep(key, blob) {
    const near = new Set(queue.slice(Math.max(0, index), index + 1 + SONGS_AHEAD).map(keyOf));
    for (const k of memory.keys()) if (!near.has(k)) memory.delete(k);
    try {
      const cache = await caches.open(CACHE);
      let total = blob.size + Object.values(saved).reduce((sum, x) => sum + x.size, 0);
      for (const [k, x] of Object.entries(saved).sort((a, b) => a[1].at - b[1].at)) {
        if (total <= MAX_SAVED) break;
        if (near.has(k)) continue;
        await cache.delete(k); delete saved[k]; total -= x.size;
      }
      await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type } }));
      saved[key] = { size: blob.size, at: Date.now() };
      write('music-saved', saved);
    } catch { memory.set(key, blob); }
  }

  // ---------- Downloading ahead ----------
  let download = null;            // { key, abort }
  let steadySince = 0;            // when the current song last started playing smoothly
  const failedAt = new Map();     // key -> time, so a bad song isn't retried non-stop
  const upcoming = () => queue.slice(index + 1, index + 1 + SONGS_AHEAD);

  function cancelDownload() { download?.abort.abort(); download = null; }
  function roomToDownload() {
    // The song you're hearing comes first. Only download when it is playing comfortably.
    if (!current || !wanted || audio.paused) return false;
    if (current.saved) return true;
    return audio.readyState >= 3 && steadySince && Date.now() - steadySince > 8000;
  }
  async function downloadNext() {
    if (download || !account || !roomToDownload()) return;
    const song = upcoming().find((s) => !isReady(s) && Date.now() - (failedAt.get(keyOf(s)) || 0) > 30000);
    if (!song) return;
    const key = keyOf(song);
    const job = download = { key, abort: new AbortController() };
    drawQueue();
    try {
      const res = await fetch(streamUrl(song), { signal: job.abort.signal, cache: 'no-store' });
      const type = res.headers.get('content-type') || '';
      // Navidrome reports some errors as normal text pages, so check it is really audio
      if (!res.ok || !/^(audio|video|application\/(ogg|octet-stream))/.test(type)) throw new Error('not audio');
      const raw = !converts(song);
      const blob = await res.blob();
      if (!blob.size || (raw && song.size && blob.size !== song.size)) throw new Error('incomplete');
      if (download === job) await keep(key, blob);
    } catch (err) {
      if (err.name !== 'AbortError') failedAt.set(key, Date.now());
    }
    if (download === job) download = null;
    drawQueue(); drawStatus();
    downloadNext();
  }

  // ---------- Playing ----------
  const audio = $('#m-audio');
  let queue = [], index = -1;
  let endless = false;       // "Shuffle all" keeps adding songs
  let current = null;        // { song, saved, from, blobUrl }: what is loaded right now
  let resumeAt = 0;          // where to start when nothing is loaded yet
  let wanted = false;        // should music be playing?
  let loads = 0, retries = 0, retryTimer = null, lastPos = 0, lastMove = 0, scrobbled = false;
  let notice = '';

  const position = () => (current ? current.from + (current.seekTo ?? audio.currentTime) : resumeAt);
  const length = () => queue[index]?.duration || (isFinite(audio.duration) ? audio.duration : 0);

  function playList(songs, at = 0, keepGoing = false) {
    if (!songs.length) return;
    queue = songs.map(slim);
    endless = keepGoing;
    retries = 0;
    load(at, 0, true);
  }

  async function load(i, at = 0, play = true) {
    const mine = ++loads;
    const song = queue[i];
    if (!song || !account) return;
    clearTimeout(retryTimer);
    if (i !== index || !current) scrobbled = false;
    index = i; wanted = play; notice = '';
    audio.pause();
    if (current?.blobUrl) URL.revokeObjectURL(current.blobUrl);
    current = null; resumeAt = at;
    lastPos = at; lastMove = Date.now(); steadySince = 0;
    drawSong(); drawQueue();

    const blob = await getSaved(song);
    if (mine !== loads) return;
    if (!blob) cancelDownload();   // give this song the whole connection
    // A converted stream can't be jumped around in, so ask Navidrome to start it at the right second
    const from = !blob && converts(song) ? Math.floor(at) : 0;
    const blobUrl = blob ? URL.createObjectURL(blob) : null;
    current = { song, saved: !!blob, from, blobUrl, seekTo: at > from ? at - from : undefined };
    lastMove = Date.now();
    audio.src = blobUrl || streamUrl(song, from);
    if (play) start();
    save(); drawStatus();
    if (endless && queue.length - index < 6) addRandom();
  }
  function start() {
    audio.play().catch((err) => {
      if (err.name === 'NotAllowedError') { wanted = false; notice = 'Tap play to start'; drawStatus(); }
    });
  }
  audio.addEventListener('loadedmetadata', () => {
    if (current?.seekTo != null) { const t = current.seekTo; current.seekTo = undefined; audio.currentTime = t; }
  });

  function resume() {
    if (index < 0) return;
    wanted = true; retries = 0; notice = ''; lastMove = Date.now();
    if (!current || audio.error) load(index, position(), true); else start();
    drawStatus();
  }
  function pause() { wanted = false; clearTimeout(retryTimer); audio.pause(); save(); drawStatus(); }
  function stop() {
    loads++; clearTimeout(retryTimer); cancelDownload(); wanted = false;
    audio.pause(); audio.removeAttribute('src'); audio.load();
    if (current?.blobUrl) URL.revokeObjectURL(current.blobUrl);
    current = null; queue = []; index = -1; endless = false; resumeAt = 0;
    $('#m-now').hidden = true; drawSong();
  }
  function next() {
    retries = 0;
    if (index + 1 < queue.length) load(index + 1);
    else { pause(); resumeAt = 0; if (current) load(index, 0, false); }
  }
  function previous() {
    retries = 0;
    load(position() > 4 || index === 0 ? index : index - 1);
  }
  function seek(sec) {
    if (index < 0) return;
    sec = Math.min(Math.max(0, sec), Math.max(0, length() - 1));
    retries = 0; lastPos = sec; lastMove = Date.now();
    if (!current) { resumeAt = sec; if (wanted) load(index, sec); }
    else if (current.saved || !converts(current.song)) { if (audio.readyState) audio.currentTime = sec; else current.seekTo = sec; }
    else load(index, sec, wanted);
    drawTime();
  }
  async function addRandom() {
    if (addRandom.busy) return;
    addRandom.busy = true;
    try {
      const r = await ask('getRandomSongs', { size: 100 });
      if (endless) { queue.push(...(r.randomSongs?.song || [])); trim(); drawQueue(); save(); }
    } catch {}
    addRandom.busy = false;
  }
  function trim() { const extra = index - 50; if (extra > 0) { queue.splice(0, extra); index -= extra; } }

  // The connection dropped or froze: try again from the same spot
  function reconnect() {
    if (!wanted || !queue[index]) return;
    clearTimeout(retryTimer);
    const at = position();
    lastMove = Date.now();
    // An original that won't decode gets converted instead
    if ([3, 4].includes(audio.error?.code) && !converts(queue[index]) && retries >= 1) mustConvert.add(queue[index].id);
    if (retries >= 3) {
      retries = 0;
      const n = queue[index + 1];
      if (n && isReady(n)) { load(index + 1); return; }   // no signal: move on to a song we already have
      pause();
      resumeAt = at;
      notice = 'Lost connection. Tap play to try again.'; drawStatus();
      return;
    }
    retries++;
    notice = 'Reconnecting…'; drawStatus();
    const i = index;
    retryTimer = setTimeout(() => load(i, at, true), retries * 1500);
  }
  audio.addEventListener('error', () => { if (current && audio.getAttribute('src')) reconnect(); });
  audio.addEventListener('ended', () => {
    // A dropped stream can look like the end of the song
    if (current && !current.saved && length() && position() < length() - 8) reconnect();
    else next();
  });
  audio.addEventListener('playing', () => { steadySince = Date.now(); notice = ''; drawStatus(); });
  audio.addEventListener('waiting', () => { steadySince = 0; if (current && !current.saved) cancelDownload(); drawStatus(); });
  audio.addEventListener('pause', () => {
    if (audio.readyState && !audio.ended && current) { wanted = false; save(); }   // paused by the car
    drawStatus();
  });
  audio.addEventListener('play', drawStatus);
  audio.addEventListener('timeupdate', () => {
    const pos = position();
    if (Math.abs(pos - lastPos) > 0.05) { lastMove = Date.now(); lastPos = pos; }
    if (steadySince && Date.now() - steadySince > 10000) retries = 0;
    if (!scrobbled && length() && pos > length() / 2) { scrobbled = true; ask('scrobble', { id: queue[index].id }).catch(() => {}); }
    drawTime();
  });

  let ticks = 0;
  setInterval(() => {
    downloadNext();
    if (current && ++ticks % 5 === 0 && wanted) save();
    if (!wanted || !current || audio.ended || audio.error) return;
    const limit = steadySince || audio.currentTime > 0 ? STALL_SECONDS : FIRST_LOAD_SECONDS;
    if (Date.now() - lastMove > limit * 1000) reconnect();
  }, 1000);

  // Starting a video pauses the music
  video.addEventListener('play', () => { if (wanted) pause(); });
  $('#logout-btn').addEventListener('click', pause);

  // Remember the queue, so it's still there when you get back in the car
  function save() { if (account && index >= 0) write('music-queue', { queue, index, at: position(), endless }); }
  window.addEventListener('pagehide', save);

  // Car / keyboard media buttons
  if ('mediaSession' in navigator) {
    const on = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch {} };
    on('play', resume); on('pause', pause); on('nexttrack', next); on('previoustrack', previous);
    on('seekto', (d) => seek(d.seekTime));
  }

  // ---------- Bottom bar and Now playing ----------
  const nowView = $('#m-now');
  all('.m-prev').forEach((b) => { b.innerHTML = ICONS.prev; b.addEventListener('click', previous); });
  all('.m-next').forEach((b) => { b.innerHTML = ICONS.next; b.addEventListener('click', next); });
  all('.m-play').forEach((b) => { b.innerHTML = ICONS.play + ICONS.pause; b.addEventListener('click', () => (wanted ? pause() : resume())); });
  $('.m-close').innerHTML = ICONS.back + 'Back';
  $('.m-close').addEventListener('click', () => (nowView.hidden = true));
  $('.m-open').addEventListener('click', () => { nowView.hidden = false; drawQueue(); drawTime(); });
  drawSwitch(nowView.querySelector('.m-switch'));

  function drawSong() {
    const s = queue[index];
    $('#m-bar').hidden = !s;
    document.body.classList.toggle('has-music-bar', !!s);
    if (!s) return;
    all('.m-name').forEach((n) => (n.textContent = s.title));
    $('.m-from').textContent = [s.artist, s.album].filter(Boolean).join(' · ');
    setArt($('#m-bar .m-art'), s.coverArt, 200);
    setArt(nowView.querySelector('.m-art'), s.coverArt, 800);
    if ('mediaSession' in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: s.artist || '', album: s.album || '',
        artwork: s.coverArt ? [{ src: artUrl(s.coverArt, 512), sizes: '512x512' }] : [] });
    }
    drawTime(); drawStatus();
  }
  function drawStatus() {
    const s = queue[index];
    document.body.classList.toggle('m-playing', wanted);
    if (!s) return;
    const loading = wanted && (!current || audio.readyState < 3);
    let ready = 0;
    for (const u of upcoming()) { if (!isReady(u)) break; ready++; }
    const text = notice || (loading ? 'Loading…' : ready ? `next ${ready === 1 ? 'song' : ready + ' songs'} ready` : '');
    $('#m-bar .m-status').textContent = [s.artist, text].filter(Boolean).join(' · ');
    nowView.querySelector('.m-status').textContent = notice || (loading ? 'Loading…'
      : converts(s) ? `MP3 ${SMALLER_KBPS}k` : `Original ${(s.suffix || 'file').toUpperCase()}`);
  }
  const seekBar = nowView.querySelector('.seek');
  let dragAt = null;
  function drawTime() {
    const d = length(), t = dragAt ?? position(), pct = d ? Math.min(100, (t / d) * 100) + '%' : '0%';
    $('.m-bar-line').style.width = pct;
    seekBar.querySelector('.seek-fill').style.width = pct;
    seekBar.querySelector('.seek-thumb').style.left = pct;
    $('.m-cur').textContent = fmt(t);
    $('.m-total').textContent = fmt(d);
  }
  const timeAt = (e) => { const r = seekBar.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * length(); };
  seekBar.addEventListener('pointerdown', (e) => { seekBar.setPointerCapture(e.pointerId); seekBar.classList.add('dragging'); dragAt = timeAt(e); drawTime(); });
  seekBar.addEventListener('pointermove', (e) => { if (dragAt != null) { dragAt = timeAt(e); drawTime(); } });
  const endDrag = (go) => () => { if (dragAt == null) return; const t = dragAt; dragAt = null; seekBar.classList.remove('dragging'); go ? seek(t) : drawTime(); };
  seekBar.addEventListener('pointerup', endDrag(true));
  seekBar.addEventListener('pointercancel', endDrag(false));

  function songRow(song, onTap, { number, right } = {}) {
    const row = el('m-song');
    if (number != null) row.appendChild(el('num', number));
    else {
      const img = el('art', null, 'img');
      img.loading = 'lazy'; img.alt = '';
      if (song.coverArt) img.src = artUrl(song.coverArt, 120);
      img.onerror = () => img.removeAttribute('src');
      row.appendChild(img);
    }
    const txt = el('txt');
    txt.append(el('m-title', song.title), el('m-sub', song.artist || ''));
    row.append(txt, right || el('time', fmt(song.duration)));
    row.addEventListener('click', onTap);
    return row;
  }
  function drawQueue() {
    if (nowView.hidden || !account) return;
    const box = nowView.querySelector('.m-queue');
    box.innerHTML = '';
    queue.slice(index + 1, index + 31).forEach((s, n) => {
      const state = isReady(s) ? el('m-ready', '✓ Ready')
        : el('m-wait', download?.key === keyOf(s) ? 'Downloading' : n < SONGS_AHEAD ? 'Waiting' : '');
      const at = index + 1 + n;
      box.appendChild(songRow(s, () => { retries = 0; load(at); }, { right: state }));
    });
    if (!box.children.length) box.appendChild(el('empty', 'Nothing after this song.'));
  }

  // ---------- Daily mixes ----------
  // Each mix is built around one artist you play a lot, plus the similar artists in your
  // library (Navidrome looks those up). About half are songs you play or like, and half
  // are ones you haven't heard in the last month.
  // They are made once a day (from 4 AM) and stay the same until the next day.
  let mixes = read('music-mixes', null);    // { version, day, list: [{ name, sub, cover, songs }] }
  if (mixes?.version !== 2) mixes = null;   // made by an older recipe
  let making = null;
  const today = () => new Date(Date.now() - 4 * 3600e3).toDateString();

  function getMixes() {
    if (mixes?.day === today()) return Promise.resolve(mixes.list);
    const who = account;
    making ||= makeMixes().then((list) => {
      if (account !== who) return [];
      if (list.length) { mixes = { version: 2, day: today(), list }; write('music-mixes', mixes); }
      return list;
    }).catch(() => mixes?.list || []).finally(() => { making = null; });   // no luck: keep yesterday's
    return making;
  }

  const genresOf = (x) => [...new Set([x.genre, ...(x.genres || []).map((g) => g.name)].filter(Boolean))];
  const BROAD = /^(rock|pop|alternative|alternative rock|alt\.? rock|pop[ /]rock|indie|other|unknown|misc|soundtrack|general)$/i;

  async function makeMixes() {
    const [likedR, oftenR, recentR] = await Promise.all([
      ask('getStarred2'),
      ask('getAlbumList2', { type: 'frequent', size: 40 }),
      ask('getAlbumList2', { type: 'recent', size: 10 }),
    ]);
    const often = oftenR.albumList2?.album || [], recent = recentR.albumList2?.album || [];

    // Songs you know: liked ones, plus played ones from your top albums
    const known = new Map((likedR.starred2?.song || []).map((s) => [s.id, s]));
    const ids = [...new Set([...often.slice(0, 12), ...recent.slice(0, 4)].map((a) => a.id))];
    for (let i = 0; i < ids.length; i += 4) {   // a few at a time, to go easy on the server
      const got = await Promise.all(ids.slice(i, i + 4).map((id) => ask('getAlbum', { id }).catch(() => null)));
      for (const s of got.flatMap((r) => r?.album?.song || [])) if (s.playCount > 0) known.set(s.id, s);
    }

    // Which artists do you play most?
    const fans = new Map();   // artist id -> { id, name, love, genres }
    const love = (s) => (s.starred ? 3 : 0) + Math.min(s.playCount || 0, 10) / 2;
    const add = (x, n) => {
      if (!x.artistId || /^various artists$/i.test(x.artist || '')) return;
      const f = fans.get(x.artistId) || { id: x.artistId, name: x.artist, love: 0, genres: new Set() };
      f.love += n;
      genresOf(x).forEach((g) => f.genres.add(g));
      fans.set(x.artistId, f);
    };
    known.forEach((s) => add(s, love(s)));
    often.forEach((a) => add(a, Math.min(a.playCount || 0, 20) / 5));
    const favorites = [...fans.values()].sort((a, b) => b.love - a.love).slice(0, MIXES * 3);

    const used = new Set();
    const monthAgo = Date.now() - 30 * 864e5;
    function pick(mine, others) {
      const picked = new Set(), perArtist = {};
      const take = (songs, limit, max) => {
        for (const s of songs) {
          if (picked.size >= limit) break;
          if (used.has(s.id) || (perArtist[s.artistId] || 0) >= max || [...picked].some((x) => x.id === s.id)) continue;
          perArtist[s.artistId] = (perArtist[s.artistId] || 0) + 1;
          picked.add(s);
        }
      };
      mine = mine.map((s) => [s, love(s) + Math.random() * 6]).sort((a, b) => b[1] - a[1]).map(([s]) => s);
      others = shuffled(others);
      take(mine, MIX_SONGS / 2, 5);
      take(others.filter((s) => !s.played || Date.parse(s.played) < monthAgo), MIX_SONGS, 6);
      take([...mine, ...others], MIX_SONGS, 12);   // small group: fill up with whatever fits
      return [...picked];
    }

    // Songs that belong with this artist. Better no mix than a random one.
    let genreSizes = null;
    async function around(artist) {
      const [info, like] = [
        await ask('getArtistInfo2', { id: artist.id, count: 40 }).catch(() => ({})),
        await ask('getSimilarSongs2', { id: artist.id, count: 200 }).catch(() => ({})),
      ];
      const members = new Set([artist.id, ...(info.artistInfo2?.similarArtist || []).map((a) => a.id)]);
      const fits = (s) => members.has(s.artistId);
      if (members.size >= 3) {
        const songs = (like.similarSongs2?.song || []).filter(fits);
        return { members, songs: pick([...known.values()].filter(fits), songs) };
      }
      // Navidrome found no similar artists: use the artist's narrowest genre, but never a catch-all like "Rock"
      if (!genreSizes) {
        const all = (await ask('getGenres')).genres?.genre || [];
        const total = all.reduce((n, g) => n + g.songCount, 0);
        genreSizes = new Map(all.filter((g) => !BROAD.test(g.value) && g.songCount >= 15 && (all.length < 6 || g.songCount < total * 0.2)).map((g) => [g.value, g.songCount]));
      }
      const genre = [...artist.genres].filter((g) => genreSizes.has(g)).sort((a, b) => genreSizes.get(a) - genreSizes.get(b))[0];
      if (!genre) return { members, songs: [] };
      const r = await ask('getRandomSongs', { size: 150, genre });
      const songs = pick([...known.values()].filter((s) => genresOf(s).includes(genre)), r.randomSongs?.song || []);
      return { members: new Set([...members, ...songs.map((s) => s.artistId)]), songs };
    }
    // Shuffle, but avoid the same artist twice in a row
    function spread(songs) {
      const left = shuffled(songs), out = [];
      while (left.length) {
        const count = {};
        left.forEach((s) => (count[s.artist] = (count[s.artist] || 0) + 1));
        const last = out[out.length - 1]?.artist;
        // An artist with half the remaining songs has to go now, or they'd bunch up at the end
        let i = left.findIndex((s) => s.artist !== last && count[s.artist] * 2 >= left.length);
        if (i < 0) i = left.findIndex((s) => s.artist !== last);
        out.push(...left.splice(Math.max(0, i), 1));
      }
      return out;
    }

    const list = [];
    const addMix = (songs, first) => {
      songs.forEach((s) => used.add(s.id));
      const tally = {};
      songs.forEach((s) => { if (s.artist) tally[s.artist] = (tally[s.artist] || 0) + 1; });
      const top = [...new Set([first, ...Object.keys(tally).sort((a, b) => tally[b] - tally[a])].filter(Boolean))].slice(0, 3);
      const face = songs.find((s) => s.artist === top[0] && s.coverArt) || songs.find((s) => s.coverArt);
      list.push({ name: `Daily Mix ${list.length + 1}`, sub: top.join(', '), cover: face?.coverArt, songs: spread(songs).map(slim) });
    };
    const covered = new Set();   // artists already in a mix don't get their own
    for (const artist of favorites) {
      if (list.length >= MIXES) break;
      if (covered.has(artist.id)) continue;
      const { members, songs } = await around(artist).catch(() => ({ songs: [] }));
      if (songs.length < 15) continue;
      members.forEach((id) => covered.add(id));
      addMix(songs, artist.name);
    }
    if (!list.length) {   // no listening history or nothing to go on: one general mix
      const r = await ask('getRandomSongs', { size: 150 });
      const songs = pick([...known.values()], r.randomSongs?.song || []);
      if (songs.length) { addMix(songs); list[0].sub = 'A bit of everything'; }
    }
    if (!list.length) throw new Error('nothing to mix');
    return list;
  }

  // ---------- Pages ----------
  function coverTile(name, sub, coverId, onTap) {
    const t = el('tile album');
    const img = el('img');
    if (coverId) setArt(img, coverId, 400); else { img.classList.add('liked'); img.innerHTML = ICONS.heart; }
    t.append(img, el('name', name), el('sub', sub));
    t.addEventListener('click', onTap);
    return t;
  }
  function group(title, tiles, grid) {
    const w = el('');
    const list = el(grid ? 'grid' : 'row');
    list.append(...tiles);
    w.append(el('row-title', title, 'h2'), list);
    return w;
  }
  const button = (label, onTap, cls = '') => { const b = el('btn m-btn ' + cls, null, 'button'); b.innerHTML = label; b.addEventListener('click', onTap); return b; };
  const count = (n) => `${n} song${n === 1 ? '' : 's'}`;
  const albumTile = (a) => coverTile(a.name, a.artist || '', a.coverArt || a.id, () => render(() => albumPage(a.id)));

  function listPage(title, sub, coverId, songs, numbered) {
    const head = el('m-head'), art = el('art'), info = el(''), actions = el('m-actions');
    if (coverId) { setArt(art, coverId, 500); head.appendChild(art); }
    actions.append(button(ICONS.play + 'Play', () => playList(songs), 'btn-primary'),
      button(ICONS.shuffle + 'Shuffle', () => playList(shuffled(songs))));
    info.append(el('', title, 'h2'), el('m-sub', sub));
    if (songs.length) info.appendChild(actions);
    head.appendChild(info);
    const list = el('');
    songs.forEach((s, i) => list.appendChild(songRow(s, () => playList(songs, i), numbered ? { number: s.track || i + 1 } : {})));
    if (!songs.length) list.appendChild(el('empty', 'No songs here yet.'));
    return [head, list];
  }
  async function albumPage(id) {
    const a = (await ask('getAlbum', { id })).album;
    return listPage(a.name, [a.artist, a.year].filter(Boolean).join(' · '), a.coverArt, a.song || [], true);
  }
  async function playlistPage(id) {
    const p = (await ask('getPlaylist', { id })).playlist;
    return listPage(p.name, count(p.entry?.length || 0), p.coverArt, p.entry || []);
  }
  async function artistPage(id) {
    const a = (await ask('getArtist', { id })).artist;
    return [group(a.name, (a.album || []).map(albumTile), true)];
  }
  async function artistsPage() {
    const r = await ask('getArtists');
    const artists = (r.artists?.index || []).flatMap((x) => x.artist || []);
    return [group('Artists', artists.map((a) => coverTile(a.name, `${a.albumCount || 0} albums`, a.coverArt || a.id, () => render(() => artistPage(a.id)))), true)];
  }
  async function albumsPage() {
    const PAGE = 100;
    const get = async (offset) => (await ask('getAlbumList2', { type: 'alphabeticalByName', size: PAGE, offset })).albumList2?.album || [];
    const first = await get(0);
    const page = group('Albums', first.map(albumTile), true);
    let offset = PAGE;
    if (first.length === PAGE) {
      const more = button('Show more', async () => {
        more.disabled = true;
        try {
          const got = await get(offset);
          offset += PAGE;
          page.querySelector('.grid').append(...got.map(albumTile));
          if (got.length < PAGE) more.remove();
        } catch {}
        more.disabled = false;
      });
      const foot = el('m-foot'); foot.appendChild(more); page.appendChild(foot);
    }
    return [page];
  }

  function signInPage() {
    const form = el('login-box m-login', null, 'form');
    form.innerHTML = `<h2>Connect Navidrome</h2>
      <p>You only need to do this once. Your password isn't saved.</p>
      <label>Server address <input name="server" inputmode="url" autocapitalize="off" placeholder="https://music.yourdomain.com" required></label>
      <label>Username <input name="user" autocapitalize="off" autocomplete="username" required></label>
      <label>Password <input name="pass" type="password" autocomplete="current-password" required></label>
      <button type="submit" class="btn btn-primary">Connect</button><p class="error"></p>`;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = form.elements, error = form.querySelector('.error'), b = form.querySelector('button');
      error.textContent = ''; b.disabled = true;
      try { await signIn(f.server.value, f.user.value.trim(), f.pass.value); render(pages.music, false); }
      catch (err) { error.textContent = err.message; }
      b.disabled = false;
    });
    return [form];
  }

  let lastQuery = '';
  pages.music = async () => {
    if (!account) return signInPage();
    const quiet = (p) => p.catch((err) => { if (!account) throw err; return {}; });
    const [lists, added, played, liked] = await Promise.all([
      ask('getPlaylists'),
      quiet(ask('getAlbumList2', { type: 'newest', size: 20 })),
      quiet(ask('getAlbumList2', { type: 'recent', size: 20 })),
      quiet(ask('getStarred2')),
    ]);
    const tools = el('m-tools'), box = el('search-box', null, 'input'), sw = el('m-switch');
    box.type = 'search'; box.placeholder = 'Search songs, albums, artists…'; box.autocomplete = 'off'; box.value = lastQuery;
    drawSwitch(sw);
    const shuffleAll = button(ICONS.shuffle + 'Shuffle all', async () => {
      shuffleAll.disabled = true;
      try { playList((await ask('getRandomSongs', { size: 100 })).randomSongs?.song || [], 0, true); } catch {}
      shuffleAll.disabled = false;
    }, 'btn-primary');
    tools.append(box, sw, shuffleAll);

    const home = el(''), results = el('');
    const tiles = (lists.playlists?.playlist || []).map((p) => coverTile(p.name, count(p.songCount || 0), p.coverArt || p.id, () => render(() => playlistPage(p.id))));
    // Mixes load on their own, so they never hold up the rest of the page
    const daily = el('');
    daily.append(el('row-title', 'Daily mixes', 'h2'), el('m-sub m-making', "Making today's mixes…"));
    home.appendChild(daily);
    getMixes().then((list) => {
      if (!list.length) { daily.remove(); return; }
      daily.replaceChildren(group('Daily mixes', list.map((m) =>
        coverTile(m.name, m.sub, m.cover, () => render(async () => listPage(m.name, m.sub, m.cover, m.songs))))));
    });
    const hearts = liked.starred2?.song || [];
    if (hearts.length) tiles.unshift(coverTile('Liked songs', count(hearts.length), null, () => render(async () => listPage('Liked songs', count(hearts.length), null, hearts))));
    if (tiles.length) home.appendChild(group('Playlists', tiles));
    if (added.albumList2?.album?.length) home.appendChild(group('Recently added', added.albumList2.album.map(albumTile)));
    if (played.albumList2?.album?.length) home.appendChild(group('Recently played', played.albumList2.album.map(albumTile)));
    const foot = el('m-foot');
    foot.append(button('All albums', () => render(albumsPage)), button('All artists', () => render(artistsPage)),
      button('Disconnect Navidrome', signOut, 'btn-quiet'));
    home.appendChild(foot);

    let timer = null;
    const search = async () => {
      const q = lastQuery = box.value.trim();
      home.hidden = q.length >= 2;
      if (q.length < 2) { results.innerHTML = ''; return; }
      let r;
      try { r = (await ask('search3', { query: q, songCount: 30, albumCount: 15, artistCount: 10 })).searchResult3 || {}; }
      catch (err) { if (q === lastQuery) results.replaceChildren(el('empty', `Search didn't work: ${err.message}`)); return; }
      if (q !== lastQuery) return;   // you kept typing
      results.innerHTML = '';
      if (r.artist?.length) results.appendChild(group('Artists', r.artist.map((a) => coverTile(a.name, '', a.coverArt || a.id, () => render(() => artistPage(a.id))))));
      if (r.album?.length) results.appendChild(group('Albums', r.album.map(albumTile)));
      if (r.song?.length) {
        results.appendChild(el('row-title', 'Songs', 'h2'));
        r.song.forEach((s, i) => results.appendChild(songRow(s, () => playList(r.song, i))));
      }
      if (!results.children.length) results.appendChild(el('empty', 'No matches.'));
    };
    box.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 350); });
    if (lastQuery) search();
    return [tools, results, home];
  };

  // ---------- Start: bring back the last queue, paused ----------
  const last = account && read('music-queue', null);
  if (last?.queue?.length) {
    ({ queue, index, endless } = last);
    resumeAt = last.at || 0;
    drawSong();
  }
})();
