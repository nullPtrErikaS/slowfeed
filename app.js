// Slowfeed © 2026 nullPtrErikaS. All rights reserved. See LICENSE.
// app.js: screens, the player, skips, the session timer, and the cooldown.
'use strict';

const $ = (id) => document.getElementById(id);
const VIEWS = ['loading', 'onboard', 'feed', 'end', 'shared', 'settings', 'stats'];
const GRACE_MAX_SEC = 15 * 60;        // when time's up, the current video may run this much longer
const IDLE_RESET_MS = 60 * 60 * 1000; // away this long mid-session = next open starts a fresh session
const RATE_PROMPT_MIN_SEC = 3 * 60;   // ask "worth it?" after longer videos (it disappears on its own)
const EXTEND_SEC = 10 * 60;
const HOLD_MS = 4000;

let view = 'loading';
let returnTo = 'feed';

function show(name) {
  // Only the video can be fullscreen; leaving it (settings, end screen, loading) exits fullscreen first.
  if (name !== 'feed' && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  for (const v of VIEWS) $(v).hidden = v !== name;
  view = name;
}

// In fullscreen only the video area is drawn, so messages move inside it while it's fullscreen.
document.addEventListener('fullscreenchange', () => {
  const target = document.fullscreenElement || document.body;
  if ($('toast').parentElement !== target) target.appendChild($('toast'));
});
function fmt(sec) {
  sec = Math.max(0, Math.ceil(sec));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}
function clock(t) { return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }

let toastTimer;
function toast(msg, ms = 1800) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function loading(text) {
  $('loading-text').textContent = text || 'Getting your feed ready…';
  $('loading').querySelector('.spinner').hidden = false;
  $('btn-retry').hidden = $('btn-problem-settings').hidden = true;
  show('loading');
}

function showProblem(e) {
  let msg = e?.message || 'Something went wrong.';
  if (keyHelp(e)) msg = keyHelp(e);
  else if (e?.reason === 'quota') msg = 'You’ve hit YouTube’s free daily limit. It resets at midnight Pacific time.';
  loading(msg);
  $('loading').querySelector('.spinner').hidden = true;
  $('btn-retry').hidden = $('btn-problem-settings').hidden = false;
}

/* ---------------- Rules form (used in setup + settings) ---------------- */

function renderRules(el, rules) {
  el.innerHTML = '';
  for (const [k, m] of Object.entries(RULE_META)) {
    const row = document.createElement('div');
    row.className = 'rule';
    row.innerHTML = `<label for="${el.id}-${k}">${m.label}${m.hint ? `<small>${m.hint}</small>` : ''}</label>
      <input id="${el.id}-${k}" data-k="${k}" type="number" inputmode="numeric" min="${m.min}" max="${m.max}" value="${rules[k]}">`;
    el.appendChild(row);
  }
}
function readRules(el) {
  const out = {};
  el.querySelectorAll('input[data-k]').forEach((i) => { out[i.dataset.k] = i.value; });
  return out;
}
function describeRules(obj) {
  return Object.entries(obj).map(([k, v]) => `${RULE_META[k].label.replace(/ \(.*\)/, '')}: ${v}`).join(', ');
}

/* ---------------- Boot ---------------- */

function boot() {
  load();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    // When a new version installs, reload once so it shows right away (not on the next open).
    // Skipped while you're typing in setup or settings; it applies next time instead.
    const hadOldVersion = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadOldVersion || reloading || view === 'onboard' || view === 'settings') return;
      reloading = true;
      save();
      location.reload();
    });
    navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
  }
  applyPendingRules();
  const p = new URLSearchParams(location.search);
  if (p.has('text') || p.has('url') || p.has('title')) {
    history.replaceState(null, '', location.pathname);
    return handleShare(p);
  }
  if (!S.setupDone) return showOnboard();
  startOrResume();
  // Channels set up before the smarter ranking only have their newest uploads: fetch their last 50 once, in the background.
  if (!S.demo && Object.values(S.channels).some((c) => c.source !== 'seen' && !c.deepFetched)) {
    S.lastRefresh = 0;
    setTimeout(() => refreshPool().catch(() => {}), 4000);
  }
}

/* ---------------- First-time setup ---------------- */

function showOnboard() {
  $('ob-key').value = S.demo ? '' : S.apiKey;
  renderRules($('ob-rules'), S.rules);
  show('onboard');
}

$('ob-start').onclick = async () => {
  const err = $('ob-error');
  const fail = (msg) => { show('onboard'); err.textContent = msg; err.hidden = false; };
  err.hidden = true;
  const key = $('ob-key').value.trim();
  const lines = $('ob-channels').value.split(/\n|,/).map((s) => s.trim()).filter(Boolean);
  const topics = $('ob-topics').value.split(',').map((s) => s.trim()).filter(Boolean);
  if (!key) return fail('Paste your YouTube API key first.');
  if (!lines.length && !topics.length) return fail('Add at least one channel or topic so there’s something to show you.');

  S.apiKey = key;
  S.demo = false;
  for (const [k, v] of Object.entries(readRules($('ob-rules')))) { const c = cleanRule(k, v); if (c !== null) S.rules[k] = c; }
  S.topics = [...new Set(topics)];
  const missed = [];
  try {
    loading('Finding your channels…');
    for (const line of lines) {
      const c = await resolveChannel(line);
      if (c) addChannel(c.id, c.title, 'followed'); else missed.push(line);
    }
    loading('Finding videos for you…');
    await refreshPool(true);
  } catch (e) {
    return fail(keyHelp(e) || e.message);
  }
  if (!poolCounts().main) {
    return fail(missed.length ? `Couldn’t find: ${missed.join(', ')}. Try their @handle.` : 'Couldn’t find any videos yet. Try more channels or topics.');
  }
  S.setupDone = true;
  save();
  startOrResume();
  if (missed.length) toast(`Couldn’t find: ${missed.join(', ')}`, 3500);
};

$('ob-demo').onclick = async () => {
  S.demo = true;
  S.setupDone = true;
  S.topics = ['animation'];
  for (const [k, v] of Object.entries(readRules($('ob-rules')))) { const c = cleanRule(k, v); if (c !== null) S.rules[k] = c; }
  await refreshPool(true);
  startOrResume();
  toast('Demo feed. Use “Reset everything” in Settings when you’re ready to set it up for real.', 4000);
};

/* ---------------- Something shared from the YouTube app ---------------- */

async function handleShare(p) {
  const text = [p.get('url'), p.get('text'), p.get('title')].filter(Boolean).join(' ');
  show('shared');
  const vid = parseVideoId(text);
  if (vid) {
    delete S.seen[vid]; // you picked it on purpose, so it plays even if you've seen it before
    if (!S.queue.includes(vid)) S.queue.push(vid);
    save();
    $('shared-title').textContent = 'Saved to your feed';
    $('shared-sub').textContent = 'It plays next time you open Slowfeed. You can go back to what you were doing.';
    if (S.apiKey && !S.demo && !S.pool[vid]) {
      try { const [v] = await fetchDetails([vid], () => 'shared'); if (v) { S.pool[vid] = v; save(); } } catch { /* plays without details */ }
    }
    return;
  }
  const ch = text.match(/youtube\.com\/(?:@[^\s/?#]+|channel\/UC[\w-]{22})/);
  if (ch && S.apiKey && !S.demo) {
    try {
      const c = await resolveChannel(ch[0]);
      if (c) {
        addChannel(c.id, c.title, 'followed');
        S.lastRefresh = 0;
        save();
        $('shared-title').textContent = `Following ${c.title}`;
        $('shared-sub').textContent = 'Their new videos will show up in your feed.';
        return;
      }
    } catch { /* fall through */ }
  }
  $('shared-title').textContent = 'Couldn’t add that';
  $('shared-sub').textContent = 'Share a YouTube video or channel link to add it.';
}

$('btn-shared-open').onclick = () => (S.setupDone ? startOrResume() : showOnboard());

/* ---------------- Sessions ---------------- */

function newSession() {
  return {
    start: Date.now(), lastActive: Date.now(), activeSec: 0, extraSec: 0, skipsUsed: 0,
    phase: 'main',  // main -> grace (time's up, finishing this video) -> dessert (shorts) -> done
    graceStart: 0, dessertLeft: 0, dessertDone: false,
    watched: 0, watchedSec: 0, knownCount: 0, discoCount: 0,
    currentId: null, currentPos: 0, currentWatched: 0,
  };
}

function sessionLimit(sess) { return S.rules.sessionMin * 60 + (sess.extraSec || 0); }
function kindFor(sess) { return sess.phase === 'dessert' ? 'short' : 'main'; }

function startOrResume() {
  const now = Date.now();
  if (S.cooldownUntil > now) return showEnd();
  S.cooldownUntil = 0;
  const sess = S.session;
  if (!sess || sess.phase === 'done' || now - sess.lastActive > IDLE_RESET_MS) {
    S.session = newSession();
    dayStat().sessions++;
    cur = null;
  }
  save();
  showFeed();
}

function endSession() {
  S.session.phase = 'done';
  cur = null;
  try { player?.stopVideo(); } catch { /* ignore */ }
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  $('rate').hidden = true;
  S.cooldownUntil = S.rules.cooldownMin > 0 ? Date.now() + S.rules.cooldownMin * 60000 : 0;
  save();
  showEnd();
}

function startDessertOrEnd() {
  const sess = S.session;
  sess.currentId = null;
  const shorts = candidates('short').length;
  if (!sess.dessertDone && S.rules.shortsCount > 0 && shorts) {
    sess.phase = 'dessert';
    sess.dessertDone = true;
    sess.dessertLeft = Math.min(S.rules.shortsCount, shorts);
    return playNext();
  }
  endSession();
}

/* ---------------- Player ---------------- */

let player = null, playerReady = null;
let cur = null, curShort = false, curDisco = false, curWatched = 0, curState = -1, curDurGuessed = false;

// Ads: our tap layer normally covers YouTube's player so its links can't pull you into the YouTube app.
// While an ad plays (the video's own clock stops, or the player reports a different video), the layer
// steps aside so YouTube's "Skip Ad" button can be tapped. A long press also unlocks it for 8 seconds.
let passthrough = false, lastPos = null, stallSec = 0, unlockUntil = 0;
function setPassthrough(on) {
  if (on === passthrough) return;
  passthrough = on;
  $('touch').style.pointerEvents = on ? 'none' : '';
  $('btn-skip').hidden = on;
  $('scrub').hidden = on;
}

// Timeline scrubbing. Rewinding is always allowed. Jumping ahead follows the skip rules: it unlocks with the
// skip button, needs a skip left (unless this video skips free), and jumping to the very end uses a skip.
let dragging = false, seekGraceUntil = 0;
function tc(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function scrubDur() { try { return cur?.dur || player?.getDuration?.() || 0; } catch { return 0; } }
function renderScrub(pos) {
  if (dragging) return;
  const d = scrubDur();
  const p = d ? Math.min(100, (pos / d) * 100) : 0;
  $('scrub-fill').style.width = `${p}%`;
  $('scrub-knob').style.left = `${p}%`;
}
// "3:12 / 10:35 · 4 min left" (time left is real time, so it accounts for your playback speed)
function renderClock(pos) {
  const d = cur?.dur || 0;
  if (!cur || !d) { $('info-time').textContent = ''; return; }
  const left = Math.max(0, (d - pos) / (S.speed || 1));
  const leftText = left >= 60 ? `${Math.ceil(left / 60)} min left` : `${Math.ceil(left)} sec left`;
  $('info-time').textContent = `${tc(pos)} / ${tc(d)} · ${leftText}`;
}

function canScrubForward() {
  const sess = S.session;
  if (!cur || !sess) return false;
  if (sess.phase === 'grace') return true;
  const free = curDisco || sess.phase === 'dessert';
  return minWatch() - curWatched <= 0 && (free || sess.skipsUsed < S.rules.skips);
}
function scrubTo(t) {
  if (!cur || !player) return;
  let pos = 0;
  try { pos = player.getCurrentTime() || 0; } catch { /* ignore */ }
  const d = scrubDur();
  if (t > pos + 2) {
    if (!canScrubForward()) {
      renderScrub(pos);
      const wait = minWatch() - curWatched;
      return denySkip(wait > 0 ? `Jumping ahead unlocks in ${fmt(wait)}` : 'No skips left, so you can only rewind');
    }
    if (d && t >= d - 3) { renderScrub(pos); return trySkip(); } // dragging to the end = skipping
  }
  player.seekTo(t, true);
  lastPos = t;
  stallSec = 0;
  seekGraceUntil = Date.now() + 4000; // loading after a jump isn't an ad
  renderScrub(t);
}
(function setupScrub() {
  const bar = $('scrub'), track = $('scrub-track'), label = $('scrub-time');
  let target = 0;
  const preview = (e) => {
    const d = scrubDur();
    if (!d) return;
    const r = track.getBoundingClientRect();
    const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    target = p * d;
    $('scrub-fill').style.width = `${p * 100}%`;
    $('scrub-knob').style.left = `${p * 100}%`;
    label.textContent = `${tc(target)} / ${tc(d)}`;
    label.hidden = false;
  };
  const stop = () => { dragging = false; bar.classList.remove('active'); label.hidden = true; };
  bar.addEventListener('pointerdown', (e) => {
    if (!cur) return;
    dragging = true;
    bar.classList.add('active');
    try { bar.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    preview(e);
    showInfo();
  });
  bar.addEventListener('pointermove', (e) => { if (dragging) preview(e); });
  bar.addEventListener('pointerup', () => { if (!dragging) return; stop(); scrubTo(target); });
  bar.addEventListener('pointercancel', () => { stop(); renderScrub(lastPos || 0); });
})();

const SPEEDS = [1, 1.25, 1.5, 1.75, 2];
function applySpeed() {
  $('btn-speed').textContent = `${S.speed}x`;
  try { if (player && player.getPlaybackRate() !== S.speed) player.setPlaybackRate(S.speed); } catch { /* not ready */ }
}
$('btn-speed').onclick = () => {
  const i = SPEEDS.indexOf(S.speed);
  S.speed = SPEEDS[(i + 1) % SPEEDS.length];
  save();
  applySpeed();
  toast(`${S.speed}x speed`, 900);
};

function ensurePlayer() {
  if (playerReady) return playerReady;
  playerReady = new Promise((resolve, reject) => {
    window.onYouTubeIframeAPIReady = () => {
      player = new YT.Player('player', {
        width: '100%', height: '100%',
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, rel: 0, playsinline: 1, modestbranding: 1, origin: location.origin },
        events: { onReady: () => resolve(player), onStateChange: onPlayerState, onError: onPlayerError },
      });
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { playerReady = null; s.remove(); reject(new Error('Couldn’t load the YouTube player. Check your connection.')); };
    document.head.appendChild(s);
  });
  return playerReady;
}

async function showFeed() {
  const sess = S.session;
  if (!sess.currentId && !pickNext(kindFor(sess), sess)) {
    loading('Finding videos for you…');
    try { await refreshPool(true); } catch (e) { return showProblem(e); }
  }
  show('feed');
  renderTime();
  $('btn-speed').textContent = `${S.speed}x`;
  try { await ensurePlayer(); } catch (e) { return showProblem(e); }
  if (cur) { player.playVideo(); return; }
  playNext(true);
}

function playNext(resume = false) {
  const sess = S.session;
  const kind = kindFor(sess);
  let v, startAt = 0, watched = 0;
  const resuming = resume && sess.currentId && !S.seen[sess.currentId];
  if (resuming) {
    v = S.pool[sess.currentId] || { id: sess.currentId, title: '', channelTitle: '', channelId: '', dur: 0, tags: [], src: 'shared' };
    startAt = sess.currentPos || 0;
    watched = sess.currentWatched || 0;
  } else {
    v = pickNext(kind, sess);
  }
  if (!v) {
    if (kind === 'short') return endSession();
    loading('Finding more videos…');
    refreshPool(true).then(() => {
      if (pickNext('main', sess)) { show('feed'); playNext(); }
      else showProblem(new Error('You’ve watched everything in your feed. Add more channels or topics in Settings.'));
    }).catch(showProblem);
    return;
  }
  startVideo(v, startAt, watched, !resuming);
  if (!S.demo && poolCounts().main < 10) refreshPool().catch(() => {});
}

function startVideo(v, startAt, watched, isNew) {
  const sess = S.session;
  cur = v;
  curWatched = watched;
  curState = -1;
  curDurGuessed = !v.dur;
  curRated = null;
  document.querySelectorAll('#feedback button').forEach((b) => { b.disabled = false; b.classList.remove('on'); });
  lastPos = null;
  stallSec = 0;
  unlockUntil = 0;
  setPassthrough(false);
  dragging = false;
  renderScrub(startAt);
  renderClock(startAt);
  curShort = sess.phase === 'dessert' || (v.dur > 0 && v.dur <= SHORT_MAX_SEC);
  curDisco = sess.phase !== 'dessert' && !isKnown(v);
  if (isNew && sess.phase !== 'dessert') { if (curDisco) sess.discoCount++; else sess.knownCount++; }
  sess.currentId = v.id;
  sess.currentPos = startAt;
  sess.currentWatched = watched;
  S.lastChannelId = v.channelId;
  save();
  $('paused').hidden = true;
  player.loadVideoById({ videoId: v.id, startSeconds: Math.floor(startAt) });
  renderInfo();
  showInfo();
  renderSkip();
  renderTime();
}

// If a phone blocks autoplay, a tap anywhere on the video starts it (see togglePause), so no extra button.

function onPlayerState(e) {
  curState = e.data;
  $('touch').classList.toggle('closed', e.data === 2);
  if (e.data === YT.PlayerState.PLAYING) {
    $('paused').hidden = true;
    applySpeed();
    if (cur && (!cur.title || !cur.dur)) {
      const d = player.getVideoData?.() || {};
      cur.title = cur.title || d.title || '';
      cur.channelTitle = cur.channelTitle || d.author || '';
      cur.dur = cur.dur || Math.round(player.getDuration?.() || 0);
      if (cur.dur && cur.dur <= SHORT_MAX_SEC) curShort = true;
      renderInfo();
    }
    showInfo();
  } else if (e.data === YT.PlayerState.PAUSED) {
    $('paused').hidden = false;
    showInfo(true);
  } else if (e.data === YT.PlayerState.ENDED) {
    onEnded();
  }
}

function onPlayerError() {
  if (!cur) return;
  const v = cur;
  cur = null;
  recordOutcome(v, 'error'); // unplayable here (removed, private, or blocked from embedding): skip it for free
  next(false);
}

function onEnded() {
  if (!cur) return;
  const v = cur, wasShort = curShort, phase = S.session.phase, free = curDisco || phase === 'dessert';
  cur = null;
  // Reached the end mostly by jumping ahead? Then it was really a skip.
  const skimmed = !wasShort && v.dur > 0 && curWatched < v.dur * 0.5;
  if (skimmed) {
    if (!free && phase === 'main' && S.session.skipsUsed < S.rules.skips) {
      S.session.skipsUsed++;
      toast('You jumped through most of it, so it counted as a skip', 2200);
    }
    logVideo(v, 'skipped', curWatched, curRated);
    recordOutcome(v, 'partial');
    next();
    return;
  }
  const rated = curRated;
  logVideo(v, 'finished', curWatched, rated);
  recordOutcome(v, rated ? 'partial' : 'yes'); // a button press already said how you felt
  S.session.watched++;
  next();
  if (!rated && view === 'feed' && !wasShort && phase !== 'dessert' && (v.dur || 0) >= RATE_PROMPT_MIN_SEC) askRating(v);
}

function next(countDessert = true) {
  const sess = S.session;
  sess.currentId = null;
  sess.currentPos = 0;
  sess.currentWatched = 0;
  if (sess.phase === 'grace') return startDessertOrEnd();
  if (sess.phase === 'dessert' && countDessert && --sess.dessertLeft <= 0) return endSession();
  playNext();
}

function minWatch() {
  if (!cur) return 0;
  const d = cur.dur || player?.getDuration?.() || 0;
  if (curShort) return d ? Math.min(15, d * 0.5) : 15;
  return d ? Math.min(S.rules.minWatchSec, d * MIN_WATCH_FRACTION) : S.rules.minWatchSec;
}

function trySkip() {
  if (!cur || view !== 'feed') return;
  const sess = S.session;
  if (sess.phase === 'grace') { // time's already up: stopping early is always allowed
    const v = cur;
    cur = null;
    logVideo(v, 'left', curWatched, curRated);
    recordOutcome(v, 'partial');
    return startDessertOrEnd();
  }
  const wait = minWatch() - curWatched;
  if (wait > 0) return denySkip(`Skip unlocks in ${fmt(wait)}`);
  const free = curDisco || sess.phase === 'dessert';
  if (!free && sess.skipsUsed >= S.rules.skips) return denySkip('No skips left this session');
  if (!free) sess.skipsUsed++;
  const v = cur;
  cur = null;
  logVideo(v, 'skipped', curWatched, curRated);
  recordOutcome(v, curRated || (v.dur && curWatched >= v.dur * 0.5) ? 'partial' : 'skip');
  if (sess.phase !== 'dessert') {
    const left = S.rules.skips - sess.skipsUsed;
    toast(free ? 'Free skip' : `${left} skip${left === 1 ? '' : 's'} left`, 1200);
  }
  next();
}

function denySkip(msg) {
  toast(msg);
  const b = $('btn-skip');
  b.classList.remove('shake');
  void b.offsetWidth; // restart the animation
  b.classList.add('shake');
}

function togglePause() {
  if (!cur || !player) return;
  if (curState === 1 || curState === 3) player.pauseVideo(); else { player.playVideo(); }
}

/* ---------------- Feed overlay ---------------- */

let infoTimer;
function renderInfo() {
  $('info-title').textContent = cur?.title || '';
  $('info-channel').textContent = cur?.channelTitle || '';
  const reason = cur && S.session?.phase !== 'dessert' ? videoReason(cur, !curDisco) : '';
  $('info-badge').textContent = reason;
  $('info-badge').hidden = !reason;
}

// "More like this" / "Less like this": a stronger signal than watching or skipping. One per video.
let curRated = null;
$('feedback').addEventListener('click', (e) => {
  const f = e.target.closest('button')?.dataset.f;
  if (!f || !cur || curRated) return;
  curRated = f;
  applySignal(cur, f);
  dayStat()[f]++;
  save();
  document.querySelectorAll('#feedback button').forEach((b) => { b.disabled = true; b.classList.toggle('on', b.dataset.f === f); });
  toast(f === 'up' ? 'Got it: more like this' : 'Got it: less like this', 1500);
  showInfo();
});

function showInfo(sticky = false) {
  $('info').classList.remove('faded');
  $('timeleft').style.opacity = 1;
  $('scrub').classList.add('show');
  $('btn-settings').hidden = curState !== 2;
  clearTimeout(infoTimer);
  if (!sticky) {
    infoTimer = setTimeout(() => {
      if (curState === 2) return;
      $('info').classList.add('faded');
      $('timeleft').style.opacity = 0;
      $('scrub').classList.remove('show');
    }, 4000);
  }
}

function renderTime() {
  const sess = S.session;
  if (!sess) return;
  const limit = sessionLimit(sess);
  const left = limit - sess.activeSec;
  $('timebar-fill').style.width = `${Math.min(100, (sess.activeSec / limit) * 100)}%`;
  let label = '', note = '';
  if (sess.phase === 'main') label = left > 60 ? `${Math.ceil(left / 60)} min left` : `${fmt(left)} left`;
  else if (sess.phase === 'grace') { label = 'Time’s up'; note = 'Finishing this video, then you’re done'; }
  else if (sess.phase === 'dessert') { label = 'Shorts'; note = `Last few shorts · ${sess.dessertLeft} left`; }
  $('timeleft').textContent = label;
  $('phase-note').textContent = note;
  $('phase-note').hidden = !note;
}

function renderSkip() {
  const sess = S.session;
  const btn = $('btn-skip'), ring = $('ring-fg'), label = $('skip-label');
  if (!sess || !cur) { ring.style.strokeDashoffset = 132; btn.className = ''; label.textContent = ''; return; }
  if (sess.phase === 'grace') { ring.style.strokeDashoffset = 0; btn.className = 'ready'; label.textContent = 'end now'; return; }
  const need = minWatch();
  const p = need > 0 ? Math.min(1, curWatched / need) : 1;
  ring.style.strokeDashoffset = 132 * (1 - p);
  const free = curDisco || sess.phase === 'dessert';
  const left = S.rules.skips - sess.skipsUsed;
  const empty = !free && left <= 0;
  btn.classList.toggle('ready', p >= 1 && !empty);
  btn.classList.toggle('empty', empty);
  label.textContent = free ? 'free skip' : empty ? 'no skips' : `${left} left`;
}

let rateTimer = null, rateVideo = null;
function askRating(v) {
  rateVideo = v;
  $('rate').hidden = false;
  clearTimeout(rateTimer);
  rateTimer = setTimeout(hideRate, 8000); // ignoring it counts as "yes"
}
function hideRate() { $('rate').hidden = true; rateVideo = null; }
$('rate').addEventListener('click', (e) => {
  const r = e.target.dataset?.r;
  if (!r) return;
  if (r === 'no' && rateVideo) { reviseOutcome(rateVideo, 'yes', 'no'); toast('Got it. Less like that.'); }
  hideRate();
});

// Tap = pause/play. Swipe up = skip (if unlocked). Long press = let taps reach YouTube's buttons for 8 sec.
(function setupGestures() {
  const t = $('touch');
  let start = null, pressTimer = null;
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  t.addEventListener('pointerdown', (e) => {
    start = { x: e.clientX, y: e.clientY };
    cancelPress();
    pressTimer = setTimeout(() => {
      start = null;
      unlockUntil = Date.now() + 8000;
      setPassthrough(true);
      toast('YouTube’s buttons work for 8 seconds (for Skip Ad)', 2500);
    }, 600);
  });
  t.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 15) cancelPress();
  });
  t.addEventListener('pointercancel', () => { start = null; cancelPress(); });
  t.addEventListener('pointerup', (e) => {
    cancelPress();
    if (!start) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    start = null;
    if (dy < -60 && Math.abs(dy) > Math.abs(dx) * 1.5) trySkip();
    else if (Math.abs(dx) < 15 && Math.abs(dy) < 15) togglePause();
    else showInfo();
  });
})();
$('btn-skip').onclick = trySkip;

document.addEventListener('keydown', (e) => {
  if (view !== 'feed' || e.target.matches('input, textarea')) return;
  if (e.key === ' ') { e.preventDefault(); togglePause(); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowRight') trySkip();
});

$('btn-full').onclick = async () => {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      window.screen.orientation?.unlock?.();
    } else {
      await $('stage').requestFullscreen();
      await window.screen.orientation?.lock?.('landscape').catch(() => {});
    }
  } catch { /* not supported */ }
};

/* ---------------- The clock ---------------- */

setInterval(() => {
  if (view === 'end') return renderEnd();
  if (view !== 'feed' || document.hidden || !S.session || !cur) return;
  const sess = S.session;
  sess.activeSec++;
  sess.lastActive = Date.now();

  // Count only real progress through the video itself (ads don't count; at 2x it counts double).
  let pos = 0, dur = 0, vid = '';
  try { pos = player.getCurrentTime() || 0; dur = player.getDuration() || 0; vid = player.getVideoData?.()?.video_id || ''; } catch { /* ignore */ }
  const delta = lastPos === null ? 0 : pos - lastPos;
  lastPos = pos;
  const foreign = (vid && vid !== cur.id) || (!curDurGuessed && cur.dur > 0 && dur > 0 && Math.abs(dur - cur.dur) > 3);
  if (!foreign && delta > 0.1 && delta < 6) {
    if (curDurGuessed && dur > 0) { // length wasn't known up front: learn it from real playback, not from an ad
      cur.dur = Math.round(dur);
      curShort = sess.phase === 'dessert' || cur.dur <= SHORT_MAX_SEC;
    }
    curWatched += delta;
    addWatchSecond(cur);
    sess.watchedSec++;
    sess.currentPos = pos;
    stallSec = 0;
  } else if (curState === 2) {
    stallSec = 0; // paused by you, not an ad
  } else if (curState !== 0 && Date.now() > seekGraceUntil) {
    stallSec++;
  }
  setPassthrough(foreign || stallSec >= 2 || Date.now() < unlockUntil);
  if (!foreign) { renderScrub(pos); renderClock(pos); }
  sess.currentWatched = curWatched;

  if (sess.phase === 'main' && sess.activeSec >= sessionLimit(sess)) {
    sess.phase = 'grace';
    sess.graceStart = sess.activeSec;
    showInfo();
  } else if (sess.phase === 'grace' && sess.activeSec - sess.graceStart >= GRACE_MAX_SEC) {
    const v = cur;
    cur = null;
    logVideo(v, 'left', curWatched, curRated);
    recordOutcome(v, 'partial');
    startDessertOrEnd();
    return;
  }
  renderTime();
  renderSkip();
  if (sess.activeSec % 5 === 0) save();
}, 1000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (view === 'feed') { try { player?.pauseVideo(); } catch { /* ignore */ } }
    save();
    return;
  }
  applyPendingRules();
  if (view === 'feed') {
    if (S.cooldownUntil > Date.now()) return showEnd();
    if (S.session && Date.now() - S.session.lastActive > IDLE_RESET_MS) { cur = null; return startOrResume(); }
    if (cur) { player?.playVideo(); }
  } else if (view === 'end') {
    renderEnd();
  }
});

/* ---------------- End of session / cooldown ---------------- */

function showEnd() {
  show('end');
  const sess = S.session;
  $('end-stats').textContent = sess
    ? `${sess.watched} video${sess.watched === 1 ? '' : 's'} · ${Math.round(sess.watchedSec / 60)} min watched`
    : '';
  renderEnd();
}

function renderEnd() {
  const cooling = S.cooldownUntil > Date.now();
  const usedExt = S.extensionDay === dayKey();
  $('end-back').textContent = cooling ? `Your feed is back at ${clock(S.cooldownUntil)}` : 'Your feed is ready whenever you are.';
  $('btn-newsession').hidden = cooling;
  $('btn-extend').hidden = !cooling;
  $('btn-extend').disabled = usedExt;
  $('extend-note').hidden = !cooling;
  $('extend-note').textContent = usedExt ? 'You’ve used today’s extra 10 minutes.' : 'You get this once a day.';
}

function extendSession() {
  if (S.extensionDay === dayKey()) return;
  S.extensionDay = dayKey();
  S.cooldownUntil = 0;
  const sess = S.session || (S.session = newSession());
  sess.phase = 'main';
  sess.dessertDone = true;
  sess.lastActive = Date.now();
  sess.extraSec = sess.activeSec + EXTEND_SEC - S.rules.sessionMin * 60;
  save();
  showFeed();
}

(function setupHold() {
  const btn = $('btn-extend'), fill = btn.querySelector('.hold-fill');
  let start = 0, raf = 0;
  const stop = () => { cancelAnimationFrame(raf); start = 0; fill.style.width = '0'; };
  const step = () => {
    const p = Math.min(1, (Date.now() - start) / HOLD_MS);
    fill.style.width = `${p * 100}%`;
    if (p >= 1) { stop(); extendSession(); } else raf = requestAnimationFrame(step);
  };
  btn.addEventListener('pointerdown', (e) => {
    if (btn.disabled) return;
    start = Date.now();
    try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    raf = requestAnimationFrame(step);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) btn.addEventListener(ev, () => { if (start) stop(); });
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
})();

$('btn-newsession').onclick = () => { S.session = null; startOrResume(); };
$('btn-retry').onclick = () => (S.setupDone ? startOrResume() : showOnboard());

/* ---------------- Settings ---------------- */

function openSettings() {
  returnTo = view;
  if (view === 'feed') { try { player?.pauseVideo(); } catch { /* ignore */ } }
  renderSettings();
  show('settings');
  $('settings').scrollTop = 0;
}

function closeSettings() {
  if (!S.setupDone) return showOnboard();
  if (S.cooldownUntil > Date.now() || returnTo === 'end') return showEnd();
  if (returnTo === 'feed' && cur) { show('feed'); player.playVideo(); return; }
  startOrResume();
}

function renderSettings() {
  const list = $('set-channels');
  list.innerHTML = '';
  const chans = Object.values(S.channels).filter((c) => c.source !== 'seen')
    .sort((a, b) => (a.source === 'followed' ? 0 : 1) - (b.source === 'followed' ? 0 : 1) || (a.title || '').localeCompare(b.title || ''));
  if (!chans.length) list.innerHTML = '<li class="muted">No channels yet.</li>';
  for (const c of chans) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = c.title || 'A channel found for you';
    if (c.source === 'discovered') {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = ' · found for you';
      name.appendChild(tag);
    }
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.setAttribute('aria-label', `Remove ${c.title}`);
    x.onclick = () => {
      c.source = 'seen';
      for (const v of Object.values(S.pool)) if (v.channelId === c.id) delete S.pool[v.id];
      save();
      renderSettings();
    };
    // Tap to cycle Normal → ★ More → Less.
    const boost = document.createElement('button');
    const b = c.boost || 0;
    boost.className = `boost${b > 0 ? ' up' : b < 0 ? ' down' : ''}`;
    boost.textContent = b > 0 ? '★ More' : b < 0 ? 'Less' : 'Normal';
    boost.onclick = () => { c.boost = b === 0 ? 1 : b > 0 ? -1 : 0; save(); renderSettings(); };
    li.append(name, boost, x);
    list.appendChild(li);
  }
  $('set-mix').value = String(S.discoShare ?? 0.3);
  $('set-length').value = S.lengthMode || 'ramp';
  renderLengthNote();

  const chips = $('set-topics');
  chips.innerHTML = '';
  for (const t of S.topics) {
    const chip = document.createElement('span');
    chip.textContent = t;
    const x = document.createElement('button');
    x.className = 'x';
    x.textContent = '×';
    x.setAttribute('aria-label', `Remove ${t}`);
    x.onclick = () => { S.topics = S.topics.filter((o) => o !== t); save(); renderSettings(); };
    chip.appendChild(x);
    chips.appendChild(chip);
  }

  renderRules($('set-rules'), S.rules);
  const pend = $('set-pending');
  pend.hidden = !S.pendingRules;
  if (S.pendingRules) pend.textContent = `Starting tomorrow: ${describeRules(S.pendingRules.rules)}`;
  $('set-key').value = S.demo ? '' : S.apiKey;
  $('set-quota').textContent = S.demo
    ? 'Demo mode. Reset everything to set up your real feed.'
    : `YouTube API used today: ${quotaUsed().toLocaleString()} of ${QUOTA_PER_DAY.toLocaleString()} (free, resets at midnight Pacific).`;
}

$('btn-settings').onclick = openSettings;
$('btn-gear').onclick = openSettings;
$('btn-settings2').onclick = openSettings;
$('btn-problem-settings').onclick = openSettings;
$('set-close').onclick = closeSettings;

$('set-channel-btn').onclick = async () => {
  const input = $('set-channel-add');
  const text = input.value.trim();
  if (!text) return;
  if (!S.apiKey && !S.demo) return toast('Add your API key first.');
  try {
    const c = await resolveChannel(text);
    if (!c) return toast('Couldn’t find that channel. Try its @handle.');
    addChannel(c.id, c.title, 'followed');
    S.lastRefresh = 0;
    save();
    input.value = '';
    renderSettings();
    toast(`Following ${c.title}`);
    refreshPool().catch(() => {});
  } catch (e) { toast(isKeyError(e) ? 'Your API key isn’t working.' : e.message); }
};

$('set-topic-btn').onclick = () => {
  const input = $('set-topic-add');
  const t = input.value.trim();
  if (!t || S.topics.includes(t)) return;
  S.topics.push(t);
  S.lastRefresh = 0;
  save();
  input.value = '';
  renderSettings();
  refreshPool().catch(() => {});
};

$('set-video-btn').onclick = async () => {
  const input = $('set-video-add');
  const id = parseVideoId(input.value, true);
  if (!id) return toast('That doesn’t look like a YouTube link.');
  if (!S.queue.includes(id)) S.queue.push(id);
  delete S.seen[id];
  save();
  input.value = '';
  toast('Added. It plays next.');
  if (S.apiKey && !S.demo && !S.pool[id]) {
    try { const [v] = await fetchDetails([id], () => 'shared'); if (v) { S.pool[id] = v; save(); } } catch { /* fine */ }
  }
};

$('set-rules-save').onclick = () => {
  const { now, later } = proposeRules(readRules($('set-rules')));
  const parts = [];
  if (Object.keys(now).length) parts.push('Stricter rules applied now.');
  if (Object.keys(later).length) parts.push('Looser rules start tomorrow.');
  toast(parts.join(' ') || 'No changes.', 2500);
  renderSettings();
};

$('set-mix').addEventListener('change', () => {
  S.discoShare = Number($('set-mix').value) || 0.3;
  if (S.discoShare > 0.3) S.lastRefresh = 0; // go find more new stuff on the next refresh
  save();
  toast('Mix updated');
});

function renderLengthNote() {
  const max = maxLenMin();
  const note = $('set-length-note');
  if (S.lengthMode === 'ramp') {
    note.textContent = max >= RAMP_MAX_MIN
      ? `Right now: 4 to ${max} min. You've reached the top of the ramp.`
      : `Right now: 4 to ${max} min. Goes up ${RAMP_STEP_MIN} min each week, up to ${RAMP_MAX_MIN}.`;
  } else {
    note.textContent = max === Infinity ? 'Any video 4 min or longer.' : `Videos from 4 to ${max} min.`;
  }
  note.textContent += ' Videos you share in play at any length.';
}
$('set-length').addEventListener('change', () => {
  S.lengthMode = $('set-length').value;
  if (S.lengthMode === 'ramp') S.rampStart = Date.now(); // choosing the ramp (again) starts it from 15 min
  S.lastRefresh = 0; // look for videos that fit
  save();
  renderLengthNote();
  toast('Video length updated');
});

$('set-key').addEventListener('change', () => {
  const k = $('set-key').value.trim();
  if (!k || S.demo) return;
  S.apiKey = k;
  save();
  toast('Key saved.');
});

$('set-refresh').onclick = async () => {
  toast('Looking for new videos…', 10000);
  try {
    const n = await refreshPool(true);
    toast(n ? `Found ${n} new video${n === 1 ? '' : 's'}.` : 'Nothing new right now.');
  } catch (e) { toast(isKeyError(e) ? 'Your API key isn’t working.' : e.message); }
  renderSettings();
};

/* ---------------- Your stats ---------------- */

let statsReturn = 'settings';
function openStats() {
  statsReturn = view === 'end' ? 'end' : 'settings';
  renderStats();
  show('stats');
  $('stats').scrollTop = 0;
}
$('set-stats').onclick = openStats;
$('btn-stats').onclick = openStats;
$('stats-close').onclick = () => (statsReturn === 'end' ? showEnd() : (renderSettings(), show('settings')));

const mins = (sec) => Math.round((sec || 0) / 60);
function fmtDur(sec) {
  const m = mins(sec);
  if (!m && sec > 0) return '<1 min';
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
function lastDays(n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = dayKey(d.getTime());
    out.push({ key, date: d, s: S.history[key] || {} });
  }
  return out;
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 60) return `${Math.max(1, m)} min ago`;
  if (m < 24 * 60) return `${Math.round(m / 60)} h ago`;
  return new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderStats() {
  const days = lastDays(14), week = days.slice(-7);
  const sum = (arr, f) => arr.reduce((a, d) => a + (d.s[f] || 0), 0);
  $('st-today').textContent = mins(days[13].s.watchSec);
  $('st-week').textContent = mins(sum(week, 'watchSec'));
  const fin = sum(week, 'videos'), sk = sum(week, 'skips');
  $('st-finish').textContent = fin + sk ? `${Math.round((fin / (fin + sk)) * 100)}%` : '–';
  $('st-likes').textContent = `${sum(week, 'up')} / ${sum(week, 'down')}`;

  // Bar chart: minutes per day, last 14 days. Tap or hover a bar for that day's numbers.
  const chart = $('st-chart');
  chart.innerHTML = '';
  chart.setAttribute('aria-label', 'Bar chart of minutes watched per day for the last 14 days. A table version is below.');
  const values = days.map((d) => mins(d.s.watchSec));
  const top = Math.max(10, Math.ceil(Math.max(...values) / 10) * 10);
  const grid = el('div', 'grid');
  grid.appendChild(el('span', '', `${top} min`));
  chart.appendChild(grid);
  const fmtDay = (d) => d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const select = (i) => {
    chart.querySelectorAll('.col').forEach((c, j) => c.classList.toggle('sel', j === i));
    const s = days[i].s;
    $('st-caption').textContent = `${i === 13 ? 'Today' : fmtDay(days[i].date)}: ${values[i]} min · ` +
      `${s.videos || 0} finished · ${s.skips || 0} skipped · ${s.sessions || 0} session${s.sessions === 1 ? '' : 's'}`;
  };
  days.forEach((d, i) => {
    const col = el('div', 'col');
    if (i === 13 && values[i] > 0) col.appendChild(el('div', 'val', values[i])); // label only today's bar
    const bar = el('div', 'bar');
    bar.style.height = `${(values[i] / top) * 100}%`;
    col.appendChild(bar);
    col.addEventListener('pointerenter', () => select(i));
    col.addEventListener('click', () => select(i));
    chart.appendChild(col);
  });
  const xs = $('st-chart').nextElementSibling?.classList.contains('chart-x') ? $('st-chart').nextElementSibling : null;
  const xAxis = xs || el('div', 'chart-x');
  xAxis.innerHTML = '';
  days.forEach((d) => xAxis.appendChild(el('span', '', d.date.getDate())));
  if (!xs) chart.after(xAxis);
  select(13);

  const table = $('st-table');
  table.innerHTML = '';
  const head = el('tr');
  head.append(el('th', '', 'Day'), el('th', '', 'Finished'), el('th', '', 'Skipped'), el('th', '', 'Minutes'));
  table.appendChild(head);
  [...days].reverse().forEach((d, j) => {
    const tr = el('tr');
    tr.append(el('td', '', j === 0 ? 'Today' : fmtDay(d.date)), el('td', '', d.s.videos || 0), el('td', '', d.s.skips || 0), el('td', '', mins(d.s.watchSec)));
    table.appendChild(tr);
  });

  const chans = $('st-channels');
  chans.innerHTML = '';
  const topChans = Object.values(S.channelWatch).sort((a, b) => b.sec - a.sec).slice(0, 6);
  if (!topChans.length) chans.appendChild(el('li', 'muted', 'Nothing yet.'));
  for (const c of topChans) {
    const li = el('li');
    li.append(el('span', 'grow clip', c.title || 'Unknown channel'), el('span', 'right', fmtDur(c.sec)));
    chans.appendChild(li);
  }

  const recent = $('st-recent');
  recent.innerHTML = '';
  if (!S.log.length) recent.appendChild(el('li', 'muted', 'Nothing yet. Videos you watch will show up here.'));
  const label = { finished: '✓ Finished', skipped: '↷ Skipped', left: '■ Stopped' };
  for (const item of S.log.slice(0, 25)) {
    const li = el('li');
    const main = el('div', 'grow');
    main.append(el('div', 'clip', item.title || 'Untitled video'), el('div', 'sub clip', `${item.channel || ''}${item.channel ? ' · ' : ''}${ago(item.t)}`));
    const right = `${label[item.kind] || ''}${item.rating === 'up' ? ' · 👍' : item.rating === 'down' ? ' · 👎' : ''}`;
    li.append(main, el('span', 'right', right));
    recent.appendChild(li);
  }
}

// Backup: everything Slowfeed knows, as a file you keep.
$('st-export').onclick = () => {
  save();
  const url = URL.createObjectURL(new Blob([JSON.stringify(S)], { type: 'application/json' }));
  const a = el('a');
  a.href = url;
  a.download = `slowfeed-backup-${dayKey()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast('Backup downloaded');
};
$('st-import').onclick = () => $('st-import-file').click();
$('st-import-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let data = null;
  try { data = JSON.parse(await file.text()); } catch { /* handled below */ }
  if (!data || typeof data !== 'object' || !data.rules || !data.channels) return toast('That file isn’t a Slowfeed backup.');
  if (!confirm('Replace everything on this device with this backup?')) return;
  const rules = {};
  for (const k of Object.keys(RULE_META)) rules[k] = cleanRule(k, data.rules[k]) ?? DEFAULT_RULES[k];
  S = Object.assign(freshState(), data, { rules, pendingRules: null });
  save();
  location.reload();
};

$('set-reset').onclick = () => {
  if (!confirm('This deletes your channels, topics, rules, and history from this phone. Continue?')) return;
  S = freshState(); // the page saves on close, so clear memory too or the old data gets written back
  localStorage.removeItem(STORE_KEY);
  location.href = location.pathname;
};

boot();
