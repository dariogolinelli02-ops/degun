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
let S = { news: { list: [], since: null, last: 0, dismissed: [], accepted: [] }, apiKey: '', active: ['Netflix', 'Crunchyroll'], services: SERVICES.slice(), persons: ['Robin'], tags: [], lastBackup: null };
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
  renderView();
}
async function remove(id) { items.delete(id); await DB.del('items', id); renderView(); }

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
    year: (d.release_date || d.first_air_date || '').slice(0, 4),
    poster: d.poster_path || null, backdrop: d.backdrop_path || null,
    genres, overview: d.overview || '',
    runtime: media === 'movie' ? (d.runtime || null) : null,
    epRuntime: media === 'tv' ? ep : null,
    seasons: media === 'tv' ? (d.seasons || []).filter(s => s.season_number > 0).map(s => ({ n: s.season_number, eps: s.episode_count, date: s.air_date || null, poster: s.poster_path || null })) : [],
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
  const d = {
    cat: it.cat || (it.animeGuess ? 'anime' : 'normal'),
    rating: it.rating ?? 7,
    date: it.status === 'seen' ? it.date : undefined,
    seasonsSeen: [...(it.seasonsSeen || [])],
    seasonsNone: !!it.seasonsNone,
    persons: [...(it.persons || [])],
    tags: [...(it.tags || [])],
    eps: { ...(it.epsSeen || {}) },
    epsConfirmed: true,
    sRatings: { ...(it.sRatings || {}) },
    sDates: { ...(it.sDates || {}) },
    rewatch: it.rewatch === true ? true : (it.status === 'seen' && typeof it.rewatch === 'boolean' ? it.rewatch : undefined)
  };
  const el = openSheet('', { short: true });
  const pane = $('.pane', el);
  const soft = () => {
    const probe = { ...it, ...d, epsSeen: { ...(it.epsSeen || {}), ...d.eps } };
    const b = $('#fsave', pane); if (b) b.disabled = missing(probe, target).length > 0;
  };
  const draw = () => {
    const probe = { ...it, ...d, epsSeen: { ...(it.epsSeen || {}), ...d.eps } };
    const rsn = it.media === 'tv' ? rateSeasons(probe) : [];
    for (const n of rsn) if (d.sRatings[n] == null) d.sRatings[n] = it.rating ?? 7;
    const miss = missing(probe, target);
    const L = (k, t) => `<div class="lbl ${miss.includes(k) ? 'miss' : ''}">${t}${miss.includes(k) ? ' · fehlt' : ''}</div>`;
    const y = pane.scrollTop;
    let h = `${bar(it.title)}<div class="body">
      ${L('cat', 'Kategorie')}<div class="seg"><button data-fcat="anime" class="${d.cat === 'anime' ? 'on' : ''}">Anime</button><button data-fcat="normal" class="${d.cat === 'normal' ? 'on' : ''}">Normal</button></div>`;
    if (target === 'seen' && it.media !== 'tv') h += `${L('rating', 'Bewertung')}<div id="frt">${ratingHtml(d.rating)}</div>
      ${L('date', 'Gesehen am')}<div class="row2"><input type="date" id="fdt" value="${esc(d.date || '')}"><button class="chip ${d.date === null ? 'on' : ''}" data-funk style="flex:none">Unbekannt</button></div>`;
    if (it.media === 'tv') {
      h += L('seasons', 'Gesehene Staffeln');
      h += (it.seasons || []).length
        ? `<div class="chips">${it.seasons.map(s => `<button class="chip ${d.seasonsSeen.includes(s.n) ? 'on' : ''}" data-fs="${s.n}">S${s.n}</button>`).join('')}
          ${target !== 'seen' ? `<button class="chip ${d.seasonsNone && !d.seasonsSeen.length ? 'on' : ''}" data-fnone>Noch keine fertig</button>` : ''}</div>
          ${it.seasons.filter(s => d.seasonsSeen.includes(s.n) && airedEps(it, s.n) > 0).map(s => {
            const tot = airedEps(it, s.n), cur = Math.min(d.eps[s.n] ?? tot, tot);
            return `<div class="epsrow"><span>S${s.n}: gesehen bis Folge</span><input type="number" inputmode="numeric" min="1" max="${tot}" value="${cur}" data-feps="${s.n}"><span>von ${tot}</span></div>`;
          }).join('')}`
        : '<div class="fine">Staffeln werden geladen…</div>';
      if (rsn.length) h += `${L('sdate', 'Bewertung und Datum pro Staffel')}${rsn.map(n => `<div class="sform"><b>Staffel ${n}</b><div data-fsr="${n}">${ratingHtml(d.sRatings[n])}</div>
        <div class="row2"><input type="date" data-fsd="${n}" value="${esc(d.sDates[n] || '')}"><button class="chip ${d.sDates[n] === null ? 'on' : ''}" data-fsu="${n}" style="flex:none">Unbekannt</button></div>
        ${it.prevDate ? `<button class="chip prevd" data-fprev="${n}">Früher eingetragen: ${fmtDate(it.prevDate)} · übernehmen</button>` : ''}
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
    else if (x.fs) { const n = +x.fs; d.seasonsSeen = d.seasonsSeen.includes(n) ? d.seasonsSeen.filter(v => v !== n) : [...d.seasonsSeen, n].sort((a, c) => a - c); d.seasonsNone = false; haptic(); }
    else if ('fnone' in x) { d.seasonsNone = !d.seasonsNone; if (d.seasonsNone) d.seasonsSeen = []; }
    else if (x.fp) d.persons = togglePerson(d.persons, x.fp);
    else if (x.ft) d.tags = d.tags.includes(x.ft) ? d.tags.filter(v => v !== x.ft) : [...d.tags, x.ft];
    else if (x.frw) d.rewatch = x.frw === '1';
    else if (x.fsu) { const n = +x.fsu; d.sDates[n] = d.sDates[n] === null ? undefined : null; }
    else if (x.fprev) { d.sDates[+x.fprev] = it.prevDate; }
    else if ('newperson' in x) { const p = (prompt('Name der Person') || '').trim(); if (!p || p === 'Allein') return; if (!S.persons.includes(p)) { S.persons.push(p); await saveSettings(); } d.persons = togglePerson(d.persons.filter(v => v !== p), p); }
    else if ('newtag' in x) { const t = (prompt('Name des neuen Tags') || '').trim(); if (!t) return; if (!allTags().includes(t)) { S.tags.push(t); await saveSettings(); } if (!d.tags.includes(t)) d.tags.push(t); }
    else if (b.id === 'fsave') {
      if (missing({ ...it, ...d, epsSeen: { ...(it.epsSeen || {}), ...d.eps } }, target).length) return;
      const { eps, ...rest } = d;
      const out = { ...rest, status: target, epsSeen: { ...(it.epsSeen || {}), ...eps } };
      if (target !== 'seen' || it.media === 'tv') { delete out.rating; delete out.date; }
      if (target !== 'seen' && it.rewatch === undefined) out.rewatch = false;
      Object.assign(it, out);
      syncAgg(it);
      if (target === 'seen') { const r = b.getBoundingClientRect(); sparks(r.left + r.width / 2, r.top); }
      it.pendingSeasons = (it.pendingSeasons || []).filter(p => p.kind === 'eps' || !it.seasonsSeen.includes(p.n));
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
      ${it.prevDate ? `<button class="chip prevd" id="ssp">Früher eingetragen: ${fmtDate(it.prevDate)} · übernehmen</button>` : ''}
      <button class="btn pri" id="sss" style="width:100%;margin-top:14px" ${date === undefined ? 'disabled' : ''}>Speichern</button></div>`;
    bindRating($('#ssr', el), v => { val = v; });
    dateBind($('#ssd', el), v => { date = v; }, draw, () => { $('#sss', el).disabled = date === undefined; });
    $('#ssu', el).onclick = () => { date = date === null ? undefined : null; draw(); };
    const sp = $('#ssp', el); if (sp) sp.onclick = () => { date = it.prevDate; draw(); };
    $('#sss', el).onclick = async e => {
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
async function addWithStatus(base, status, after) {
  const it = newItem(base, status);
  const done = async x => {
    await save(x);
    if (x.media === 'movie') syncCollections().catch(() => {});
    const link = x.partOf && items.get(x.partOf);
    toast(link ? `Hinzugefügt und mit «${link.title}» verknüpft` : `${STATUS[x.status]}: ${x.title}`);
    after && after(x);
  };
  if (status === 'watchlist') await done(it); else editForm(it, status, done);
}

/* ========= Detail ========= */
function openDetail(ref) {
  // ref: Item-ID (in Liste) oder {media, tmdbId} (aus Suche)
  const id = typeof ref === 'string' ? ref : `${ref.media}:${ref.tmdbId}`;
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
    const gs = (d.groups || []).filter(x => x.episodes?.length && x.episodes.every(e => e.season_number > 0)).sort((a, b) => a.order - b.order);
    if (gs.length > regular) return {
      id: c.id,
      seasons: gs.map((x, i) => {
        const eps = [...x.episodes].sort((a, b) => a.season_number - b.season_number || a.episode_number - b.episode_number);
        const dates = eps.map(e => e.air_date).filter(Boolean).sort();
        return { n: i + 1, eps: eps.length, date: dates[0] || null, cover: toRanges(eps) };
      })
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
      const L = seasons[seasons.length - 1];
      const maxCov = Math.max(0, ...it.eg.seasons.flatMap(s => s.cover.filter(c => c[0] === it.rawLastEp.s).map(c => c[2])));
      L.eps += Math.max(0, it.rawLastEp.e - maxCov);
      lastEp = { s: L.n, e: L.eps };
    }
  }
  it.seasons = seasons;
  it.lastEp = lastEp;
  if (it.rawNextEp) { const l = it.rawNextEp.e ? locateEp(it, it.rawNextEp.s, it.rawNextEp.e) : null; it.nextEp = { s: l ? l.s : (lastEp ? lastEp.s : seasons.length), date: it.rawNextEp.date }; }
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
  if (!it.egAt || Date.now() - it.egAt > 20 * 3600e3) {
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
  return { label: `${seen.length ? seasonRanges(seen) : '0'} von ${aired.length}${plus ? ` · +${plus} Folgen` : ''}`, pct: frac / aired.length * 100, next, newEps: ne, all: !next && !ne.length };
}
const pendingOpen = it => (it.pendingSeasons || []).filter(p => p.kind === 'eps' ? newEps(it).some(x => x.n === p.n) : !(it.seasonsSeen || []).includes(p.n));

const SICON = { watchlist: '<path d="M6 3h12v18l-6-4-6 4z"/>', watching: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>', paused: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>', seen: '<path d="M5 12.5l4.5 4.5L19 7.5"/>' };
const SLABEL = { watchlist: 'Watchlist', watching: 'Schaue ich', paused: 'Pausiert', seen: 'Gesehen' };
const ibar = (attr, cur) => `<div class="ibar">${Object.keys(SICON).map(k => `<button class="${cur === k ? 'on' : ''}" data-${attr}="${k}"><svg viewBox="0 0 24 24">${SICON[k]}</svg>${SLABEL[k]}</button>`).join('')}</div>`;

function detailHtml(it, inList) {
  const len = it.media === 'movie'
    ? (it.runtime ? `${Math.floor(it.runtime / 60)} h ${it.runtime % 60} min` : '')
    : (it.seasons?.length ? `${it.seasons.length} Staffel${it.seasons.length > 1 ? 'n' : ''} · ${it.seasons.reduce((a, s) => a + (s.eps || 0), 0)} Folgen` : '');
  const parent = it.partOf && items.get(it.partOf);
  const prev = it.seqOf && items.get(it.seqOf);
  const films = it.media === 'tv' ? [...items.values()].filter(x => x.partOf === it.id) : [];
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
        <label class="check"><input type="checkbox" id="du" ${it.date ? '' : 'checked'}> Datum unbekannt</label></div>`;
    }
    if (it.media === 'tv' && it.status === 'seen' && it.rating != null) {
      h += `<div class="block total"><div class="num">${numHtml(it.rating)}</div><div class="fine">Gesamt, Durchschnitt deiner Staffeln${it.date ? ` · zuletzt geschaut ${fmtDate(it.date)}` : ''}</div></div>`;
    }
    if (it.media === 'tv' && it.seasons?.length) {
      const pend = pendingOpen(it), rj = rejSeasons(it);
      h += `<div class="block">${H('seasons', 'Staffeln')}
        ${pr ? `<div class="progress-big"><b>${pr.all ? `${rj.length ? 'Für dich abgeschlossen' : 'Alle Staffeln gesehen'} <span class="okc inl">✓</span>` : pr.newEps?.length && !pr.next ? `Weiter bei Staffel ${pr.newEps[0].n}, Folge ${pr.newEps[0].total - pr.newEps[0].count + 1}` : pr.next ? `Weiter bei Staffel ${pr.next}` : 'Noch keine Staffel erschienen'}</b>
          <span>${esc(pr.label)}${it.tvStatus ? ` · ${esc(TVSTATUS[it.tvStatus] || it.tvStatus)}` : ''}${it.nextEp?.date ? ` · Nächste Folge S${it.nextEp.s} am ${fmtDate(it.nextEp.date)}` : ''}</span>
          <div class="prog big"><i style="width:${pr.pct}%"></i></div></div>` : ''}
        ${(pr?.newEps || []).map(x => `<div class="row2" style="margin:8px 0"><span class="badge or" style="flex:1;margin:0">S${x.n}: ${x.count} neue Folge${x.count > 1 ? 'n' : ''}</span><button class="btn small blue" data-epsdone="${x.n}" style="flex:none">Gesehen</button></div>`).join('')}
        ${rj.length ? `<div class="rejbox"><div><b>${it.dropped ? `Abgebrochen${it.seasonsSeen.length ? ' nach S' + Math.max(...it.seasonsSeen) : ''}` : esc(seasonRanges(rj)) + ' abgelehnt'}</b><span>${it.dropped ? 'Du schaust nicht weiter. Neue Staffeln werden nicht mehr gemeldet.' : 'Du schaust hier nicht weiter. Diese Staffeln zählen nicht zum Fortschritt.'}</span></div><button class="btn small" data-unreject>Doch weiterschauen</button></div>` : ''}
        ${pend.filter(p => p.kind !== 'eps').length ? `<div class="fine" style="margin:8px 0;color:var(--or2)">Vorgemerkt: ${pend.filter(p => p.kind !== 'eps').map(p => `S${p.n}${p.date && p.date > today() ? ' ab ' + fmtDate(p.date) : ''}`).join(', ')}</div>` : ''}
        ${it.status !== 'watchlist' ? `<div class="lbl">Gesehen (antippen)</div><div class="chips">
        ${it.seasons.map(s => `<button class="chip ${it.seasonsSeen.includes(s.n) ? 'on' : ''} ${rj.includes(s.n) ? 'rejc' : ''}" data-season="${s.n}">S${s.n}</button>`).join('')}
        ${ACTIVE(it.status) ? `<button class="chip ${it.seasonsNone && !it.seasonsSeen.length ? 'on' : ''}" data-snone>Noch keine fertig</button>` : ''}</div>
        ${rateSeasons(it).length ? `<div class="lbl ${miss.includes('srating') || miss.includes('sdate') ? 'miss' : ''}">Bewertung und Datum pro Staffel${miss.includes('srating') || miss.includes('sdate') ? ' · fehlt' : ''}</div>
          <div class="slist">${rateSeasons(it).map(n => { const r = (it.sRatings || {})[n], d = (it.sDates || {})[n]; return `<button class="srow ${r == null || d === undefined ? 'open' : ''}" data-srate="${n}"><b>S${n}</b>${r != null ? scoreHtml(r, 20) : '<span class="need">bewerten</span>'}<span class="sd">${d ? fmtDate(d) : d === null ? 'Datum unbekannt' : '<span class="need">Datum fehlt</span>'}</span><span class="chev">›</span></button>`; }).join('')}</div>` : ''}
        ${miss.includes('eps') ? `<div class="lbl miss">Folgenstand prüfen · fehlt</div><div class="fine">TMDB fasst bei manchen Animes mehrere Staffeln zusammen. Stimmt die Folgenzahl unten? Sonst korrigieren.</div>` : ''}
        ${it.seasons.filter(s => it.seasonsSeen.includes(s.n) && airedEps(it, s.n) > 0).map(s => {
          const tot = airedEps(it, s.n), cur = Math.min((it.epsSeen || {})[s.n] ?? tot, tot);
          return `<div class="epsrow"><span>S${s.n}: gesehen bis Folge</span><input type="number" inputmode="numeric" min="1" max="${tot}" value="${cur}" data-epsin="${s.n}"><span>von ${tot}</span></div>`;
        }).join('')}
        ${miss.includes('eps') ? `<button class="btn pri" data-epsok style="width:100%;margin-top:12px">Folgenstand stimmt</button>` : ''}` : ''}</div>`;
    }
    if (it.media === 'movie') {
      const series = [...items.values()].filter(x => x.media === 'tv').sort((a, b) => a.title.localeCompare(b.title));
      h += `<div class="block"><h4>Gehört zu Serie</h4><select id="po"><option value="">Keine</option>
        ${series.map(s => `<option value="${esc(s.id)}" ${it.partOf === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></div>`;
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
      const wasPending = (it.pendingSeasons || []).some(p => p.n === n);
      it.seasonsSeen = adding ? [...it.seasonsSeen, n].sort((a, c) => a - c) : it.seasonsSeen.filter(x => x !== n);
      if (adding) { it.seasonsNone = false; it.pendingSeasons = (it.pendingSeasons || []).filter(p => p.n !== n); markEps(it, n); }
      else if (it.epsSeen) { const e2 = { ...it.epsSeen }; delete e2[n]; it.epsSeen = e2; }
      haptic(); await save(it); render();
      if (adding && it.status !== 'watchlist' && complete(it, n) && (it.sRatings || {})[n] == null) seasonSheet(it, n, { todayDate: wasPending && it.status === 'seen' });
      if (!adding) { syncAgg(it); await save(it); render(); }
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
      it.seasonsNone = !it.seasonsNone; if (it.seasonsNone) it.seasonsSeen = [];
      await save(it); render();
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
  on('#du', 'change', async e => { const d = $('#dd', pane); d.disabled = e.target.checked; it.date = e.target.checked ? null : (d.value || today()); if (!e.target.checked && !d.value) d.value = it.date; await save(it); });
  on('#dd', 'change', async e => { it.date = e.target.value || null; await save(it); });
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
  const parent = it.partOf && items.get(it.partOf);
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
  if (days < 30) return '';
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

function renderWatch() {
  const f = ui.watch;
  const match = i => (f.cat === 'all' || i.cat === f.cat) && (!f.tag || i.tags.includes(f.tag)) && (!f.person || i.persons.includes(f.person)) && (!f.avail || available(i));
  const all = [...items.values()].filter(match).sort((a, b) => b.added - a.added);
  const extra = i => {
    const p = i.where ? [i.where] : (i.providers || []);
    return p.slice(0, 3).map(x => `<span class="badge ${isActive(x) ? 'ok' : ''}">${esc(x)}</span>`).join('') + i.tags.map(t => `<span class="badge or">${esc(t)}</span>`).join('');
  };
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
  const body = sec('Rewatch', all.filter(i => i.status === 'seen' && i.rewatch && !pendingOpen(i).length))
    + sec('Filme', all.filter(i => i.status === 'watchlist' && i.media === 'movie'))
    + sec('Serien', all.filter(i => i.media === 'tv' && (i.status === 'watchlist' || (!ACTIVE(i.status) && pendingOpen(i).length))), i => pendExtra(i) + extra(i));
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
function updateBell() {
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
  const targets = [...items.values()].filter(i => i.status === 'seen' || ACTIVE(i.status));
  const cols = new Map(), found = [];
  await pool(targets, 4, async it => {
    const fresh = fromDetails(await details(it.media, it.tmdbId), it.media);
    await hydrate(it, fresh);
    await DB.put('items', it);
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
        const released = !!s.date && s.date <= today();
        const backlog = released && s.date < N.since;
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
      if (!cols.has(it.collection.id)) cols.set(it.collection.id, tmdb(`/collection/${it.collection.id}`));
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
  N.last = Date.now();
  checking = false;
  await saveSettings();
  updateBell();
  renderView();
  const open = stack.find(s => s._news); if (open) open._news();
  if (manual) toast(found.length ? `${found.length} Neuigkeit${found.length > 1 ? 'en' : ''} gefunden` : 'Nichts Neues gefunden');
}
const newsLabel = x => x.type === 'season' ? `${x.title}: Staffel ${x.n}` : x.type === 'episodes' ? `${x.title}: neue Folgen in Staffel ${x.n}` : x.title;
function rejectNews(x) { const N = NEWS(); N.dismissed.push({ key: x.key, label: newsLabel(x) }); N.list = N.list.filter(y => y !== x); }
async function acceptMovieNews(x) {
  const src = items.get(x.fromId);
  let base;
  try { base = fromDetails(await details('movie', x.tmdbId), 'movie'); }
  catch (err) { base = { media: 'movie', tmdbId: x.tmdbId, title: x.title, year: (x.date || '').slice(0, 4), poster: x.poster, genres: [], seasons: [], cast: [], providers: [] }; }
  const it = newItem(base, 'watchlist');
  if (src) { it.cat = src.cat; if (src.media === 'tv') it.partOf = src.id; else it.seqOf = src.id; }
  await save(it);
  const N = NEWS(); N.accepted.push(x.key); N.list = N.list.filter(y => y !== x);
}
function newsCard(x) {
  const soon = !x.released && (!x.date || x.date > today());
  const when = x.released ? 'Jetzt verfügbar' : x.date ? (soon ? `Angekündigt: ${fmtDate(x.date)}` : (x.backlog ? `Erschienen ${x.date.slice(0, 4)}` : `Jetzt verfügbar seit ${fmtDate(x.date)}`)) : 'Angekündigt, Datum offen';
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
    const N = NEWS();
    const fresh = N.list.filter(x => !x.backlog), back = N.list.filter(x => x.backlog);
    const last = N.last ? new Date(N.last).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' }) : 'noch nie';
    $('.pane', el).innerHTML = `${bar('Neuigkeiten')}<div class="body">
      <div class="row2"><span class="fine">Zuletzt aktualisiert: ${esc(last)}</span><button class="btn small" data-check style="flex:none">${checking ? 'Aktualisiere…' : '↻ Aktualisieren'}</button></div>
      ${fresh.length ? `<h2 class="sec">Neu <small>${fresh.length}</small></h2>${fresh.map(newsCard).join('')}` : ''}
      ${back.length ? `<h2 class="sec">Schon erschienen, noch nicht gesehen <small>${back.length}</small></h2>
        <button class="btn small" data-rejall style="margin-bottom:8px">Alle in diesem Block ablehnen</button>${back.map(newsCard).join('')}` : ''}
      ${!N.list.length ? `<div class="empty">${checking ? 'Prüfe deine Titel auf TMDB…' : 'Nichts Neues. Sobald eine Staffel oder Fortsetzung zu deinen Titeln erscheint, siehst du sie hier.'}</div>` : ''}</div>`;
  };
  el._news = render;
  render();
  $('.pane', el).onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    const N = NEWS();
    if ('check' in b.dataset) { b.textContent = 'Aktualisiere…'; await checkNews(true); render(); return; }
    if ('rejall' in b.dataset) {
      const back = N.list.filter(x => x.backlog);
      if (!confirm(`${back.length} Einträge ablehnen?`)) return;
      N.dismissed.push(...back.map(x => ({ key: x.key, label: x.type === 'season' ? `${x.title}: Staffel ${x.n}` : x.type === 'episodes' ? `${x.title}: neue Folgen in Staffel ${x.n}` : x.title })));
      N.list = N.list.filter(x => !x.backlog);
    } else if (b.dataset.rej) {
      const x = N.list.find(y => y.key === b.dataset.rej); if (!x) return;
      N.dismissed.push({ key: x.key, label: x.type === 'season' ? `${x.title}: Staffel ${x.n}` : x.type === 'episodes' ? `${x.title}: neue Folgen in Staffel ${x.n}` : x.title });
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
function statData(year) {
  const all = [...items.values()];
  const seen = all.filter(i => i.status === 'seen' && (year === 'all' || (i.date || '').startsWith(year)));
  const watching = year === 'all' ? all.filter(i => ACTIVE(i.status)) : [];
  return { all, seen, watching };
}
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
function statCards(seen) {
  const rated = seen.filter(i => i.rating != null).sort((a, b) => b.rating - a.rating || (b.updated || 0) - (a.updated || 0));
  const top = rated[0];
  const genre = countBy(seen, i => i.genres)[0];
  const gTitles = genre ? seen.filter(i => (i.genres || []).includes(genre[0]) && i.poster).slice(0, 3) : [];
  const person = countBy(seen, i => (i.persons || []).filter(p => p !== 'Allein'))[0];
  const pTitle = person ? seen.find(i => i.persons.includes(person[0]) && i.backdrop) : null;
  const bg = x => x ? `background-image:url('${esc(x.backdrop ? IMG + 'w780' + x.backdrop : IMG + 'w342' + x.poster)}')` : '';
  let h = '<div class="scards">';
  if (top) h += `<button class="scard big" data-open="${esc(top.id)}" style="${bg(top)}"><span>Dein Top-Titel</span><b>${esc(top.title)}</b>${scoreHtml(top.rating, 26)}</button>`;
  if (genre) h += `<div class="scard"><span>Dein Genre</span><b>${esc(genre[0])}</b><small>${genre[1]} Titel</small><div class="gp">${gTitles.map(t => `<img src="${IMG}w154${esc(t.poster)}" alt="">`).join('')}</div></div>`;
  if (person) h += `<div class="scard" style="${bg(pTitle)}"><span>Am meisten mit</span><b>${esc(person[0])}</b><small>${person[1]} gemeinsame Titel</small></div>`;
  return h + '</div>';
}
function renderStats() {
  const years = [...new Set([...items.values()].filter(i => i.status === 'seen' && i.date).map(i => i.date.slice(0, 4)))].sort().reverse();
  if (statYear !== 'all' && !years.includes(statYear)) statYear = 'all';
  const { seen, watching } = statData(statYear);
  const rated = seen.filter(i => i.rating != null);
  const avg = rated.length ? rated.reduce((a, i) => a + i.rating, 0) / rated.length : 0;
  const mins = [...seen, ...watching].reduce((a, i) => a + minutesOf(i), 0);
  const k = (n, l) => `<div class="kpi"><b>${n}</b><span>${l}</span></div>`;
  let h = `<div class="ctrl"><select id="sy"><option value="all">Alle Jahre</option>${years.map(y => `<option ${statYear === y ? 'selected' : ''}>${y}</option>`).join('')}</select>
    <button class="btn pri" data-wrapped>Jahresrückblick</button></div>`;
  if (!seen.length) return h + `<div class="empty">${statYear === 'all' ? 'Sobald du Titel als gesehen erfasst, erscheinen hier deine Statistiken.' : 'In diesem Jahr gibt es noch keine datierten Titel.'}</div>`;
  h += `<div class="kpis">${k(seen.length, 'Titel gesehen')}${k('ca. ' + fmtHours(mins), 'Geschaute Zeit')}${k(fmtRating(Math.round(avg * 10) / 10), 'Ø Bewertung')}${k(seen.filter(i => i.rating >= 9).length, 'Titel mit 9 oder mehr')}</div>`;
  h += statCards(seen);
  const dated = seen.filter(i => i.date);
  if (statYear === 'all') {
    const ys = countBy(dated, i => i.date.slice(0, 4)).sort((a, b) => a[0].localeCompare(b[0]));
    h += `<div class="block"><h4>Titel pro Jahr</h4>${ys.length ? cols(ys) : '<div class="fine">Noch keine Titel mit Datum.</div>'}
      ${seen.length - dated.length ? `<div class="fine" style="margin-top:8px">${seen.length - dated.length} Titel ohne Datum sind hier nicht enthalten.</div>` : ''}</div>`;
  } else {
    const ms = MONTHS.map((m, i) => [m, dated.filter(x => +x.date.slice(5, 7) === i + 1).length]);
    h += `<div class="block"><h4>Titel pro Monat ${statYear}</h4>${cols(ms)}</div>`;
  }
  const dist = Array.from({ length: 10 }, (_, i) => [String(i + 1), rated.filter(r => Math.ceil(r.rating) === i + 1).length]);
  h += `<div class="block"><h4>Verteilung deiner Bewertungen</h4>${cols(dist)}<div class="fine" style="margin-top:6px">Halbe Sterne zählen zur nächsthöheren Zahl.</div></div>`;
  h += `<div class="block"><h4>Anime oder Normal</h4>${split(seen.filter(i => i.cat === 'anime').length, 'Anime', seen.filter(i => i.cat !== 'anime').length, 'Normal')}
    <div class="lbl" style="margin-top:16px">Film oder Serie</div>${split(seen.filter(i => i.media === 'movie').length, 'Filme', seen.filter(i => i.media === 'tv').length, 'Serien')}</div>`;
  h += `<div class="block"><h4>Top-Genres</h4>${bars(countBy(seen, i => i.genres).slice(0, 8))}</div>`;
  h += `<div class="block"><h4>Mit wem du schaust</h4>${bars(countBy(seen, i => i.persons.length ? i.persons : ['Nicht erfasst']).slice(0, 8), { blue: true })}</div>`;
  h += `<div class="block"><h4>Wo du schaust</h4>${bars(countBy(seen, i => i.tags).slice(0, 8))}</div>`;
  h += `<div class="block"><h4>Streamingdienste</h4>${bars(countBy(seen, i => i.where ? [i.where] : (i.providers || []).filter(isActive).slice(0, 1)).slice(0, 8), { blue: true })}
    <div class="fine" style="margin-top:6px">Eigene Angabe, sonst ein aktives Abo, auf dem der Titel läuft.</div></div>`;
  const best = [...rated].sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title)).slice(0, 10);
  h += `<div class="block"><h4>Deine Bestenliste</h4><div class="list">${best.map((i, n) => `<button class="res" data-open="${esc(i.id)}"><span class="rank">${n + 1}</span>${poster(i.poster, 'w92')}<div class="t"><b>${esc(i.title)}</b><div class="fine">${esc(i.year)} · ${typeLabel(i)}</div></div><div class="score">${scoreHtml(i.rating, 20)}</div></button>`).join('')}</div></div>`;
  return h;
}

/* ========= Jahresrückblick ========= */
function openWrapped() {
  const years = [...new Set([...items.values()].filter(i => i.status === 'seen' && i.date).map(i => i.date.slice(0, 4)))].sort().reverse();
  if (!years.length) { toast('Für den Rückblick braucht es Titel mit Datum'); return; }
  let year = statYear !== 'all' && years.includes(statYear) ? statYear : years[0];
  const el = openSheet('');
  const render = () => {
    const seen = [...items.values()].filter(i => i.status === 'seen' && (i.date || '').startsWith(year));
    const rated = seen.filter(i => i.rating != null);
    const mins = seen.reduce((a, i) => a + minutesOf(i), 0);
    const best = [...rated].sort((a, b) => b.rating - a.rating)[0];
    const genre = countBy(seen, i => i.genres)[0];
    const person = countBy(seen, i => i.persons)[0];
    const month = countBy(seen, i => MONTHS[+i.date.slice(5, 7) - 1])[0];
    const anime = seen.filter(i => i.cat === 'anime').length;
    const kino = seen.filter(i => i.tags.includes('Kino')).length;
    const avg = rated.length ? rated.reduce((a, i) => a + i.rating, 0) / rated.length : 0;
    const slide = (bg, inner) => `<section class="ws" style="--wbg:${bg}">${inner}</section>`;
    const slides = [
      slide('var(--or)', `<small>Dein Jahr ${year}</small><big>${seen.length}</big><p>Titel geschaut</p>`),
      slide('var(--bl)', `<small>Zeit vor dem Bildschirm</small><big>${Math.round(mins / 60)}</big><p>Stunden, also etwa ${Math.round(mins / 60 / 24 * 10) / 10} Tage am Stück</p>`),
      best ? slide('#ff4f00', `<small>Dein Highlight</small>${best.poster ? `<img src="${IMG}w342${esc(best.poster)}" alt="">` : ''}<h3>${esc(best.title)}</h3><p>★ ${fmtRating(best.rating)} von 10</p>`) : '',
      genre ? slide('#7c3aed', `<small>Dein Genre</small><h3>${esc(genre[0])}</h3><p>${genre[1]} Titel</p>`) : '',
      slide('var(--or)', `<small>Anime-Anteil</small><big>${seen.length ? Math.round(anime / seen.length * 100) : 0}%</big><p>${anime} Anime, ${seen.length - anime} Normal</p>`),
      person ? slide('var(--bl)', `<small>Am meisten geschaut mit</small><h3>${esc(person[0])}</h3><p>${person[1]} gemeinsame Titel</p>`) : '',
      month ? slide('#e11d48', `<small>Dein stärkster Monat</small><h3>${esc(month[0])}</h3><p>${month[1]} Titel${kino ? `, ${kino} davon im Kino` : ''}</p>`) : '',
      slide('#ff7a1a', `<small>Im Schnitt</small><big>${fmtRating(Math.round(avg * 10) / 10)}</big><p>Sterne pro Titel. Bis zum nächsten Jahr!</p>`)
    ].filter(Boolean);
    $('.pane', el).innerHTML = `${bar('Jahresrückblick')}<div class="body"><select id="wy">${years.map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select>
      <div class="wrap-s">${slides.join('')}</div><div class="row2" style="margin-top:10px"><button class="btn" data-wp>‹ Zurück</button><button class="btn pri" data-wn>Weiter ›</button></div></div>`;
    $('#wy', el).onchange = e => { year = e.target.value; render(); };
    const sc = $('.wrap-s', el);
    const go = d => sc.scrollBy({ left: d * sc.clientWidth, behavior: 'smooth' });
    $('[data-wp]', el).onclick = () => go(-1);
    $('[data-wn]', el).onclick = () => go(1);
  };
  render();
}

/* ========= Import (Text-Liste) ========= */
const ALIAS = {
  '7 deadly sins': 'The Seven Deadly Sins', 'aot': 'Attack on Titan', 'asassination classroom': 'Assassination Classroom',
  'cyberpunk edgerunner': 'Cyberpunk: Edgerunners', 'avatar': 'Avatar: The Last Airbender', 'oshi no ko my star': 'Oshi no Ko',
  'castlevania noctune': 'Castlevania: Nocturne', 'chainsaw men': 'Chainsaw Man', 'atelier of witch hat': 'Witch Hat Atelier',
  'frieren': "Frieren: Beyond Journey's End", 'code geas': 'Code Geass', 'promised neverland': 'The Promised Neverland',
  'black clover': 'Black Clover', 'demon slayer': 'Demon Slayer: Kimetsu no Yaiba', 'hell s paradise': "Hell's Paradise",
  'pokemon': 'Pokémon', 'to be hero x': 'To Be Hero X', 'darling in the franxx': 'DARLING in the FRANXX'
};
function parseImport(text) {
  const out = [];
  let status = 'seen';
  for (let raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^liste\s+(zum|zu)\s+schauen|^watchlist/i.test(line)) { status = 'watchlist'; continue; }
    if (/^liste\s+geschaut|^gesehen/i.test(line)) { status = 'seen'; continue; }
    if (!/^[-•*]/.test(line)) continue;
    let s = line.replace(/^[-•*]\s*/, '').replace(/[‘’`]/g, "'");
    const info = (s.match(/\(([^)]*)\)/) || [])[1] || '';
    let title = s.replace(/\([^)]*\)/g, '').trim();
    let rewatch = false;
    if (/\brewatch\b/i.test(title)) { rewatch = true; title = title.replace(/\brewatch\b/i, '').trim(); }
    let withFilm = false;
    if (/\s*&\s*film$/i.test(title)) { withFilm = true; title = title.replace(/\s*&\s*film$/i, '').trim(); }
    if (/\+\s*film/i.test(info)) withFilm = true;
    const inf = info.toLowerCase();
    let media = /^film$/.test(inf.trim()) ? 'movie' : (/s:|season|staffel|komplett|angefangen|vollständig/.test(inf) ? 'tv' : null);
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
    out.push({ src: line.replace(/^[-•*]\s*/, ''), query, media, status: st, seasons, allSeasons, exceptLast, rewatch, cat: 'anime' });
    if (withFilm) out.push({ src: `${title}: Film`, query, media: 'movie', status: 'seen', seasons: [], filmOf: query, cat: 'anime' });
  }
  // «XY Rewatch» auf der Watchlist: als Rewatch-Markierung am Original statt als eigener Eintrag
  for (const r of out.filter(o => o.rewatch && o.status === 'watchlist')) {
    const orig = out.find(o => o !== r && norm(o.query) === norm(r.query));
    if (orig) { orig.rewatch = true; out.splice(out.indexOf(r), 1); }
  }
  return out;
}
const IMPORT_KEY = 'import';
async function saveImport(st) { await DB.put('meta', { k: IMPORT_KEY, ...st }); importState = st; }
let importState = null;

function openImportStart() {
  const el = openSheet(`${bar('Liste importieren')}<div class="body">
    <div class="fine">Füge deine Liste ein, z.B. aus der Notizen-App. Jede Zeile beginnt mit «-». Eine Zeile «Liste zum Schauen:» schaltet auf Watchlist um. Angaben in Klammern wie «(S: 1,2)», «(komplett)», «(angefangen)» oder «(Film)» werden erkannt. Alle Titel landen unter Anime.</div>
    <textarea id="it" style="min-height:260px;margin-top:10px" placeholder="- Death Note (komplett)&#10;- Tokyo Ghoul (1. Season)"></textarea>
    <button class="btn pri" id="ip" style="width:100%;margin-top:10px">Liste prüfen</button><div id="iprev"></div></div>`);
  $('#ip', el).onclick = () => {
    const list = parseImport($('#it', el).value);
    const cnt = s => list.filter(x => x.status === s).length;
    $('#iprev', el).innerHTML = list.length ? `<div class="block"><h4>Erkannt: ${list.length} Titel</h4>
      <div class="fine">${cnt('seen')} gesehen · ${cnt('watching')} am Schauen · ${cnt('watchlist')} Watchlist${list.filter(x => x.filmOf).length ? ` · davon ${list.filter(x => x.filmOf).length} Filme zu Serien` : ''}</div>
      <div style="margin-top:10px;font-size:14px">${list.map(x => `<div class="set-item"><span>${esc(x.query)}${x.filmOf ? ' (Film)' : ''}</span><span class="badge ${x.status === 'seen' ? 'or' : ''}">${STATUS[x.status]}${x.seasons.length ? ' · S' + x.seasons.join(',') : ''}${x.rewatch ? ' · Rewatch' : ''}</span></div>`).join('')}</div>
      <button class="btn pri" id="igo" style="width:100%;margin-top:12px">Durchlauf starten</button></div>` : '<div class="empty">Keine Zeilen mit «-» gefunden.</div>';
    const go = $('#igo', el);
    if (go) go.onclick = async () => { await saveImport({ queue: list, pos: 0, done: 0 }); closeSheet(el); openImportRun(); };
  };
}

function openImportRun() {
  if (!apiKey()) { toast('Zuerst den TMDB-Key eintragen'); return; }
  const el = openSheet('');
  let results = [], pick = 0, rating = 7;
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
    try {
      const r = await tmdb('/search/multi', { query: e.query, include_adult: 'false' });
      results = (r.results || []).filter(x => (x.media_type === 'movie' || x.media_type === 'tv') && (!e.media || x.media_type === e.media));
      if (e.filmOf) results = results.filter(x => x.media_type === 'movie' && (x.genre_ids || []).includes(16));
      results.sort((a, b) => ((b.genre_ids || []).includes(16) - (a.genre_ids || []).includes(16)) || (b.popularity || 0) - (a.popularity || 0));
      results = results.slice(0, 8);
    } catch (err) { results = []; }
    pick = 0; rating = 7;
    draw();
  };
  const draw = () => {
    const st = importState, e = st.queue[st.pos], x = results[pick];
    const ic = $('#ic', el);
    if (!ic) return;
    ic.className = '';
    if (!x) {
      ic.innerHTML = `<div class="empty">Kein Treffer gefunden. Du kannst den Titel später über + selbst suchen.</div><button class="btn" data-skip style="width:100%;margin-top:10px">Überspringen</button>`;
    } else {
      const exists = items.get(`${x.media_type}:${x.id}`);
      ic.innerHTML = `<div class="res" style="margin-top:10px">${poster(x.poster_path, 'w154')}<div class="t"><b>${esc(x.title || x.name)}</b>
        <div class="fine">${esc((x.release_date || x.first_air_date || '').slice(0, 4))} · ${x.media_type === 'movie' ? 'Film' : 'Serie'}</div>
        <span class="badge or">${STATUS[e.status]}${e.seasons.length ? ' · S' + e.seasons.join(', ') : e.allSeasons ? ' · alle Staffeln' : ''}${e.rewatch ? ' · Rewatch' : ''}</span>
        ${exists ? '<div class="fine" style="color:var(--or2)">Schon in deiner Liste, wird aktualisiert.</div>' : ''}</div></div>
        ${results.length > 1 ? `<details style="margin-top:8px"><summary class="fine">Falscher Treffer? Andere Ergebnisse (${results.length - 1})</summary>${results.map((r, i) => i === pick ? '' : `<button class="res" data-pick="${i}">${poster(r.poster_path, 'w92')}<div class="t"><b>${esc(r.title || r.name)}</b><div class="fine">${esc((r.release_date || r.first_air_date || '').slice(0, 4))} · ${r.media_type === 'movie' ? 'Film' : 'Serie'}</div></div></button>`).join('')}</details>` : ''}
        ${e.status === 'seen' ? `<div class="lbl">Deine Bewertung</div><div id="irt">${ratingHtml(rating)}</div>` : ''}
        <button class="btn pri" data-take style="width:100%;margin-top:12px">Übernehmen und weiter</button>
        <div class="row2" style="margin-top:8px"><button class="btn" data-skip>Überspringen</button><button class="btn" data-pause>Pause</button></div>`;
      if (e.status === 'seen') bindRating($('#irt', el), v => { rating = v; });
    }
    ic.onclick = async ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.pick) { pick = +b.dataset.pick; draw(); }
      else if ('skip' in b.dataset) { st.pos++; await saveImport(st); step(); }
      else if ('pause' in b.dataset) { closeSheet(el); renderView(); toast('Import pausiert. Weiter geht es in den Einstellungen.', null, null, 4000); }
      else if ('take' in b.dataset) { b.disabled = true; await take(e, x); st.pos++; st.done++; await saveImport(st); step(); }
    };
  };
  const take = async (e, x) => {
    let base;
    try { base = fromDetails(await details(x.media_type, x.id), x.media_type); }
    catch (err) { base = { media: x.media_type, tmdbId: x.id, title: x.title || x.name, year: (x.release_date || x.first_air_date || '').slice(0, 4), poster: x.poster_path, backdrop: x.backdrop_path, genres: [], seasons: [], cast: [], providers: [], overview: x.overview || '', animeGuess: true }; }
    const id = `${x.media_type}:${x.id}`;
    const it = items.get(id) || newItem(base, e.status);
    await hydrate(it, base);
    Object.assign(it, { status: e.status, cat: 'anime', checked: false });
    if (e.status === 'seen') { it.rating = rating; it.date = it.date || null; }
    const nums = (it.seasons || []).map(s => s.n);
    if (e.allSeasons) it.seasonsSeen = nums;
    else if (e.exceptLast) it.seasonsSeen = nums.slice(0, -1);
    else if (e.seasons.length) it.seasonsSeen = [...new Set(e.seasons)].sort((a, b) => a - b);
    for (const n of it.seasonsSeen || []) markEps(it, n);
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

    <div class="block"><h4>Personen</h4>${S.persons.map(p => `<div class="set-item"><span>${esc(p)}</span>${p === 'Robin' ? '<span class="fine">fest</span>' : `<button class="btn small danger" data-delperson="${esc(p)}">Entfernen</button>`}</div>`).join('')}
    <button class="btn small" data-addperson style="margin-top:8px">+ Person</button></div>

    <div class="block"><h4>Tags</h4>${FIXED_TAGS.map(t => `<div class="set-item"><span>${esc(t)}</span><span class="fine">fest</span></div>`).join('')}
    ${S.tags.map(t => `<div class="set-item"><span>${esc(t)}</span><span><button class="btn small" data-rentag="${esc(t)}">Umbenennen</button> <button class="btn small danger" data-deltag="${esc(t)}">Löschen</button></span></div>`).join('')}
    <button class="btn small" data-addtag style="margin-top:8px">+ Eigener Tag</button></div>

    <div class="block"><h4>Liste importieren</h4><div class="fine" style="margin-bottom:10px">Text-Liste einfügen, z.B. deine Anime-Notiz. Jeder Titel wird einzeln bestätigt und bewertet.</div>
    ${importState ? `<button class="btn pri" data-iresume style="width:100%;margin-bottom:8px">Import fortsetzen (${importState.pos} / ${importState.queue.length})</button>` : ''}
    <button class="btn" data-istart style="width:100%">${importState ? 'Neuen Import starten' : 'Liste importieren'}</button></div>

    ${NEWS().dismissed.length ? `<div class="block"><h4>Abgelehnte Neuigkeiten</h4>${NEWS().dismissed.slice().reverse().map(x => `<div class="set-item"><span>${esc(x.label)}</span><button class="btn small" data-undismiss="${esc(x.key)}">Wiederherstellen</button></div>`).join('')}</div>` : ''}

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
async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'degun' || !Array.isArray(data.items)) throw new Error('format');
    if (!confirm(`${data.items.length} Titel aus dem Backup vom ${fmtDate(String(data.exported).slice(0, 10))} laden? Die aktuellen Daten werden ersetzt.`)) return;
    await DB.clear('items'); items.clear();
    const old = !data.settings?.fullCheck1; // Backup von vor der Komplett-Prüfung
    for (const it of data.items) { if (old && it.checked !== true) it.checked = false; if (it.media === 'tv' && it.prevDate === undefined && it.date) it.prevDate = it.date; items.set(it.id, it); await DB.put('items', it); }
    S = { ...S, ...data.settings, apiKey: data.settings?.apiKey || S.apiKey, fullCheck1: S.fullCheck1 || Date.now() };
    await saveSettings();
    renderView();
    toast(`${data.items.length} Titel wiederhergestellt`);
  } catch (e) { toast('Diese Datei ist kein gültiges ĐɆ₲Ʉ₦-Backup'); }
}

/* ========= Globale Events ========= */
$('#view').addEventListener('click', async e => {
  const t = e.target;
  const open = t.closest('[data-open]');
  if (open) { e.stopPropagation(); openDetail(open.dataset.open); return; }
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
  else if (e.target.id === 'imf' && e.target.files[0]) importBackup(e.target.files[0]);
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
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) { toast('Speicher konnte nicht geöffnet werden'); }
  try { const vw = localStorage.getItem('degun-view'); if (vw) ui.seen.view = vw; } catch (e) {}
  setTab('seen');
  updateBell();
  setTimeout(async () => { try { await syncCollections(); } catch (e) {} if (navigator.onLine !== false && Date.now() - (NEWS().last || 0) > 20 * 3600e3) checkNews(false); }, 2500);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
