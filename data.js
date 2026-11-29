// Slowfeed © 2026 nullPtrErikaS. All rights reserved. See LICENSE.
// data.js: storage, YouTube API calls, discovery, and ranking.
// Everything runs on your phone. No AI and no server, so using the app costs nothing.
'use strict';

const SHORT_MAX_SEC = 180;          // anything 3 minutes or shorter counts as a "short"
const MIN_WATCH_FRACTION = 0.25;    // skip also unlocks after a quarter of the video, if that's sooner
const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const QUOTA_PER_DAY = 10000;        // YouTube's free daily allowance
const QUOTA_RESERVE = 1500;         // keep some for adding channels / shared videos

const DEFAULT_RULES = { skips: 3, minWatchSec: 120, sessionMin: 45, cooldownMin: 120, shortsCount: 5 };

// "stricter" says which direction tightens the rule. Stricter changes apply now, looser ones tomorrow.
const RULE_META = {
  skips:       { label: 'Skips per session', hint: 'New-to-you videos and shorts get free skips', min: 0, max: 20, stricter: 'lower' },
  minWatchSec: { label: 'Skip unlocks after (sec)', hint: 'Or a quarter of the video, if that is shorter', min: 0, max: 900, stricter: 'higher' },
  sessionMin:  { label: 'Session length (min)', hint: '', min: 5, max: 240, stricter: 'lower' },
  cooldownMin: { label: 'Cooldown after a session (min)', hint: '0 = no cooldown', min: 0, max: 1440, stricter: 'higher' },
  shortsCount: { label: 'Shorts at the end', hint: '0 = no shorts', min: 0, max: 20, stricter: 'lower' },
};

const STOP = new Set(('the and for you your with this that how why what are was were from into about video videos official ' +
  'new full part episode shorts short best top ever all can will not but just out get got has have had its our they them ' +
  'his her who when where which one two more most like make made day days time way year years week live watch here there ' +
  'really every first last than then also only over under after before vs ft feat amp com www https http youtube channel ' +
  'tiktok trending viral lyrics hd 4k 1080p').split(' '));

/* ---------------- State ---------------- */

let S = null;
const STORE_KEY = 'slowfeed.v1';

function freshState() {
  return {
    apiKey: '', demo: false, setupDone: false, speed: 1, discoShare: 0.3,
    lengthMode: 'ramp', rampStart: 0, lastRefreshTry: 0,
    rules: { ...DEFAULT_RULES }, pendingRules: null,
    channels: {},   // id -> { id, title, source: followed|discovered|seen, yes, no, skips, lastFetched, featuredChecked }
    topics: [],
    words: {},      // learned interest weights from titles/tags of videos you watched or skipped
    pool: {},       // videoId -> video
    queue: [],      // videos you shared into the app; they play first
    seen: {},       // videoId -> time watched/skipped (never shown again)
    session: null, cooldownUntil: 0, extensionDay: '',
    lastRefresh: 0, quota: { day: '', used: 0 }, searchCursor: 0, lastChannelId: '',
    history: {},      // 'YYYY-MM-DD' -> { watchSec, videos, skips, sessions, up, down }
    log: [],          // recently watched, newest first
    channelWatch: {}, // channelId -> { title, sec }
  };
}

/* ---------------- Your stats ---------------- */

function dayStat(key = dayKey()) {
  return (S.history[key] ||= { watchSec: 0, videos: 0, skips: 0, sessions: 0, up: 0, down: 0 });
}

// kind: finished | skipped | left. rating: up | down | null
function logVideo(v, kind, secs, rating) {
  if (kind === 'finished') dayStat().videos++;
  if (kind === 'skipped') dayStat().skips++;
  S.log.unshift({ id: v.id, title: v.title || '', channel: v.channelTitle || '', kind, rating: rating || null, secs: Math.round(secs || 0), t: Date.now() });
  if (S.log.length > 300) S.log.length = 300;
}

function addWatchSecond(v) {
  dayStat().watchSec++;
  if (!v.channelId) return;
  const c = (S.channelWatch[v.channelId] ||= { title: v.channelTitle || '', sec: 0 });
  c.sec++;
  if (!c.title && v.channelTitle) c.title = v.channelTitle;
}

function load() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY)); } catch { /* corrupted: start fresh */ }
  S = Object.assign(freshState(), saved || {});
  S.rules = Object.assign({ ...DEFAULT_RULES }, S.rules);
  return S;
}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); }
  catch { prune(true); try { localStorage.setItem(STORE_KEY, JSON.stringify(S)); } catch { /* storage full */ } }
}

function dayKey(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* ---------------- Rules ---------------- */

function applyPendingRules() {
  if (S.pendingRules && dayKey() >= S.pendingRules.day) {
    Object.assign(S.rules, S.pendingRules.rules);
    S.pendingRules = null;
    save();
  }
}

function cleanRule(k, v) {
  const m = RULE_META[k];
  v = Math.round(Number(v));
  if (!Number.isFinite(v)) return null;
  return Math.max(m.min, Math.min(m.max, v));
}

// Returns { now: {...}, later: {...} } describing what applied immediately vs. tomorrow.
function proposeRules(next) {
  const now = {}, later = {};
  for (const k of Object.keys(RULE_META)) {
    const v = cleanRule(k, next[k]);
    if (v === null || v === S.rules[k]) continue;
    const stricter = RULE_META[k].stricter === 'lower' ? v < S.rules[k] : v > S.rules[k];
    (stricter ? now : later)[k] = v;
  }
  Object.assign(S.rules, now);
  const pend = S.pendingRules ? { ...S.pendingRules.rules } : {};
  for (const k of Object.keys(now)) delete pend[k];
  Object.assign(pend, later);
  S.pendingRules = Object.keys(pend).length ? { rules: pend, day: dayKey(Date.now() + DAY_MS) } : null;
  save();
  return { now, later };
}

/* ---------------- YouTube API ---------------- */

const API = 'https://www.googleapis.com/youtube/v3/';

function quotaDay() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); }
function quotaUsed() { return S.quota.day === quotaDay() ? S.quota.used : 0; }
function quotaLeft() { return QUOTA_PER_DAY - quotaUsed(); }
function spendQuota(units) {
  const d = quotaDay();
  if (S.quota.day !== d) S.quota = { day: d, used: 0 };
  S.quota.used += units;
}

async function yt(endpoint, params, cost) {
  if (quotaLeft() < cost) { const e = new Error('Daily YouTube limit reached'); e.reason = 'quota'; throw e; }
  const url = new URL(API + endpoint);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('key', S.apiKey);
  spendQuota(cost);
  let res;
  try { res = await fetch(url); }
  catch { const e = new Error('No internet connection'); e.reason = 'network'; throw e; }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = body.error?.errors?.[0]?.reason || body.error?.details?.find((d) => d.reason)?.reason ||
      body.error?.status || String(res.status);
    if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') S.quota.used = QUOTA_PER_DAY;
    const e = new Error(body.error?.message || 'YouTube error');
    e.reason = reason;
    e.status = res.status;
    throw e;
  }
  return body;
}

function isKeyError(e) {
  return /keyInvalid|keyExpired|API_KEY|accessNotConfigured|ipRefererBlocked|ReferrerBlocked/i.test(e.reason || '') ||
    /API key|has not been used in project|is disabled|referer/i.test(e.message || '');
}

// Plain-language help for a rejected key. Returns null if the error isn't about the key.
function keyHelp(e) {
  if (!e || !(isKeyError(e) || e.status === 400 || e.status === 403) || e.reason === 'quotaExceeded') return null;
  return `Google rejected your API key ("${e.message}" · code ${e.status || '?'} ${e.reason || ''}). ` +
    'If you just created or changed the key, wait 5 minutes ' +
    'and try again. If it still fails, check in Google Cloud that "YouTube Data API v3" is enabled, and that the ' +
    `key's website restriction is exactly ${location.origin}/*`;
}

function parseVideoId(text, allowBare = false) {
  if (!text) return null;
  const m = text.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:\S*?&)?v=|shorts\/|embed\/|live\/|v\/))([\w-]{11})/);
  if (m) return m[1];
  const t = text.trim();
  return allowBare && /^[\w-]{11}$/.test(t) ? t : null;
}

function parseChannelRef(text) {
  text = (text || '').trim();
  if (!text) return null;
  let m;
  if ((m = text.match(/(UC[\w-]{22})/))) return { id: m[1] };
  if ((m = text.match(/(@[^\s/?#]+)/))) return { handle: m[1] };
  if ((m = text.match(/youtube\.com\/(?:c|user)\/([^\s/?#]+)/))) return { query: decodeURIComponent(m[1]) };
  return { query: text };
}

async function resolveChannel(text) {
  const ref = parseChannelRef(text);
  if (!ref) return null;
  if (S.demo) return { id: 'UCdemo' + text.replace(/\W/g, '').padEnd(16, 'x').slice(0, 16), title: text.replace(/^@/, '') };
  const params = { part: 'snippet' };
  if (ref.id) params.id = ref.id;
  else if (ref.handle) params.forHandle = ref.handle;
  else {
    const s = await yt('search', { part: 'snippet', type: 'channel', q: ref.query, maxResults: 1 }, 100);
    const id = s.items?.[0]?.id?.channelId;
    if (!id) return null;
    params.id = id;
  }
  const r = await yt('channels', params, 1);
  const c = r.items?.[0];
  return c ? { id: c.id, title: c.snippet.title } : null;
}

function addChannel(id, title, source = 'followed') {
  const c = S.channels[id];
  if (c) {
    if (source === 'followed' || (source === 'discovered' && c.source === 'seen')) c.source = source;
    if (title) c.title = title;
    return c;
  }
  return (S.channels[id] = { id, title: title || '', source, yes: 0, no: 0, skips: 0, lastFetched: 0, featuredChecked: false });
}

function isoDuration(s) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

// Looks up length, views, likes, etc. 1 quota unit per 50 videos.
async function fetchDetails(ids, srcFor) {
  const out = [];
  const batches = [];
  for (let i = 0; i < ids.length; i += 50) batches.push(ids.slice(i, i + 50));
  const results = [];
  for (let i = 0; i < batches.length; i += 5) { // a few at a time so big refreshes stay quick
    results.push(...await Promise.all(batches.slice(i, i + 5).map((b) =>
      yt('videos', { part: 'snippet,contentDetails,statistics,status', id: b.join(',') }, 1)
        .catch((e) => { if (ids.length <= 50) throw e; return {}; }))));
  }
  for (const r of results) {
    for (const v of r.items || []) {
      if (!v.status?.embeddable || v.snippet?.liveBroadcastContent !== 'none') continue;
      const dur = isoDuration(v.contentDetails?.duration);
      if (!dur || dur > 4 * 3600) continue;
      out.push({
        id: v.id, title: v.snippet.title, channelId: v.snippet.channelId, channelTitle: v.snippet.channelTitle,
        dur, views: +v.statistics?.viewCount || 0, likes: +v.statistics?.likeCount || 0,
        published: Date.parse(v.snippet.publishedAt) || 0,
        tags: (v.snippet.tags || []).slice(0, 12).map((t) => t.toLowerCase()),
        src: srcFor(v.id), added: Date.now(),
      });
    }
  }
  return out;
}

/* ---------------- Discovery ---------------- */

let refreshing = null;
function refreshPool(force = false) {
  if (!refreshing) refreshing = doRefresh(force).finally(() => { refreshing = null; });
  return refreshing;
}

function searchQueries() {
  const learned = Object.entries(S.words).filter(([, w]) => w >= 2).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([w]) => w);
  const qs = [...S.topics];
  for (let i = 0; i + 1 < learned.length; i += 2) qs.push(`${learned[i]} ${learned[i + 1]}`);
  if (S.topics.length && learned.length) qs.push(`${S.topics[S.searchCursor % S.topics.length]} ${learned[0]}`);
  return qs;
}

// Returns how many new videos were added.
async function doRefresh(force) {
  if (S.demo) return loadDemo();
  const now = Date.now();
  const counts = poolCounts();
  const stale = now - S.lastRefresh > 4 * HOUR_MS;
  const needShorts = S.rules.shortsCount > 0 && counts.shorts < S.rules.shortsCount * 2;
  if (!force && !stale && counts.main >= 15 && !needShorts) return 0;
  // Don't re-search on every video when the pool runs low (searches are expensive); at most every 30 min.
  if (!force && !stale && counts.main > 0 && now - (S.lastRefreshTry || 0) < 30 * 60000) return 0;
  S.lastRefreshTry = now;

  const found = new Map(); // videoId -> source
  const want = (id) => id && !S.pool[id] && !S.seen[id] && !found.has(id);
  const stop = (e) => e.reason === 'quota' || e.reason === 'network' || isKeyError(e);

  try {
    // Trail: channels featured by channels you clearly like (1 unit each).
    const liked = Object.values(S.channels).filter((c) => c.yes >= 2 && !c.featuredChecked).slice(0, 3);
    for (const c of liked) {
      c.featuredChecked = true;
      const r = await yt('channelSections', { part: 'contentDetails', channelId: c.id }, 1);
      const ids = (r.items || []).flatMap((s) => s.contentDetails?.channels || []);
      for (const id of ids.slice(0, 3)) if (!S.channels[id]) addChannel(id, '', 'discovered');
    }

    // Uploads from followed + discovered channels (1 unit each). The first time, look at a channel's last 50
    // uploads so the ranking can find its standout videos; after that, just check for new ones.
    const chans = Object.values(S.channels)
      .filter((c) => c.source !== 'seen' && !isBlocked(c) && (force || !c.deepFetched || now - c.lastFetched > 6 * HOUR_MS))
      .sort((a, b) => (b.source === 'followed') - (a.source === 'followed') || channelScore(b) - channelScore(a))
      .slice(0, 40);
    const fetchUploads = async (c) => {
      try {
        const r = await yt('playlistItems', { part: 'contentDetails', playlistId: 'UU' + c.id.slice(2), maxResults: c.deepFetched ? 12 : 50 }, 1);
        for (const it of r.items || []) if (want(it.contentDetails?.videoId)) found.set(it.contentDetails.videoId, 'channel');
        c.deepFetched = true;
      } catch (e) { if (stop(e)) throw e; }
      c.lastFetched = now;
    };
    for (let i = 0; i < chans.length; i += 6) await Promise.all(chans.slice(i, i + 6).map(fetchUploads));

    // Topic searches for discovery (100 units each, so used sparingly).
    const qs = searchQueries();
    const searches = qs.length ? (counts.disco < 25 || force ? Math.min(3, qs.length) : stale ? 1 : 0) : 0;
    for (let i = 0; i < searches && quotaLeft() > QUOTA_RESERVE; i++) {
      const q = qs[S.searchCursor++ % qs.length];
      const lengthFilter = maxLenMin() <= 20 ? { videoDuration: 'medium' } : {}; // YouTube's "medium" = 4-20 min
      const r = await yt('search', { part: 'id', type: 'video', q, maxResults: 25, videoEmbeddable: 'true', ...lengthFilter }, 100);
      for (const it of r.items || []) if (want(it.id?.videoId)) found.set(it.id.videoId, 'search');
    }
    if (needShorts && qs.length && quotaLeft() > QUOTA_RESERVE) {
      const q = qs[Math.floor(Math.random() * qs.length)];
      const r = await yt('search', { part: 'id', type: 'video', q: q + ' #shorts', videoDuration: 'short', maxResults: 25, videoEmbeddable: 'true' }, 100);
      for (const it of r.items || []) if (want(it.id?.videoId)) found.set(it.id.videoId, 'search');
    }
  } catch (e) {
    if (isKeyError(e)) { save(); throw e; }
    // quota/network: keep whatever we found so far
  }

  let added = 0;
  if (found.size) {
    try {
      const vids = await fetchDetails([...found.keys()], (id) => found.get(id));
      for (const v of vids) { S.pool[v.id] = v; added++; }
    } catch { /* keep going with what we have */ }
  }
  S.lastRefresh = now;
  prune();
  updateChannelMedians();
  save();
  return added;
}

function prune(hard = false) {
  for (const id of Object.keys(S.pool)) if (S.seen[id]) delete S.pool[id];
  const cap = hard ? 800 : 2500;
  const vids = Object.values(S.pool);
  if (vids.length > cap) {
    vids.sort((a, b) => a.added - b.added);
    for (const v of vids.slice(0, vids.length - cap)) delete S.pool[v.id];
  }
  const seen = Object.entries(S.seen);
  if (seen.length > (hard ? 1500 : 5000)) {
    seen.sort((a, b) => a[1] - b[1]);
    for (const [id] of seen.slice(0, seen.length - (hard ? 1500 : 5000))) delete S.seen[id];
  }
  const days = Object.keys(S.history).sort();
  for (const d of days.slice(0, Math.max(0, days.length - 180))) delete S.history[d]; // keep ~6 months
  const words = Object.entries(S.words);
  if (words.length > 3000) {
    words.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]));
    for (const [w] of words.slice(0, words.length - 3000)) delete S.words[w];
  }
}

/* ---------------- Ranking ---------------- */

function channelScore(c) {
  if (!c) return 0;
  const base = c.source === 'followed' ? 1 : c.source === 'discovered' ? 0.3 : 0;
  const n = c.yes + c.no + c.skips;
  return base + (c.boost || 0) + (2 * (c.yes - c.no - 0.5 * c.skips)) / (2 + n); // boost: ★ More = +1, Less = -1
}

// Typical (median) views for each channel, so a video can be compared with that channel's usual.
function updateChannelMedians() {
  const byChannel = {};
  for (const v of Object.values(S.pool)) {
    if (v.views > 0 && v.dur > SHORT_MAX_SEC) (byChannel[v.channelId] ||= []).push(v.views);
  }
  for (const [id, views] of Object.entries(byChannel)) {
    const c = S.channels[id];
    if (!c || views.length < 5) continue;
    views.sort((a, b) => a - b);
    c.med = views[Math.floor(views.length / 2)];
  }
}

// How much better this video did than the channel usually does (log scale: 1 = 10x the usual views).
function standout(v) {
  const c = S.channels[v.channelId];
  if (!c?.med || !v.views) return 0;
  const perf = Math.log10((v.views + 100) / (c.med + 100));
  return Date.now() - v.published < 7 * DAY_MS ? Math.max(perf, 0) : perf; // new videos haven't had time yet
}

// Short label shown on the video: why it was picked.
function videoReason(v, known) {
  if (v.src === 'shared') return 'You saved this';
  if (!known) return 'New for you';
  if (standout(v) > 0.45 && v.views > 10000) return 'One of their best';
  if (Date.now() - v.published < 3 * DAY_MS) return 'New upload';
  return '';
}

function isBlocked(c) { return !!c && c.yes + c.no + c.skips >= 3 && channelScore(c) < -0.4; }

// "Known" = from a channel you follow or have liked twice. Everything else is discovery.
function isKnown(v) {
  if (v.src === 'shared') return true;
  const c = S.channels[v.channelId];
  return !!c && (c.source === 'followed' || c.yes >= 2);
}

function tokens(text) {
  return ((text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
}
function videoWords(v) { return new Set([...tokens(v.title), ...(v.tags || []).flatMap(tokens)]); }

function score(v) {
  let s = channelScore(S.channels[v.channelId]);
  let t = 0;
  for (const w of videoWords(v)) t += S.words[w] || 0;
  s += Math.tanh(t / 6) * 1.2;                                     // matches what you've enjoyed
  const title = (v.title || '').toLowerCase();
  if (S.topics.some((tp) => title.includes(tp.toLowerCase()))) s += 0.4;
  if (v.views > 500 && v.likes > 0) s += Math.max(-0.5, Math.min(0.5, (v.likes / v.views - 0.025) * 15)); // like ratio
  s += Math.min(0.3, Math.log10(v.views + 10) / 25);
  s += Math.max(-0.6, Math.min(1.2, standout(v))) * 0.9;           // the channel's standout videos rise to the top
  s += 0.4 * Math.exp(-(Date.now() - v.published) / DAY_MS / 21); // newer uploads get a bump
  if (v.channelId && v.channelId === S.lastChannelId) s -= 1;      // avoid the same channel twice in a row
  return s + Math.random() * 0.5;                                  // a little variety
}

/* Video length. "ramp" starts at 4-15 min and the longest allowed grows 5 min a week, up to 60 min,
   so longer videos stop feeling like a chore. Videos you share into the app play at any length. */
const MAIN_MIN_SEC = 4 * 60;
const RAMP_START_MIN = 15, RAMP_STEP_MIN = 5, RAMP_MAX_MIN = 60;
function maxLenMin() {
  if (S.lengthMode === 'any') return Infinity;
  if (S.lengthMode !== 'ramp') return Number(S.lengthMode) || RAMP_START_MIN;
  if (!S.rampStart) S.rampStart = Date.now();
  const weeks = Math.floor((Date.now() - S.rampStart) / (7 * DAY_MS));
  return Math.min(RAMP_MAX_MIN, RAMP_START_MIN + RAMP_STEP_MIN * weeks);
}

function candidates(kind, ignoreLength = false) {
  const maxSec = ignoreLength ? Infinity : maxLenMin() * 60;
  return Object.values(S.pool).filter((v) => !S.seen[v.id] && !isBlocked(S.channels[v.channelId]) &&
    (kind === 'short' ? v.dur <= SHORT_MAX_SEC : v.dur >= MAIN_MIN_SEC && v.dur <= maxSec));
}

function poolCounts() {
  const main = candidates('main');
  return { main: main.length, disco: main.filter((v) => !isKnown(v)).length, shorts: candidates('short').length };
}

// kind: 'main' (long-form, ~70% known / ~30% discovery) or 'short' (end-of-session shorts)
function pickNext(kind, sess) {
  if (kind === 'main') {
    while (S.queue.length) {
      const id = S.queue[0];
      if (S.seen[id]) { S.queue.shift(); continue; }
      return S.pool[id] || { id, title: '', channelTitle: '', channelId: '', dur: 0, tags: [], src: 'shared', views: 0, likes: 0, published: 0 };
    }
  }
  const all = candidates(kind);
  if (!all.length && kind === 'main') { // nothing short enough left: play the shortest of the rest
    return candidates('main', true).sort((a, b) => a.dur - b.dur)[0] || null;
  }
  if (!all.length) return null;
  let list = all;
  if (kind === 'main') {
    const known = all.filter(isKnown), disco = all.filter((v) => !isKnown(v));
    const total = sess.knownCount + sess.discoCount;
    const wantDisco = disco.length && (!known.length || sess.discoCount < (S.discoShare ?? 0.3) * total);
    list = wantDisco ? disco : known.length ? known : disco;
  }
  let best = null, bestScore = -Infinity;
  for (const v of list) { const sc = score(v); if (sc > bestScore) { bestScore = sc; best = v; } }
  return best;
}

/* ---------------- Learning from what you do ---------------- */

// up/down = the "More like this" / "Less like this" buttons, which count more than watching or skipping.
const SIGNAL = { up: 1.6, yes: 1, skip: -0.25, no: -0.6, down: -1.2 };

function applySignal(v, outcome, sign = 1) {
  if (!SIGNAL[outcome]) return;
  let c = S.channels[v.channelId];
  if (!c && v.channelId) c = addChannel(v.channelId, v.channelTitle, 'seen');
  if (c) {
    const positive = outcome === 'yes' || outcome === 'up';
    const field = positive ? 'yes' : outcome === 'skip' ? 'skips' : 'no';
    const amount = outcome === 'up' || outcome === 'down' ? 2 : 1;
    c[field] = Math.max(0, c[field] + sign * amount);
    if (positive && sign > 0 && c.source === 'seen') c.source = 'discovered'; // trail: follow it a little
    if (!c.title && v.channelTitle) c.title = v.channelTitle;
  }
  for (const w of videoWords(v)) S.words[w] = Math.max(-3, Math.min(20, (S.words[w] || 0) + sign * SIGNAL[outcome]));
}

// outcome: yes (watched to the end), no (said "not really"), skip, partial (no signal), error
function recordOutcome(v, outcome) {
  S.seen[v.id] = Date.now();
  S.queue = S.queue.filter((id) => id !== v.id);
  applySignal(v, outcome);
  delete S.pool[v.id];
  save();
}

function reviseOutcome(v, from, to) {
  applySignal(v, from, -1);
  applySignal(v, to, 1);
  save();
}

/* ---------------- Demo mode (no API key needed) ---------------- */

const DEMO_VIDEOS = [
  ['aqz-KE-bpKQ', 'Big Buck Bunny', 'Blender', 635],
  ['eRsGyueVLvQ', 'Sintel', 'Blender', 888],
  ['WhWc3b3KhnY', 'Spring', 'Blender', 464],
  ['R6MlUcmOul8', 'Tears of Steel', 'Blender', 734],
  ['dQw4w9WgXcQ', 'Never Gonna Give You Up', 'Rick Astley', 213],
  ['9bZkp7q19f0', 'Gangnam Style', 'officialpsy', 252],
  ['jNQXAC9IVRw', 'Me at the zoo', 'jawed', 19],
];

function loadDemo() {
  let added = 0;
  DEMO_VIDEOS.forEach(([id, title, ch, dur], i) => {
    if (S.seen[id] || S.pool[id]) return;
    const channelId = 'UCdemo' + ch.replace(/\W/g, '').padEnd(16, 'x').slice(0, 16);
    if (i < 4) addChannel(channelId, ch, 'followed');
    S.pool[id] = { id, title, channelId, channelTitle: ch, dur, views: 1e6, likes: 3e4, published: Date.now() - i * DAY_MS,
      tags: [], src: i < 4 ? 'channel' : 'search', added: Date.now() };
    added++;
  });
  S.lastRefresh = Date.now();
  save();
  return Promise.resolve(added);
}
