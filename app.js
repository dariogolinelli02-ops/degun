'use strict';
{
/* ========= Konstanten ========= */
const API = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/';
const FIXED_TAGS = ['Kino', 'Zuhause', 'Unterwegs', 'Bei Drittperson'];
const SERVICES = ['Netflix', 'Crunchyroll', 'Disney Plus', 'Sky', 'Amazon Prime Video', 'Apple TV Plus', 'Paramount Plus', 'blue TV'];
const DEFAULT_KEY = '85b38dcbb75fe57d148733556984b557';
const apiKey = () => S.apiKey || DEFAULT_KEY;
const STATUS = { watchlist: 'Watchlist', watching: 'Am Schauen', seen: 'Gesehen' };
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
let S = { apiKey: '', active: ['Netflix', 'Crunchyroll'], services: SERVICES.slice(), persons: ['Robin'], tags: [], lastBackup: null };
const ui = {
  tab: 'seen',
  seen: { cat: 'all', type: 'all', q: '', sort: 'date', genre: '', person: '', min: 0.5, max: 10 },
  watch: { cat: 'all', tag: '', person: '', avail: false }
};

const saveSettings = () => DB.put('meta', { k: 'settings', ...S });
async function save(it) {
  it.updated = Date.now();
  items.set(it.id, it);
  await DB.put('items', it);
  renderView();
}
async function remove(id) { items.delete(id); await DB.del('items', id); renderView(); }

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
    seasons: media === 'tv' ? (d.seasons || []).filter(s => s.season_number > 0).map(s => ({ n: s.season_number, eps: s.episode_count })) : [],
    cast: (d.credits?.cast || []).slice(0, 5).map(c => ({ n: c.name, c: c.character, p: c.profile_path })),
    trailer: pickTrailer(d.videos),
    providers: pickProviders(d['watch/providers']),
    providersAt: Date.now(),
    animeGuess: (d.genres || []).some(g => g.id === 16)
  };
}

/* ========= Hilfen ========= */
const isActive = name => S.active.some(a => norm(name).includes(norm(a)) || norm(a).includes(norm(name)));
const available = it => (it.providers || []).some(isActive) || (it.where && isActive(it.where));
const poster = (p, w = 'w185', cls = '') => p ? `<img class="${cls}" loading="lazy" src="${IMG}${w}${esc(p)}" alt="">` : `<div class="ph ${cls}">kein Bild</div>`;
const typeLabel = it => it.media === 'movie' ? 'Film' : 'Serie';
const allTags = () => [...FIXED_TAGS, ...S.tags];

function starsSvg(val) {
  let out = '';
  for (let i = 1; i <= 10; i++) {
    const f = val >= i ? 100 : val >= i - 0.5 ? 50 : 0;
    out += `<svg viewBox="0 0 24 24"><defs><linearGradient id="g${i}"><stop offset="${f}%" stop-color="#ff7a1a"/><stop offset="${f}%" stop-color="#2a3050"/></linearGradient></defs><path fill="url(#g${i})" d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3 6.1 20.6l1.3-6.6L2.5 9.4l6.6-.8z"/></svg>`;
  }
  return out;
}
function ratingHtml(val) {
  const p = ((val - 0.5) / 9.5) * 100;
  return `<div class="rate"><div class="num">${fmtRating(val)}<small> / 10</small></div><div class="stars">${starsSvg(val)}</div>
  <input type="range" min="0.5" max="10" step="0.5" value="${val}" style="--p:${p}%" aria-label="Bewertung"></div>`;
}
function bindRating(root, onChange, onCommit) {
  const r = $('input[type=range]', root);
  let last = +r.value;
  r.addEventListener('input', () => {
    const v = +r.value;
    if (v !== last) { haptic(); last = v; }
    $('.num', root).innerHTML = `${fmtRating(v)}<small> / 10</small>`;
    $('.stars', root).innerHTML = starsSvg(v);
    r.style.setProperty('--p', ((v - 0.5) / 9.5) * 100 + '%');
    onChange && onChange(v);
  });
  r.addEventListener('change', () => onCommit && onCommit(+r.value));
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

/* ========= Abschluss (Datum + Pflicht-Bewertung) ========= */
function finishSheet(it, onDone) {
  let val = it.rating ?? 7;
  let unknown = it.id && items.has(it.id) ? it.date === null && it.status === 'seen' : false;
  const el = openSheet(`${bar(it.title)}<div class="body">
    <div class="lbl">Bewertung</div><div id="rt">${ratingHtml(val)}</div>
    <div class="lbl">Gesehen am</div>
    <input type="date" id="fd" value="${esc(it.date || today())}" ${unknown ? 'disabled' : ''}>
    <label class="check"><input type="checkbox" id="fu" ${unknown ? 'checked' : ''}> Datum unbekannt</label>
    <button class="btn pri" id="fs" style="width:100%;margin-top:10px">Als gesehen speichern</button></div>`, { short: true });
  bindRating($('#rt', el), v => { val = v; });
  $('#fu', el).onchange = e => { $('#fd', el).disabled = e.target.checked; };
  $('#fs', el).onclick = () => {
    it.status = 'seen';
    it.rating = val;
    it.date = $('#fu', el).checked ? null : ($('#fd', el).value || null);
    closeSheet(el);
    onDone(it);
  };
}

/* ========= Neuer Eintrag ========= */
function newItem(base, status) {
  const it = {
    ...base, id: `${base.media}:${base.tmdbId}`, status,
    cat: base.animeGuess ? 'anime' : 'normal',
    date: null, startDate: null, rating: null, persons: [], tags: [], note: '',
    seasonsSeen: [], partOf: null, rewatch: false, where: '', added: Date.now()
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
    const link = x.partOf && items.get(x.partOf);
    toast(link ? `Hinzugefügt und mit «${link.title}» verknüpft` : `${STATUS[x.status]}: ${x.title}`);
    after && after(x);
  };
  if (status === 'seen') finishSheet(it, done); else await done(it);
}

/* ========= Detail ========= */
function openDetail(ref) {
  // ref: Item-ID (in Liste) oder {media, tmdbId} (aus Suche)
  const id = typeof ref === 'string' ? ref : `${ref.media}:${ref.tmdbId}`;
  let temp = items.get(id) ? null : { media: ref.media, tmdbId: ref.tmdbId, title: ref.title || '', year: ref.year || '', poster: ref.poster || null, backdrop: ref.backdrop || null, genres: [], cast: [], providers: [], seasons: [], overview: ref.overview || '', animeGuess: !!ref.animeGuess };
  const el = openSheet('');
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
      if (cur) { Object.assign(cur, fresh); save(cur); } else temp = { ...temp, ...fresh };
      if (el.isConnected) render();
    }).catch(() => {});
  }
}

function detailHtml(it, inList) {
  const meta = [it.year, typeLabel(it), ...(it.genres || []).slice(0, 3)].filter(Boolean).map(x => `<span class="badge">${esc(x)}</span>`).join('');
  const len = it.media === 'movie'
    ? (it.runtime ? `${Math.floor(it.runtime / 60)} h ${it.runtime % 60} min` : '')
    : (it.seasons?.length ? `${it.seasons.length} Staffel${it.seasons.length > 1 ? 'n' : ''} · ${it.seasons.reduce((a, s) => a + (s.eps || 0), 0)} Folgen` : '');
  const parent = it.partOf && items.get(it.partOf);
  const films = it.media === 'tv' ? [...items.values()].filter(x => x.partOf === it.id) : [];
  const provs = (it.providers || []).map(p => `<span class="badge ${isActive(p) ? 'ok' : ''}">${esc(p)}</span>`).join('') || '<span class="fine">Keine Streaming-Angaben für die Schweiz</span>';

  let h = `${bar('')}<div class="body">
  <div class="hero"><div class="bd" style="background-image:url('${it.backdrop ? IMG + 'w780' + esc(it.backdrop) : it.poster ? IMG + 'w342' + esc(it.poster) : ''}')"></div>
   <div class="in">${poster(it.poster, 'w342', 'poster')}<div><h2>${esc(it.title)}</h2>
   ${it.original && it.original !== it.title ? `<div class="sub">${esc(it.original)}</div>` : ''}
   <div class="meta">${meta}${inList ? `<span class="badge or">${it.cat === 'anime' ? 'Anime' : 'Normal'}</span>` : ''}</div>
   ${len ? `<div class="sub">${esc(len)}</div>` : ''}
   ${parent ? `<button class="badge or" data-open="${esc(parent.id)}" style="border:0">Gehört zu: ${esc(parent.title)} ›</button>` : ''}
   </div></div></div>`;

  if (!inList) {
    h += `<div class="block"><h4>Hinzufügen</h4><div class="actions">
      <button class="btn" data-add="watchlist">Watchlist</button>
      <button class="btn" data-add="watching">Am Schauen</button>
      <button class="btn pri" data-add="seen">Gesehen</button></div></div>`;
  } else {
    h += `<div class="block"><h4>Status</h4><div class="actions">
      ${Object.entries(STATUS).map(([k, v]) => `<button class="btn ${it.status === k ? 'on' : ''}" data-status="${k}">${v}</button>`).join('')}</div>
      ${it.status === 'watching' ? `<button class="btn blue" data-finish style="width:100%;margin-top:10px">Fertig geschaut</button>
        ${it.media === 'tv' ? `<div class="lbl">Angefangen am (optional)</div><input type="date" id="sd" value="${esc(it.startDate || '')}">` : ''}` : ''}
      <div class="lbl">Kategorie</div>
      <div class="seg"><button data-cat="anime" class="${it.cat === 'anime' ? 'on' : ''}">Anime</button><button data-cat="normal" class="${it.cat === 'normal' ? 'on' : ''}">Normal</button></div>
      ${it.status !== 'watchlist' ? `<label class="check"><input type="checkbox" id="rw" ${it.rewatch ? 'checked' : ''}> Rewatch geplant</label>` : ''}
    </div>`;

    if (it.status === 'seen') {
      h += `<div class="block"><h4>Deine Bewertung</h4><div id="rt">${ratingHtml(it.rating ?? 7)}</div>
        <div class="lbl">Gesehen am</div>
        <input type="date" id="dd" value="${esc(it.date || '')}" ${it.date ? '' : 'disabled'}>
        <label class="check"><input type="checkbox" id="du" ${it.date ? '' : 'checked'}> Datum unbekannt</label></div>`;
    }
    if (it.media === 'tv' && it.status !== 'watchlist' && it.seasons?.length) {
      h += `<div class="block"><h4>Gesehene Staffeln</h4><div class="chips">
        ${it.seasons.map(s => `<button class="chip ${it.seasonsSeen.includes(s.n) ? 'on' : ''}" data-season="${s.n}">S${s.n}</button>`).join('')}</div></div>`;
    }
    if (it.media === 'movie') {
      const series = [...items.values()].filter(x => x.media === 'tv').sort((a, b) => a.title.localeCompare(b.title));
      h += `<div class="block"><h4>Gehört zu Serie</h4><select id="po"><option value="">Keine</option>
        ${series.map(s => `<option value="${esc(s.id)}" ${it.partOf === s.id ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select></div>`;
    }
    h += `<div class="block"><h4>Mit wem</h4><div class="chips">
      ${S.persons.map(p => `<button class="chip blue ${it.persons.includes(p) ? 'on' : ''}" data-person="${esc(p)}">${esc(p)}</button>`).join('')}
      <button class="chip add" data-newperson>+ Person</button></div>
      <div class="lbl">Wo</div><div class="chips">
      ${allTags().map(t => `<button class="chip ${it.tags.includes(t) ? 'on' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}
      <button class="chip add" data-newtag>+ Neuer Tag</button></div></div>`;
  }

  h += `<div class="block"><h4>Streaming in der Schweiz</h4><div class="prov">${provs}</div>
    ${inList ? `<div class="lbl">Eigene Angabe (überschreibt)</div><input type="text" id="wh" placeholder="z.B. Crunchyroll" value="${esc(it.where || '')}">` : ''}
    ${it.trailer ? `<a class="btn pri" style="display:flex;align-items:center;justify-content:center;gap:8px;margin-top:12px;text-decoration:none" href="https://www.youtube.com/watch?v=${esc(it.trailer)}" target="_blank" rel="noopener">▶ Trailer ansehen</a>` : ''}</div>`;

  if (films.length) h += `<div class="block"><h4>Filme</h4><div class="films">${films.map(f => `<button data-open="${esc(f.id)}">${poster(f.poster, 'w185')}<div>${esc(f.title)}</div>${f.rating != null ? `<b style="color:var(--or)">★ ${fmtRating(f.rating)}</b>` : ''}</button>`).join('')}</div></div>`;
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
    if (b.dataset.add) { await addWithStatus(it, b.dataset.add, () => render()); return; }
    if (!inList) return;
    if (b.dataset.status) {
      const s = b.dataset.status;
      if (s === it.status) return;
      if (s === 'seen') { finishSheet(it, async x => { await save(x); render(); }); return; }
      it.status = s; await save(it); render();
    } else if ('finish' in b.dataset) {
      finishSheet(it, async x => { await save(x); render(); toast('Fertig geschaut, gratuliere!'); });
    } else if (b.dataset.cat) { it.cat = b.dataset.cat; await save(it); render(); }
    else if (b.dataset.season) {
      const n = +b.dataset.season;
      it.seasonsSeen = it.seasonsSeen.includes(n) ? it.seasonsSeen.filter(x => x !== n) : [...it.seasonsSeen, n].sort((a, c) => a - c);
      haptic(); await save(it); render();
    } else if (b.dataset.person) {
      const p = b.dataset.person;
      it.persons = it.persons.includes(p) ? it.persons.filter(x => x !== p) : [...it.persons, p];
      await save(it); render();
    } else if (b.dataset.tag) {
      const t = b.dataset.tag;
      it.tags = it.tags.includes(t) ? it.tags.filter(x => x !== t) : [...it.tags, t];
      await save(it); render();
    } else if ('newperson' in b.dataset) {
      const p = (prompt('Name der Person') || '').trim();
      if (!p) return;
      if (!S.persons.includes(p)) { S.persons.push(p); await saveSettings(); }
      if (!it.persons.includes(p)) it.persons.push(p);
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
  on('#rw', 'change', async e => { it.rewatch = e.target.checked; await save(it); });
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
  return `<div class="rowwrap"><div class="row" data-id="${esc(it.id)}">${poster(it.poster, 'w154')}
    <div class="t"><b>${esc(it.title)}</b><span>${esc(sub)}</span>
    ${parent ? `<span class="badge or" data-open="${esc(parent.id)}">${esc(parent.title)}</span>` : ''}
    ${it.rewatch ? '<span class="badge">Rewatch</span>' : ''}${extra}</div>
    ${it.status === 'seen' && it.rating != null ? `<div class="score">★ ${fmtRating(it.rating)}</div>` : ''}</div></div>`;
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
    && (i.rating == null || (i.rating >= f.min && i.rating <= f.max)));
}
function seenListHtml() {
  const f = ui.seen, list = seenFiltered();
  const byTitle = (a, b) => a.title.localeCompare(b.title);
  if (!list.length) return `<div class="empty">${items.size ? 'Keine Treffer.' : 'Noch nichts gesehen erfasst.<br>Tippe auf + und such deinen ersten Titel.'}</div>`;
  if (f.sort === 'date') {
    const dated = list.filter(i => i.date).sort((a, b) => b.date.localeCompare(a.date) || b.updated - a.updated);
    const und = list.filter(i => !i.date).sort(byTitle);
    let h = '';
    if (dated.length) h += `<h2 class="sec">Mit Datum <small>${dated.length}</small></h2><div class="list">${dated.map(i => rowHtml(i)).join('')}</div>`;
    if (und.length) h += `<h2 class="sec">Datum unbekannt <small>${und.length}</small></h2><div class="list">${und.map(i => rowHtml(i)).join('')}</div>`;
    return h;
  }
  const sorters = { rating: (a, b) => (b.rating ?? 0) - (a.rating ?? 0) || byTitle(a, b), title: byTitle, year: (a, b) => (b.year || '').localeCompare(a.year || '') || byTitle(a, b) };
  list.sort(sorters[f.sort]);
  return `<h2 class="sec">Gesehen <small>${list.length}</small></h2><div class="list">${list.map(i => rowHtml(i)).join('')}</div>`;
}
function renderSeen() {
  const f = ui.seen;
  const nf = (f.genre ? 1 : 0) + (f.person ? 1 : 0) + (f.min > 0.5 || f.max < 10 ? 1 : 0);
  return backupBanner() + segHtml('cat', f.cat, [['all', 'Alle'], ['anime', 'Anime'], ['normal', 'Normal']])
    + segHtml('type', f.type, [['all', 'Alle'], ['movie', 'Filme'], ['tv', 'Serien']], 'blue')
    + `<div class="ctrl"><input type="search" id="sq" placeholder="In Gesehen suchen" value="${esc(f.q)}">
       <select id="ss"><option value="date">Neueste zuerst</option><option value="rating">Beste Bewertung</option><option value="title">Titel A–Z</option><option value="year">Erscheinungsjahr</option></select>
       <button class="btn" data-filter>Filter${nf ? ` (${nf})` : ''}</button></div><div id="seenList">${seenListHtml()}</div>`;
}

function renderWatch() {
  const f = ui.watch;
  const match = i => (f.cat === 'all' || i.cat === f.cat) && (!f.tag || i.tags.includes(f.tag)) && (!f.person || i.persons.includes(f.person)) && (!f.avail || available(i));
  const all = [...items.values()].filter(match).sort((a, b) => b.added - a.added);
  const extra = i => {
    const p = i.where ? [i.where] : (i.providers || []);
    return p.slice(0, 3).map(x => `<span class="badge ${isActive(x) ? 'ok' : ''}">${esc(x)}</span>`).join('') + i.tags.map(t => `<span class="badge or">${esc(t)}</span>`).join('');
  };
  const sec = (title, arr) => arr.length ? `<h2 class="sec">${title} <small>${arr.length}</small></h2><div class="list">${arr.map(i => rowHtml(i, extra(i))).join('')}</div>` : '';
  const persons = [...new Set([...S.persons, ...[...items.values()].flatMap(i => i.persons)])];
  let h = segHtml('wcat', f.cat, [['all', 'Alle'], ['anime', 'Anime'], ['normal', 'Normal']])
    + `<div class="chips" style="margin:8px 0">${allTags().map(t => `<button class="chip ${f.tag === t ? 'on' : ''}" data-wtag="${esc(t)}">${esc(t)}</button>`).join('')}
      <button class="chip ${f.avail ? 'on' : ''}" data-avail style="${f.avail ? '' : 'border-color:rgba(51,209,122,.5)'}">Jetzt verfügbar</button></div>
      <div class="ctrl"><select id="wp"><option value="">Alle Personen</option>${persons.map(p => `<option ${f.person === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>`;
  const body = sec('Am Schauen', all.filter(i => i.status === 'watching'))
    + sec('Rewatch', all.filter(i => i.status === 'seen' && i.rewatch))
    + sec('Filme', all.filter(i => i.status === 'watchlist' && i.media === 'movie'))
    + sec('Serien', all.filter(i => i.status === 'watchlist' && i.media === 'tv'));
  return h + (body || `<div class="empty">Deine Watchlist ist leer.<br>Tippe auf + und merk dir einen Titel.</div>`);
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
  const watching = year === 'all' ? all.filter(i => i.status === 'watching') : [];
  return { all, seen, watching };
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
  h += `<div class="block"><h4>Mit wem du schaust</h4>${bars(countBy(seen, i => i.persons.length ? i.persons : ['Allein / nicht erfasst']).slice(0, 8), { blue: true })}</div>`;
  h += `<div class="block"><h4>Wo du schaust</h4>${bars(countBy(seen, i => i.tags).slice(0, 8))}</div>`;
  h += `<div class="block"><h4>Streamingdienste</h4>${bars(countBy(seen, i => i.where ? [i.where] : (i.providers || []).filter(isActive).slice(0, 1)).slice(0, 8), { blue: true })}
    <div class="fine" style="margin-top:6px">Eigene Angabe, sonst ein aktives Abo, auf dem der Titel läuft.</div></div>`;
  const best = [...rated].sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title)).slice(0, 10);
  h += `<div class="block"><h4>Deine Bestenliste</h4><div class="list">${best.map((i, n) => `<button class="res" data-open="${esc(i.id)}"><span class="rank">${n + 1}</span>${poster(i.poster, 'w92')}<div class="t"><b>${esc(i.title)}</b><div class="fine">${esc(i.year)} · ${typeLabel(i)}</div></div><div class="score">★ ${fmtRating(i.rating)}</div></button>`).join('')}</div></div>`;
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
    Object.assign(it, base, { status: e.status, cat: 'anime' });
    if (e.status === 'seen') { it.rating = rating; it.date = it.date || null; }
    const nums = (it.seasons || []).map(s => s.n);
    if (e.allSeasons) it.seasonsSeen = nums;
    else if (e.exceptLast) it.seasonsSeen = nums.slice(0, -1);
    else if (e.seasons.length) it.seasonsSeen = [...new Set(e.seasons)].sort((a, b) => a - b);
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

    <div class="block"><h4>Backup</h4><div class="fine">Letztes Backup: ${esc(lb)} · ${items.size} Titel</div>
    <div class="row2" style="margin-top:10px"><button class="btn pri" data-backup>Exportieren</button><button class="btn" data-import>Importieren</button></div>
    <input type="file" id="imf" accept="application/json,.json" hidden>
    <div class="fine" style="margin-top:8px">Speichere die Datei in iCloud Drive. Beim Import werden die aktuellen Daten ersetzt.</div></div>

    <div class="block"><h4>Über</h4><div class="fine">ĐɆ₲Ʉ₦ Version 1. This product uses the TMDB API but is not endorsed or certified by TMDB. Daten und Bilder: The Movie Database (themoviedb.org).</div></div>`;
}

const titles = { seen: 'Gesehen', watch: 'Watchlist', stats: 'Statistik', settings: 'Einstellungen' };
function renderView() {
  const v = $('#view');
  const y = window.scrollY;
  v.innerHTML = { seen: renderSeen, watch: renderWatch, stats: renderStats, settings: renderSettings }[ui.tab]();
  $('#viewTitle').textContent = titles[ui.tab];
  const ss = $('#ss'); if (ss) ss.value = ui.seen.sort;
  window.scrollTo(0, y);
  bindRows();
}
function setTab(t) {
  ui.tab = t;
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
    for (const it of data.items) { items.set(it.id, it); await DB.put('items', it); }
    S = { ...S, ...data.settings, apiKey: data.settings?.apiKey || S.apiKey };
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
  const row = t.closest('.row');
  if (row) { if (!suppressClick) openDetail(row.dataset.id); return; }
  const b = t.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.seg) {
    const map = { cat: ['seen', 'cat'], type: ['seen', 'type'], wcat: ['watch', 'cat'] }[d.seg];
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
  } else if ('wrapped' in d) openWrapped();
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
  else if (e.target.id === 'sy') { statYear = e.target.value; renderView(); }
  else if (e.target.id === 'imf' && e.target.files[0]) importBackup(e.target.files[0]);
});
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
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
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch (e) { toast('Speicher konnte nicht geöffnet werden'); }
  setTab('seen');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
