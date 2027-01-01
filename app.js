'use strict';
{
/* ========= Konstanten ========= */
const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const FIXED_TAGS = ['Kino', 'Zuhause', 'Unterwegs', 'Bei Drittperson'];
const SERVICES = ['Netflix', 'Crunchyroll', 'Disney Plus', 'Sky', 'Amazon Prime Video', 'Apple TV Plus', 'Paramount Plus', 'blue TV'];
const DEFAULT_KEY = '85b38dcbb75fe57d148733556984b557';
const apiKey = () => S.apiKey || DEFAULT_KEY;
const STATUS = { watchlist: 'Watchlist', watching: 'Am Schauen', paused: 'Unterbrochen', seen: 'Gesehen' };
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const fmtDate = s => s ? s.split('-').reverse().join('.') : '';
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
const fmtRating = r => r == null ? '' : (Number.isInteger(r) ? String(r) : r.toFixed(1).replace('.', ','));

/* ========= Datenbank (IndexedDB) ========= */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('degun', 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('items', { keyPath: 'id' });
        db.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const out = fn(t.objectStore(store));
      t.oncomplete = () => res(out && out.result);
      t.onerror = () => rej(t.error);
    });
  },
  all(store) { return this.tx(store, 'readonly', s => s.getAll()); },
  put(store, v) { return this.tx(store, 'readwrite', s => s.put(v)); },
  del(store, k) { return this.tx(store, 'readwrite', s => s.delete(k)); },
  clear(store) { return this.tx(store, 'readwrite', s => s.clear()); }
};

/* ========= Zustand ========= */
const items = new Map();
let S = { news: { list: [], since: null, last: 0, dismissed: [], accepted: [] }, apiKey: '', active: [], services: SERVICES.slice(), persons: [], tags: [], lastBackup: null, name: '' };
const ui = {
  tab: 'seen',
  seen: { view: 'list', cat: 'all', type: 'all', q: '', sort: 'date', genre: '', person: '', min: 0.5, max: 10, inc: false },
  watch: { cat: 'all', tag: '', person: '', avail: false },
  current: { cat: 'all', person: '' }
};

const saveSettings = () => DB.put('meta', { k: 'settings', ...S });
async function save(it) {
  it.updated = Date.now();
  items.set(it.id, it);
  await DB.put('items', it);
  updateBell();
  renderView();
}
async function remove(id) { items.delete(id); await DB.del('items', id); updateBell(); renderView(); }

/* ========= Datumsfeld (iOS) =========
   Solange die Datumsauswahl offen ist, wird nichts neu aufgebaut, sonst springt
   oder schliesst das Popup. Neu gezeichnet wird erst, wenn das Feld verlassen wird. */
function dateBind(inp, set, redraw, soft) {
  let dirty = false;
  const flush = () => { if (!dirty) return; dirty = false; setTimeout(() => { if (document.activeElement !== inp) redraw(); }, 400); };
  inp.addEventListener('input', () => { set(inp.value || undefined); dirty = true; soft && soft(); });
  inp.addEventListener('change', () => { set(inp.value || undefined); dirty = true; soft && soft(); if (document.activeElement !== inp) flush(); });
  inp.addEventListener('blur', flush);
}

/* ========= Datum vor dem Erscheinen =========
   Nur ein Hinweis, speichern geht immer. Ein Tag Abweichung ist erlaubt (Zeitzonen). */
const isEarly = (date, rel) => !!(date && rel) && (new Date(rel) - new Date(date)) / 864e5 > 1;
const seasonRel = (it, n) => (it.seasons || []).find(s => s.n === n)?.date || null;
const earlyHint = (date, rel, attr) => isEarly(date, rel) ? `<div class="early"><span>⚠︎ Das Datum liegt vor dem Erscheinen (laut TMDB ${fmtDate(rel)}). Stimmt es?</span>${rel <= today() ? `<button class="chip" ${attr}>${fmtDate(rel)} übernehmen</button>` : ''}</div>` : '';
const earlyToast = (date, rel) => { if (isEarly(date, rel)) toast(`Hinweis: Das Datum liegt vor dem Erscheinen (${fmtDate(rel)})`, null, null, 5000); };

/* ========= Haptik (iOS: Switch-Trick, sonst vibrate) ========= */
function haptic() {
  try { if (navigator.vibrate && navigator.vibrate(8)) return; } catch (e) {}
  try { $('#haptic').click(); } catch (e) {}
}

/* ========= Toast ========= */
let toastTimer;
function toast(msg, btn, fn, ms = 3000) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${btn ? `<button>${esc(btn)}</button>` : ''}`;
  t.hidden = false;
  if (btn) t.querySelector('button').onclick = () => { t.hidden = true; fn(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ========= TMDB ========= */
async function tmdb(path, params = {}) {
  if (!apiKey()) throw new Error('nokey');
  const u = new URL(API + path);
  u.searchParams.set('api_key', apiKey());
  u.searchParams.set('language', 'en-US');
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await fetch(u);
  if (r.status === 401) throw new Error('badkey');
  if (!r.ok) throw new Error('http ' + r.status);
  return r.json();
}
const details = (media, id) => tmdb(`/${media}/${id}`, { append_to_response: 'videos,credits,watch/providers', include_video_language: 'en,null,ja,de' });

function pickTrailer(v) {
  const list = (v?.results || []).filter(x => x.site === 'YouTube');
  const score = x => (x.type === 'Trailer' ? 4 : x.type === 'Teaser' ? 2 : 0) + (x.official ? 1 : 0) + (x.iso_639_1 === 'en' ? 1 : 0);
  list.sort((a, b) => score(b) - score(a));
  return list[0]?.key || null;
}
function pickProviders(p) {
  const ch = p?.results?.CH;
  if (!ch) return [];
  const names = [...(ch.flatrate || []), ...(ch.free || []), ...(ch.ads || [])].map(x => x.provider_name);
  return [...new Set(names)];
}
function fromDetails(d, media) {
  const genres = (d.genres || []).map(g => g.name);
  const ep = d.episode_run_time && d.episode_run_time.length ? Math.round(d.episode_run_time.reduce((a, b) => a + b, 0) / d.episode_run_time.length) : (d.last_episode_to_air?.runtime || null);
  return {
    tmdbId: d.id, media,
    title: d.title || d.name, original: d.original_title || d.original_name,
    year: (d.release_date || d.first_air_date || '').slice(0, 4), release: d.release_date || d.first_air_date || null,
    poster: d.poster_path || null, backdrop: d.backdrop_path || null,
    genres, overview: d.overview || '',
    runtime: media === 'movie' ? (d.runtime || null) : null,
    epRuntime: media === 'tv' ? ep : null,
    seasons: media === 'tv' ? (d.seasons || []).filter(s => s.season_number > 0).map(s => ({ n: s.season_number, eps: s.episode_count, date: s.air_date || null, poster: s.poster_path || null })) : [],
    spCount: media === 'tv' ? ((d.seasons || []).find(s => s.season_number === 0)?.episode_count || 0) : 0,
    cast: (d.credits?.cast || []).slice(0, 5).map(c => ({ n: c.name, c: c.character, p: c.profile_path })),
    trailer: pickTrailer(d.videos),
    providers: pickProviders(d['watch/providers']),
    providersAt: Date.now(),
    tvStatus: media === 'tv' ? (d.status || null) : null,
    lastEp: d.last_episode_to_air ? { s: d.last_episode_to_air.season_number, e: d.last_episode_to_air.episode_number } : null,
    nextEp: d.next_episode_to_air ? { s: d.next_episode_to_air.season_number, e: d.next_episode_to_air.episode_number, date: d.next_episode_to_air.air_date } : null,
    collection: d.belongs_to_collection ? { id: d.belongs_to_collection.id, name: d.belongs_to_collection.name } : null,
    animeGuess: (d.genres || []).some(g => g.id === 16)
  };
}

/* ========= Hilfen ========= */
const isActive = name => S.active.some(a => norm(name).includes(norm(a)) || norm(a).includes(norm(name)));
const available = it => (it.providers || []).some(isActive) || (it.where && isActive(it.where));
const poster = (p, w = 'w185', cls = '') => p ? `<img class="${cls}" loading="lazy" src="${IMG}${w}${esc(p)}" alt="">` : `<div class="ph ${cls}">kein Bild</div>`;
const typeLabel = it => it.media === 'movie' ? 'Film' : 'Serie';
const allTags = () => [...FIXED_TAGS, ...S.tags];

let starGid = 0;
/* ===== Sterne: facettiert, Farbe nach Bewertung (≤3,5 Stahl · Bronze · Kupfer · Orange · Bernstein · Gold glühend · 10 Weissgold) ===== */
const STARSCALE = [[3.5, '#7a8299', '#4a5168', 0], [5.5, '#c07f45', '#7d4a22', 0], [6.5, '#e8732b', '#9c4512', 0], [7.5, '#ff7a1a', '#c24e00', 0], [8.5, '#ffa21f', '#c46e00', 0], [9.5, '#ffd23f', '#d69a00', 1], [10, '#fff4cf', '#ffc21a', 2]];
const starTone = r => STARSCALE.find(s => r <= s[0]) || STARSCALE[STARSCALE.length - 1];
const starColor = r => r == null ? '#98a1bd' : starTone(r)[1];
const STARPTS = Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? 19 : 46; return [50 + rr * Math.cos(a), 52 + rr * Math.sin(a)]; });
const STARFACETS = STARPTS.map((p, i) => { const q = STARPTS[(i + 1) % 10]; return `M50 52L${p[0].toFixed(1)} ${p[1].toFixed(1)}L${q[0].toFixed(1)} ${q[1].toFixed(1)}Z`; });
const STAROUT = 'M' + STARPTS.map(p => p.map(v => v.toFixed(1)).join(' ')).join('L') + 'Z';
function starIcon(r, size = 22) {
  if (r == null) return '';
  const [, c1, c2, g] = starTone(r);
  const glow = g ? `filter:drop-shadow(0 0 ${(size * .16 * g).toFixed(1)}px ${c1}) drop-shadow(0 0 ${(size * .32 * g).toFixed(1)}px ${c2});` : '';
  const sp = g > 1 ? '<path d="M84 8l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" fill="#fff"/><path d="M14 74l1.3 4 4 1.3-4 1.3-1.3 4-1.3-4-4-1.3 4-1.3z" fill="#fff"/>' : '';
  return `<svg class="star" viewBox="0 0 100 100" width="${size}" height="${size}" style="${glow}">${STARFACETS.map((d, i) => `<path d="${d}" fill="${i % 2 ? c2 : c1}"/>`).join('')}<path d="${STAROUT}" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="2" stroke-linejoin="round"/>${sp}</svg>`;
}
const scoreHtml = (r, size = 22) => r == null ? '' : `<span class="sc">${starIcon(r, size)}<b style="color:${starColor(r)}">${fmtRating(r)}</b></span>`;
function starsSvg(val) {
  const c = starColor(val);
  let out = '';
  for (let i = 1; i <= 10; i++) {
    const gid = 'g' + (++starGid);
    const f = val >= i ? 100 : val >= i - 0.5 ? 50 : 0;
    out += `<svg viewBox="0 0 24 24"><defs><linearGradient id="${gid}"><stop offset="${f}%" stop-color="${c}"/><stop offset="${f}%" stop-color="#2a3050"/></linearGradient></defs><path fill="url(#${gid})" d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3 6.1 20.6l1.3-6.6L2.5 9.4l6.6-.8z"/></svg>`;
  }
  return out;
}
const numHtml = v => `${starIcon(v, 46)}<span style="color:${starColor(v)}">${fmtRating(v)}</span><small> / 10</small>`;
function ratingHtml(val) {
  const p = ((val - 0.5) / 9.5) * 100;
  return `<div class="rate"><div class="num">${numHtml(val)}</div><div class="stars">${starsSvg(val)}</div>
  <input type="range" min="0.5" max="10" step="0.5" value="${val}" style="--p:${p}%;--sc:${starColor(val)}" aria-label="Bewertung"></div>`;
}
function bindRating(root, onChange, onCommit) {
  const r = $('input[type=range]', root);
  let last = +r.value;
  r.addEventListener('input', () => {
    const v = +r.value;
    if (v !== last) { haptic(); last = v; }
    $('.num', root).innerHTML = numHtml(v);
    $('.stars', root).innerHTML = starsSvg(v);
    r.style.setProperty('--p', ((v - 0.5) / 9.5) * 100 + '%');
    r.style.setProperty('--sc', starColor(v));
    onChange && onChange(v);
  });
  r.addEventListener('change', () => onCommit && onCommit(+r.value));
}

/* ===== Funken-Effekt ===== */
function sparks(x = innerWidth / 2, y = innerHeight / 2, n = 22) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i');
    s.className = 'spark';
    const a = Math.random() * Math.PI * 2, d = 50 + Math.random() * 110, sz = 3 + Math.random() * 5;
    s.style.cssText = `left:${x}px;top:${y}px;width:${sz}px;height:${sz}px;background:${Math.random() > .4 ? '#ffb060' : '#ffe2b0'}`;
    document.body.appendChild(s);
    s.animate([{ transform: 'translate(-50%,-50%) scale(1)', opacity: 1 }, { transform: `translate(calc(-50% + ${Math.cos(a) * d}px), calc(-50% + ${Math.sin(a) * d + 30}px)) scale(.3)`, opacity: 0 }], { duration: 650 + Math.random() * 450, easing: 'cubic-bezier(.2,.7,.3,1)' }).onfinish = () => s.remove();
  }
  haptic();
}

/* ========= Sheets ========= */
const stack = [];
function openSheet(html, { short = false, onRender } = {}) {
  const el = document.createElement('div');
  el.className = 'sheet';
  el.innerHTML = `<div class="pane ${short ? 'short' : ''}">${html}</div>`;
  el.addEventListener('click', e => { if (e.target === el) closeSheet(el); });
  $('#sheets').appendChild(el);
  stack.push(el);
  document.body.style.overflow = 'hidden';
  onRender && onRender(el);
  return el;
}
function closeSheet(el = stack[stack.length - 1]) {
  if (!el) return;
  const i = stack.indexOf(el);
  if (i >= 0) stack.splice(i, 1);
  el.remove();
  if (!stack.length) document.body.style.overflow = '';
}
const bar = title => `<div class="bar"><h3>${esc(title)}</h3><button class="x" data-close aria-label="Schliessen">×</button></div>`;
document.addEventListener('click', e => { const c = e.target.closest('[data-close]'); if (c) closeSheet(c.closest('.sheet')); });

/* ========= Pflicht-Formular (Gesehen / Am Schauen / Unterbrochen) ========= */
const ACTIVE = s => s === 'watching' || s === 'paused';
const FIELD = { cat: 'Kategorie', rating: 'Bewertung', date: 'Gesehen am', seasons: 'Staffeln', persons: 'Mit wem', tags: 'Wo', rewatch: 'Rewatch', eps: 'Folgenstand bestätigen', srating: 'Bewertung pro Staffel', sdate: 'Datum pro Staffel' };
function missing(it, status = it.status) {
  const m = [];
  if (!it.cat) m.push('cat');
  if (status === 'watchlist') return m;
  if (it.media === 'tv') {
    const has = (it.seasonsSeen || []).length > 0;
    if (status === 'seen' ? !has : !(has || it.seasonsNone)) m.push('seasons');
    if (has && !it.epsConfirmed && (it.seasons || []).some(s => it.seasonsSeen.includes(s.n))) m.push('eps');
  }
  if (!(it.persons || []).length) m.push('persons');
  if (!(it.tags || []).length) m.push('tags');
  if (it.media === 'tv' && status !== 'watchlist') {
    const ns = rateSeasons(it);
    if (ns.some(n => (it.sRatings || {})[n] == null)) m.push('srating');
    if (ns.some(n => (it.sDates || {})[n] === undefined)) m.push('sdate');
  }
  if (status === 'seen') {
    if (it.media !== 'tv') {
      if (it.rating == null) m.push('rating');
      if (it.date === undefined) m.push('date');
    }
    if (typeof it.rewatch !== 'boolean') m.push('rewatch');
  }
  return m;
}
function personChips(list, attr = 'person') {
  return `<button class="chip blue ${list.includes('Allein') ? 'on' : ''}" data-${attr}="Allein">Allein</button>`
    + S.persons.map(p => `<button class="chip blue ${list.includes(p) ? 'on' : ''}" data-${attr}="${esc(p)}">${esc(p)}</button>`).join('')
    + `<button class="chip add" data-newperson>+ Person</button>`;
}
function togglePerson(list, p) {
  if (p === 'Allein') return list.includes('Allein') ? [] : ['Allein'];
  const l = list.filter(x => x !== 'Allein');
  return l.includes(p) ? l.filter(x => x !== p) : [...l, p];
}
const LABEL = { seen: 'Als gesehen speichern', watching: 'Als «Am Schauen» speichern', paused: 'Als «Unterbrochen» speichern' };
function editForm(it, target, onDone) {
  const seenOnly = o => Object.fromEntries(Object.entries(o || {}).filter(([n]) => (it.seasonsSeen || []).includes(+n)));
  const d = {
    cat: it.cat || (it.animeGuess ? 'anime' : 'normal'),
    rating: it.rating ?? 7,
    date: it.status === 'seen' ? it.date : undefined,
    seasonsSeen: [...(it.seasonsSeen || [])],
    seasonsNone: !!it.seasonsNone,
    persons: [...(it.persons || [])],
    tags: [...(it.tags || [])],
    eps: seenOnly(it.epsSeen),
    epsConfirmed: true,
    sRatings: seenOnly(it.sRatings),
    sDates: seenOnly(it.sDates),
    rewatch: it.rewatch === true ? true : (it.status === 'seen' && typeof it.rewatch === 'boolean' ? it.rewatch : undefined)
  };
  // Weggenommene Staffeln verlieren Note, Datum und Folgenstand schon im Formular
  let prev = it.prevDate;
  const wipe = n => { if (n in d.sRatings || n in d.sDates) prev = null; for (const k of ['eps', 'sRatings', 'sDates']) delete d[k][n]; };
  const base = () => Object.keys(seenOnly(it.sRatings)).some(n => d.seasonsSeen.includes(+n)) ? it.rating ?? 7 : 7;
  const el = openSheet('', { short: true });
  const pane = $('.pane', el);
  const soft = () => {
    const probe = { ...it, ...d, epsSeen: d.eps };
    const b = $('#fsave', pane); if (b) b.disabled = missing(probe, target).length > 0;
  };
  const draw = () => {
    const probe = { ...it, ...d, epsSeen: d.eps };
    const rsn = it.media === 'tv' ? rateSeasons(probe) : [];
    for (const n of rsn) if (d.sRatings[n] == null) d.sRatings[n] = base();
    const miss = missing(probe, target);
    const L = (k, t) => `<div class="lbl ${miss.includes(k) ? 'miss' : ''}">${t}${miss.includes(k) ? ' · fehlt' : ''}</div>`;
    const y = pane.scrollTop;
    let h = `${bar(it.title)}<div class="body">
      ${L('cat', 'Kategorie')}<div class="seg"><button data-fcat="anime" class="${d.cat === 'anime' ? 'on' : ''}">Anime</button><button data-fcat="normal" class="${d.cat === 'normal' ? 'on' : ''}">Normal</button></div>`;
    if (target === 'seen' && it.media !== 'tv') h += `${L('rating', 'Bewertung')}<div id="frt">${ratingHtml(d.rating)}</div>
      ${L('date', 'Gesehen am')}<div class="row2"><input type="date" id="fdt" value="${esc(d.date || '')}"><button class="chip ${d.date === null ? 'on' : ''}" data-funk style="flex:none">Unbekannt</button></div>${earlyHint(d.date, it.release, 'data-fearly="0"')}`;
    if (it.media === 'tv') {
      h += L('seasons', 'Gesehene Staffeln');
      h += (it.seasons || []).length
        ? `<div class="chips">${it.seasons.map(s => !outSeason(s) && !d.seasonsSeen.includes(s.n) ? `<span class="chip soonc">S${s.n} · ${s.date ? 'ab ' + fmtDate(s.date) : 'angekündigt'}</span>` : `<button class="chip ${d.seasonsSeen.includes(s.n) ? 'on' : ''}" data-fs="${s.n}">S${s.n}</button>`).join('')}
          ${target !== 'seen' ? `<button class="chip ${d.seasonsNone && !d.seasonsSeen.length ? 'on' : ''}" data-fnone>Noch keine fertig</button>` : ''}</div>
          ${it.seasons.filter(s => d.seasonsSeen.includes(s.n) && airedEps(it, s.n) > 0).map(s => {
            const tot = airedEps(it, s.n), cur = Math.min(d.eps[s.n] ?? tot, tot);
            return `<div class="epsrow"><span>S${s.n}: gesehen bis Folge</span><input type="number" inputmode="numeric" min="1" max="${tot}" value="${cur}" data-feps="${s.n}"><span>von ${tot}</span></div>`;
          }).join('')}`
        : '<div class="fine">Staffeln werden geladen…</div>';
      if (rsn.length) h += `${L('sdate', 'Bewertung und Datum pro Staffel')}${rsn.map(n => `<div class="sform"><b>Staffel ${n}</b><div data-fsr="${n}">${ratingHtml(d.sRatings[n])}</div>
        <div class="row2"><input type="date" data-fsd="${n}" value="${esc(d.sDates[n] || '')}"><button class="chip ${d.sDates[n] === null ? 'on' : ''}" data-fsu="${n}" style="flex:none">Unbekannt</button></div>
        ${earlyHint(d.sDates[n], seasonRel(it, n), `data-fearly="${n}"`)}
        ${prev ? `<button class="chip prevd" data-fprev="${n}">Früher eingetragen: ${fmtDate(prev)} · übernehmen</button>` : ''}
        ${d.sDates[n] === undefined ? '<div class="fine" style="color:#ff8f9a;margin-top:4px">Datum wählen oder «Unbekannt»</div>' : ''}</div>`).join('')}`;
    }
    h += `${L('persons', 'Mit wem')}<div class="chips">${personChips(d.persons, 'fp')}</div>
      ${L('tags', 'Wo')}<div class="chips">${allTags().map(t => `<button class="chip ${d.tags.includes(t) ? 'on' : ''}" data-ft="${esc(t)}">${esc(t)}</button>`).join('')}<button class="chip add" data-newtag>+ Neuer Tag</button></div>`;
    if (target === 'seen') h += `${L('rewatch', 'Rewatch geplant')}<div class="seg"><button data-frw="1" class="${d.rewatch === true ? 'on' : ''}">Ja</button><button data-frw="0" class="${d.rewatch === false ? 'on' : ''}">Nein</button></div>`;
    h += `<button class="btn pri" id="fsave" style="width:100%;margin-top:16px" ${miss.length ? 'disabled' : ''}>${LABEL[target]}</button>
      ${miss.length ? `<div class="fine" style="margin-top:8px;color:#ff8f9a">Noch offen: ${miss.map(k => FIELD[k]).join(', ')}</div>` : ''}</div>`;
    pane.innerHTML = h;
    pane.scrollTop = y;
    if ($('#frt', pane)) {
      bindRating($('#frt', pane), v => { d.rating = v; });
      dateBind($('#fdt', pane), v => { d.date = v; }, draw, soft);
    }
    pane.querySelectorAll('[data-fsr]').forEach(x => bindRating(x, v => { d.sRatings[+x.dataset.fsr] = v; }));
    pane.querySelectorAll('[data-fsd]').forEach(x => dateBind(x, v => { d.sDates[+x.dataset.fsd] = v; }, draw, soft));
    pane.querySelectorAll('[data-feps]').forEach(inp => inp.onchange = () => { const n = +inp.dataset.feps, tot = airedEps(it, n); d.eps[n] = Math.max(1, Math.min(tot, Math.round(+inp.value || 0))); draw(); });
  };
  pane.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const x = b.dataset;
    if (x.fcat) d.cat = x.fcat;
    else if ('funk' in x) d.date = d.date === null ? undefined : null;
    else if (x.fs) { const n = +x.fs; wipe(n); d.seasonsSeen = d.seasonsSeen.includes(n) ? d.seasonsSeen.filter(v => v !== n) : [...d.seasonsSeen, n].sort((a, c) => a - c); d.seasonsNone = false; haptic(); }
    else if ('fnone' in x) { d.seasonsNone = !d.seasonsNone; if (d.seasonsNone) { d.seasonsSeen.forEach(wipe); d.seasonsSeen = []; } }
    else if (x.fp) d.persons = togglePerson(d.persons, x.fp);
    else if (x.ft) d.tags = d.tags.includes(x.ft) ? d.tags.filter(v => v !== x.ft) : [...d.tags, x.ft];
    else if (x.frw) d.rewatch = x.frw === '1';
    else if (x.fsu) { const n = +x.fsu; d.sDates[n] = d.sDates[n] === null ? undefined : null; }
    else if (x.fearly) { const n = +x.fearly; if (n) d.sDates[n] = seasonRel(it, n); else d.date = it.release; haptic(); }
    else if (x.fprev) { d.sDates[+x.fprev] = prev; }
    else if ('newperson' in x) { const p = (prompt('Name der Person') || '').trim(); if (!p || p === 'Allein') return; if (!S.persons.includes(p)) { S.persons.push(p); await saveSettings(); } d.persons = togglePerson(d.persons.filter(v => v !== p), p); }
    else if ('newtag' in x) { const t = (prompt('Name des neuen Tags') || '').trim(); if (!t) return; if (!allTags().includes(t)) { S.tags.push(t); await saveSettings(); } if (!d.tags.includes(t)) d.tags.push(t); }
    else if (b.id === 'fsave') {
      if (missing({ ...it, ...d, epsSeen: d.eps }, target).length) return;
      const { eps, ...rest } = d;
      // Datum gewählt und sofort gespeichert: Hinweis war noch nicht zu sehen
      if (!$('.early', pane)) {
        if (it.media === 'tv') { const n = rateSeasons({ ...it, ...d, epsSeen: eps }).find(k => isEarly(d.sDates[k], seasonRel(it, k))); if (n) earlyToast(d.sDates[n], seasonRel(it, n)); }
        else if (target === 'seen') earlyToast(d.date, it.release);
      }
      const out = { ...rest, status: target, epsSeen: eps }, before = it.seasonsSeen || [];
      if (target !== 'seen' || it.media === 'tv') { delete out.rating; delete out.date; }
      if (target !== 'seen' && it.rewatch === undefined) out.rewatch = false;
      Object.assign(it, out);
      if (it.media === 'tv') { it.prevDate = prev; dropStale(it); if (!Object.keys(it.sRatings).length && !it.seasonsSeen.length) { it.rating = null; it.date = null; } }
      syncAgg(it);
      if (target === 'seen') { const r = b.getBoundingClientRect(); sparks(r.left + r.width / 2, r.top); }
      it.pendingSeasons = (it.pendingSeasons || []).filter(p => p.kind === 'eps' || !it.seasonsSeen.includes(p.n));
      repend(it, before);
      for (const n of it.seasonsSeen) if ((it.epsSeen || {})[n] == null) markEps(it, n);
      closeSheet(el);
      onDone(it);
      return;
    } else return;
    draw();
  };
  draw();
  if (it.media === 'tv' && !(it.seasons || []).length && apiKey()) {
    details('tv', it.tmdbId).then(r => hydrate(it, fromDetails(r, 'tv'))).then(() => { if (el.isConnected) draw(); }).catch(() => {});
  }
}
/* ===== Bewertung und Datum pro Staffel ===== */
const complete = (it, n) => (it.seasonsSeen || []).includes(n) && airedEps(it, n) > 0 && ((it.epsSeen || {})[n] ?? airedEps(it, n)) >= airedEps(it, n);
const rateSeasons = it => it.media === 'tv' ? (it.seasons || []).filter(s => complete(it, s.n)).map(s => s.n) : [];
// Gesamtbewertung = Durchschnitt der Staffeln (halbe Sterne), Gesamtdatum = letzte Staffel
function syncAgg(it) {
  if (it.media !== 'tv') return;
  const ns = rateSeasons(it);
  const rs = ns.map(n => (it.sRatings || {})[n]).filter(v => v != null);
  if (rs.length) it.rating = Math.round(rs.reduce((a, b) => a + b, 0) / rs.length * 2) / 2;
  const ds = ns.map(n => (it.sDates || {})[n]);
  if (ds.length && ds.every(v => v !== undefined)) { const real = ds.filter(Boolean).sort(); it.date = real.length ? real[real.length - 1] : null; }
}
/* Note, Datum und Folgenstand von Staffeln löschen, die nicht (mehr) als gesehen markiert sind.
   Beim nächsten Abhaken fragt die App dadurch neu, ohne alte Werte vorzuschlagen. */
/* Vormerkung: Staffeln, die schon einmal angenommen wurden («Will ich schauen»), aber nicht gesehen sind,
   bleiben vorgemerkt. Die Glocke meldet sie nicht nochmals, sonst wären sie nach dem Weghaken verloren. */
function repend(it, add = []) {
  if (it.media !== 'tv' || it.dropped || it.status === 'watchlist') return false;
  const N = NEWS(), rj = rejected(), out = [];
  for (const s of it.seasons || []) {
    const key = `s:${it.tmdbId}:${s.n}`;
    if ((it.seasonsSeen || []).includes(s.n) || rj.has(key) || (it.pendingSeasons || []).some(p => p.kind !== 'eps' && p.n === s.n)) continue;
    if (N.accepted.includes(key)) out.push({ n: s.n, date: s.date || null });
    else if (it.status === 'seen' && add.includes(s.n)) out.push({ n: s.n, date: s.date || null, re: true }); // re: beim Abhaken kein Datum vorschlagen
  }
  if (out.length) it.pendingSeasons = [...(it.pendingSeasons || []), ...out];
  return out.length > 0;
}
async function rependAll() { for (const it of items.values()) if (repend(it)) await DB.put('items', it); }
const STALE = ['seasonsSeen', 'seasonsNone', 'epsSeen', 'sRatings', 'sDates', 'rating', 'date', 'prevDate', 'pendingSeasons'];
const staleSnap = it => Object.fromEntries(STALE.map(k => [k, it[k]]));
function dropStale(it) {
  if (it.media !== 'tv') return false;
  let rated = false;
  for (const k of ['sRatings', 'sDates', 'epsSeen']) {
    const old = it[k] || {}, keep = Object.fromEntries(Object.entries(old).filter(([n]) => (it.seasonsSeen || []).includes(+n)));
    if (Object.keys(keep).length === Object.keys(old).length) continue;
    if (k !== 'epsSeen') rated = true;
    it[k] = keep;
  }
  if (rated) it.prevDate = null;
  if (rated && !Object.keys(it.sRatings || {}).length && !Object.keys(it.sDates || {}).length) { it.rating = null; it.date = null; }
  return rated;
}
function seasonSheet(it, n, { todayDate = false } = {}) {
  let val = (it.sRatings || {})[n] ?? it.rating ?? 7;
  let date = todayDate ? today() : (it.sDates || {})[n];
  const el = openSheet('', { short: true });
  const draw = () => {
    $('.pane', el).innerHTML = `${bar(`${it.title} · Staffel ${n}`)}<div class="body">
      ${todayDate ? '<div class="fine">Staffel fertig! Wie fandest du sie?</div>' : ''}
      <div class="lbl">Bewertung Staffel ${n}</div><div id="ssr">${ratingHtml(val)}</div>
      <div class="lbl ${date === undefined ? 'miss' : ''}">Geschaut am${date === undefined ? ' · fehlt' : ''}</div>
      <div class="row2"><input type="date" id="ssd" value="${esc(date || '')}"><button class="chip ${date === null ? 'on' : ''}" id="ssu" style="flex:none">Unbekannt</button></div>
      ${earlyHint(date, seasonRel(it, n), 'id="sse"')}
      ${it.prevDate ? `<button class="chip prevd" id="ssp">Früher eingetragen: ${fmtDate(it.prevDate)} · übernehmen</button>` : ''}
      <button class="btn pri" id="sss" style="width:100%;margin-top:14px" ${date === undefined ? 'disabled' : ''}>Speichern</button></div>`;
    bindRating($('#ssr', el), v => { val = v; });
    dateBind($('#ssd', el), v => { date = v; }, draw, () => { $('#sss', el).disabled = date === undefined; });
    $('#ssu', el).onclick = () => { date = date === null ? undefined : null; draw(); };
    const se = $('#sse', el); if (se) se.onclick = () => { date = seasonRel(it, n); haptic(); draw(); };
    const sp = $('#ssp', el); if (sp) sp.onclick = () => { date = it.prevDate; draw(); };
    $('#sss', el).onclick = async e => {
      if (!$('.early', el)) earlyToast(date, seasonRel(it, n));
      it.sRatings = { ...(it.sRatings || {}), [n]: val };
      it.sDates = { ...(it.sDates || {}), [n]: date };
      syncAgg(it);
      const r = e.target.getBoundingClientRect();
      sparks(r.left + r.width / 2, r.top);
      closeSheet(el);
      await save(it);
      const s = stack.find(x => x._render); if (s) s._render();
    };
  };
  draw();
}
const seasonDonePrompt = (it, n) => seasonSheet(it, n, { todayDate: true });

/* ===== Geführter Prüf-Durchgang ===== */
let review = null;
const needsCheck = i => missing(i).length > 0 || i.checked === false;
const needsReview = () => [...items.values()].filter(needsCheck).sort((a, b) => (a.status === 'seen' ? 0 : 1) - (b.status === 'seen' ? 0 : 1) || a.title.localeCompare(b.title));
function startReview() {
  const ids = needsReview().map(i => i.id);
  if (!ids.length) { toast('Alles vollständig, nichts zu prüfen'); return; }
  review = { ids, i: 0 };
  nextReview();
}
function nextReview() {
  while (review && review.i < review.ids.length) {
    const it = items.get(review.ids[review.i]);
    if (it && needsCheck(it)) { openDetail(it.id); return; }
    review.i++;
  }
  review = null;
  renderView();
  sparks();
  toast('Prüfung abgeschlossen, alles geprüft!', null, null, 4000);
}

/* ========= Neuer Eintrag ========= */
function newItem(base, status) {
  const it = {
    ...base, id: `${base.media}:${base.tmdbId}`, status,
    cat: base.animeGuess ? 'anime' : 'normal',
    date: null, startDate: null, rating: null, persons: [], tags: [], note: '',
    seasonsSeen: [], seasonsNone: false, pendingSeasons: [], partOf: null, rewatch: false, where: '', added: Date.now(), checked: true
  };
  if (it.media === 'movie') {
    const t = norm(it.title);
    let best = null;
    for (const s of items.values()) if (s.media === 'tv' && norm(s.title) && t.startsWith(norm(s.title)) && (!best || s.title.length > best.title.length)) best = s;
    if (best) it.partOf = best.id;
  }
  return it;
}
// Serie, deren Titel mit dem einer anderen Serie in der Liste beginnt, gefolgt von Nummer, Trennzeichen oder «Season/Part» (z.B. Steins;Gate 0)
function findPrequel(it) {
  const t = String(it.title || '').toLowerCase();
  let best = null;
  for (const s of items.values()) {
    const b = String(s.title || '').toLowerCase().trim();
    if (s.media !== 'tv' || s.id === it.id || !b || s.cat !== it.cat || !t.startsWith(b)) continue;
    if (s.year && it.year && s.year > it.year) continue;
    if (!/^(\s*[:\-–—]\s*\S|\s+(\d+|[ivx]+|season|part|final)\b)/.test(t.slice(b.length))) continue;
    if (!best || s.title.length > best.title.length) best = s;
  }
  return best;
}
// seqOf undefined = noch nie verknüpft, null = von Hand auf «Keine» gesetzt
async function linkSequels() {
  let n = 0;
  for (const it of items.values()) {
    if (it.media !== 'tv' || it.seqOf !== undefined) continue;
    const p = findPrequel(it);
    if (p) { it.seqOf = p.id; await DB.put('items', it); n++; }
  }
  return n;
}
async function addWithStatus(base, status, after) {
  const it = newItem(base, status);
  const done = async x => {
    await save(x);
    if (x.media === 'movie') syncCollections().catch(() => {});
    if (x.media === 'tv' && await linkSequels()) renderView();
    const link = items.get(x.partOf || x.seqOf);
    toast(link ? `Hinzugefügt und mit «${link.title}» verknüpft` : `${STATUS[x.status]}: ${x.title}`);
    after && after(x);
  };
  if (status === 'watchlist') await done(it); else editForm(it, status, done);
}

/* ========= Detail ========= */
// Specials zuerst aus dem Speicher zeigen, dann bei Bedarf neu laden
async function showSpecials(it, el, render) {
  if (it.spEps && it.spEps.length === it.spCount && Date.now() - (it.spAt || 0) < 3600e3) return;
  spErr = null;
  try { await loadSpecials(it); if (items.get(it.id) === it) await DB.put('items', it); } catch (e) { spErr = it.id; }
  if (el.isConnected && spView === it.id) render();
}
function openDetail(ref, sp) {
  // ref: Item-ID (in Liste) oder {media, tmdbId} (aus Suche)
  const id = typeof ref === 'string' ? ref : `${ref.media}:${ref.tmdbId}`;
  spView = sp ? id : null; spErr = null;
  let temp = items.get(id) ? null : { media: ref.media, tmdbId: ref.tmdbId, title: ref.title || '', year: ref.year || '', poster: ref.poster || null, backdrop: ref.backdrop || null, genres: [], cast: [], providers: [], seasons: [], overview: ref.overview || '', animeGuess: !!ref.animeGuess };
  const el = openSheet('');
  el.classList.add('dsheet');
  const render = () => {
    const pane = $('.pane', el), y = pane.scrollTop;
    const it = items.get(id) || temp;
    pane.innerHTML = detailHtml(it, items.has(id));
    pane.scrollTop = y;
    bindDetail(el, it, render);
  };
  render();
  el._render = render;
  if (sp && items.get(id)) showSpecials(items.get(id), el, render);
  // frische Daten laden
  const it0 = items.get(id) || temp;
  if (apiKey() && navigator.onLine !== false) {
    details(it0.media, it0.tmdbId).then(d => {
      const fresh = fromDetails(d, it0.media);
      const cur = items.get(id);
      if (cur) {
        hydrate(cur, fresh).then(() => { save(cur); if (el.isConnected) render(); });
        if (cur.collection) tmdb(`/collection/${cur.collection.id}`).then(c => { applyColl(cur.collection.id, c); renderView(); }).catch(() => {});
        return;
      }
      const t2 = { ...temp };
      hydrate(t2, fresh).then(() => { temp = t2; if (el.isConnected) render(); });
    }).catch(() => {});
  }
}

const TVSTATUS = { 'Returning Series': 'Läuft weiter', 'Ended': 'Beendet', 'Canceled': 'Abgesetzt', 'In Production': 'In Produktion', 'Planned': 'Geplant', 'Pilot': 'Pilot' };
function seasonRanges(ns) {
  const out = [];
  for (const n of [...ns].sort((a, b) => a - b)) { const l = out[out.length - 1]; if (l && n === l[1] + 1) l[1] = n; else out.push([n, n]); }
  return out.map(([a, b]) => a === b ? `S${a}` : `S${a}–${b}`).join(', ');
}
// Erschienene Folgen einer Staffel (bei laufender Staffel: bis zur letzten ausgestrahlten Folge)
function airedEps(it, n) {
  const se = (it.seasons || []).find(x => x.n === n);
  if (!se) return 0;
  const l = it.lastEp;
  if (l) { if (n === l.s) return l.e; if (n > l.s) return 0; }
  return se.eps || 0;
}
/* ===== Echte Staffeln über TMDB-Episodengruppen («Seasons») =====
   TMDB legt bei vielen Animes alle Staffeln in eine «Staffel 1» zusammen. Gibt es eine
   Episodengruppe «Seasons», nutzt die App deren Aufteilung. Rohdaten bleiben in raw*. */
const toRanges = eps => {
  const out = [];
  for (const e of eps) { const l = out[out.length - 1]; if (l && l[0] === e.season_number && e.episode_number === l[2] + 1) l[2] = e.episode_number; else out.push([e.season_number, e.episode_number, e.episode_number]); }
  return out;
};
async function findGroup(tvId, regular) {
  const r = await tmdb(`/tv/${tvId}/episode_groups`);
  const cands = (r.results || []).filter(g => g.type === 6 && /season|staffel/i.test(g.name));
  for (const c of cands) {
    const d = await tmdb(`/tv/episode_group/${c.id}`);
    const all = (d.groups || []).sort((a, b) => a.order - b.order);
    const gs = all.filter(x => x.episodes?.length && x.episodes.every(e => e.season_number > 0));
    // leere Gruppen am Ende = angekündigte Staffeln ohne Folgen
    const lastOrder = gs.length ? gs[gs.length - 1].order : -1;
    const soon = all.filter(x => !x.episodes?.length && x.order > lastOrder && !/special|ova|movie|film/i.test(x.name || ''));
    if (gs.length > regular) return {
      id: c.id, v2: true,
      seasons: [...gs.map((x, i) => {
        const eps = [...x.episodes].sort((a, b) => a.season_number - b.season_number || a.episode_number - b.episode_number);
        const dates = eps.map(e => e.air_date).filter(Boolean).sort();
        return { n: i + 1, eps: eps.length, date: dates[0] || null, cover: toRanges(eps) };
      }), ...soon.map((x, i) => ({ n: gs.length + i + 1, eps: 0, date: null, cover: [] }))]
    };
  }
  return null;
}
function locateEp(it, S, E) {
  for (const s of it.eg.seasons) { let idx = 0; for (const [cs, a, b] of s.cover) { if (cs === S && E >= a && E <= b) return { s: s.n, e: idx + E - a + 1 }; idx += b - a + 1; } }
  return null;
}
function applyGroups(it) {
  if (!it.eg || it.seasonMode !== 'eg') return;
  const seasons = it.eg.seasons.map(s => ({ n: s.n, eps: s.eps, date: s.date, poster: null }));
  let lastEp = null;
  if (it.rawLastEp) {
    lastEp = locateEp(it, it.rawLastEp.s, it.rawLastEp.e);
    if (!lastEp) { // neuere Folgen, die die Gruppe noch nicht kennt: an die letzte Staffel hängen
      const L = seasons.find(x => !x.eps) || seasons[seasons.length - 1];
      const maxCov = Math.max(0, ...it.eg.seasons.flatMap(s => s.cover.filter(c => c[0] === it.rawLastEp.s).map(c => c[2])));
      L.eps += Math.max(0, it.rawLastEp.e - maxCov);
      lastEp = { s: L.n, e: L.eps };
    }
  }
  it.seasons = seasons;
  it.lastEp = lastEp;
  if (it.rawNextEp) {
    const l = it.rawNextEp.e ? locateEp(it, it.rawNextEp.s, it.rawNextEp.e) : null;
    const soon = seasons.find(x => !x.eps);
    if (!l && soon && !soon.date) soon.date = it.rawNextEp.date || null;
    it.nextEp = { s: l ? l.s : soon ? soon.n : (lastEp ? lastEp.s : seasons.length), date: it.rawNextEp.date };
  }
}
// Bisherige Folgenstände (TMDB-Nummerierung) in echte Staffeln umrechnen
function migrateToGroups(it) {
  const raw = it.rawSeasons || [];
  const rawAired = n => { const se = raw.find(x => x.n === n); if (!se) return 0; const l = it.rawLastEp; if (l) { if (n === l.s) return l.e; if (n > l.s) return 0; } return se.eps || 0; };
  const watched = {};
  for (const n of it.seasonsSeen || []) if (raw.some(x => x.n === n)) watched[n] = (it.epsSeen || {})[n] ?? rawAired(n);
  const seen = [], eps = {};
  for (const s of it.eg.seasons) {
    let c = 0;
    for (const [cs, a, b] of s.cover) if (watched[cs] != null) c += Math.max(0, Math.min(b, watched[cs]) - a + 1);
    if (c > 0) { seen.push(s.n); eps[s.n] = c; }
  }
  if ((it.seasonsSeen || []).length) { it.seasonsSeen = seen; it.epsSeen = eps; }
  it.pendingSeasons = (it.pendingSeasons || []).filter(p => p.kind !== 'eps');
  it.seasonMode = 'eg';
}
async function hydrate(it, fresh) {
  Object.assign(it, fresh, { rawSeasons: fresh.seasons, rawLastEp: fresh.lastEp, rawNextEp: fresh.nextEp });
  if (it.media !== 'tv') return it;
  if (!it.egAt || Date.now() - it.egAt > 20 * 3600e3 || (it.eg && !it.eg.v2)) {
    try {
      const eg = fresh.seasons.length <= 2 ? await findGroup(it.tmdbId, fresh.seasons.length) : null;
      it.egAt = Date.now();
      if (eg) { it.eg = eg; if (it.seasonMode !== 'eg') migrateToGroups(it); }
    } catch (e) {}
  }
  applyGroups(it);
  return it;
}
function markEps(it, n) { it.epsSeen = { ...(it.epsSeen || {}), [n]: airedEps(it, n) }; }
// In der Glocke abgelehnte Staffeln, Folgen und Filme zählen nicht zum Fortschritt
const rejected = () => new Set(((S.news || {}).dismissed || []).map(x => x.key));
// Abgelehnte, nicht gesehene Staffeln einer Serie
const rejSeasons = it => { const rj = rejected(); if (it.dropped && it.media === 'tv') return (it.seasons || []).map(s => s.n).filter(n => !(it.seasonsSeen || []).includes(n)); return it.media === 'tv' ? (it.seasons || []).map(s => s.n).filter(n => !(it.seasonsSeen || []).includes(n) && rj.has(`s:${it.tmdbId}:${n}`)) : []; };
function newEps(it) {
  const out = [], rj = rejected();
  if (it.dropped) return out;
  for (const n of it.seasonsSeen || []) {
    const base = (it.epsSeen || {})[n];
    if (base == null) continue;
    const a = airedEps(it, n);
    if (a > base && !rj.has(`e:${it.tmdbId}:${n}:${a}`)) out.push({ n, count: a - base, total: a });
  }
  return out;
}
/* ===== Specials (TMDB «Staffel 0») =====
   Immer sichtbar auf der Detailseite, zählen aber nur, wenn it.spOn gesetzt ist.
   spEps = Liste von TMDB, spSeen/spSkip = Folgen-IDs (gesehen / weggelassen), spKnown = der Glocke schon bekannt. */
let spView = null, spErr = null; // Detailseite: offener Block, Titel mit Ladefehler
async function loadSpecials(it, net = x => x) {
  let eps = [];
  try { eps = (await net(tmdb(`/tv/${it.tmdbId}/season/0`))).episodes || []; } catch (e) { if (e.message !== 'http 404') throw e; }
  it.spEps = eps.map(e => ({ id: e.id, n: e.name || `Special ${e.episode_number}`, d: e.air_date || null, r: e.runtime || null }));
  it.spAt = Date.now();
}
const spOut = e => !!e.d && e.d <= today();
function spStat(it) {
  const seen = it.spSeen || [], skip = it.spSkip || [];
  const cnt = (it.spEps || []).filter(e => seen.includes(e.id) || (spOut(e) && !skip.includes(e.id)));
  return { seen: cnt.filter(e => seen.includes(e.id)).length, total: cnt.length };
}
function specialsHtml(it) {
  const eps = it.spEps || [], n = eps.length || it.spCount || 0;
  if (it.media !== 'tv' || (!n && !it.spOn)) return '';
  const open = spView === it.id, seen = it.spSeen || [], skip = it.spSkip || [], st = spStat(it), can = it.status !== 'watchlist';
  const info = it.spOn ? (can ? `${st.seen} von ${st.total}` : `${st.total} ausgewählt`) : st.seen ? `${st.seen} gesehen` : '';
  let h = `<div class="block sp"><button class="sphead" data-spopen aria-expanded="${open}"><h4>Specials</h4><span class="spn">${n}</span><span class="spi">${info}</span><span class="chev">${open ? '⌃' : '⌄'}</span></button>`;
  if (open) {
    if (!it.spEps) h += `<div class="fine" style="margin-top:8px">${spErr === it.id ? 'Die Specials konnten nicht geladen werden. Prüfe die Internetverbindung und öffne den Block nochmals.' : 'Lade Specials…'}</div>`;
    else {
      h += `<label class="check"><input type="checkbox" id="spon" ${it.spOn ? 'checked' : ''}> Zählen zum Fortschritt, Glocke meldet neue</label>`;
      if (it.spOn) {
        const o = eps.some(e => spOut(e) && !seen.includes(e.id) && !skip.includes(e.id));
        if (o || skip.length) h += `<div class="row2" style="margin:0 0 8px">${o ? '<button class="btn small" data-spnone>Alle offenen weglassen</button>' : ''}${skip.length ? '<button class="btn small" data-spall>Wieder alle zählen</button>' : ''}</div>`;
      }
      h += eps.map(e => {
        const on = seen.includes(e.id), out = spOut(e) || !e.d, sk = it.spOn && skip.includes(e.id) && !on;
        const sub = [e.d ? (spOut(e) ? fmtDate(e.d) : 'ab ' + fmtDate(e.d)) : 'Datum offen', e.r ? e.r + ' min' : '', sk ? 'zählt nicht' : ''].filter(Boolean).join(' · ');
        return `<div class="sprow ${on ? 'on' : ''} ${sk ? 'skip' : ''}"><button class="spm" ${can && (out || on) ? `data-spsee="${e.id}"` : 'disabled'}>${can ? `<i class="spc ${out || on ? '' : 'no'}">${on ? '✓' : ''}</i>` : ''}<span><b>${esc(e.n)}</b><small>${esc(sub)}</small></span></button>${it.spOn && !on && spOut(e) ? `<button class="spk" data-spskip="${e.id}">${sk ? 'Zählen' : 'Weglassen'}</button>` : ''}</div>`;
      }).join('');
    }
  }
  return h + '</div>';
}
/* Watchlist-Serien, von denen es schon etwas zu schauen gibt: angekündigte weitere Staffeln */
function announced(it) {
  if (it.media !== 'tv' || it.status !== 'watchlist') return [];
  const last = Math.max(0, ...(it.seasons || []).filter(outSeason).map(s => s.n));
  return last ? it.seasons.filter(s => s.n > last) : [];
}
const annText = s => s.date && s.date > today() ? `S${s.n} ab ${fmtDate(s.date)}` : `S${s.n}, Datum offen`;
function progress(it) {
  if (it.media === 'movie') {
    const rj = rejected();
    const parts = (it.collParts || []).filter(id => id === it.tmdbId || items.get(`movie:${id}`)?.status === 'seen' || !rj.has(`m:${id}`));
    if (parts.length > 1) {
      const n = parts.filter(id => items.get(`movie:${id}`)?.status === 'seen').length;
      return { label: `Reihe: ${n} von ${parts.length}`, pct: n / parts.length * 100, all: n === parts.length };
    }
    const done = it.status === 'seen';
    return { label: '', pct: done ? 100 : 0, all: done };
  }
  if (!(it.seasons || []).length) return null;
  const listed = it.seasons.map(s => s.n);
  const seen = (it.seasonsSeen || []).filter(n => listed.includes(n));
  const rj = rejected();
  const aired = it.seasons.filter(s => seen.includes(s.n) || (!it.dropped && s.date && s.date <= today() && !rj.has(`s:${it.tmdbId}:${s.n}`))).map(s => s.n);
  if (!aired.length) return { label: 'Noch nicht erschienen', pct: 0, next: null, all: false };
  const next = aired.find(n => !seen.includes(n));
  const ne = newEps(it);
  const frac = aired.reduce((a, n) => {
    if (!seen.includes(n)) return a;
    const tot = airedEps(it, n), base = (it.epsSeen || {})[n];
    return a + (base == null || !tot ? 1 : Math.min(1, base / tot));
  }, 0);
  const plus = ne.reduce((a, x) => a + x.count, 0);
  const sp = it.spOn && !it.dropped ? spStat(it) : { seen: 0, total: 0 }, spLeft = sp.seen < sp.total;
  return { label: `${seen.length ? seasonRanges(seen) : '0'} von ${aired.length}${plus ? ` · +${plus} Folgen` : ''}${sp.total ? ` · Specials ${sp.seen} von ${sp.total}` : ''}`, pct: (frac + (sp.total ? sp.seen / sp.total : 0)) / (aired.length + (sp.total ? 1 : 0)) * 100, next, newEps: ne, spLeft, all: !next && !ne.length && !spLeft };
}
const pendingOpen = it => (it.pendingSeasons || []).filter(p => p.kind === 'eps' ? newEps(it).some(x => x.n === p.n) : !(it.seasonsSeen || []).includes(p.n));

const SICON = { watchlist: '<path d="M6 3h12v18l-6-4-6 4z"/>', watching: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>', paused: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>', seen: '<path d="M5 12.5l4.5 4.5L19 7.5"/>' };
const SLABEL = { watchlist: 'Watchlist', watching: 'Schaue ich', paused: 'Pausiert', seen: 'Gesehen' };
const ibar = (attr, cur) => `<div class="ibar">${Object.keys(SICON).map(k => `<button class="${cur === k ? 'on' : ''}" data-${attr}="${k}"><svg viewBox="0 0 24 24">${SICON[k]}</svg>${SLABEL[k]}</button>`).join('')}</div>`;

const outSeason = s => (s.eps || 0) > 0 && (!s.date || s.date <= today());
function seasonsLen(it) {
  const out = (it.seasons || []).filter(outSeason), soon = (it.seasons || []).filter(x => !outSeason(x));
  if (!out.length && !soon.length) return '';
  return [out.length ? `${out.length} Staffel${out.length > 1 ? 'n' : ''} · ${out.reduce((a, x) => a + (x.eps || 0), 0)} Folgen` : 'Noch keine Staffel erschienen', soon.length ? `${soon.map(x => 'S' + x.n).join(', ')} angekündigt` : ''].filter(Boolean).join(' · ');
}
function detailHtml(it, inList) {
  const len = it.media === 'movie'
    ? (it.runtime ? `${Math.floor(it.runtime / 60)} h ${it.runtime % 60} min` : '')
    : seasonsLen(it);
  const parent = it.partOf && items.get(it.partOf);
  const prev = it.seqOf && items.get(it.seqOf);
  const films = it.media === 'tv' ? [...items.values()].filter(x => x.partOf === it.id) : [];
  const sequels = it.media === 'tv' && inList ? [...items.values()].filter(x => x.media === 'tv' && x.seqOf === it.id).sort((a, b) => String(a.year).localeCompare(String(b.year))) : [];
  const provs = (it.providers || []).map(p => `<span class="badge ${isActive(p) ? 'ok' : ''}">${esc(p)}</span>`).join('') || '<span class="fine">Keine Streaming-Angaben für die Schweiz</span>';
  const miss = inList ? missing(it) : [];
  const L = (k, t) => `<div class="lbl ${miss.includes(k) ? 'miss' : ''}">${t}${miss.includes(k) ? ' · fehlt' : ''}</div>`;
  const H = (k, t) => `<h4 class="${miss.includes(k) ? 'miss' : ''}">${t}${miss.includes(k) ? ' · fehlt' : ''}</h4>`;
  const bg = it.backdrop ? IMG + 'w1280' + it.backdrop : it.poster ? IMG + 'w780' + it.poster : '';
  const meta = [it.year, typeLabel(it), len].filter(Boolean).join(' · ');

  let h = `${bar('')}<div class="body">`;
  if (inList && review) h += `<div class="revbar"><span>Prüfen ${review.i + 1} / ${review.ids.length}</span><button class="btn small" data-rstop>Pause</button><button class="btn small" data-rnext>Später</button><button class="btn small pri" data-rok>Geprüft ✓</button></div>`;
  h += `<div class="khero"><div class="kbd" style="background-image:url('${esc(bg)}')"></div></div>
  <div class="kin">${poster(it.poster, 'w342', 'poster')}<div><h2>${esc(it.title)}</h2>
   ${it.original && it.original !== it.title ? `<div class="sub">${esc(it.original)}</div>` : ''}
   <div class="sub">${esc(meta)}</div>
   <div class="meta">${(it.genres || []).slice(0, 3).map(x => `<span class="badge">${esc(x)}</span>`).join('')}${inList ? `<span class="badge ${it.cat === 'anime' ? 'or' : ''}">${it.cat === 'anime' ? 'Anime' : 'Normal'}</span>` : ''}</div>
   ${parent ? `<button class="badge or" data-open="${esc(parent.id)}" style="border:0">Gehört zu: ${esc(parent.title)} ›</button>` : ''}
   ${prev ? `<button class="badge or" data-open="${esc(prev.id)}" style="border:0">Fortsetzung von: ${esc(prev.title)} ›</button>` : ''}
   </div></div>`;

  if (miss.length) h += `<div class="banner miss-b"><span>Es fehlen noch: ${miss.map(k => FIELD[k]).join(', ')}</span></div>`;
  if (inList && it.checked === false) h += `<div class="banner chk-b"><span>Noch nicht geprüft. Kontrolliere alle Angaben: Status, Kategorie, Staffeln und Folgenstand, Bewertungen, Daten, Personen, Ort und Notiz.</span>${review ? '' : '<button class="btn small pri" data-rok>Geprüft ✓</button>'}</div>`;

  if (!inList) {
    h += ibar('add', null);
  } else {
    const pr = progress(it);
    h += ibar('status', it.status);
    h += `<div class="crow ${miss.includes('cat') || miss.includes('rewatch') ? 'misschip' : ''}">
      <div class="seg sm"><button data-cat="anime" class="${it.cat === 'anime' ? 'on' : ''}">Anime</button><button data-cat="normal" class="${it.cat === 'normal' ? 'on' : ''}">Normal</button></div>
      ${it.status !== 'watchlist' ? `<div class="seg sm ${miss.includes('rewatch') ? 'misseg' : ''}"><button data-rw="1" class="${it.rewatch === true ? 'on' : ''}">Rewatch ja</button><button data-rw="0" class="${it.rewatch === false ? 'on' : ''}">Nein</button></div>` : ''}</div>`;
    if (ACTIVE(it.status) || (it.media === 'tv' && it.status !== 'watchlist' && !it.dropped)) {
      h += `<div class="acts">${ACTIVE(it.status) ? '<button class="btn blue" data-finish>Fertig geschaut</button>' : ''}
        ${it.media === 'tv' && it.status !== 'watchlist' && !it.dropped ? '<button class="btn danger" data-drop>Nicht weiterschauen</button>' : ''}</div>
        ${ACTIVE(it.status) && it.media === 'tv' ? `<div class="lbl">Angefangen am (optional)</div><input type="date" id="sd" value="${esc(it.startDate || '')}">` : ''}`;
    }

    if (it.status === 'seen' && it.media === 'movie') {
      h += `<div class="block">${H('rating', 'Deine Bewertung')}<div id="rt">${ratingHtml(it.rating ?? 7)}</div>
        ${L('date', 'Gesehen am')}
        <input type="date" id="dd" value="${esc(it.date || '')}" ${it.date ? '' : 'disabled'}>
        <div id="ddh">${earlyHint(it.date, it.release, 'data-dearly')}</div>
        <label class="check"><input type="checkbox" id="du" ${it.date ? '' : 'checked'}> Datum unbekannt</label></div>`;
    }
    if (it.media === 'tv' && it.status === 'seen' && it.rating != null) {
      h += `<div class="block total"><div class="num">${numHtml(it.rating)}</div><div class="fine">Gesamt, Durchschnitt deiner Staffeln${it.date ? ` · zuletzt geschaut ${fmtDate(it.date)}` : ''}</div></div>`;
    }
    if (it.media === 'tv' && it.seasons?.length) {
      const pend = pendingOpen(it), rj = rejSeasons(it);
      h += `<div class="block">${H('seasons', 'Staffeln')}
        ${pr ? `<div class="progress-big"><b>${pr.all ? `${rj.length ? 'Für dich abgeschlossen' : 'Alle Staffeln gesehen'} <span class="okc inl">✓</span>` : pr.newEps?.length && !pr.next ? `Weiter bei Staffel ${pr.newEps[0].n}, Folge ${pr.newEps[0].total - pr.newEps[0].count + 1}` : pr.next ? `Weiter bei Staffel ${pr.next}` : pr.spLeft ? 'Weiter bei den Specials' : 'Noch keine Staffel erschienen'}</b>
          <span>${esc(pr.label)}${it.tvStatus ? ` · ${esc(TVSTATUS[it.tvStatus] || it.tvStatus)}` : ''}${it.nextEp?.date ? ` · Nächste Folge S${it.nextEp.s} am ${fmtDate(it.nextEp.date)}` : ''}</span>
          <div class="prog big"><i style="width:${pr.pct}%"></i></div></div>` : ''}
        ${(pr?.newEps || []).map(x => `<div class="row2" style="margin:8px 0"><span class="badge or" style="flex:1;margin:0">S${x.n}: ${x.count} neue Folge${x.count > 1 ? 'n' : ''}</span><button class="btn small blue" data-epsdone="${x.n}" style="flex:none">Gesehen</button></div>`).join('')}
        ${rj.length ? `<div class="rejbox"><div><b>${it.dropped ? `Abgebrochen${it.seasonsSeen.length ? ' nach S' + Math.max(...it.seasonsSeen) : ''}` : esc(seasonRanges(rj)) + ' abgelehnt'}</b><span>${it.dropped ? 'Du schaust nicht weiter. Neue Staffeln werden nicht mehr gemeldet.' : 'Du schaust hier nicht weiter. Diese Staffeln zählen nicht zum Fortschritt.'}</span></div><button class="btn small" data-unreject>Doch weiterschauen</button></div>` : ''}
        ${pend.filter(p => p.kind !== 'eps').length ? `<div class="fine" style="margin:8px 0;color:var(--or2)">Vorgemerkt: ${pend.filter(p => p.kind !== 'eps').map(p => `S${p.n}${p.date && p.date > today() ? ' ab ' + fmtDate(p.date) : ''}`).join(', ')}</div>` : ''}
        ${announced(it).length ? `<div class="fine" style="margin:8px 0;color:var(--or2)">Angekündigt: ${announced(it).map(annText).join(' · ')}</div>` : ''}
        ${it.status !== 'watchlist' ? `<div class="lbl">Gesehen (antippen)</div><div class="chips">
        ${it.seasons.map(s => !outSeason(s) && !it.seasonsSeen.includes(s.n) ? `<span class="chip soonc">S${s.n} · ${s.date ? 'ab ' + fmtDate(s.date) : 'angekündigt'}</span>` : `<button class="chip ${it.seasonsSeen.includes(s.n) ? 'on' : ''} ${rj.includes(s.n) ? 'rejc' : ''}" data-season="${s.n}">S${s.n}</button>`).join('')}
        ${ACTIVE(it.status) ? `<button class="chip ${it.seasonsNone && !it.seasonsSeen.length ? 'on' : ''}" data-snone>Noch keine fertig</button>` : ''}</div>
        ${rateSeasons(it).length ? `<div class="lbl ${miss.includes('srating') || miss.includes('sdate') ? 'miss' : ''}">Bewertung und Datum pro Staffel${miss.includes('srating') || miss.includes('sdate') ? ' · fehlt' : ''}</div>
          <div class="slist">${rateSeasons(it).map(n => { const r = (it.sRatings || {})[n], d = (it.sDates || {})[n]; return `<button class="srow ${r == null || d === undefined ? 'open' : ''}" data-srate="${n}"><b>S${n}</b>${r != null ? scoreHtml(r, 20) : '<span class="need">bewerten</span>'}<span class="sd">${d ? (isEarly(d, seasonRel(it, n)) ? '<i class="ew">⚠︎</i> ' : '') + fmtDate(d) : d === null ? 'Datum unbekannt' : '<span class="need">Datum fehlt</span>'}</span><span class="chev">›</span></button>`; }).join('')}</div>` : ''}
        ${miss.includes('eps') ? `<div class="lbl miss">Folgenstand prüfen · fehlt</div><div class="fine">TMDB fasst bei manchen Animes mehrere Staffeln zusammen. Stimmt die Folgenzahl unten? Sonst korrigieren.</div>` : ''}
        ${it.seasons.filter(s => it.seasonsSeen.includes(s.n) && airedEps(it, s.n) > 0).map(s => {
          const tot = airedEps(it, s.n), cur = Math.min((it.epsSeen || {})[s.n] ?? tot, tot);
          return `<div class="epsrow"><span>S${s.n}: gesehen bis Folge</span><input type="number" inputmode="numeric" min="1" max="${tot}" value="${cur}" data-epsin="${s.n}"><span>von ${tot}</span></div>`;
        }).join('')}
        ${miss.includes('eps') ? `<button class="btn pri" data-epsok style="width:100%;margin-top:12px">Folgenstand stimmt</button>` : ''}` : ''}</div>`;
    }
    h += specialsHtml(it);
    if (it.media === 'movie') {
      const series = [...items.values()].filter(x => x.media === 'tv').sort((a, b) => a.title.localeCompare(b.title));
      h += `<div class="block"><h4>Gehört zu Serie</h4><select id="po"><option value="">Keine</option>
        ${series.map(s => `<option value="${esc(s.id)}" ${it.partOf === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></div>`;
    }
    if (it.media === 'tv') {
      const series = [...items.values()].filter(x => x.media === 'tv' && x.id !== it.id).sort((a, b) => a.title.localeCompare(b.title));
      h += `<div class="block"><h4>Fortsetzung von</h4><select id="so"><option value="">Keine</option>
        ${series.map(s => `<option value="${esc(s.id)}" ${it.seqOf === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></div>`;
    }
    h += `<div class="block">${H('persons', 'Mit wem')}<div class="chips">${personChips(it.persons)}</div>
      ${L('tags', 'Wo')}<div class="chips">
      ${allTags().map(t => `<button class="chip ${it.tags.includes(t) ? 'on' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}
      <button class="chip add" data-newtag>+ Neuer Tag</button></div></div>`;
  }

  h += `<div class="block"><h4>Streaming in der Schweiz</h4><div class="prov">${provs}</div>
    ${inList ? `<div class="lbl">Eigene Angabe (überschreibt)</div><input type="text" id="wh" placeholder="z.B. Crunchyroll" value="${esc(it.where || '')}">` : ''}
    ${it.trailer ? `<a class="btn pri" style="display:flex;align-items:center;justify-content:center;gap:8px;margin-top:12px;text-decoration:none" href="https://www.youtube.com/watch?v=${esc(it.trailer)}" target="_blank" rel="noopener">▶ Trailer ansehen</a>` : ''}</div>`;

  const fsug = it.media === 'tv' && inList ? NEWS().list.filter(x => x.type === 'movie' && x.fromId === it.id && !items.has(`movie:${x.tmdbId}`)) : [];
  if (fsug.length) h += `<div class="block"><h4>Filme zur Serie</h4>${fsug.map(x => `<div class="fsug">${poster(x.poster, 'w154')}<div class="t"><b>${esc(x.title)}</b><div class="fine">${x.date ? (x.date > today() ? 'Erscheint ' + fmtDate(x.date) : 'Erschienen ' + x.date.slice(0, 4)) : 'Datum offen'}</div>
    <div class="row2"><button class="btn small pri" data-facc="${esc(x.key)}">Will ich schauen</button><button class="btn small" data-frej="${esc(x.key)}">Ablehnen</button></div></div></div>`).join('')}</div>`;
  if (sequels.length) h += `<div class="block"><h4>Fortsetzungen</h4><div class="films">${sequels.map(f => `<button data-open="${esc(f.id)}">${poster(f.poster, 'w185')}<div>${esc(f.title)}</div>${scoreHtml(f.rating, 16)}</button>`).join('')}</div></div>`;
  if (films.length) h += `<div class="block"><h4>Filme</h4><div class="films">${films.map(f => `<button data-open="${esc(f.id)}">${poster(f.poster, 'w185')}<div>${esc(f.title)}</div>${scoreHtml(f.rating, 16)}</button>`).join('')}</div></div>`;
  if (it.overview) h += `<div class="block"><h4>Handlung</h4><div class="overview">${esc(it.overview)}</div></div>`;
  if (it.cast?.length) h += `<div class="block"><h4>Besetzung</h4><div class="cast">${it.cast.map(c => `<div>${c.p ? `<img loading="lazy" src="${IMG}w185${esc(c.p)}" alt="">` : '<div class="ph"></div>'}<b>${esc(c.n)}</b><div class="fine">${esc(c.c || '')}</div></div>`).join('')}</div></div>`;
  if (inList) h += `<div class="block"><h4>Notiz</h4><textarea id="nt" placeholder="Deine Gedanken…">${esc(it.note || '')}</textarea>
    <button class="btn danger" data-del style="width:100%;margin-top:12px">Aus ĐɆ₲Ʉ₦ löschen</button></div>`;
  return h + '</div>';
}

function bindDetail(el, it, render) {
  const pane = $('.pane', el);
  const inList = items.has(it.id || `${it.media}:${it.tmdbId}`);
  pane.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) { closeSheet(el); openDetail(b.dataset.open); return; }
    if (b.dataset.facc || b.dataset.frej) {
      const N = NEWS(), x = N.list.find(y => y.key === (b.dataset.facc || b.dataset.frej)); if (!x) return;
      b.disabled = true;
      if (b.dataset.facc) { await acceptMovieNews(x); toast('Auf die Watchlist gesetzt'); } else rejectNews(x);
      await saveSettings(); updateBell(); renderView(); render(); return;
    }
    if ('rok' in b.dataset) {
      const m = missing(it);
      if (m.length) { haptic(); toast('Zuerst ergänzen: ' + m.map(k => FIELD[k]).join(', ')); return; }
      it.checked = true; await save(it); sparks(); haptic();
      if (review) { closeSheet(el); review.i++; nextReview(); } else { render(); renderView(); }
      return;
    }
    if ('rnext' in b.dataset) { closeSheet(el); if (review) { review.i++; nextReview(); } return; }
    if ('rstop' in b.dataset) { review = null; closeSheet(el); renderView(); toast('Prüfung pausiert. Weiter mit «Prüfen» unter Gesehen.'); return; }
    if (b.dataset.add) { await addWithStatus(it, b.dataset.add, () => render()); return; }
    if (!inList) return;
    const after = async x => { await save(x); render(); };
    if ('spopen' in b.dataset) {
      spView = spView === it.id ? null : it.id; render();
      if (spView) showSpecials(it, el, render);
      return;
    }
    if (b.dataset.spsee || b.dataset.spskip) {
      const k = b.dataset.spsee ? 'spSeen' : 'spSkip', i = +(b.dataset.spsee || b.dataset.spskip), a = it[k] || [];
      it[k] = a.includes(i) ? a.filter(x => x !== i) : [...a, i];
      haptic(); await save(it); render(); return;
    }
    if ('spnone' in b.dataset || 'spall' in b.dataset) {
      it.spSkip = 'spall' in b.dataset ? [] : [...new Set([...(it.spSkip || []), ...it.spEps.filter(e => spOut(e) && !(it.spSeen || []).includes(e.id)).map(e => e.id)])];
      haptic(); await save(it); render(); return;
    }
    if (b.dataset.status) {
      const s = b.dataset.status;
      if (s === it.status) return;
      if (s === 'seen' || (ACTIVE(s) && missing(it, s).length)) { editForm(it, s, after); return; }
      it.status = s; await save(it); render();
    } else if ('finish' in b.dataset) {
      editForm(it, 'seen', async x => { await after(x); toast('Fertig geschaut, gratuliere!'); });
    } else if (b.dataset.cat) { it.cat = b.dataset.cat; await save(it); render(); }
    else if (b.dataset.rw) { it.rewatch = b.dataset.rw === '1'; await save(it); render(); }
    else if (b.dataset.season) {
      const n = +b.dataset.season;
      const adding = !it.seasonsSeen.includes(n);
      const wasPending = (it.pendingSeasons || []).some(p => p.n === n && !p.re);
      const snap = staleSnap(it);
      if (adding) { dropStale(it); $('#toast').hidden = true; } // Reste von früher nicht übernehmen
      it.seasonsSeen = adding ? [...it.seasonsSeen, n].sort((a, c) => a - c) : it.seasonsSeen.filter(x => x !== n);
      const gone = !adding && dropStale(it);
      if (!adding) repend(it, [n]);
      if (adding) { it.seasonsNone = false; it.pendingSeasons = (it.pendingSeasons || []).filter(p => p.n !== n); markEps(it, n); }
      haptic(); await save(it); render();
      if (adding && it.status !== 'watchlist' && complete(it, n) && (it.sRatings || {})[n] == null) seasonSheet(it, n, { todayDate: wasPending && it.status === 'seen' });
      if (!adding) { syncAgg(it); await save(it); render(); if (gone) toast(`Note und Datum von S${n} gelöscht`, 'Rückgängig', () => { Object.assign(it, snap); after(it); }, 6000); }
    } else if ('dearly' in b.dataset) {
      it.date = it.release; haptic(); await save(it); render();
    } else if (b.dataset.srate) {
      seasonSheet(it, +b.dataset.srate);
    } else if ('drop' in b.dataset) {
      it.dropped = true; it.pendingSeasons = [];
      const N = NEWS(); N.list = N.list.filter(x => x.itemId !== it.id); await saveSettings(); updateBell();
      if (ACTIVE(it.status)) { editForm(it, 'seen', async x => { await after(x); toast('Abgebrochen, zählt jetzt als gesehen'); }); return; }
      await save(it); render(); toast('Du schaust hier nicht weiter');
    } else if ('unreject' in b.dataset) {
      const N = NEWS(), r = rejSeasons(it).filter(n => { const se = it.seasons.find(x => x.n === n); return se && se.date && se.date <= today(); });
      it.dropped = false;
      const keys = r.map(n => `s:${it.tmdbId}:${n}`);
      N.dismissed = N.dismissed.filter(x => !keys.includes(x.key));
      for (const k of keys) if (!N.accepted.includes(k)) N.accepted.push(k);
      it.pendingSeasons = [...(it.pendingSeasons || []).filter(p => p.kind === 'eps' || !r.includes(p.n)), ...r.map(n => ({ n, date: (it.seasons.find(x => x.n === n) || {}).date || null }))];
      await saveSettings(); await save(it); render();
      toast(`${seasonRanges(r)} auf der Watchlist vorgemerkt`);
    } else if ('epsok' in b.dataset) {
      for (const n of it.seasonsSeen) if ((it.epsSeen || {})[n] == null) markEps(it, n);
      it.epsConfirmed = true; haptic(); await save(it); render();
    } else if (b.dataset.epsdone) {
      const n = +b.dataset.epsdone;
      markEps(it, n); it.epsConfirmed = true;
      it.pendingSeasons = (it.pendingSeasons || []).filter(p => !(p.kind === 'eps' && p.n === n));
      haptic(); await save(it); render();
      if (it.status !== 'watchlist') seasonDonePrompt(it, n);
    } else if ('snone' in b.dataset) {
      const snap = staleSnap(it);
      it.seasonsNone = !it.seasonsNone; if (it.seasonsNone) it.seasonsSeen = [];
      const gone = dropStale(it);
      repend(it);
      await save(it); render();
      if (gone) toast('Noten und Daten der Staffeln gelöscht', 'Rückgängig', () => { Object.assign(it, snap); after(it); }, 6000);
    } else if (b.dataset.person) {
      it.persons = togglePerson(it.persons, b.dataset.person);
      await save(it); render();
    } else if (b.dataset.tag) {
      const t = b.dataset.tag;
      it.tags = it.tags.includes(t) ? it.tags.filter(x => x !== t) : [...it.tags, t];
      await save(it); render();
    } else if ('newperson' in b.dataset) {
      const p = (prompt('Name der Person') || '').trim();
      if (!p || p === 'Allein') return;
      if (!S.persons.includes(p)) { S.persons.push(p); await saveSettings(); }
      it.persons = togglePerson(it.persons.filter(x => x !== p), p);
      await save(it); render();
    } else if ('newtag' in b.dataset) {
      const t = (prompt('Name des neuen Tags') || '').trim();
      if (!t) return;
      if (!allTags().includes(t)) { S.tags.push(t); await saveSettings(); }
      if (!it.tags.includes(t)) it.tags.push(t);
      await save(it); render();
    } else if ('del' in b.dataset) {
      const copy = { ...it };
      closeSheet(el);
      await remove(it.id);
      toast(`«${copy.title}» gelöscht`, 'Rückgängig', () => save(copy), 5000);
    }
  };
  const on = (sel, ev, fn) => { const x = $(sel, pane); if (x) x.addEventListener(ev, fn); };
  if (!inList) return;
  if ($('#rt', pane)) bindRating($('#rt', pane), null, async v => { it.rating = v; await save(it); });
  // Erst nach dem Schliessen der Datumsauswahl zeigen, das Feld selbst bleibt unberührt
  const earlyUpd = () => { const h = $('#ddh', pane); if (h) h.innerHTML = earlyHint(it.date, it.release, 'data-dearly'); };
  on('#dd', 'blur', () => setTimeout(earlyUpd, 400));
  on('#du', 'change', async e => { const d = $('#dd', pane); d.disabled = e.target.checked; it.date = e.target.checked ? null : (d.value || today()); if (!e.target.checked && !d.value) d.value = it.date; earlyUpd(); await save(it); });
  on('#dd', 'change', async e => { it.date = e.target.value || null; if (document.activeElement !== e.target) earlyUpd(); await save(it); });
  on('#sd', 'change', async e => { it.startDate = e.target.value || null; await save(it); });
  pane.querySelectorAll('[data-epsin]').forEach(inp => inp.addEventListener('change', async () => {
    const n = +inp.dataset.epsin, tot = airedEps(it, n);
    const v = Math.max(1, Math.min(tot, Math.round(+inp.value || 0)));
    const before = (it.epsSeen || {})[n] ?? tot;
    it.epsSeen = { ...(it.epsSeen || {}), [n]: v };
    for (const m of it.seasonsSeen) if (it.epsSeen[m] == null) markEps(it, m);
    it.epsConfirmed = true;
    const wasPending = (it.pendingSeasons || []).some(p => p.kind === 'eps' && p.n === n);
    if (v >= tot) it.pendingSeasons = (it.pendingSeasons || []).filter(p => !(p.kind === 'eps' && p.n === n));
    else { const N = NEWS(), k = `e:${it.tmdbId}:${n}:${tot}`; if (!N.accepted.includes(k)) N.accepted.push(k); N.list = N.list.filter(x => x.key !== k); await saveSettings(); updateBell(); }
    await save(it); render();
    if (v >= tot && v > before && wasPending && it.status === 'seen') seasonDonePrompt(it, n);
  }));
  on('#spon', 'change', async e => {
    it.spOn = e.target.checked;
    if (it.spOn) it.spKnown = (it.spEps || []).map(x => x.id); // nur ab jetzt neue melden
    haptic(); await save(it); render();
  });
  on('#so', 'change', async e => { it.seqOf = e.target.value || null; await save(it); render(); });
  on('#po', 'change', async e => { it.partOf = e.target.value || null; await save(it); render(); });
  on('#wh', 'change', async e => { it.where = e.target.value.trim(); await save(it); });
  on('#nt', 'change', async e => { it.note = e.target.value; await save(it); });
}

/* ========= Suche ========= */
function openSearch() {
  const el = openSheet(`${bar('Titel suchen')}<div class="body">
    <input type="search" id="q" placeholder="Film, Serie oder Anime…" autocomplete="off" enterkeyhint="search">
    <div id="sr" style="margin-top:12px"></div></div>`);
  const q = $('#q', el), out = $('#sr', el);
  if (!apiKey()) {
    out.innerHTML = `<div class="empty">Zuerst den TMDB-Key unter Einstellungen eintragen.<br><br><button class="btn pri" data-gosettings>Zu den Einstellungen</button></div>`;
    $('[data-gosettings]', el).onclick = () => { closeSheet(el); setTab('settings'); };
    return;
  }
  setTimeout(() => q.focus(), 250);
  let timer, seq = 0;
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const term = q.value.trim(), my = ++seq;
      if (term.length < 2) { out.innerHTML = ''; return; }
      out.innerHTML = '<div class="fine">Suche…</div>';
      try {
        const r = await tmdb('/search/multi', { query: term, include_adult: 'false' });
        if (my !== seq) return;
        const res = (r.results || []).filter(x => x.media_type === 'movie' || x.media_type === 'tv').slice(0, 20);
        out.innerHTML = res.length ? res.map((x, i) => {
          const inL = items.get(`${x.media_type}:${x.id}`);
          return `<button class="res" data-i="${i}">${poster(x.poster_path, 'w92')}<div class="t"><b>${esc(x.title || x.name)}</b>
            <div class="fine">${esc((x.release_date || x.first_air_date || '').slice(0, 4))} · ${x.media_type === 'movie' ? 'Film' : 'Serie'}${(x.genre_ids || []).includes(16) ? ' · Animation' : ''}</div>
            ${inL ? `<span class="badge or">${STATUS[inL.status]}</span>` : ''}</div></button>`;
        }).join('') : '<div class="empty">Nichts gefunden.</div>';
        out.onclick = e => {
          const b = e.target.closest('[data-i]');
          if (!b) return;
          const x = res[+b.dataset.i];
          openDetail({ media: x.media_type, tmdbId: x.id, title: x.title || x.name, year: (x.release_date || x.first_air_date || '').slice(0, 4), poster: x.poster_path, backdrop: x.backdrop_path, overview: x.overview, animeGuess: (x.genre_ids || []).includes(16) });
        };
      } catch (err) {
        out.innerHTML = `<div class="empty">${err.message === 'badkey' ? 'Der TMDB-Key ist ungültig. Bitte in den Einstellungen prüfen.' : 'Suche fehlgeschlagen. Bist du online?'}</div>`;
      }
    }, 350);
  });
}

/* ========= Listen ========= */
function rowHtml(it, extra = '') {
  const parent = items.get(it.partOf || it.seqOf);
  const sub = [it.year, typeLabel(it), it.status === 'seen' ? (it.date ? fmtDate(it.date) : 'Datum unbekannt') : ''].filter(Boolean).join(' · ');
  const pr = it.status !== 'watchlist' ? progress(it) : null;
  const inc = missing(it).length > 0;
  const rj = rejSeasons(it);
  return `<div class="rowwrap"><div class="row cat-${it.cat === 'anime' ? 'anime' : 'normal'} ${pr ? 'hp' : ''}" data-id="${esc(it.id)}">${poster(it.poster, 'w154')}
    <div class="t"><b>${esc(it.title)}${inc ? '<i class="dot" title="Unvollständig"></i>' : ''}</b><span>${esc(sub)}</span>
    ${parent ? `<span class="badge or" data-open="${esc(parent.id)}">${esc(parent.title)}</span>` : ''}
    ${pr && pr.label ? `<span class="badge">${esc(pr.label)}</span>` : ''}
    ${it.dropped ? `<span class="badge rej">Abgebrochen${it.seasonsSeen?.length ? ' nach S' + Math.max(...it.seasonsSeen) : ''}</span>` : rj.length ? `<span class="badge rej">${esc(seasonRanges(rj))} abgelehnt</span>` : ''}
    ${it.rewatch ? '<span class="badge">Rewatch</span>' : ''}${extra}
    </div>
    ${it.status === 'seen' && it.rating != null ? `<div class="score">${scoreHtml(it.rating, 22)}</div>` : ''}
    ${pr ? `<div class="prog"><i style="width:${pr.pct}%"></i></div>${pr.all ? '<span class="okc">✓</span>' : ''}` : ''}</div></div>`;
}
function tileHtml(it) {
  const pr = progress(it), inc = missing(it).length > 0;
  return `<div class="tile cat-${it.cat === 'anime' ? 'anime' : 'normal'}" data-id="${esc(it.id)}"><div class="tp">${poster(it.poster, 'w342')}
    ${it.rating != null ? `<div class="tsc">${scoreHtml(it.rating, 18)}</div>` : ''}
    ${inc ? '<i class="dot tdot"></i>' : pr && pr.all ? '<span class="okc tok">✓</span>' : ''}
    ${pr ? `<div class="tprog"><i style="width:${pr.pct}%"></i></div>` : ''}</div>
    <b>${esc(it.title)}</b></div>`;
}
function nextLabel(it) {
  if (it.media === 'movie') return 'Film weiterschauen';
  const pr = progress(it);
  if (!pr) return 'Weiterschauen';
  if (pr.newEps?.length) { const x = pr.newEps[0]; return `Weiter bei Staffel ${x.n}, Folge ${x.total - x.count + 1}`; }
  if (pr.next) return `Weiter bei Staffel ${pr.next}, Folge 1`;
  if (pr.spLeft) return 'Weiter bei den Specials';
  return pr.all ? 'Auf dem neuesten Stand' : 'Weiterschauen';
}
function wcardHtml(it, extra = '') {
  const pr = progress(it), inc = missing(it).length > 0;
  const bg = it.backdrop ? IMG + 'w780' + it.backdrop : it.poster ? IMG + 'w342' + it.poster : '';
  return `<div class="wcard cat-${it.cat === 'anime' ? 'anime' : 'normal'}" data-id="${esc(it.id)}"><div class="wbg" style="background-image:url('${esc(bg)}')"></div>
    <div class="win"><b>${esc(it.title)}${inc ? '<i class="dot"></i>' : ''}</b><span class="wnext">${esc(nextLabel(it))}</span>
    <div class="wb">${pr && pr.label ? `<span class="badge">${esc(pr.label)}</span>` : ''}${extra}</div>
    <div class="wprog"><i style="width:${pr ? pr.pct : 0}%"></i></div></div></div>`;
}
function segHtml(key, val, opts, cls = '') {
  return `<div class="seg ${cls}">${opts.map(([v, l]) => `<button data-seg="${key}" data-v="${v}" class="${val === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}
function backupBanner() {
  if (items.size < 5) return '';
  const days = S.lastBackup ? (Date.now() - S.lastBackup) / 864e5 : Infinity;
  if (days < 7) return '';
  return `<div class="banner"><span>${S.lastBackup ? `Letztes Backup vor ${Math.floor(days)} Tagen.` : 'Noch kein Backup gemacht.'}</span><button class="btn small pri" data-backup>Jetzt sichern</button></div>`;
}

function seenFiltered() {
  const f = ui.seen;
  return [...items.values()].filter(i => i.status === 'seen'
    && (f.cat === 'all' || i.cat === f.cat) && (f.type === 'all' || i.media === f.type)
    && (!f.q || norm(i.title + ' ' + (i.original || '')).includes(norm(f.q)))
    && (!f.genre || (i.genres || []).includes(f.genre)) && (!f.person || i.persons.includes(f.person))
    && (i.rating == null || (i.rating >= f.min && i.rating <= f.max)) && (!f.inc || missing(i).length > 0));
}
function seenListHtml() {
  const f = ui.seen, list = seenFiltered();
  const L = arr => f.view === 'grid' ? `<div class="tiles">${arr.map(tileHtml).join('')}</div>` : `<div class="list">${arr.map(i => rowHtml(i)).join('')}</div>`;
  const byTitle = (a, b) => a.title.localeCompare(b.title);
  if (!list.length) return `<div class="empty">${items.size ? 'Keine Treffer.' : 'Noch nichts gesehen erfasst.<br>Tippe auf + und such deinen ersten Titel.'}</div>`;
  if (f.sort === 'date') {
    const dated = list.filter(i => i.date).sort((a, b) => b.date.localeCompare(a.date) || b.updated - a.updated);
    const und = list.filter(i => !i.date).sort(byTitle);
    let h = '';
    if (dated.length) h += `<h2 class="sec">Mit Datum <small>${dated.length}</small></h2>${L(dated)}`;
    if (und.length) h += `<h2 class="sec">Datum unbekannt <small>${und.length}</small></h2>${L(und)}`;
    return h;
  }
  const sorters = { rating: (a, b) => (b.rating ?? 0) - (a.rating ?? 0) || byTitle(a, b), title: byTitle, year: (a, b) => (b.year || '').localeCompare(a.year || '') || byTitle(a, b) };
  list.sort(sorters[f.sort]);
  return `<h2 class="sec">Gesehen <small>${list.length}</small></h2>${L(list)}`;
}
function renderSeen() {
  const f = ui.seen;
  const nf = (f.genre ? 1 : 0) + (f.person ? 1 : 0) + (f.min > 0.5 || f.max < 10 ? 1 : 0);
  const N = NEWS(), lastU = N.last ? new Date(N.last).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'noch nie';
  return backupBanner() + `<div class="refresh"><span>Zuletzt aktualisiert: ${esc(lastU)}</span><span class="rbtns">${(() => { const n = needsReview().length; return n ? `<button class="btn small pri" data-review>Prüfen (${n})</button>` : ''; })()}<button class="btn small" data-refresh>${checking ? 'Aktualisiere…' : '↻ Aktualisieren'}</button></span></div>` + segHtml('cat', f.cat, [['all', 'Alle'], ['anime', 'Anime'], ['normal', 'Normal']])
    + segHtml('type', f.type, [['all', 'Alle'], ['movie', 'Filme'], ['tv', 'Serien']], 'blue')
    + `<div class="ctrl"><input type="search" id="sq" placeholder="In Gesehen suchen" value="${esc(f.q)}">
       <select id="ss"><option value="date">Neueste zuerst</option><option value="rating">Beste Bewertung</option><option value="title">Titel A–Z</option><option value="year">Erscheinungsjahr</option></select>
       <button class="btn" data-filter>Filter${nf ? ` (${nf})` : ''}</button>
       <button class="btn vbtn" data-view aria-label="Ansicht wechseln">${f.view === 'grid' ? '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>' : '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>'}</button>
       <button class="btn ${f.inc ? 'pri' : ''}" data-inc>Unvollständig${(() => { const n = [...items.values()].filter(i => i.status === 'seen' && missing(i).length).length; return n ? ` (${n})` : ''; })()}</button></div><div id="seenList">${seenListHtml()}</div>`;
}

/* Demnächst: vorgemerkte Staffeln und Filme, die noch nicht erschienen sind */
function upcoming(i) {
  if (i.media === 'tv') {
    const pend = pendingOpen(i).filter(p => p.kind !== 'eps');
    if (pend.length) {
      const info = pend.map(p => { const s = (i.seasons || []).find(x => x.n === p.n); return { n: p.n, out: s ? outSeason(s) : !!(p.date && p.date <= today()), date: (s && s.date) || p.date || null }; });
      if (info.some(x => x.out)) return null;
      const d = info.map(x => x.date).filter(Boolean).sort()[0] || null;
      return { date: d, what: info.map(x => 'S' + x.n).join(', ') };
    }
    if (i.status === 'watchlist') {
      const ss = i.seasons || [];
      const sd = ss.map(x => x.date).filter(Boolean).sort()[0] || null;
      const notYet = ['Planned', 'In Production', 'Pilot'].includes(i.tvStatus) || (i.release && i.release > today()) || !ss.some(outSeason) || (!i.year && !ss.some(x => x.date));
      if (notYet && !(sd && sd <= today())) {
        const d = [sd, i.release].filter(x => x && x > today()).sort()[0] || null;
        return { date: d, what: 'Start' };
      }
    }
    return null;
  }
  if (i.status !== 'watchlist') return null;
  if (i.release) return i.release > today() ? { date: i.release, what: 'Film' } : null;
  return !i.year || +i.year > +today().slice(0, 4) ? { date: null, what: 'Film' } : null;
}
function upBadge(u) {
  if (!u.date) return `<span class="badge or">${u.what} · Datum offen</span>`;
  const days = Math.round((new Date(u.date) - new Date(today())) / 864e5);
  return `<span class="badge or">${u.what} · ab ${fmtDate(u.date)}</span>${days <= 60 ? `<span class="badge">in ${days} Tag${days === 1 ? '' : 'en'}</span>` : ''}`;
}
function renderWatch() {
  const f = ui.watch;
  const match = i => (f.cat === 'all' || i.cat === f.cat) && (!f.tag || i.tags.includes(f.tag)) && (!f.person || i.persons.includes(f.person)) && (!f.avail || available(i));
  const all = [...items.values()].filter(match).sort((a, b) => b.added - a.added);
  const extra = i => {
    const p = i.where ? [i.where] : (i.providers || []);
    return p.slice(0, 3).map(x => `<span class="badge ${isActive(x) ? 'ok' : ''}">${esc(x)}</span>`).join('') + i.tags.map(t => `<span class="badge or">${esc(t)}</span>`).join('');
  };
  const annExtra = i => announced(i).filter(s => !pendingOpen(i).some(p => p.n === s.n)).map(s => `<span class="badge or">${annText(s)}</span>`).join('');
  const pendExtra = i => pendingOpen(i).map(p => {
    if (p.kind === 'eps') { const ne = newEps(i).find(x => x.n === p.n); return `<span class="badge ok">S${p.n} · ${ne ? ne.count : p.count} neue Folgen</span>`; }
    const soon = !p.date || p.date > today();
    return `<span class="badge ${soon ? 'or' : 'ok'}">S${p.n} · ${p.date ? (soon ? 'Ab ' + fmtDate(p.date) : 'Jetzt verfügbar') : 'Datum offen'}</span>`;
  }).join('');
  const sec = (title, arr, ex = extra) => arr.length ? `<h2 class="sec">${title} <small>${arr.length}</small></h2><div class="list">${arr.map(i => rowHtml(i, ex(i))).join('')}</div>` : '';
  const persons = [...new Set(['Allein', ...S.persons, ...[...items.values()].flatMap(i => i.persons)])];
  let h = segHtml('wcat', f.cat, [['all', 'Alle'], ['anime', 'Anime'], ['normal', 'Normal']])
    + `<div class="chips" style="margin:8px 0">${allTags().map(t => `<button class="chip ${f.tag === t ? 'on' : ''}" data-wtag="${esc(t)}">${esc(t)}</button>`).join('')}
      <button class="chip ${f.avail ? 'on' : ''}" data-avail style="${f.avail ? '' : 'border-color:rgba(51,209,122,.5)'}">Jetzt verfügbar</button></div>
      <div class="ctrl"><select id="wp"><option value="">Alle Personen</option>${persons.map(p => `<option ${f.person === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>`;
  const up = new Map(all.map(i => [i, upcoming(i)]).filter(([, u]) => u));
  const later = [...up.keys()].filter(i => i.status === 'watchlist' || !ACTIVE(i.status)).sort((a, b) => (up.get(a).date || '9999').localeCompare(up.get(b).date || '9999') || a.title.localeCompare(b.title));
  const body = sec('Rewatch', all.filter(i => i.status === 'seen' && i.rewatch && !pendingOpen(i).length))
    + sec('Filme', all.filter(i => i.status === 'watchlist' && i.media === 'movie' && !up.has(i)))
    + sec('Serien', all.filter(i => i.media === 'tv' && !up.has(i) && (i.status === 'watchlist' || (!ACTIVE(i.status) && pendingOpen(i).length))), i => pendExtra(i) + annExtra(i) + extra(i))
    + sec('Demnächst', later, i => upBadge(up.get(i)) + extra(i));
  return h + (body || `<div class="empty">Deine Watchlist ist leer.<br>Tippe auf + und merk dir einen Titel.</div>`);
}

/* ========= Filmreihen ========= */
// Teile einer Reihe allen Filmen dieser Reihe in der Liste zuweisen
function applyColl(cid, c) {
  const parts = (c.parts || []).filter(p => p.release_date && p.release_date <= today()).sort((a, b) => a.release_date.localeCompare(b.release_date)).map(p => p.id);
  for (const m of items.values()) if (m.media === 'movie' && m.collection?.id === cid) { m.collParts = parts; DB.put('items', m); }
}
// Einmalig für alle Filme: Reihe ermitteln (auch Watchlist), fehlende Reihen-Teile laden
async function syncCollections() {
  if (!apiKey() || navigator.onLine === false) return;
  const need = [...items.values()].filter(i => i.media === 'movie' && !i.collChecked);
  await pool(need, 4, async it => {
    if (!it.collection) Object.assign(it, fromDetails(await details('movie', it.tmdbId), 'movie'));
    it.collChecked = true;
    await DB.put('items', it);
  });
  const ids = new Set([...items.values()].filter(i => i.media === 'movie' && i.collection && !i.collParts).map(i => i.collection.id));
  await pool([...ids], 3, async cid => applyColl(cid, await tmdb(`/collection/${cid}`)));
  if (need.length || ids.size) renderView();
}

/* ========= Neuigkeiten (neue Staffeln, Fortsetzungen) ========= */
let checking = false;
const NEWS = () => (S.news = S.news || { list: [], since: null, last: 0, dismissed: [], accepted: [] });
async function pool(arr, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < arr.length) { const x = arr[i++]; try { await fn(x); } catch (e) {} } }));
}
/* Watchlist: merken, auf welchen Diensten ein Titel läuft, und neue eigene Abos melden.
   provSeen = { Dienst: zuletzt gesehen am }. Der erste Abgleich ist still. Verschwindet ein Dienst
   nur kurz aus den TMDB-Daten (unter 14 Tagen), gibt es keine zweite Meldung. */
function newStreams(it) {
  const old = it.provSeen, now = Date.now(), out = [];
  const list = (it.providers || []).filter(p => !/channel/i.test(p)); // «… Amazon Channel» ist ein eigenes Abo
  if (old) for (const p of list) if (isActive(p) && !(old[p] && now - old[p] < 14 * 864e5)) out.push(p);
  it.provSeen = { ...(old || {}), ...Object.fromEntries(list.map(p => [p, now])) };
  return it.status === 'watchlist' && !(it.where && isActive(it.where)) ? out : [];
}
// Streaming- und Staffel-Meldungen der Watchlist verfallen, wenn der Titel nicht mehr auf der Watchlist ist
function purgeStreams() {
  const N = NEWS();
  N.list = N.list.filter(x => {
    const it = items.get(x.itemId);
    if (x.type === 'stream' || x.type === 'wseason') return it?.status === 'watchlist';
    if (x.type === 'special') return !!it && it.spOn && !it.dropped;
    return true;
  });
}
function updateBell() {
  purgeStreams();
  const n = NEWS().list.length, c = $('#bellN');
  c.textContent = n > 99 ? '99+' : n;
  c.hidden = !n;
  $('#bell').classList.toggle('busy', checking);
}
/* Filme zu einer Serie auf TMDB suchen (Titel beginnt mit dem Seriennamen; bei Anime nur Animationsfilme) */
async function seriesFilms(it) {
  const full = norm(it.title), short = norm(String(it.title).split(/[:\-–(]/)[0]);
  const useShort = short.length >= 4 && short !== full;
  const res = await tmdb('/search/movie', { query: useShort ? short : full });
  const y0 = +(it.year || 0);
  return (res.results || []).filter(m => {
    const t = norm(m.title), o = norm(m.original_title);
    const anim = (m.genre_ids || []).includes(16);
    if (it.cat === 'anime' && !anim) return false;
    if (!m.release_date || (y0 && +m.release_date.slice(0, 4) < y0 - 1)) return false;
    if (t.startsWith(full) || (it.original && o.startsWith(norm(it.original)))) return true;
    return useShort && anim && t.startsWith(short + ' ');
  }).map(m => ({ id: m.id, title: m.title, date: m.release_date, poster: m.poster_path || null }));
}
async function checkNews(manual) {
  if (checking || !apiKey()) return;
  checking = true; updateBell();
  const N = NEWS();
  if (!N.since) N.since = today();
  N.list = N.list.filter(x => !(x.type === 'movie' && items.has(`movie:${x.tmdbId}`)));
  const known = new Set([...N.list.map(x => x.key), ...N.dismissed.map(x => x.key), ...N.accepted]);
  const targets = [...items.values()]; // auch die Watchlist: Streaming und Startdaten aktuell halten
  const cols = new Map(), found = [];
  // Nicht erreichbar zählt als Fehler, ein auf TMDB gelöschter Titel (404) nicht
  let reached = 0, fails = 0;
  const net = p => p.then(r => { reached++; return r; }, e => { if (e.message === 'http 404') reached++; else fails++; throw e; });
  await pool(targets, 4, async it => {
    const fresh = fromDetails(await net(details(it.media, it.tmdbId)), it.media);
    if (items.get(it.id) !== it) return; // inzwischen gelöscht
    await hydrate(it, fresh);
    if (items.get(it.id) !== it) return;
    const streams = newStreams(it);
    await DB.put('items', it);
    if (streams.length) {
      const key = `p:${it.id}`;
      N.list = N.list.filter(x => x.key !== key);
      found.push({ key, type: 'stream', itemId: it.id, on: streams, title: it.title, poster: it.poster, backlog: false, released: true });
    }
    if (it.spOn && !it.dropped) {
      try {
        await loadSpecials(it, net);
        const kn = it.spKnown || [], neu = it.spEps.filter(e => !kn.includes(e.id));
        if (neu.length) {
          const key = `x:${it.id}`, old = N.list.find(x => x.key === key);
          N.list = N.list.filter(x => x !== old);
          found.push({ key, type: 'special', itemId: it.id, eps: [...(old?.eps || []), ...neu.map(e => ({ n: e.n, d: e.d }))], title: it.title, poster: it.poster, backlog: false });
        }
        it.spKnown = [...new Set([...kn, ...it.spEps.map(e => e.id)])];
        await DB.put('items', it);
      } catch (e) {}
    }
    if (it.status === 'watchlist') {
      // Neue Staffeln melden: angekündigte, oder seit dem Hinzufügen erschienene
      const added = it.added ? new Date(it.added).toISOString().slice(0, 10) : today();
      const fresh2 = [...announced(it), ...(it.media === 'tv' ? it.seasons || [] : []).filter(s => s.n > 1 && outSeason(s) && s.date && s.date >= N.since && s.date > added)];
      for (const s of fresh2) {
        const key = `w:${it.tmdbId}:${s.n}`; // eigener Schlüssel: sobald die Serie läuft, kommt die normale Meldung
        if (known.has(key)) continue;
        known.add(key); N.accepted.push(key);
        found.push({ key, type: 'wseason', itemId: it.id, n: s.n, date: s.date || null, title: it.title, poster: s.poster || it.poster, backlog: false });
      }
      return;
    }
    if (it.media === 'tv' && !it.dropped) {
      let base = false;
      for (const n of it.seasonsSeen || []) if ((it.epsSeen || {})[n] == null && (it.seasons || []).some(x => x.n === n)) { markEps(it, n); base = true; }
      if (base) await DB.put('items', it);
      for (const x of newEps(it)) {
        if ((it.pendingSeasons || []).some(p => p.kind === 'eps' && p.n === x.n)) continue;
        const key = `e:${it.tmdbId}:${x.n}:${x.total}`;
        if (known.has(key)) continue;
        known.add(key);
        found.push({ key, type: 'episodes', itemId: it.id, n: x.n, count: x.count, date: it.lastEp?.s === x.n ? null : null, title: it.title, poster: it.poster, backlog: false, paused: null, released: true });
      }
      for (const s of it.seasons || []) {
        if (it.seasonsSeen.includes(s.n) || pendingOpen(it).some(p => p.n === s.n)) continue;
        const released = outSeason(s);
        const backlog = released && (!s.date || s.date < N.since);
        if (backlog && ACTIVE(it.status)) continue;
        const key = `s:${it.tmdbId}:${s.n}`;
        if (known.has(key)) continue;
        known.add(key);
        const last = Math.max(0, ...(it.seasonsSeen || []));
        found.push({ key, type: 'season', itemId: it.id, n: s.n, date: s.date || null, title: it.title, poster: s.poster || it.poster, backlog, paused: it.status === 'paused' ? last : null });
      }
      if (manual || !it.filmsAt || Date.now() - it.filmsAt > 6 * 864e5) {
        try { it.filmSug = await seriesFilms(it); it.filmsAt = Date.now(); await DB.put('items', it); } catch (e) {}
      }
      for (const m of it.filmSug || []) {
        if (items.has(`movie:${m.id}`)) continue;
        const key = `m:${m.id}`;
        if (known.has(key)) continue;
        known.add(key);
        const released = m.date <= today();
        found.push({ key, type: 'movie', tmdbId: m.id, fromId: it.id, date: m.date, title: m.title, poster: m.poster, backlog: released && m.date < N.since, series: null });
      }
    } else if (it.collection) {
      if (!cols.has(it.collection.id)) cols.set(it.collection.id, net(tmdb(`/collection/${it.collection.id}`)));
      const col = await cols.get(it.collection.id);
      applyColl(it.collection.id, col);
      for (const p of col.parts || []) {
        if (items.has(`movie:${p.id}`)) continue;
        const key = `m:${p.id}`;
        if (known.has(key)) continue;
        known.add(key);
        const released = !!p.release_date && p.release_date <= today();
        found.push({ key, type: 'movie', tmdbId: p.id, fromId: it.id, date: p.release_date || null, title: p.title, poster: p.poster_path || null, backlog: released && p.release_date < N.since, series: col.name });
      }
    }
  });
  N.list.push(...found);
  if (!fails) N.last = Date.now(); // sonst beim nächsten Start nochmals prüfen
  checking = false;
  await saveSettings();
  updateBell();
  renderView();
  const open = stack.find(s => s._news); if (open) open._news();
  const offline = navigator.onLine === false;
  if (manual && !reached && (fails || offline)) toast(offline ? 'Keine Internetverbindung' : 'TMDB nicht erreichbar. Bitte später nochmals versuchen.');
  else if (manual && fails && !found.length) toast('Nicht alle Titel konnten geprüft werden. Bitte später nochmals versuchen.');
  else if (manual) toast(found.length ? `${found.length} Neuigkeit${found.length > 1 ? 'en' : ''} gefunden` : 'Nichts Neues gefunden');
}
const newsLabel = x => x.type === 'stream' ? `${x.title}: neu auf ${x.on.join(', ')}` : x.type === 'season' || x.type === 'wseason' ? `${x.title}: Staffel ${x.n}` : x.type === 'special' ? `${x.title}: Specials` : x.type === 'episodes' ? `${x.title}: neue Folgen in Staffel ${x.n}` : x.title;
const dismissEntry = x => ({ key: x.key, label: newsLabel(x), group: x.type === 'movie' ? (items.get(x.fromId)?.title || x.title) : x.title, poster: x.poster || null, when: Date.now() });
function rejectNews(x) { const N = NEWS(); N.dismissed.push(dismissEntry(x)); N.list = N.list.filter(y => y !== x); }
async function acceptMovieNews(x) {
  const src = items.get(x.fromId);
  let base;
  try { base = fromDetails(await details('movie', x.tmdbId), 'movie'); }
  catch (err) { base = { media: 'movie', tmdbId: x.tmdbId, title: x.title, year: (x.date || '').slice(0, 4), poster: x.poster, genres: [], seasons: [], cast: [], providers: [] }; }
  const it = newItem(base, 'watchlist');
  if (!it.release && x.date) it.release = x.date;
  if (src) { it.cat = src.cat; if (src.media === 'tv') it.partOf = src.id; else it.seqOf = src.id; }
  await save(it);
  const N = NEWS(); N.accepted.push(x.key); N.list = N.list.filter(y => y !== x);
}
// Staffeln ohne TMDB-Datum, die längst gelaufen sind, nicht als «angekündigt» führen
function fixSeasonNews(x) {
  if (x.type !== 'season' || x.released) return;
  const si = items.get(x.itemId), ss = si && (si.seasons || []).find(y => y.n === x.n);
  if (ss && outSeason(ss)) { x.released = true; x.backlog = !ss.date || ss.date < (NEWS().since || today()); }
}
function newsCard(x) {
  if (['stream', 'wseason', 'special'].includes(x.type)) {
    let head = x.title, tag, ok = true, sub = 'Von deiner Watchlist';
    if (x.type === 'stream') tag = 'Jetzt auf ' + x.on.join(' und ');
    else if (x.type === 'wseason') { head += `: Staffel ${x.n}`; ok = !!x.date && x.date <= today(); tag = ok ? `Jetzt verfügbar seit ${fmtDate(x.date)}` : x.date ? `Angekündigt: ${fmtDate(x.date)}` : 'Angekündigt, Datum offen'; }
    else {
      const d = x.eps.map(e => e.d).filter(Boolean).sort()[0]; ok = !!d && d <= today();
      head += x.eps.length > 1 ? `: ${x.eps.length} neue Specials` : ': neues Special';
      tag = ok ? 'Jetzt verfügbar' : d ? `Angekündigt: ${fmtDate(d)}` : 'Angekündigt, Datum offen';
      sub = x.eps.slice(0, 3).map(e => e.n).join(' · ') + (x.eps.length > 3 ? ` und ${x.eps.length - 3} weitere` : '');
    }
    return `<div class="ncard">${poster(x.poster, 'w154')}<div class="t"><b>${esc(head)}</b>
    <span class="badge ${ok ? 'ok' : 'or'}">${esc(tag)}</span><div class="fine">${esc(sub)}</div>
    <div class="row2" style="margin-top:8px"><button class="btn small pri" data-nopen="${esc(x.key)}">Ansehen</button><button class="btn small" data-nok="${esc(x.key)}">OK</button></div></div></div>`;
  }
  const soon = !x.released && (!x.date || x.date > today());
  const when = x.released ? (x.backlog && !x.date ? 'Schon erschienen' : 'Jetzt verfügbar') : x.date ? (soon ? `Angekündigt: ${fmtDate(x.date)}` : (x.backlog ? `Erschienen ${x.date.slice(0, 4)}` : `Jetzt verfügbar seit ${fmtDate(x.date)}`)) : 'Angekündigt, Datum offen';
  const head = x.type === 'season' ? `${esc(x.title)}: Staffel ${x.n}` : x.type === 'episodes' ? `${esc(x.title)}: ${x.count} neue Folge${x.count > 1 ? 'n' : ''} in Staffel ${x.n}` : esc(x.title);
  const fs = x.type === 'movie' && items.get(x.fromId);
  const from = fs ? (fs.media === 'tv' ? `Film zur Serie «${esc(fs.title)}»` : `Fortsetzung zu «${esc(fs.title)}»`) : '';
  return `<div class="ncard">${poster(x.poster, 'w154')}<div class="t"><b>${head}</b>
    <span class="badge ${soon ? 'or' : 'ok'}">${esc(when)}</span>
    ${from ? `<div class="fine">${from}</div>` : ''}
    ${x.paused != null ? `<div class="fine" style="color:var(--or2)">Du hast nach ${x.paused ? 'S' + x.paused : 'dem Anfang'} aufgehört</div>` : ''}
    <div class="row2" style="margin-top:8px"><button class="btn small pri" data-acc="${esc(x.key)}">Will ich schauen</button><button class="btn small" data-rej="${esc(x.key)}">Ablehnen</button></div></div></div>`;
}
function openNews() {
  const el = openSheet('');
  const render = () => {
    purgeStreams();
    const N = NEWS();
    N.list.forEach(fixSeasonNews);
    const fresh = N.list.filter(x => !x.backlog), back = N.list.filter(x => x.backlog);
    const last = N.last ? new Date(N.last).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' }) : 'noch nie';
    $('.pane', el).innerHTML = `${bar('Neuigkeiten')}<div class="body">
      <div class="row2"><span class="fine">Zuletzt aktualisiert: ${esc(last)}</span><button class="btn small" data-check style="flex:none">${checking ? 'Aktualisiere…' : '↻ Aktualisieren'}</button></div>
      ${fresh.length ? `<h2 class="sec">Neu <small>${fresh.length}</small></h2>${fresh.map(newsCard).join('')}` : ''}
      ${back.length ? `<h2 class="sec">Schon erschienen, noch nicht gesehen <small>${back.length}</small></h2>
        <button class="btn small" data-rejall style="margin-bottom:8px">Alle in diesem Block ablehnen</button>${back.map(newsCard).join('')}` : ''}
      ${!N.list.length ? `<div class="empty">${checking ? 'Prüfe deine Titel auf TMDB…' : 'Nichts Neues. Sobald eine Staffel oder Fortsetzung erscheint oder ein Titel deiner Watchlist auf einem deiner Abos startet, siehst du es hier.'}</div>` : ''}</div>`;
  };
  el._news = render;
  render();
  $('.pane', el).onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const N = NEWS();
    if ('check' in b.dataset) { b.textContent = 'Aktualisiere…'; await checkNews(true); render(); return; }
    if (b.dataset.nopen || b.dataset.nok) {
      const x = N.list.find(y => y.key === (b.dataset.nopen || b.dataset.nok)); if (!x) return;
      N.list = N.list.filter(y => y !== x);
      if (b.dataset.nopen) openDetail(x.itemId, x.type === 'special');
    } else if ('rejall' in b.dataset) {
      const back = N.list.filter(x => x.backlog);
      if (!confirm(`${back.length} Einträge ablehnen?`)) return;
      N.dismissed.push(...back.map(dismissEntry));
      N.list = N.list.filter(x => !x.backlog);
    } else if (b.dataset.rej) {
      const x = N.list.find(y => y.key === b.dataset.rej); if (!x) return;
      N.dismissed.push(dismissEntry(x));
      N.list = N.list.filter(y => y !== x);
    } else if (b.dataset.acc) {
      const x = N.list.find(y => y.key === b.dataset.acc); if (!x) return;
      b.disabled = true;
      if (x.type === 'episodes') {
        const it = items.get(x.itemId);
        if (it) { it.pendingSeasons = [...(it.pendingSeasons || []).filter(p => !(p.kind === 'eps' && p.n === x.n)), { n: x.n, kind: 'eps', count: x.count }]; await save(it); }
      } else if (x.type === 'season') {
        const it = items.get(x.itemId);
        if (it) { it.pendingSeasons = [...(it.pendingSeasons || []).filter(p => p.n !== x.n), { n: x.n, date: x.date }]; await save(it); }
      } else { await acceptMovieNews(x); toast('Auf die Watchlist gesetzt'); await saveSettings(); updateBell(); renderView(); render(); return; }
      N.accepted.push(x.key);
      N.list = N.list.filter(y => y !== x);
      toast('Auf die Watchlist gesetzt');
    } else return;
    await saveSettings(); updateBell(); renderView(); render();
  };
}

/* ========= Statistik ========= */
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
function minutesOf(it) {
  if (it.media === 'movie') return it.runtime || 0;
  const per = it.epRuntime || 24;
  const seasons = it.seasons || [];
  let pick = it.seasonsSeen && it.seasonsSeen.length ? seasons.filter(s => it.seasonsSeen.includes(s.n)) : (it.status === 'seen' ? seasons : []);
  return pick.reduce((a, s) => a + (s.eps || 0), 0) * per;
}
const countBy = (arr, fn) => { const m = new Map(); for (const x of arr) for (const k of [].concat(fn(x) || [])) m.set(k, (m.get(k) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
function bars(rows, opts = {}) {
  if (!rows.length) return '<div class="fine">Noch keine Daten.</div>';
  const max = Math.max(...rows.map(r => r[1]), 1);
  return `<div class="bars">${rows.map(([l, v]) => `<div class="bar-row"><span class="bl">${esc(l)}</span><span class="bt"><i style="width:${(v / max) * 100}%;${opts.blue ? 'background:linear-gradient(90deg,#2563eb,var(--bl))' : ''}"></i></span><b>${v}</b></div>`).join('')}</div>`;
}
function cols(rows) {
  const max = Math.max(...rows.map(r => r[1]), 1);
  return `<div class="cols">${rows.map(([l, v]) => `<div><b>${v || ''}</b><i style="height:${(v / max) * 100}%"></i><span>${esc(l)}</span></div>`).join('')}</div>`;
}
function split(a, la, b, lb) {
  const t = a + b || 1;
  return `<div class="split"><i style="width:${(a / t) * 100}%"></i></div><div class="split-l"><span><b style="color:var(--or)">${a}</b> ${esc(la)} (${Math.round(a / t * 100)}%)</span><span>${esc(lb)} <b style="color:var(--bl)">${b}</b></span></div>`;
}
const fmtHours = m => m >= 60 ? `${Math.round(m / 60).toLocaleString('de-CH')} h` : `${m} min`;
let statYear = 'all';
function renderCurrent() {
  const f = ui.current;
  const all = [...items.values()].filter(i => ACTIVE(i.status) && (f.cat === 'all' || i.cat === f.cat) && (!f.person || i.persons.includes(f.person))).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const persons = [...new Set(['Allein', ...S.persons, ...[...items.values()].flatMap(i => i.persons)])];
  const ex = i => (i.media === 'tv' ? pendingOpen(i).map(p => `<span class="badge ok">S${p.n}${p.kind === 'eps' ? ' · neue Folgen' : ''}</span>`).join('') : '') + i.tags.map(t => `<span class="badge or">${esc(t)}</span>`).join('');
  const sec = (title, arr) => arr.length ? `<h2 class="sec">${title} <small>${arr.length}</small></h2><div class="wlist">${arr.map(i => wcardHtml(i, ex(i))).join('')}</div>` : '';
  const body = sec('Am Schauen', all.filter(i => i.status === 'watching')) + sec('Unterbrochen', all.filter(i => i.status === 'paused'));
  return segHtml('xcat', f.cat, [['all', 'Alle'], ['anime', 'Anime'], ['normal', 'Normal']])
    + `<div class="ctrl"><select id="xp"><option value="">Alle Personen</option>${persons.map(p => `<option ${f.person === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>`
    + (body || `<div class="empty">Gerade schaust du nichts.<br>Setze einen Titel auf «Schaue ich», dann erscheint er hier.</div>`);
}
// Statistik-Karten mit Bild
/* ========= Statistik: Einheiten =========
   Eine Einheit ist ein Film oder eine gesehene Staffel mit eigenem Datum.
   Ein Jahr zählt nach Staffeldatum (Serien) bzw. Filmdatum. */
function seasonEps(it, n) {
  const s = (it.seasons || []).find(x => x.n === n);
  const seen = (it.epsSeen || {})[n];
  return seen != null ? seen : (s?.eps || 0);
}
function units(year = 'all') {
  const out = [];
  for (const it of items.values()) {
    if (it.status === 'watchlist') continue;
    if (it.media === 'movie') {
      if (it.status !== 'seen') continue;
      out.push({ it, n: null, date: it.date || null, eps: 0, mins: it.runtime || 0, rating: it.rating ?? null });
      continue;
    }
    const per = it.epRuntime || 24;
    const ss = it.seasonsSeen || [];
    if (ss.length) {
      const hasSD = it.sDates && Object.keys(it.sDates).length;
      for (const n of ss) {
        const eps = seasonEps(it, n);
        const date = hasSD ? ((it.sDates || {})[n] ?? null) : (it.status === 'seen' ? it.date || null : null);
        out.push({ it, n, date, eps, mins: eps * per, rating: (it.sRatings || {})[n] ?? null });
      }
    } else if (it.status === 'seen') {
      const eps = (it.seasons || []).reduce((a, s) => a + (s.eps || 0), 0);
      out.push({ it, n: null, date: it.date || null, eps, mins: eps * per, rating: it.rating ?? null });
    }
  }
  return year === 'all' ? out : out.filter(u => (u.date || '').startsWith(year));
}
const unitYears = () => [...new Set(units().filter(u => u.date).map(u => u.date.slice(0, 4)))].sort().reverse();
const uniq = us => [...new Set(us.map(u => u.it))];
const avgOf = arr => { const r = arr.filter(x => x != null); return r.length ? r.reduce((a, b) => a + b, 0) / r.length : null; };
const fmtAvg = a => a == null ? '–' : fmtRating(Math.round(a * 10) / 10);
const unitLabel = u => u.n ? `${u.it.title} · S${u.n}` : u.it.title;
const pct = (a, b) => b ? Math.round((a - b) / b * 100) : null;

/* Drill-down: jede Zahl kann eine Titelliste öffnen */
let DR = [];
const dr = (title, list, extra) => { DR.push({ title, list, extra }); return `data-drill="${DR.length - 1}"`; };
function openDrill(i) {
  const d = DR[i]; if (!d) return;
  let view = 'list', sort = 'rating';
  const list = d.list;
  const el = openSheet('');
  const draw = () => {
    const titles = [...list];
    const s = { rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.title.localeCompare(b.title), date: (a, b) => (b.date || '').localeCompare(a.date || ''), title: (a, b) => a.title.localeCompare(b.title) }[sort];
    titles.sort(s);
    const avg = avgOf(titles.map(t => t.rating));
    const mins = titles.reduce((a, t) => a + minutesOf(t), 0);
    const an = titles.filter(t => t.cat === 'anime').length;
    $('.pane', el).innerHTML = `${bar(d.title)}<div class="body">
      ${d.extra || ''}
      <div class="dkpis"><div><b>${titles.length}</b><span>Titel</span></div><div><b>${fmtAvg(avg)}</b><span>Ø Bewertung</span></div><div><b>${fmtHours(mins)}</b><span>Zeit</span></div><div><b>${titles.length ? Math.round(an / titles.length * 100) : 0}%</b><span>Anime</span></div></div>
      <div class="ctrl"><div class="seg sm" style="flex:1;margin:0">${[['rating', 'Bewertung'], ['date', 'Datum'], ['title', 'A–Z']].map(([k, l]) => `<button class="${sort === k ? 'on' : ''}" data-dsort="${k}">${l}</button>`).join('')}</div>
      <button class="btn vbtn" data-dview>${view === 'grid' ? '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>' : '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>'}</button></div>
      ${titles.length ? (view === 'grid' ? `<div class="tiles">${titles.map(tileHtml).join('')}</div>` : `<div class="list">${titles.map(t => rowHtml(t)).join('')}</div>`) : '<div class="empty">Keine Titel.</div>'}</div>`;
  };
  draw();
  $('.pane', el).addEventListener('click', e => {
    const b = e.target.closest('[data-dsort],[data-dview]');
    if (b) { if (b.dataset.dsort) sort = b.dataset.dsort; else view = view === 'grid' ? 'list' : 'grid'; draw(); return; }
    const o = e.target.closest('[data-open]'); if (o) { e.stopPropagation(); openDetail(o.dataset.open); return; }
    const r = e.target.closest('.row,.tile'); if (r) openDetail(r.dataset.id);
  });
}
function dbars(rows, mk, opts = {}) {
  if (!rows.length) return '<div class="fine">Noch keine Daten.</div>';
  const max = Math.max(...rows.map(r => r[1]), 1);
  return `<div class="bars">${rows.map(([l, v, lab]) => `<button class="bar-row" ${mk ? mk(l) : ''}><span class="bl">${esc(l)}</span><span class="bt"><i style="width:${(v / max) * 100}%;${opts.blue ? 'background:linear-gradient(90deg,#2563eb,var(--bl))' : ''}"></i></span><b>${lab ?? v}</b></button>`).join('')}</div>`;
}
function dcols(rows, mk) {
  const max = Math.max(...rows.map(r => r[1]), 1);
  return `<div class="cols">${rows.map(([l, v], i) => `<button ${v && mk ? mk(l, i) : ''}><b>${v || ''}</b><i style="height:${(v / max) * 100}%"></i><span>${esc(l)}</span></button>`).join('')}</div>`;
}
function statCards(titles) {
  const rated = titles.filter(i => i.rating != null).sort((a, b) => b.rating - a.rating || (b.updated || 0) - (a.updated || 0));
  const top = rated[0];
  const genre = countBy(titles, i => i.genres)[0];
  const gTitles = genre ? titles.filter(i => (i.genres || []).includes(genre[0]) && i.poster).slice(0, 3) : [];
  const person = countBy(titles, i => (i.persons || []).filter(p => p !== 'Allein'))[0];
  const pTitle = person ? titles.find(i => i.persons.includes(person[0]) && i.backdrop) : null;
  const bg = x => x ? `background-image:url('${esc(x.backdrop ? IMG + 'w780' + x.backdrop : IMG + 'w342' + x.poster)}')` : '';
  let h = '<div class="scards">';
  if (top) h += `<button class="scard big" data-open="${esc(top.id)}" style="${bg(top)}"><span>Dein Top-Titel</span><b>${esc(top.title)}</b>${scoreHtml(top.rating, 26)}</button>`;
  if (genre) h += `<button class="scard" ${dr('Genre: ' + genre[0], titles.filter(i => (i.genres || []).includes(genre[0])))}><span>Dein Genre</span><b>${esc(genre[0])}</b><small>${genre[1]} Titel</small><div class="gp">${gTitles.map(t => `<img src="${IMG}w154${esc(t.poster)}" alt="">`).join('')}</div></button>`;
  if (person) h += `<button class="scard" style="${bg(pTitle)}" ${dr('Mit ' + person[0], titles.filter(i => i.persons.includes(person[0])))}><span>Am meisten mit</span><b>${esc(person[0])}</b><small>${person[1]} gemeinsame Titel</small></button>`;
  return h + '</div>';
}
function seasonCard(u, label) {
  const it = u.it;
  const bg = it.backdrop ? IMG + 'w780' + it.backdrop : it.poster ? IMG + 'w342' + it.poster : '';
  return `<button class="scard" data-open="${esc(it.id)}" style="${bg ? `background-image:url('${esc(bg)}')` : ''}"><span>${label}</span><b>${esc(unitLabel(u))}</b>${scoreHtml(u.rating, 20)}</button>`;
}
function renderStats() {
  DR = [];
  const years = unitYears();
  if (statYear !== 'all' && !years.includes(statYear)) statYear = 'all';
  const Y = statYear;
  const us = units(Y);
  const titles = uniq(us);
  const all = [...items.values()];
  let h = `<div class="ctrl"><select id="sy"><option value="all">Alle Jahre</option>${years.map(y => `<option ${Y === y ? 'selected' : ''}>${y}</option>`).join('')}</select>
    <button class="btn pri" data-wrapped>Jahresrückblick</button></div>`;
  if (!us.length) return h + `<div class="empty">${Y === 'all' ? 'Sobald du Titel als gesehen erfasst, erscheinen hier deine Statistiken.' : 'In diesem Jahr gibt es noch keine datierten Titel oder Staffeln.'}</div>`;
  const seasons = us.filter(u => u.n), movies = us.filter(u => u.it.media === 'movie');
  const mins = us.reduce((a, u) => a + u.mins, 0), eps = us.reduce((a, u) => a + u.eps, 0);
  const avg = avgOf(titles.map(t => t.rating));
  const k = (n, l, attr) => `<button class="kpi" ${attr || ''}><b>${n}</b><span>${l}</span></button>`;
  const byTime = titles.map(t => [t, us.filter(u => u.it === t).reduce((a, u) => a + u.mins, 0)]).sort((a, b) => b[1] - a[1]);
  h += `<div class="kpis k3">
    ${k(titles.length, 'Titel', dr('Alle Titel' + (Y === 'all' ? '' : ' ' + Y), titles))}
    ${k(fmtHours(mins), 'Geschaute Zeit', dr('Zeitfresser', byTime.map(x => x[0]), `<div class="block"><h4>Stunden pro Titel</h4>${dbars(byTime.slice(0, 12).map(([t, m]) => [t.title, m, fmtHours(m)]), null)}</div>`))}
    ${k(fmtAvg(avg), 'Ø Bewertung', dr('Nach Bewertung', titles.filter(t => t.rating != null)))}
    ${k(eps.toLocaleString('de-CH'), 'Folgen', dr('Serien', titles.filter(t => t.media === 'tv')))}
    ${k(seasons.length, 'Staffeln', dr('Serien', titles.filter(t => t.media === 'tv')))}
    ${k(movies.length, 'Filme', dr('Filme', titles.filter(t => t.media === 'movie')))}</div>`;
  h += statCards(titles);
  const dated = us.filter(u => u.date);
  if (Y === 'all') {
    const ys = countBy(uniqBy(dated, u => u.it.id + '|' + u.date.slice(0, 4)), u => u.date.slice(0, 4)).sort((a, b) => a[0].localeCompare(b[0]));
    h += `<div class="block"><h4>Titel pro Jahr</h4>${ys.length ? dcols(ys, l => `data-year="${l}"`) : '<div class="fine">Noch keine Daten.</div>'}
      <div class="fine" style="margin-top:8px">Serien zählen in jedem Jahr, in dem du eine Staffel geschaut hast. Antippen öffnet das Jahr.</div>
      ${us.length - dated.length ? `<div class="fine">${us.length - dated.length} Filme oder Staffeln ohne Datum sind hier nicht enthalten.</div>` : ''}</div>`;
  } else {
    const ms = MONTHS.map((m, i) => { const t = uniq(dated.filter(u => +u.date.slice(5, 7) === i + 1)); return [m, t.length, t]; });
    h += `<div class="block"><h4>Titel pro Monat ${Y}</h4>${dcols(ms, (l, i) => dr(`${l} ${Y}`, ms[i][2]))}</div>`;
  }
  const rated = titles.filter(t => t.rating != null);
  const dist = Array.from({ length: 10 }, (_, i) => { const t = rated.filter(r => Math.ceil(r.rating) === i + 1); return [String(i + 1), t.length, t]; });
  h += `<div class="block"><h4>Verteilung deiner Bewertungen</h4>${dcols(dist, (l, i) => dr(`Bewertung ${i ? i + ',5' : '0,5'} bis ${i + 1}`, dist[i][2]))}<div class="fine" style="margin-top:6px">Halbe Sterne zählen zur nächsthöheren Zahl.</div></div>`;
  const an = titles.filter(i => i.cat === 'anime'), no = titles.filter(i => i.cat !== 'anime');
  const mv = titles.filter(i => i.media === 'movie'), tv = titles.filter(i => i.media === 'tv');
  h += `<div class="block"><h4>Anime oder Normal</h4>${split(an.length, 'Anime', no.length, 'Normal')}
    <div class="row2 dlinks"><button ${dr('Anime', an)}>Anime · Ø ${fmtAvg(avgOf(an.map(t => t.rating)))} ›</button><button ${dr('Normal', no)}>Normal · Ø ${fmtAvg(avgOf(no.map(t => t.rating)))} ›</button></div>
    <div class="lbl" style="margin-top:16px">Film oder Serie</div>${split(mv.length, 'Filme', tv.length, 'Serien')}
    <div class="row2 dlinks"><button ${dr('Filme', mv)}>Filme · Ø ${fmtAvg(avgOf(mv.map(t => t.rating)))} ›</button><button ${dr('Serien', tv)}>Serien · Ø ${fmtAvg(avgOf(tv.map(t => t.rating)))} ›</button></div></div>`;
  h += `<div class="block"><h4>Top 5 Zeitfresser</h4>${dbars(byTime.slice(0, 5).map(([t, m]) => [t.title, m, fmtHours(m)]), l => { const t = titles.find(x => x.title === l); return t ? `data-open="${esc(t.id)}"` : ''; })}</div>`;
  const rs = seasons.filter(u => u.rating != null).sort((a, b) => b.rating - a.rating);
  if (rs.length >= 2) h += `<div class="scards">${seasonCard(rs[0], 'Beste Staffel')}${seasonCard(rs[rs.length - 1], 'Schwächste Staffel')}</div>`;
  const by = (fn) => countBy(titles, fn).slice(0, 8);
  const mk = (pre, fn) => l => dr(pre + l, titles.filter(t => [].concat(fn(t) || []).includes(l)));
  const gFn = i => i.genres, pFn = i => i.persons.length ? i.persons : ['Nicht erfasst'], tFn = i => i.tags, sFn = i => i.where ? [i.where] : (i.providers || []).filter(isActive).slice(0, 1);
  h += `<div class="block"><h4>Top-Genres</h4>${dbars(by(gFn), mk('Genre: ', gFn))}</div>`;
  h += `<div class="block"><h4>Mit wem du schaust</h4>${dbars(by(pFn), mk('Mit ', pFn), { blue: true })}</div>`;
  h += `<div class="block"><h4>Wo du schaust</h4>${dbars(by(tFn), mk('', tFn))}</div>`;
  h += `<div class="block"><h4>Streamingdienste</h4>${dbars(by(sFn), mk('', sFn), { blue: true })}
    <div class="fine" style="margin-top:6px">Eigene Angabe, sonst ein aktives Abo, auf dem der Titel läuft.</div></div>`;
  if (Y === 'all') {
    const w = all.filter(i => i.status === 'watching'), p = all.filter(i => i.status === 'paused'), wl = all.filter(i => i.status === 'watchlist'), dp = all.filter(i => i.dropped);
    h += `<div class="block"><h4>Überblick</h4><div class="kpis k4">${k(w.length, 'Am Schauen', dr('Am Schauen', w))}${k(p.length, 'Unterbrochen', dr('Unterbrochen', p))}${k(wl.length, 'Watchlist', dr('Watchlist', wl))}${k(dp.length, 'Abgebrochen', dr('Abgebrochen', dp))}</div></div>`;
  }
  const best = [...rated].sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title)).slice(0, 10);
  h += `<div class="block"><h4>Deine Bestenliste</h4><div class="list">${best.map((i, n) => `<button class="res" data-open="${esc(i.id)}"><span class="rank">${n + 1}</span>${poster(i.poster, 'w92')}<div class="t"><b>${esc(i.title)}</b><div class="fine">${esc(i.year)} · ${typeLabel(i)}</div></div><div class="score">${scoreHtml(i.rating, 20)}</div></button>`).join('')}</div>
    ${rated.length > 10 ? `<button class="btn" style="width:100%;margin-top:8px" ${dr('Alle nach Bewertung', rated)}>Alle ${rated.length} anzeigen</button>` : ''}</div>`;
  return h;
}
const uniqBy = (arr, fn) => { const s = new Set(); return arr.filter(x => { const k = fn(x); if (s.has(k)) return false; s.add(k); return true; }); };

/* ========= Abgelehnte Neuigkeiten ========= */
function dismissGroup(x) {
  if (x.group) return x.group;
  const l = norm(x.label);
  let best = null;
  for (const it of items.values()) { const t = norm(it.title); if (t && l.startsWith(t) && (!best || t.length > norm(best).length)) best = it.title; }
  return best || String(x.label).split(/: | - /)[0];
}
function openDismissed() {
  let q = '';
  const open = new Set();
  const el = openSheet('');
  const draw = () => {
    const N = NEWS();
    const list = N.dismissed.filter(x => !q || norm(x.label).includes(norm(q)));
    const groups = new Map();
    for (const x of list) { const g = dismissGroup(x); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(x); }
    const gs = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const short = (x, g) => { const l = String(x.label); return norm(l).startsWith(norm(g)) && l.length > g.length ? l.slice(g.length).replace(/^\s*[:\-–]\s*/, '') || l : l; };
    const pos = $('.pane', el)?.scrollTop || 0;
    $('.pane', el).innerHTML = `${bar('Abgelehnt')}<div class="body">
      <div class="fine" style="margin-bottom:10px">Wiederhergestellte Einträge erscheinen beim nächsten Aktualisieren wieder in der Glocke.</div>
      <input id="dq" type="search" placeholder="Suchen…" value="${esc(q)}" style="margin-bottom:12px">
      ${gs.length ? gs.map(([g, xs]) => { const it = [...items.values()].find(i => i.title === g); const pst = it?.poster || xs.find(x => x.poster)?.poster;
        return `<div class="dgrp ${open.has(g) || q ? 'open' : ''}"><button class="dgh" data-dg="${esc(g)}">${poster(pst, 'w92')}<span><b>${esc(g)}</b><small>${xs.length} abgelehnt</small></span><i>›</i></button>
        <div class="dgb">${xs.map(x => `<div class="dgi"><span>${esc(short(x, g))}</span><button class="btn small" data-und="${esc(x.key)}">↺</button></div>`).join('')}
        ${xs.length > 1 ? `<button class="btn small" data-undg="${esc(g)}" style="width:100%;margin-top:6px">Alle ${xs.length} wiederherstellen</button>` : ''}</div></div>`; }).join('') : '<div class="empty">Nichts gefunden.</div>'}
      </div>`;
    $('.pane', el).scrollTop = pos;
    const inp = $('#dq', el);
    inp.oninput = () => { q = inp.value; const c = inp.selectionStart; draw(); const i2 = $('#dq', el); i2.focus(); i2.setSelectionRange(c, c); };
  };
  const restore = async keys => {
    const N = NEWS(); N.dismissed = N.dismissed.filter(x => !keys.includes(x.key)); N.last = 0;
    await saveSettings(); haptic(); toast(keys.length > 1 ? `${keys.length} wiederhergestellt` : 'Wiederhergestellt');
    if (!N.dismissed.length) { closeSheet(el); renderView(); return; }
    draw(); renderView();
  };
  $('.pane', el).addEventListener('click', e => {
    const b = e.target.closest('[data-dg],[data-und],[data-undg]'); if (!b) return;
    if (b.dataset.dg) { const g = b.dataset.dg; open.has(g) ? open.delete(g) : open.add(g); draw(); }
    else if (b.dataset.und) restore([b.dataset.und]);
    else if (b.dataset.undg) { const g = b.dataset.undg; restore(NEWS().dismissed.filter(x => dismissGroup(x) === g).map(x => x.key)); }
  });
  draw();
}

/* ========= Jahresrückblick (Story) ========= */
function wrappedData(year) {
  const us = units(year);
  const titles = uniq(us);
  const py = String(+year - 1), pus = units(py);
  const mins = us.reduce((a, u) => a + u.mins, 0), pmins = pus.reduce((a, u) => a + u.mins, 0);
  const eps = us.reduce((a, u) => a + u.eps, 0);
  const seasons = us.filter(u => u.n), movies = us.filter(u => u.it.media === 'movie');
  const rankU = us.filter(u => u.rating != null).sort((a, b) => b.rating - a.rating || (b.date || '').localeCompare(a.date || ''));
  const bestS = seasons.filter(u => u.rating != null).sort((a, b) => b.rating - a.rating)[0];
  const genres = countBy(titles, i => i.genres);
  const persons = countBy(titles, i => (i.persons || []).filter(p => p !== 'Allein'));
  const anime = titles.filter(i => i.cat === 'anime').length;
  const months = MONTHS.map((m, i) => [m, uniq(us.filter(u => u.date && +u.date.slice(5, 7) === i + 1)).length]);
  const kino = titles.filter(i => (i.tags || []).includes('Kino'));
  const tvT = titles.filter(t => t.media === 'tv');
  const firstDate = t => Object.values(t.sDates || {}).filter(Boolean).sort()[0] || null;
  const started = tvT.filter(t => (firstDate(t) || '').startsWith(year));
  const finished = tvT.filter(t => t.status === 'seen' && !t.dropped && (t.date || '').startsWith(year));
  const dropped = tvT.filter(t => t.dropped && us.some(u => u.it === t));
  const avg = avgOf(us.map(u => u.rating));
  const share = titles.length ? anime / titles.length : 0;
  const type = (() => {
    if (titles.length >= 3 && avg != null && avg < 6.5) return ['Der Kritiker', 'Du bist streng. Eine hohe Bewertung muss man sich bei dir verdienen.'];
    if (eps >= 200 || (tvT.length && eps / tvT.length >= 30)) return ['Der Binge-Schauer', 'Eine Folge ist bei dir nie nur eine Folge.'];
    if (share >= .7) return ['Der Anime-Otaku', 'Japan hat dein Jahr geprägt wie kein anderes Land.'];
    if (kino.length >= 5) return ['Der Kinogänger', 'Grosse Leinwand, grosser Ton. Du gehörst ins Kino.'];
    if (movies.length > seasons.length) return ['Der Cineast', 'Du magst Geschichten, die in zwei Stunden alles sagen.'];
    if (avg != null && avg >= 8) return ['Der Geniesser', 'Du wählst deine Titel gut. Fast alles hat dich begeistert.'];
    return ['Der Allrounder', 'Anime, Serien, Filme: Du schaust einfach alles, was gut ist.'];
  })();
  return { year, py, us, pus, titles, mins, pmins, eps, seasons, movies, rankU, bestS, genres, persons, anime, months, kino, started, finished, dropped, avg, type, pTitles: uniq(pus).length };
}
const bgOf = it => it ? (it.backdrop ? IMG + 'w1280' + it.backdrop : it.poster ? IMG + 'w780' + it.poster : '') : '';
function cmp(now, prev, py, unit = '') {
  const p = pct(now, prev);
  if (p == null) return '';
  return `<div class="wcmp ${p >= 0 ? 'up' : 'down'}">${p >= 0 ? '▲ +' : '▼ '}${p} %${unit} gegenüber ${py}</div>`;
}
function openWrapped() {
  const years = unitYears();
  if (!years.length) { toast('Für den Rückblick braucht es Titel oder Staffeln mit Datum'); return; }
  let year = statYear !== 'all' && years.includes(statYear) ? statYear : years[0];
  const ov = document.createElement('div');
  ov.className = 'story';
  document.body.appendChild(ov);
  document.body.style.overflow = 'hidden';
  let idx = 0, timer = null, t0 = 0, held = 0, paused = false, slides = [], D;
  const DUR = 6500;
  const build = () => {
    D = wrappedData(year);
    const S1 = [];
    const sl = (bg, inner, cls = '') => S1.push(`<section class="st ${cls}">${bg ? `<div class="stbg" style="background-image:url('${esc(bg)}')"></div>` : ''}<div class="stin">${inner}</div></section>`);
    const top = D.rankU[0];
    sl(bgOf(top?.it), `<img class="stlogo" src="icons/logo.png" alt=""><small>Dein Jahresrückblick</small><big class="cnt" data-n="${year}" data-raw>${year}</big>
      <div class="styears">${years.map(y => `<button data-wy="${y}" class="${y === year ? 'on' : ''}">${y}</button>`).join('')}</div><p class="sthint">Tippe rechts für weiter, links für zurück. Gedrückt halten pausiert.</p>`, 'intro');
    sl('', `<small>Du hast geschaut</small><big class="cnt" data-n="${D.titles.length}">0</big><p>Titel</p>
      <div class="stfacts"><span><b>${D.movies.length}</b> Filme</span><span><b>${D.seasons.length}</b> Staffeln</span><span><b>${D.eps.toLocaleString('de-CH')}</b> Folgen</span></div>
      ${D.pTitles ? cmp(D.titles.length, D.pTitles, D.py) : ''}`, 'c1');
    const h = Math.round(D.mins / 60), flights = Math.round(h / 9);
    sl('', `<small>Zeit vor dem Bildschirm</small><big class="cnt" data-n="${h}">0</big><p>Stunden</p>
      <div class="stfacts col"><span>Das sind <b>${Math.round(h / 24 * 10) / 10}</b> Tage am Stück.</span>${flights >= 1 ? `<span>So lange wie <b>${flights}×</b> von Zürich nach New York fliegen.</span>` : ''}</div>
      ${D.pmins ? cmp(D.mins, D.pmins, D.py) : ''}`, 'c2');
    if (D.rankU.length) sl(bgOf(top.it), `<small>Deine Top ${Math.min(5, D.rankU.length)}</small><div class="sttop">${D.rankU.slice(0, 5).map((u, i) => `<div class="sti" style="--d:${i * .18}s"><span class="r">${i + 1}</span>${poster(u.it.poster, 'w154')}<div><b>${esc(unitLabel(u))}</b>${scoreHtml(u.rating, 18)}</div></div>`).join('')}</div>`, 'c3');
    if (D.bestS) sl(bgOf(D.bestS.it), `<small>Deine beste Staffel</small>${poster(D.bestS.it.poster, 'w342', 'stpos')}<h3>${esc(D.bestS.it.title)}</h3><p>Staffel ${D.bestS.n}</p><div class="stscore">${scoreHtml(D.bestS.rating, 40)}</div>`, 'c4');
    if (D.genres.length) { const g = D.genres[0]; const gp = D.titles.filter(t => (t.genres || []).includes(g[0]) && t.poster).slice(0, 3);
      sl('', `<small>Dein Genre</small><h3>${esc(g[0])}</h3><p>${g[1]} Titel</p><div class="stfan">${gp.map(t => poster(t.poster, 'w342')).join('')}</div>
        ${D.genres.slice(1, 4).length ? `<div class="stfacts">${D.genres.slice(1, 4).map(x => `<span>${esc(x[0])} <b>${x[1]}</b></span>`).join('')}</div>` : ''}`, 'c5'); }
    const ap = D.titles.length ? Math.round(D.anime / D.titles.length * 100) : 0;
    sl('', `<small>Anime-Anteil</small><big class="cnt" data-n="${ap}" data-suf="%">0%</big><div class="stsplit"><i style="width:${ap}%"></i></div><p>${D.anime} Anime, ${D.titles.length - D.anime} Normal</p>`, 'c6');
    const mm = Math.max(...D.months.map(m => m[1]), 1), bm = [...D.months].sort((a, b) => b[1] - a[1])[0];
    sl('', `<small>Dein Jahr im Verlauf</small><div class="stcols">${D.months.map((m, i) => `<div><i style="height:${m[1] / mm * 100}%;--d:${i * .05}s" class="${m === bm ? 'top' : ''}"></i><span>${m[0][0]}</span></div>`).join('')}</div>
      <p>Am meisten im <b>${bm[0]}</b>: ${bm[1]} Titel</p>`, 'c7');
    if (D.persons.length) sl('', `<small>Am meisten geschaut mit</small><h3>${esc(D.persons[0][0])}</h3><p>${D.persons[0][1]} gemeinsame Titel</p>
      ${D.persons.slice(1, 4).length ? `<div class="stfacts">${D.persons.slice(1, 4).map(x => `<span>${esc(x[0])} <b>${x[1]}</b></span>`).join('')}</div>` : ''}`, 'c8');
    if (D.kino.length) sl(bgOf(D.kino[0]), `<small>Im Kino</small><big class="cnt" data-n="${D.kino.length}">0</big><p>Mal grosse Leinwand</p><div class="stfacts col">${D.kino.slice(0, 4).map(t => `<span>${esc(t.title)}</span>`).join('')}</div>`, 'c9');
    if (D.started.length || D.finished.length) sl('', `<small>Angefangen und abgeschlossen</small><div class="stduo"><div><big class="cnt" data-n="${D.started.length}">0</big><p>Serien neu angefangen</p></div><div><big class="cnt" data-n="${D.finished.length}">0</big><p>Serien abgeschlossen</p></div></div>`, 'c10');
    if (D.dropped.length) sl('', `<small>Nicht weitergeschaut</small><big class="cnt" data-n="${D.dropped.length}">0</big><p>Serien abgebrochen</p><div class="stfacts col">${D.dropped.slice(0, 5).map(t => `<span>${esc(t.title)}${t.seasonsSeen?.length ? ' nach S' + Math.max(...t.seasonsSeen) : ''}</span>`).join('')}</div>`, 'c11');
    sl('', `<small>Dein Schau-Typ ${year}</small><h3 class="sttype">${esc(D.type[0])}</h3><p>${esc(D.type[1])}</p>`, 'c12');
    sl(bgOf(top?.it), `<div class="stsum"><div class="sh"><img src="icons/logo.png" alt=""><span>${year}</span></div>
      <div class="sg"><div><b>${D.titles.length}</b><span>Titel</span></div><div><b>${Math.round(D.mins / 60)}</b><span>Stunden</span></div><div><b>${D.eps.toLocaleString('de-CH')}</b><span>Folgen</span></div><div><b>${fmtAvg(D.avg)}</b><span>Ø Sterne</span></div></div>
      ${top ? `<div class="stt">${poster(top.it.poster, 'w154')}<div><span>Highlight</span><b>${esc(unitLabel(top))}</b></div></div>` : ''}
      <div class="sl"><span>Genre <b>${esc(D.genres[0]?.[0] || '–')}</b></span><span>Mit <b>${esc(D.persons[0]?.[0] || 'Allein')}</b></span><span>Typ <b>${esc(D.type[0])}</b></span></div></div>
      <button class="btn pri" data-share>Als Bild speichern oder teilen</button>`, 'end');
    slides = S1;
    ov.innerHTML = `<div class="stbars">${slides.map(() => '<i><b></b></i>').join('')}</div><button class="stx" data-sclose aria-label="Schliessen">×</button><div class="stwrap">${slides.join('')}</div>`;
    show(Math.min(idx, slides.length - 1));
  };
  const count = sec => sec.querySelectorAll('.cnt').forEach(c => {
    if ('raw' in c.dataset) return;
    const n = +c.dataset.n, suf = c.dataset.suf || '', t1 = performance.now();
    const step = t => { const k = Math.min(1, (t - t1) / 1100), v = Math.round(n * (1 - Math.pow(1 - k, 3))); c.textContent = v.toLocaleString('de-CH') + suf; if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const show = i => {
    idx = Math.max(0, Math.min(slides.length - 1, i));
    const secs = ov.querySelectorAll('.st');
    secs.forEach((s, k) => s.classList.toggle('on', k === idx));
    ov.querySelectorAll('.stbars i').forEach((b, k) => { b.className = k < idx ? 'done' : ''; b.firstChild.style.width = k < idx ? '100%' : '0%'; });
    count(secs[idx]);
    if (secs[idx]?.classList.contains('end') || idx >= slides.length - 2) prepWrapped(D);
    t0 = performance.now(); held = 0;
  };
  const tick = t => {
    if (!ov.isConnected) return;
    if (!paused && idx < slides.length - 1) {
      const p = Math.min(1, (t - t0 - held) / DUR);
      const b = ov.querySelectorAll('.stbars i')[idx]; if (b) b.firstChild.style.width = p * 100 + '%';
      if (p >= 1) show(idx + 1);
    } else if (paused) held += t - (tick.last || t);
    else { const b = ov.querySelectorAll('.stbars i')[idx]; if (b) b.firstChild.style.width = '100%'; }
    tick.last = t;
    timer = requestAnimationFrame(tick);
  };
  const close = () => { cancelAnimationFrame(timer); ov.remove(); if (!stack.length) document.body.style.overflow = ''; };
  let downAt = 0, holdT = null;
  ov.addEventListener('pointerdown', e => { downAt = Date.now(); holdT = setTimeout(() => { paused = true; ov.classList.add('paused'); }, 220); });
  ov.addEventListener('pointerup', e => {
    clearTimeout(holdT);
    const wasHold = paused; paused = false; ov.classList.remove('paused');
    if (wasHold || Date.now() - downAt > 400) return;
    const b = e.target.closest('button');
    if (b) {
      if ('sclose' in b.dataset) return close();
      if (b.dataset.wy) { year = b.dataset.wy; idx = 0; build(); return; }
      if ('share' in b.dataset) { shareWrapped(D, b); return; }
      return;
    }
    if (e.clientX < innerWidth * .33) show(idx - 1); else show(idx + 1);
  });
  ov.addEventListener('pointercancel', () => { clearTimeout(holdT); paused = false; ov.classList.remove('paused'); });
  build();
  timer = requestAnimationFrame(tick);
}
async function loadImg(src) {
  try {
    const r = await fetch(src + (src.includes('?') ? '&' : '?') + 'cors=1', { mode: 'cors' });
    if (!r.ok) return null;
    return await createImageBitmap(await r.blob());
  } catch (e) { return null; }
}
let wrapImg = null;
function prepWrapped(D) { if (!wrapImg || wrapImg.y !== D.year) wrapImg = { y: D.year, p: makeWrapped(D) }; return wrapImg.p; }
async function shareWrapped(D, btn) {
  const lbl = btn.textContent;
  try {
    const blob = await prepWrapped(D);
    if (!blob) throw new Error('x');
    const file = new File([blob], `DEGUN-Rueckblick-${D.year}.png`, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: `Mein Jahr ${D.year}` });
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  } catch (e) { if (e.name !== 'AbortError') toast('Bild konnte nicht geteilt werden'); }
  btn.textContent = lbl;
}
async function makeWrapped(D) {
  try {
    const W = 1080, H = 1920, c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    try { await Promise.all([document.fonts.load('400 120px "Bebas Neue", Inter, sans-serif'), document.fonts.load('700 40px Inter'), document.fonts.load('400 40px Inter')]); } catch (e) {}
    const top = D.rankU[0]?.it;
    const bg = top && await loadImg(bgOf(top));
    x.fillStyle = '#07090f'; x.fillRect(0, 0, W, H);
    if (bg) { const s = Math.max(W / bg.width, H * .62 / bg.height); x.globalAlpha = .55; x.drawImage(bg, (W - bg.width * s) / 2, 0, bg.width * s, bg.height * s); x.globalAlpha = 1; }
    let g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, 'rgba(7,9,15,.2)'); g.addColorStop(.45, 'rgba(7,9,15,.85)'); g.addColorStop(1, '#07090f'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    g = x.createRadialGradient(W * .85, H * .1, 10, W * .85, H * .1, 700); g.addColorStop(0, 'rgba(255,122,26,.45)'); g.addColorStop(1, 'rgba(255,122,26,0)'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    const logo = await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = 'icons/logo.png'; });
    if (logo) x.drawImage(logo, 80, 90, 360, 360 * logo.height / logo.width);
    x.fillStyle = '#fff'; x.font = '400 300px "Bebas Neue", Inter, sans-serif'; x.fillText(D.year, 72, 470);
    x.fillStyle = '#ffb060'; x.font = '700 44px Inter'; x.fillText('MEIN JAHR IN FILMEN, SERIEN UND ANIMES', 80, 540);
    const kp = [[D.titles.length, 'Titel'], [Math.round(D.mins / 60), 'Stunden'], [D.eps, 'Folgen'], [fmtAvg(D.avg), 'Ø Sterne']];
    kp.forEach(([v, l], i) => { const cx = 80 + (i % 2) * 470, cy = 640 + Math.floor(i / 2) * 230;
      x.fillStyle = 'rgba(21,26,48,.85)'; x.beginPath(); x.roundRect(cx, cy, 440, 200, 30); x.fill();
      x.fillStyle = '#ff7a1a'; x.font = '400 120px "Bebas Neue", Inter, sans-serif'; x.fillText(String(v.toLocaleString ? v.toLocaleString('de-CH') : v), cx + 36, cy + 128);
      x.fillStyle = '#9aa3c0'; x.font = '400 36px Inter'; x.fillText(l, cx + 36, cy + 176); });
    x.fillStyle = '#fff'; x.font = '700 44px Inter'; x.fillText('Meine Top 3', 80, 1180);
    const t3 = D.rankU.slice(0, 3);
    for (let i = 0; i < t3.length; i++) {
      const u = t3[i], px = 80 + i * 320, py = 1220;
      const im = u.it.poster && await loadImg(IMG + 'w342' + u.it.poster);
      x.save(); x.beginPath(); x.roundRect(px, py, 280, 420, 24); x.clip();
      if (im) x.drawImage(im, px, py, 280, 420); else { x.fillStyle = '#1c2240'; x.fillRect(px, py, 280, 420); }
      x.restore();
      x.fillStyle = '#ff7a1a'; x.font = '400 80px "Bebas Neue", Inter, sans-serif'; x.fillText(String(i + 1), px + 16, py + 80);
      x.fillStyle = '#fff'; x.font = '700 30px Inter';
      const t = unitLabel(u); x.fillText(t.length > 18 ? t.slice(0, 17) + '…' : t, px, py + 470);
      x.fillStyle = '#ffb060'; x.font = '400 30px Inter'; x.fillText('★ ' + fmtRating(u.rating), px, py + 512);
    }
    x.fillStyle = '#d5daea'; x.font = '400 38px Inter';
    x.fillText(`Genre: ${D.genres[0]?.[0] || '–'}   ·   Typ: ${D.type[0]}`, 80, 1820);
    return await new Promise(r => c.toBlob(r, 'image/png'));
  } catch (e) { return null; }
}

/* ========= Import (Text-Liste) ========= */
const ALIAS = {
  '7 deadly sins': 'The Seven Deadly Sins', 'aot': 'Attack on Titan', 'asassination classroom': 'Assassination Classroom',
  'cyberpunk edgerunner': 'Cyberpunk: Edgerunners', 'avatar': 'Avatar: The Last Airbender', 'oshi no ko my star': 'Oshi no Ko',
  'castlevania noctune': 'Castlevania: Nocturne', 'chainsaw men': 'Chainsaw Man', 'atelier of witch hat': 'Witch Hat Atelier',
  'frieren': "Frieren: Beyond Journey's End", 'code geas': 'Code Geass: Lelouch of the Rebellion', 'code geass': 'Code Geass: Lelouch of the Rebellion', 'promised neverland': 'The Promised Neverland',
  'black clover': 'Black Clover', 'demon slayer': 'Demon Slayer: Kimetsu no Yaiba', 'hell s paradise': "Hell's Paradise",
  'pokemon': 'Pokémon', 'to be hero x': 'To Be Hero X', 'darling in the franxx': 'DARLING in the FRANXX',
  'demonslayer': 'Demon Slayer: Kimetsu no Yaiba', 'kaiju nr 8': 'Kaiju No. 8', 'abenteuer der stillen hexe': 'Secrets of the Silent Witch',
  'yokusoku no moriarty': 'Moriarty the Patriot', 'yuukoku no moriarty': 'Moriarty the Patriot', 'gate jietai': 'GATE Jieitai',
  'terra formers': 'Terra Formars', 'itsuka tenma no kurd usagi': 'A Dark Rabbit Has Seven Lives', 'itsuka tenma no kuro usagi': 'A Dark Rabbit Has Seven Lives',
  'subaru': 'Re:ZERO -Starting Life in Another World-', 're zero': 'Re:ZERO -Starting Life in Another World-',
  'tensei shittara slime datta ken': 'That Time I Got Reincarnated as a Slime', 'tensura': 'That Time I Got Reincarnated as a Slime',
  'magical children in another world': 'Problem Children Are Coming from Another World', 'haatage kemono michi': 'Kemono Michi: Rise Up', 'hataage kemono michi': 'Kemono Michi: Rise Up',
  'inuyashiki the last hero': 'Inuyashiki', 'kami tachi no hirowareta otoko': 'By the Grace of the Gods', 'my next life as a villainness': 'My Next Life as a Villainess',
  'heion sedai no itaden tachi': 'The Idaten Deities Know Only Peace', 'heion sedai no idaten tachi': 'The Idaten Deities Know Only Peace',
  'jojos bizarre adventures': "JoJo's Bizarre Adventure", 'jojos bizarre adventure': "JoJo's Bizarre Adventure", 'jojo': "JoJo's Bizarre Adventure",
  'cabaneri of the iron fortress': 'Kabaneri of the Iron Fortress', 'jobless reincarnation': 'Mushoku Tensei: Jobless Reincarnation', 'mushoku tensei': 'Mushoku Tensei: Jobless Reincarnation',
  'the laid off cheat granting mageenjoys a second life': 'The Laid-Off Cheat-Granting Mage'
};
/* Ähnlichkeit zweier Titel (0 bis 1) über Buchstabenpaare, verträgt Tippfehler */
function similar(a, b) {
  const g = s => { const t = ` ${norm(s)} `, o = new Set(); for (let i = 0; i < t.length - 1; i++) o.add(t.slice(i, i + 2)); return o; };
  const A = g(a), B = g(b); let n = 0;
  A.forEach(x => { if (B.has(x)) n++; });
  return A.size + B.size ? 2 * n / (A.size + B.size) : 0;
}
const IS_ANI = x => (x.genre_ids || []).includes(16);
/* Bester Treffer zuerst: Animiertes, dann ähnlicher Titel, Serie vor Film, Bekanntheit */
function importRank(q, list) {
  const sc = x => Math.max(similar(q, x.title || x.name), similar(q, x.original_title || x.original_name)) + (x.media_type === 'tv' ? 0.15 : 0) + Math.log10((x.popularity || 0) + 1) * 0.1;
  // Bekannter Titel mit genau diesem Namen zählt gleich viel wie ein Anime (z.B. «Breaking Bad»)
  const exact = x => norm(x.title || x.name) === norm(q) && (x.popularity || 0) >= 10;
  return list.map(x => [x, (IS_ANI(x) || exact(x) ? 10 : 0) + sc(x)]).sort((a, b) => b[1] - a[1]).map(x => x[0]);
}
async function importSearch(q, media, film) {
  const get = async t => ((await tmdb('/search/multi', { query: t, include_adult: 'false' })).results || [])
    .filter(x => (x.media_type === 'movie' || x.media_type === 'tv') && (!media || x.media_type === media) && (!film || (x.media_type === 'movie' && IS_ANI(x))));
  let r = await get(q);
  if (r.length || film) return { list: importRank(q, r).slice(0, 8), fuzzy: false };
  // Nichts gefunden: mit Teilen des Titels suchen, dann nach Ähnlichkeit ordnen
  const w = norm(q).split(' '), v = [], all = new Map();
  for (let n = w.length - 1; n > 0; n--) v.push(w.slice(0, n).join(' '));
  for (let n = 1; n < w.length; n++) v.push(w.slice(n).join(' '));
  for (const t of [...new Set(v)].filter(t => t.length > 3).slice(0, 8)) for (const x of await get(t)) all.set(x.media_type + x.id, x);
  return { list: importRank(q, [...all.values()]).slice(0, 8), fuzzy: true };
}
function parseImport(text) {
  const out = [];
  let status = 'seen';
  // Tabellen aus der Notizen-App: Spalten sind durch Tabs (oder mehrere Leerzeichen) getrennt
  for (let raw of text.split(/\r?\n|\t+|\u00a0{2,}| {3,}/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^liste\s+(zum|zu)\s+schauen|^watchlist/i.test(line)) { status = 'watchlist'; continue; }
    if (/^liste\s+geschaut|^gesehen/i.test(line)) { status = 'seen'; continue; }
    if (/:$/.test(line)) continue;
    let s = line.replace(/^([-•*·☐☑✓✔]|\d+[.)])\s*/, '').replace(/[‘’`]/g, "'");
    const info = (s.match(/\(([^)]*)\)/) || [])[1] || '';
    let title = s.replace(/\([^)]*\)/g, '').trim();
    // «(ep. 18)», «(bis und mit Ep. 25)»: gesehen bis zu dieser Folge, Text dahinter ist eine Notiz
    const em = info.match(/\b(?:ep|eps|episode|episoden|folge|folgen)\b\.?\s*(\d+)/i), upto = em ? +em[1] : 0;
    let note = '';
    if (upto) { note = s.slice(s.indexOf(')') + 1).replace(/^[\s/,–-]+/, '').trim(); title = s.slice(0, s.indexOf('(')).trim(); }
    title = title.replace(/\s*(…|\.{3,})$/, '');
    if (!title) continue;
    let rewatch = false;
    if (/\brewatch\b/i.test(title)) { rewatch = true; title = title.replace(/\brewatch\b/i, '').trim(); }
    let withFilm = false;
    if (/\s*&\s*film$/i.test(title)) { withFilm = true; title = title.replace(/\s*&\s*film$/i, '').trim(); }
    if (/\+\s*film/i.test(info)) withFilm = true;
    const inf = info.toLowerCase();
    let media = /^film$/.test(inf.trim()) ? 'movie' : (upto ? 'tv' : /s:|season|staffel|komplett|angefangen|vollständig/.test(inf) ? 'tv' : null);
    let st = status;
    if (status === 'seen' && /angefangen|nicht vollständig|ausser|außer/.test(inf)) st = 'watching';
    const seasons = [];
    const sm = info.match(/s:\s*([\d,\s]+)/i);
    if (sm) seasons.push(...sm[1].split(/[,\s]+/).filter(Boolean).map(Number));
    const sm2 = info.match(/(\d+)\.\s*season/i);
    if (sm2) seasons.push(+sm2[1]);
    const allSeasons = st === 'seen' && /komplett/.test(inf) && !seasons.length;
    const exceptLast = /(ausser|außer)\s+letzte/.test(inf);
    const query = ALIAS[norm(title)] || title;
    out.push({ src: line.replace(/^[-•*]\s*/, ''), query, media, status: st, seasons, allSeasons, exceptLast, rewatch, upto, note });
    if (withFilm) out.push({ src: `${title}: Film`, query, media: 'movie', status: 'seen', seasons: [], filmOf: query });
  }
  // «XY Rewatch» auf der Watchlist: als Rewatch-Markierung am Original statt als eigener Eintrag
  for (const r of out.filter(o => o.rewatch && o.status === 'watchlist')) {
    const orig = out.find(o => o !== r && norm(o.query) === norm(r.query));
    if (orig) { orig.rewatch = true; out.splice(out.indexOf(r), 1); }
  }
  // Gleicher Titel unter zwei Namen (z.B. «Mushoku Tensei» und «Jobless Reincarnation») nur einmal
  const had = new Set();
  return out.filter(o => { const k = [norm(o.query), o.status, o.filmOf ? 'f' : '', o.media === 'movie' ? 'm' : ''].join('|'); if (had.has(k)) return false; had.add(k); return true; });
}
const IMPORT_KEY = 'import';
async function saveImport(st) { await DB.put('meta', { k: IMPORT_KEY, ...st }); importState = st; }
let importState = null;

function openImportStart() {
  const el = openSheet(`${bar('Liste importieren')}<div class="body">
    <div class="fine">Füge deine Liste ein, z.B. aus der Notizen-App. Ein Titel pro Zeile, mit oder ohne «-» davor. Tabellen mit mehreren Spalten gehen auch. Eine Zeile «Liste zum Schauen:» schaltet auf Watchlist um. Angaben in Klammern wie «(S: 1,2)», «(komplett)», «(angefangen)», «(Ep. 18)» oder «(Film)» werden erkannt. Animiertes landet unter Anime, der Rest unter Normal. Du bestätigst jeden Titel einzeln.</div>
    <textarea id="it" style="min-height:260px;margin-top:10px" placeholder="- Death Note (komplett)&#10;- Tokyo Ghoul (1. Season)"></textarea>
    <button class="btn pri" id="ip" style="width:100%;margin-top:10px">Liste prüfen</button><div id="iprev"></div></div>`);
  $('#ip', el).onclick = () => {
    const list = parseImport($('#it', el).value);
    const cnt = s => list.filter(x => x.status === s).length;
    $('#iprev', el).innerHTML = list.length ? `<div class="block"><h4>Erkannt: ${list.length} Titel</h4>
      <div class="fine">${cnt('seen')} gesehen · ${cnt('watching')} am Schauen · ${cnt('watchlist')} Watchlist${list.filter(x => x.filmOf).length ? ` · davon ${list.filter(x => x.filmOf).length} Filme zu Serien` : ''}</div>
      <div style="margin-top:10px;font-size:14px">${list.map(x => `<div class="set-item"><span>${esc(x.query)}${x.filmOf ? ' (Film)' : ''}</span><span class="badge ${x.status === 'seen' ? 'or' : ''}">${STATUS[x.status]}${x.seasons.length ? ' · S' + x.seasons.join(',') : ''}${x.upto ? ' · bis Folge ' + x.upto : ''}${x.rewatch ? ' · Rewatch' : ''}</span></div>`).join('')}</div>
      <button class="btn pri" id="igo" style="width:100%;margin-top:12px">Durchlauf starten</button></div>` : '<div class="empty">Keine Titel gefunden. Füge deine Liste oben ein.</div>';
    const go = $('#igo', el);
    if (go) go.onclick = async () => { await saveImport({ queue: list, pos: 0, done: 0 }); closeSheet(el); openImportRun(); };
  };
}

function openImportRun() {
  if (!apiKey()) { toast('Zuerst den TMDB-Key eintragen'); return; }
  const el = openSheet('');
  let results = [], pick = 0, rating = 7, fuzzy = false, netErr = false, run = 0;
  const finish = async () => {
    const n = importState.done;
    await DB.del('meta', IMPORT_KEY); importState = null;
    closeSheet(el); renderView();
    toast(`Import abgeschlossen: ${n} Titel übernommen`, null, null, 4000);
  };
  const step = async () => {
    const st = importState;
    if (!st || st.pos >= st.queue.length) return finish();
    const e = st.queue[st.pos];
    const pane = $('.pane', el);
    pane.innerHTML = `${bar(`Import ${st.pos + 1} / ${st.queue.length}`)}<div class="body"><div class="fine">Aus deiner Liste: «${esc(e.src)}»</div><div id="ic" class="empty">Suche auf TMDB…</div></div>`;
    await search(e, e.query);
  };
  const search = async (e, q) => {
    const me = ++run; fuzzy = false;
    let r;
    try { r = await importSearch(q, e.media, !!e.filmOf); } catch (err) { r = null; }
    if (me !== run) return;
    results = r ? r.list : []; fuzzy = !!r && r.fuzzy; netErr = !r;
    pick = 0; rating = results[0] ? items.get(`${results[0].media_type}:${results[0].id}`)?.rating ?? 7 : 7;
    draw();
  };
  const draw = () => {
    const st = importState, e = st.queue[st.pos], x = results[pick];
    const ic = $('#ic', el);
    if (!ic) return;
    ic.className = '';
    const own = `<div class="row2" style="margin-top:10px"><input type="search" id="iq" placeholder="Titel anders schreiben" autocomplete="off" enterkeyhint="search"><button class="btn small" data-again style="flex:none">Suchen</button></div>`;
    if (!x) {
      ic.innerHTML = `<div class="empty">${netErr ? 'TMDB ist nicht erreichbar. Prüfe die Internetverbindung und tippe auf «Suchen».' : 'Kein Treffer gefunden. Versuch es mit einer anderen Schreibweise, zum Beispiel dem englischen Titel.'}</div>${own}<button class="btn" data-skip style="width:100%;margin-top:10px">Überspringen</button>`;
    } else {
      const exists = items.get(`${x.media_type}:${x.id}`);
      ic.innerHTML = `${fuzzy ? '<div class="fine" style="color:var(--or2);margin-top:8px">Nicht genau gefunden. Stimmt dieser Vorschlag?</div>' : ''}<div class="res" style="margin-top:10px">${poster(x.poster_path, 'w154')}<div class="t"><b>${esc(x.title || x.name)}</b>
        <div class="fine">${esc((x.release_date || x.first_air_date || '').slice(0, 4))} · ${x.media_type === 'movie' ? 'Film' : 'Serie'}</div>
        <span class="badge or">${STATUS[e.status]}${e.seasons.length ? ' · S' + e.seasons.join(', ') : e.allSeasons ? ' · alle Staffeln' : ''}${e.upto ? ' · bis Folge ' + e.upto : ''}${e.rewatch ? ' · Rewatch' : ''}</span>
        ${exists ? '<div class="fine" style="color:var(--or2)">Schon in deiner Liste, wird aktualisiert.</div>' : ''}</div></div>
        <details style="margin-top:8px"><summary class="fine">Falscher Treffer? ${results.length > 1 ? `Andere Ergebnisse (${results.length - 1})` : 'Anders suchen'}</summary>${results.map((r, i) => i === pick ? '' : `<button class="res" data-pick="${i}">${poster(r.poster_path, 'w92')}<div class="t"><b>${esc(r.title || r.name)}</b><div class="fine">${esc((r.release_date || r.first_air_date || '').slice(0, 4))} · ${r.media_type === 'movie' ? 'Film' : 'Serie'}</div></div></button>`).join('')}${own}</details>
        ${e.status === 'seen' ? `<div class="lbl">Deine Bewertung</div><div id="irt">${ratingHtml(rating)}</div>` : ''}
        <button class="btn pri" data-take style="width:100%;margin-top:12px">Übernehmen und weiter</button>
        <div class="row2" style="margin-top:8px"><button class="btn" data-skip>Überspringen</button><button class="btn" data-pause>Pause</button></div>`;
      if (e.status === 'seen') bindRating($('#irt', el), v => { rating = v; });
    }
    const iq = $('#iq', ic); if (iq) iq.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); $('[data-again]', ic).click(); } };
    ic.onclick = async ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.pick) { pick = +b.dataset.pick; draw(); }
      else if ('again' in b.dataset) { const q = ($('#iq', ic).value || '').trim() || e.query; b.disabled = true; b.textContent = 'Suche…'; await search(e, q); }
      else if ('skip' in b.dataset) { st.pos++; await saveImport(st); step(); }
      else if ('pause' in b.dataset) { closeSheet(el); renderView(); toast('Import pausiert. Weiter geht es in den Einstellungen.', null, null, 4000); }
      else if ('take' in b.dataset) { b.disabled = true; await take(e, x); st.pos++; st.done++; await saveImport(st); step(); }
    };
  };
  const take = async (e, x) => {
    let base;
    try { base = fromDetails(await details(x.media_type, x.id), x.media_type); }
    catch (err) { base = { media: x.media_type, tmdbId: x.id, title: x.title || x.name, year: (x.release_date || x.first_air_date || '').slice(0, 4), poster: x.poster_path, backdrop: x.backdrop_path, genres: [], seasons: [], cast: [], providers: [], overview: x.overview || '', animeGuess: (x.genre_ids || []).includes(16) }; }
    const id = `${x.media_type}:${x.id}`;
    const it = items.get(id) || newItem(base, e.status);
    await hydrate(it, base);
    Object.assign(it, { status: e.status, cat: base.animeGuess ? 'anime' : 'normal', checked: false });
    if (e.status === 'seen') { it.rating = rating; it.date = it.date || null; }
    const nums = (it.seasons || []).map(s => s.n);
    if (e.allSeasons) it.seasonsSeen = nums;
    else if (e.exceptLast) it.seasonsSeen = nums.slice(0, -1);
    else if (e.seasons.length) it.seasonsSeen = [...new Set(e.seasons)].sort((a, b) => a - b);
    for (const n of it.seasonsSeen || []) markEps(it, n);
    if (e.upto && it.media === 'tv') {
      // Folgen durchgehend gezählt: ganze Staffeln abhaken, die letzte nur bis zur genannten Folge
      let left = e.upto; const seen = [], eps = {};
      for (const ss of [...(it.seasons || [])].sort((a, b) => a.n - b.n)) {
        const a = airedEps(it, ss.n);
        if (left <= 0) break;
        if (!a) continue;
        seen.push(ss.n); eps[ss.n] = Math.min(left, a); left -= a;
      }
      if (seen.length) {
        it.seasonsSeen = seen; it.epsSeen = eps; it.epsConfirmed = true; it.seasonsNone = false;
        if (e.status === 'seen' && seen.some(n => eps[n] < airedEps(it, n))) it.status = 'watching';
      }
    }
    if (e.note && !it.note) it.note = e.note;
    if (e.rewatch) it.rewatch = true;
    if (e.filmOf) {
      const ser = [...items.values()].find(s => s.media === 'tv' && (norm(s.title).startsWith(norm(e.filmOf)) || norm(e.filmOf).startsWith(norm(s.title))));
      if (ser) it.partOf = ser.id;
    }
    await save(it);
  };
  step();
}

function renderSettings() {
  const lb = S.lastBackup ? new Date(S.lastBackup).toLocaleDateString('de-CH') : 'noch nie';
  return `<div class="block"><h4>TMDB-Zugang</h4>
    <div class="lbl">API Key</div><div class="row2"><input type="password" id="ak" value="${esc(S.apiKey)}" placeholder="Eingebauter Key aktiv" autocomplete="off"><button class="btn small" id="akshow" style="flex:none">Zeigen</button></div>
    <div class="fine" style="margin-top:6px">Leer lassen, dann gilt der eingebaute Key. Nur ausfüllen, falls der eingebaute einmal gesperrt wird.</div>
    <button class="btn pri" id="aksave" style="width:100%;margin-top:10px">Speichern und testen</button><div class="fine" id="akmsg" style="margin-top:8px"></div></div>

    <div class="block"><h4>Meine Abos</h4><div class="fine" style="margin-bottom:8px">Aktive Abos werden in der Watchlist grün hervorgehoben.</div>
    <div class="chips">${S.services.map(s => `<button class="chip ${S.active.includes(s) ? 'on' : ''}" data-svc="${esc(s)}" style="${S.active.includes(s) ? 'background:rgba(51,209,122,.2);border-color:var(--green);color:#bff5d6' : ''}">${esc(s)}</button>`).join('')}
    <button class="chip add" data-newsvc>+ Dienst</button></div></div>

    ${window.degunLooks ? `<div class="block"><h4>Saison-Looks</h4><div class="fine" style="margin-bottom:8px">Die App schmückt sich nach Jahreszeit und Feiertagen.${degunLooks.current() ? ` Aktuell: ${esc(degunLooks.current())}.` : ''}</div>
    <div class="seg"><button data-looks="1" class="${degunLooks.isOn() ? 'on' : ''}">Ein</button><button data-looks="0" class="${degunLooks.isOn() ? '' : 'on'}">Aus</button></div></div>` : ''}

    <div class="block"><h4>Personen</h4>${S.persons.map(p => `<div class="set-item"><span>${esc(p)}</span><button class="btn small danger" data-delperson="${esc(p)}">Entfernen</button></div>`).join('')}
    <button class="btn small" data-addperson style="margin-top:8px">+ Person</button></div>

    <div class="block"><h4>Tags</h4>${FIXED_TAGS.map(t => `<div class="set-item"><span>${esc(t)}</span><span class="fine">fest</span></div>`).join('')}
    ${S.tags.map(t => `<div class="set-item"><span>${esc(t)}</span><span><button class="btn small" data-rentag="${esc(t)}">Umbenennen</button> <button class="btn small danger" data-deltag="${esc(t)}">Löschen</button></span></div>`).join('')}
    <button class="btn small" data-addtag style="margin-top:8px">+ Eigener Tag</button></div>

    <div class="block"><h4>Liste importieren</h4><div class="fine" style="margin-bottom:10px">Text-Liste einfügen, z.B. deine Anime-Notiz. Jeder Titel wird einzeln bestätigt und bewertet.</div>
    ${importState ? `<button class="btn pri" data-iresume style="width:100%;margin-bottom:8px">Import fortsetzen (${importState.pos} / ${importState.queue.length})</button>` : ''}
    <button class="btn" data-istart style="width:100%">${importState ? 'Neuen Import starten' : 'Liste importieren'}</button></div>

    ${NEWS().dismissed.length ? `<div class="block"><h4>Abgelehnte Neuigkeiten</h4><button class="set-link" data-dismissed><span>${NEWS().dismissed.length} abgelehnte Staffeln, Folgen und Filme</span><b>›</b></button></div>` : ''}

    <div class="block"><h4>Backup</h4><div class="fine">Letztes Backup: ${esc(lb)} · ${items.size} Titel</div>
    <div class="row2" style="margin-top:10px"><button class="btn pri" data-backup>Exportieren</button><button class="btn" data-import>Importieren</button></div>
    <input type="file" id="imf" accept="application/json,.json" hidden>
    <div class="fine" style="margin-top:8px">Speichere die Datei in iCloud Drive. Beim Import werden die aktuellen Daten ersetzt.</div></div>

    <div class="block"><h4>Über</h4><div class="fine">ĐɆ₲Ʉ₦ Version 1. This product uses the TMDB API but is not endorsed or certified by TMDB. Daten und Bilder: The Movie Database (themoviedb.org).</div></div>`;
}

const titles = { seen: 'Gesehen', current: 'Currently watching', watch: 'Watchlist', stats: 'Statistik', settings: 'Einstellungen' };
function renderView() {
  const v = $('#view');
  const y = window.scrollY;
  v.innerHTML = { seen: renderSeen, current: renderCurrent, watch: renderWatch, stats: renderStats, settings: renderSettings }[ui.tab]();
  $('#viewTitle').textContent = titles[ui.tab];
  $('#viewTitle').classList.toggle('long', titles[ui.tab].length > 12);
  const ss = $('#ss'); if (ss) ss.value = ui.seen.sort;
  window.scrollTo(0, y);
  bindRows();
}
function setTab(t) {
  ui.tab = t;
  const v = $('#view'); v.classList.remove('fade'); void v.offsetWidth; v.classList.add('fade');
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $('#addBtn').hidden = t === 'settings' || t === 'stats';
  renderView();
  window.scrollTo(0, 0);
}

/* ========= Wischen zum Löschen ========= */
let suppressClick = false;
function bindRows() {
  document.querySelectorAll('#view .row').forEach(row => {
    let x0, y0, dx = 0, active = false, horiz = null;
    row.addEventListener('pointerdown', e => { x0 = e.clientX; y0 = e.clientY; dx = 0; active = true; horiz = null; });
    row.addEventListener('pointermove', e => {
      if (!active) return;
      const mx = e.clientX - x0, my = e.clientY - y0;
      if (horiz === null && (Math.abs(mx) > 8 || Math.abs(my) > 8)) horiz = Math.abs(mx) > Math.abs(my);
      if (!horiz) return;
      dx = Math.min(0, mx);
      row.classList.add('drag');
      row.style.transform = `translateX(${dx}px)`;
    });
    const end = async () => {
      if (!active) return;
      active = false;
      row.classList.remove('drag');
      if (horiz) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 300); }
      if (dx < -100) {
        row.style.transform = 'translateX(-110%)';
        haptic();
        const it = items.get(row.dataset.id);
        if (!it) return;
        const copy = { ...it };
        setTimeout(async () => {
          await remove(copy.id);
          toast(`«${copy.title}» gelöscht`, 'Rückgängig', () => save(copy), 5000);
        }, 180);
      } else row.style.transform = '';
    };
    row.addEventListener('pointerup', end);
    row.addEventListener('pointercancel', end);
  });
}

/* ========= Filter-Sheet (Gesehen) ========= */
function openFilter() {
  const f = ui.seen;
  const genres = [...new Set([...items.values()].flatMap(i => i.genres || []))].sort();
  const persons = [...new Set([...S.persons, ...[...items.values()].flatMap(i => i.persons)])];
  const opts = Array.from({ length: 20 }, (_, i) => (i + 1) / 2);
  const el = openSheet(`${bar('Filter')}<div class="body">
    <div class="lbl">Genre</div><select id="fg"><option value="">Alle Genres</option>${genres.map(g => `<option ${f.genre === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select>
    <div class="lbl">Person</div><select id="fp"><option value="">Alle Personen</option>${persons.map(p => `<option ${f.person === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
    <div class="lbl">Bewertung</div><div class="row2"><select id="fmin">${opts.map(o => `<option value="${o}" ${f.min === o ? 'selected' : ''}>ab ${fmtRating(o)}</option>`).join('')}</select>
    <select id="fmax">${opts.map(o => `<option value="${o}" ${f.max === o ? 'selected' : ''}>bis ${fmtRating(o)}</option>`).join('')}</select></div>
    <div class="row2" style="margin-top:16px"><button class="btn" id="fr">Zurücksetzen</button><button class="btn pri" id="fa">Anwenden</button></div></div>`, { short: true });
  $('#fr', el).onclick = () => { Object.assign(f, { genre: '', person: '', min: 0.5, max: 10 }); closeSheet(el); renderView(); };
  $('#fa', el).onclick = () => {
    f.genre = $('#fg', el).value; f.person = $('#fp', el).value;
    f.min = +$('#fmin', el).value; f.max = +$('#fmax', el).value;
    if (f.min > f.max) [f.min, f.max] = [f.max, f.min];
    closeSheet(el); renderView();
  };
}

/* ========= Backup ========= */
async function exportBackup() {
  const settings = { ...S };
  const data = { app: 'degun', v: 1, exported: new Date().toISOString(), settings, items: [...items.values()] };
  const name = `degun-backup-${today()}.json`;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: name });
    else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    S.lastBackup = Date.now(); await saveSettings(); renderView();
    toast('Backup erstellt');
  } catch (e) { if (e.name !== 'AbortError') toast('Backup fehlgeschlagen'); }
}
// Liste und Einstellungen in einem einzigen Schritt ersetzen: klappt alles, oder es bleibt alles, wie es war
function replaceAll(list, settings) {
  return new Promise((res, rej) => {
    const t = DB.db.transaction(['items', 'meta'], 'readwrite');
    t.oncomplete = () => res();
    t.onerror = t.onabort = () => rej(t.error || new Error('abort'));
    try {
      const st = t.objectStore('items');
      st.clear();
      for (const it of list) st.put(it);
      t.objectStore('meta').put({ k: 'settings', ...settings });
    } catch (e) { rej(e); t.abort(); }
  });
}
async function importBackup(file) {
  if (checking) { toast('Aktualisierung läuft noch. Bitte gleich nochmals versuchen.'); return; }
  let valid = false;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'degun' || !Array.isArray(data.items) || data.items.some(it => !it || !it.id || !it.title)) throw new Error('format');
    valid = true;
    if (!confirm(`${data.items.length} Titel aus dem Backup vom ${fmtDate(String(data.exported).slice(0, 10))} laden? Die aktuellen Daten werden ersetzt.`)) return;
    const old = !data.settings?.fullCheck1; // Backup von vor der Komplett-Prüfung
    for (const it of data.items) { if (old && it.checked !== true) it.checked = false; if (it.media === 'tv' && it.prevDate === undefined && it.date) it.prevDate = it.date; }
    const next = { ...S, ...data.settings, apiKey: data.settings?.apiKey || S.apiKey, fullCheck1: S.fullCheck1 || Date.now() };
    await replaceAll(data.items, next);
    items.clear();
    for (const it of data.items) items.set(it.id, it);
    S = next;
    await rependAll();
    renderView();
    toast(`${data.items.length} Titel wiederhergestellt`);
  } catch (e) { toast(valid ? 'Einlesen fehlgeschlagen. Deine Liste ist unverändert.' : 'Diese Datei ist kein gültiges ĐɆ₲Ʉ₦-Backup. Deine Liste ist unverändert.', null, null, 5000); }
}

/* ========= Globale Events ========= */
$('#view').addEventListener('click', async e => {
  const t = e.target;
  const open = t.closest('[data-open]');
  if (open) { e.stopPropagation(); openDetail(open.dataset.open); return; }
  const drl = t.closest('[data-drill]');
  if (drl) { openDrill(+drl.dataset.drill); return; }
  const yb = t.closest('[data-year]');
  if (yb) { statYear = yb.dataset.year; renderView(); scrollTo(0, 0); return; }
  const row = t.closest('.row,.tile,.wcard');
  if (row) { if (!suppressClick) openDetail(row.dataset.id); return; }
  const b = t.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.seg) {
    const map = { cat: ['seen', 'cat'], type: ['seen', 'type'], wcat: ['watch', 'cat'], xcat: ['current', 'cat'] }[d.seg];
    ui[map[0]][map[1]] = d.v; renderView();
  } else if ('filter' in d) openFilter();
  else if (d.wtag !== undefined) { ui.watch.tag = ui.watch.tag === d.wtag ? '' : d.wtag; renderView(); }
  else if ('avail' in d) { ui.watch.avail = !ui.watch.avail; renderView(); }
  else if (d.looks) { degunLooks.set(d.looks === '1'); renderView(); }
  else if ('backup' in d) exportBackup();
  else if ('import' in d) $('#imf').click();
  else if (d.svc) {
    S.active = S.active.includes(d.svc) ? S.active.filter(x => x !== d.svc) : [...S.active, d.svc];
    await saveSettings(); renderView();
  } else if ('newsvc' in d) {
    const s = (prompt('Name des Streamingdienstes (wie auf TMDB, z.B. «Sky Show»)') || '').trim();
    if (s && !S.services.includes(s)) { S.services.push(s); S.active.push(s); await saveSettings(); renderView(); }
  } else if ('addperson' in d) {
    const p = (prompt('Name der Person') || '').trim();
    if (p && !S.persons.includes(p)) { S.persons.push(p); await saveSettings(); renderView(); }
  } else if (d.delperson) {
    S.persons = S.persons.filter(x => x !== d.delperson); await saveSettings(); renderView();
  } else if ('addtag' in d) {
    const t2 = (prompt('Name des neuen Tags') || '').trim();
    if (t2 && !allTags().includes(t2)) { S.tags.push(t2); await saveSettings(); renderView(); }
  } else if (d.rentag) {
    const old = d.rentag, nw = (prompt('Neuer Name', old) || '').trim();
    if (!nw || nw === old || allTags().includes(nw)) return;
    S.tags = S.tags.map(x => x === old ? nw : x); await saveSettings();
    for (const it of items.values()) if (it.tags.includes(old)) { it.tags = it.tags.map(x => x === old ? nw : x); await DB.put('items', it); }
    renderView();
  } else if (d.deltag) {
    if (!confirm(`Tag «${d.deltag}» löschen? Er verschwindet bei allen Titeln.`)) return;
    S.tags = S.tags.filter(x => x !== d.deltag); await saveSettings();
    for (const it of items.values()) if (it.tags.includes(d.deltag)) { it.tags = it.tags.filter(x => x !== d.deltag); await DB.put('items', it); }
    renderView();
  } else if ('view' in d) { ui.seen.view = ui.seen.view === 'grid' ? 'list' : 'grid'; try { localStorage.setItem('degun-view', ui.seen.view); } catch (er) {} renderView(); }
  else if ('review' in d) startReview();
  else if ('refresh' in d) { if (checking) return; b.textContent = 'Aktualisiere…'; await checkNews(true); }
  else if ('inc' in d) { ui.seen.inc = !ui.seen.inc; renderView(); }
  else if ('dismissed' in d) openDismissed();
  else if (d.undismiss) { const N = NEWS(); N.dismissed = N.dismissed.filter(x => x.key !== d.undismiss); N.last = 0; await saveSettings(); renderView(); toast('Erscheint beim nächsten Aktualisieren wieder'); }
  else if ('wrapped' in d) openWrapped();
  else if ('istart' in d) openImportStart();
  else if ('iresume' in d) openImportRun();
  else if (b.id === 'akshow') {
    const i = $('#ak'); i.type = i.type === 'password' ? 'text' : 'password'; b.textContent = i.type === 'password' ? 'Zeigen' : 'Verbergen';
  } else if (b.id === 'aksave') {
    const msg = $('#akmsg');
    S.apiKey = $('#ak').value.trim(); await saveSettings();
    msg.textContent = 'Teste Verbindung…';
    try { await tmdb('/configuration'); msg.textContent = '✓ Verbindung zu TMDB funktioniert.'; msg.style.color = 'var(--green)'; }
    catch (err) { msg.textContent = err.message === 'badkey' ? '✗ Key ungültig. Bitte nochmals kopieren.' : err.message === 'nokey' ? 'Kein Key eingetragen.' : '✗ Keine Verbindung. Bist du online?'; msg.style.color = 'var(--red)'; }
  }
});
$('#view').addEventListener('input', e => {
  if (e.target.id === 'sq') {
    ui.seen.q = e.target.value;
    $('#seenList').innerHTML = seenListHtml();
    bindRows();
  }
});
$('#view').addEventListener('change', e => {
  if (e.target.id === 'ss') { ui.seen.sort = e.target.value; renderView(); }
  else if (e.target.id === 'wp') { ui.watch.person = e.target.value; renderView(); }
  else if (e.target.id === 'xp') { ui.current.person = e.target.value; renderView(); }
  else if (e.target.id === 'sy') { statYear = e.target.value; renderView(); }
  else if (e.target.id === 'imf' && e.target.files[0]) { importBackup(e.target.files[0]); e.target.value = ''; }
});
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
$('#bell').onclick = openNews;
/* Nach unten ziehen zum Aktualisieren */
{
  let y0 = null, dy = 0;
  const P = $('#ptr');
  addEventListener('touchstart', e => { if (scrollY <= 0 && !stack.length && ui.tab !== 'settings') { y0 = e.touches[0].clientY; dy = 0; } else y0 = null; }, { passive: true });
  addEventListener('touchmove', e => {
    if (y0 == null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    P.style.opacity = Math.min(1, dy / 90);
    P.style.transform = `translate(-50%, ${Math.min(dy * .5, 70) - 40}px) rotate(${dy * 2}deg)`;
    P.classList.toggle('ready', dy > 100);
  }, { passive: true });
  addEventListener('touchend', () => {
    if (y0 == null) return;
    const go = dy > 100 && !checking;
    y0 = null;
    if (!go) { P.style.opacity = 0; P.style.transform = ''; return; }
    haptic(); P.classList.add('spin');
    Promise.resolve(checkNews(true)).finally(() => { P.classList.remove('spin', 'ready'); P.style.opacity = 0; P.style.transform = ''; });
  });
}
$('#addBtn').onclick = openSearch;
/* Offline-Hinweis auf allen Tabs */
{
  const o = document.createElement('div');
  o.id = 'offline'; o.className = 'offline'; o.setAttribute('role', 'status');
  o.textContent = 'Offline: Suche und Neuigkeiten gehen gerade nicht';
  $('#view').before(o);
  const upd = () => { o.hidden = navigator.onLine !== false; };
  addEventListener('online', upd); addEventListener('offline', upd); addEventListener('pageshow', upd);
  document.addEventListener('visibilitychange', upd);
  upd();
}

/* ========= Erster Start (für Freunde) ========= */
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function openWelcome() {
  let step = 0;
  const ov = document.createElement('div');
  ov.className = 'onb';
  document.body.appendChild(ov);
  const done = async () => { S.onboarded = Date.now(); await saveSettings(); ov.remove(); renderView(); };
  const draw = () => {
    const dots = `<div class="onbdots">${[0, 1, 2, 3].map(i => `<i class="${i === step ? 'on' : ''}"></i>`).join('')}</div>`;
    let h = '';
    if (step === 0) h = `<img class="onblogo" src="icons/logo.png" alt=""><h2>Willkommen!</h2>
      <p>Hier sammelst du alles, was du schaust: Filme, Serien und Animes, mit Bewertung, Watchlist und Jahresrückblick.</p>
      <div class="onbmsg">«Viel Spass dermit. Und wehe, du gisch Oshi no Ko meh als 5 Stärn.»<b>Dario</b></div>
      <label class="lbl">Wie heisst du?</label><input id="onn" placeholder="Dein Vorname" value="${esc(S.name || '')}" autocomplete="given-name">`;
    else if (step === 1) h = `<h2>Deine Abos</h2><p>Welche Streamingdienste hast du? Titel, die dort laufen, werden grün markiert.</p>
      <div class="chips">${S.services.map(x => `<button class="chip ${S.active.includes(x) ? 'on' : ''}" data-oab="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
    else if (step === 2) h = `<h2>Deine Liste mitnehmen</h2><p>Hast du schon eine Liste in den Notizen? Füg sie ein, und die App findet die Titel für dich. Du bestätigst jeden einzeln.</p>
      <button class="btn pri big" data-oimp>Liste einfügen</button><p class="fine">Geht auch später unter Einstellungen → Liste importieren.</p>`;
    else h = `<h2>Drei Tipps</h2><div class="onbtips">
      <div><b>＋</b><span>Mit dem Plus unten rechts fügst du Titel hinzu.</span></div>
      <div><b>🔔</b><span>Die Glocke meldet neue Staffeln und Filme zu deinen Serien.</span></div>
      <div><b>💾</b><span>Deine Daten sind nur auf diesem iPhone. Mach regelmässig ein Backup, die App erinnert dich jede Woche.</span></div></div>`;
    ov.innerHTML = `<div class="onbin">${dots}<div class="onbc">${h}</div>
      <div class="onbbtns">${step < 3 ? '<button class="btn" data-oskip>Überspringen</button>' : ''}<button class="btn pri" data-onext>${step < 3 ? 'Weiter' : 'Los geht’s'}</button></div></div>`;
    const n = $('#onn', ov); if (n) n.oninput = () => { S.name = n.value.trim(); };
  };
  ov.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.oab) { const x = b.dataset.oab; S.active = S.active.includes(x) ? S.active.filter(y => y !== x) : [...S.active, x]; draw(); }
    else if ('oimp' in b.dataset) { await done(); openImportStart(); }
    else if ('oskip' in b.dataset) done();
    else if ('onext' in b.dataset) { haptic(); if (step < 3) { step++; draw(); await saveSettings(); } else done(); }
  });
  draw();
}
function openInstallHint() {
  const ov = document.createElement('div');
  ov.className = 'onb';
  ov.innerHTML = `<div class="onbin"><div class="onbc"><img class="onblogo" src="icons/logo.png" alt=""><h2>Zuerst installieren</h2>
    <p>Damit ĐɆ₲Ʉ₦ wie eine echte App funktioniert und deine Daten sicher bleiben, füge sie zum Home-Bildschirm hinzu:</p>
    <ol class="onbsteps"><li>Tippe unten links in der Adressleiste auf das <b>Menü</b> <svg class="mic" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="9" rx="2.5"/><path d="M4 17h16M4 21h10"/></svg></li><li>Tippe auf <b>Teilen</b> <span class="shr">⬆︎</span></li><li>Wähle <b>Zum Home-Bildschirm</b>, allenfalls zuerst «Mehr anzeigen»</li><li>Tippe auf <b>Hinzufügen</b> und öffne die App dort</li></ol>
    <p class="fine">Mit iOS 26 findest du «Teilen» unten rechts hinter den drei Punkten •••.</p>
    <p class="fine">Was du hier im Browser einträgst, ist in der installierten App nicht dabei.</p></div>
    <div class="onbbtns"><button class="btn" data-ianyway>Trotzdem im Browser nutzen</button></div></div>`;
  document.body.appendChild(ov);
  ov.querySelector('[data-ianyway]').onclick = () => { ov.remove(); try { sessionStorage.setItem('degun-browser', '1'); } catch (e) {} openWelcome(); };
}

/* ========= Start ========= */
(async () => {
  try {
    await DB.open();
    for (const it of await DB.all('items')) items.set(it.id, it);
    const meta = await DB.all('meta');
    const st = meta.find(m => m.k === 'settings');
    if (st) { const { k, ...rest } = st; S = { ...S, ...rest }; }
    const im = meta.find(m => m.k === 'import');
    if (im) { const { k, ...rest } = im; importState = rest; }
    /* Einmalige Komplett-Prüfung: nur jetzt alles auf ungeprüft setzen. Später eingelesene Backups gelten als geprüft. */
    if (!S.fullCheck1) {
      for (const it of items.values()) if (it.checked !== true) { it.checked = false; await DB.put('items', it); }
      S.fullCheck1 = Date.now(); await saveSettings();
    }
    if (!S.prevDate1) {
      for (const it of items.values()) if (it.media === 'tv' && it.prevDate === undefined && it.date) { it.prevDate = it.date; await DB.put('items', it); }
      S.prevDate1 = Date.now(); await saveSettings();
    }
    await linkSequels();
    await rependAll();
    // Bestehende Nutzer (mit Daten) überspringen den Willkommensbildschirm
    if (!S.onboarded && items.size) { S.onboarded = Date.now(); if (!S.name && S.persons.includes('Robin')) S.name = 'Dario'; await saveSettings(); }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) { toast('Speicher konnte nicht geöffnet werden'); }
  try { const vw = localStorage.getItem('degun-view'); if (vw) ui.seen.view = vw; } catch (e) {}
  setTab('seen');
  updateBell();
  // Zum Testen: …/degun/?welcome zeigt den Willkommensbildschirm erneut (Daten bleiben)
  if (/[?&]welcome\b/.test(location.search)) { history.replaceState(null, '', location.pathname); setTimeout(openWelcome, 2200); }
  else if (!S.onboarded && !items.size) {
    const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
    let br = false; try { br = sessionStorage.getItem('degun-browser') === '1'; } catch (e) {}
    setTimeout(() => (iOS && !isStandalone() && !br ? openInstallHint() : openWelcome()), 2200);
  }
  setTimeout(async () => { try { await syncCollections(); } catch (e) {} if (navigator.onLine !== false && Date.now() - (NEWS().last || 0) > 20 * 3600e3) checkNews(false); }, 2500);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
