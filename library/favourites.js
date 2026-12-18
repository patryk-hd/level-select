// "Your favourite games" (Play → What should I play?): your top 10 games, in order (extend it
// to a top 25 if ten isn't enough), from your library or any game IGDB knows. Suggestions learn your taste from them
// (tracking/suggestions.js tasteProfile), even for games played long ago or never logged.
import { escapeHtml as esc } from '../lib.js';
import { titleKey } from './core.js';
import { favouriteFrom, TOP_FAVOURITES, MAX_FAVOURITES } from '../tracking/favourites.js';

const HEADERS = { 'X-Retro-Library': '1', 'Content-Type': 'application/json' };
const SOURCES = { atlas: 'Game Atlas', igdb: 'IGDB', steam: 'Steam' };
let stylesheet;
const loadStyles = () => stylesheet ??= new Promise(resolve => {
  const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: new URL('./add-game.css', import.meta.url).href });
  link.onload = link.onerror = resolve; document.head.append(link);
});
async function api(action, body) {
  let response;
  try { response = await fetch('/__retro_library/games', { method: 'POST', headers: HEADERS, body: JSON.stringify({ action, ...body }) }); }
  catch { throw new Error('Searching every game needs the Level Select app on your computer. Games from your library still work.'); }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error ?? 'Searching every game needs the Level Select app on your computer. Games from your library still work.');
  return answer;
}

// The line above Tonight's picks: what you chose, or an invitation to choose.
export function renderFavourites(host, favourites = []) {
  if (!host) return;
  host.innerHTML = favourites.length
    ? `<p><span class="eyebrow">Your favourites</span> ${favourites.slice(0, TOP_FAVOURITES).map((item, index) => `<span class="play-favourite">${index + 1}. ${esc(item.title)}</span>`).join(' ')}${favourites.length > TOP_FAVOURITES ? ` <span class="play-favourite">and ${favourites.length - TOP_FAVOURITES} more</span>` : ''} <button type="button" class="text-button" data-favourites-edit>Edit</button></p>`
    : `<p><strong>What are your favourite games of all time?</strong> Pick your top ${TOP_FAVOURITES}, even ones you played years ago, and these picks follow your taste. <button type="button" data-favourites-edit>Choose favourites</button></p>`;
}

// Resolves true when favourites were saved.
export async function openFavourites(client) {
  await loadStyles();
  const opener = document.activeElement, dialog = document.createElement('dialog');
  dialog.className = 'add-game favourites';
  dialog.setAttribute('aria-labelledby', 'favouritesTitle');
  dialog.innerHTML = `<header class="add-game-head"><h2 id="favouritesTitle">Your favourite games</h2><button type="button" class="add-game-close" data-close>Close</button></header>
    <div class="add-game-body"><p class="favourites-intro">The games you love most, in order: your top three count most, then the rest of your top ${TOP_FAVOURITES}<span data-extended-note hidden>; places ${TOP_FAVOURITES + 1}–${MAX_FAVOURITES} count a little less</span>. Suggestions still put the best-rated games first, and use these to choose between them.</p>
      <ol class="favourites-list"></ol>
      <p class="favourites-extend" hidden>That’s your top ${TOP_FAVOURITES}. <button type="button" class="text-button" data-extend>Extend it to a top ${MAX_FAVOURITES}</button></p>
      <label class="field field-search add-game-search"><span>Add a game</span><input type="search" placeholder="Add a game: search your library or any game…" autocomplete="off" spellcheck="false"></label>
      <p class="add-game-status" role="status"></p><ul class="add-game-results"></ul>
      <div class="add-game-actions"><button type="button" data-close>Cancel</button><button type="button" class="is-primary" data-save>Save favourites</button></div></div>`;
  document.body.append(dialog);
  let saved = false, results = [], searching = null, timer = null;
  const list = structuredClone(client.snapshot().settings.favourites ?? []);
  // Ten places, or 25 once you extend the list (a list longer than ten already is).
  let limit = list.length > TOP_FAVOURITES ? MAX_FAVOURITES : TOP_FAVOURITES;
  const closed = new Promise(resolve => dialog.addEventListener('close', () => { dialog.remove(); opener?.focus?.(); resolve(saved); }));
  dialog.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => dialog.close()));
  const $ = selector => dialog.querySelector(selector), status = text => { $('.add-game-status').textContent = text; };
  const input = $('input[type="search"]');

  function renderList() {
    $('.favourites-list').innerHTML = list.length ? list.map((item, index) => `<li${index === TOP_FAVOURITES ? ' class="favourites-more"' : ''}><span><b class="favourites-rank">${index + 1}.</b> ${esc(item.title)}${item.igdb.year ? ` <small>${item.igdb.year}</small>` : ''}</span>
      <span class="favourites-move"><button type="button" data-up="${index}" aria-label="Move ${esc(item.title)} up"${index ? '' : ' disabled'}>↑</button><button type="button" data-down="${index}" aria-label="Move ${esc(item.title)} down"${index < list.length - 1 ? '' : ' disabled'}>↓</button><button type="button" data-remove="${index}" aria-label="Remove ${esc(item.title)}">Remove</button></span></li>`).join('')
      : '<li class="favourites-empty">None yet. Search below to add your first.</li>';
    const full = list.length >= limit;
    input.disabled = full;
    input.placeholder = full ? `That’s ${limit}: remove one to add another.` : 'Add a game: search your library or any game…';
    $('.favourites-extend').hidden = !(full && limit < MAX_FAVOURITES);
    $('[data-extended-note]').hidden = limit === TOP_FAVOURITES;
  }
  // Your own games first (they carry everything suggestions compare), then any game.
  function fromLibrary(query) {
    const words = titleKey(query).split(' ').filter(Boolean), found = new Map();
    for (const game of client.library) for (const copy of game.copies) {
      const name = copy.name ?? game.name, key = titleKey(name);
      if (!copy.igdb?.id || found.has(copy.igdb.id) || !words.every(word => key.includes(word))) continue;
      found.set(copy.igdb.id, { source: 'library', title: name, year: copy.igdb.year ?? null, cover: game.cover ?? '', igdb: copy.igdb });
      if (found.size === 6) break;
    }
    return [...found.values()];
  }
  function renderResults() {
    $('.add-game-results').innerHTML = results.map((result, index) => `<li><button type="button" data-pick="${index}"><span class="add-game-thumb">${result.cover ? `<img src="${esc(result.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}</span>
      <span class="add-game-result"><strong>${esc(result.title)}</strong><small>${esc([result.year, ...(result.platforms ?? []).slice(0, 3)].filter(Boolean).join(' · '))}</small></span>
      <span class="add-game-badge">${result.source === 'library' ? 'Your library' : SOURCES[result.source] ?? ''}</span></button></li>`).join('');
  }
  async function search(query) {
    searching?.abort();
    const own = query.trim().length >= 2 ? fromLibrary(query) : [];
    results = own; renderResults();
    if (query.trim().length < 2) { status(''); return; }
    const controller = searching = new AbortController();
    status('Searching…');
    try {
      const answer = await api('search', { query });
      if (controller !== searching) return;
      const ownIds = new Set(own.map(result => result.igdb.id));
      results = [...own, ...answer.results.filter(result => !result.igdbId || !ownIds.has(result.igdbId))];
      renderResults(); status(answer.note ?? (results.length ? '' : 'No matches. Try fewer words.'));
    } catch (error) { if (controller === searching) status(own.length ? '' : error.message); }
  }
  async function pick(result) {
    if (list.length >= limit) return;
    status('Adding…');
    try {
      const item = result.source === 'library' ? favouriteFrom(result.title, result.igdb)
        : (await api('favourite', { title: result.title, igdbId: result.igdbId, atlasId: result.atlasId, steamAppId: result.steamAppId })).favourite;
      if (list.some(other => other.igdb.id === item.igdb.id)) { status(`${item.title} is already in your favourites.`); return; }
      list.push(item); renderList();
      input.value = ''; results = []; renderResults(); status(`Added ${item.title}.`); input.focus();
    } catch (error) { status(error.message); }
  }

  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => search(input.value), 250); });
  dialog.addEventListener('click', event => {
    const button = event.target.closest('button'); if (!button) return;
    if (button.dataset.pick) pick(results[Number(button.dataset.pick)]);
    if (button.hasAttribute('data-extend')) { limit = MAX_FAVOURITES; renderList(); status(`Room for ${MAX_FAVOURITES - list.length} more.`); input.focus(); }
    const move = (from, to) => { [list[from], list[to]] = [list[to], list[from]]; renderList(); dialog.querySelector(`[data-${to < from ? 'up' : 'down'}="${to}"]`)?.focus(); };
    if (button.dataset.up) move(Number(button.dataset.up), Number(button.dataset.up) - 1);
    if (button.dataset.down) move(Number(button.dataset.down), Number(button.dataset.down) + 1);
    if (button.dataset.remove) { list.splice(Number(button.dataset.remove), 1); renderList(); input.focus(); }
  });
  $('[data-save]').addEventListener('click', async () => {
    $('[data-save]').disabled = true;
    const result = await client.run(() => client.setFavourites(list));
    if (result) { saved = true; dialog.close(); } else { $('[data-save]').disabled = false; status('Couldn’t save. Try again.'); }
  });
  renderList();
  dialog.showModal();
  input.focus();
  return closed;
}
