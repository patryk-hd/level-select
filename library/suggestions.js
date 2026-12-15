import { escapeHtml as esc } from '../lib.js';
import { selectSuggestions, suggestionFacets, suggestionFilters, writeSuggestionFilters, roulettePool, drawSuggestion, rememberOffer, recentTaste, tasteProfile, MOODS, LENGTHS, TASTES } from '../tracking/suggestions.js';
import { renderFavourites, openFavourites } from './favourites.js';
import { vgcLineHtml, awardSealHtml, ratingHoverHtml } from './score-ui.js';
import { hoverAttr } from './hovercard.js';
import { localDate } from './wishlist-planning.js';

export function setupSuggestions({ client, openChoice, onRouteChange }) {
  const $ = id => document.getElementById(id), storageKey = `retro-library.roulette.v1:${client.namespace}`;
  let recent = [], choices = [], selected = [], drawn = null, sessionOnly = false, taste = null, profile = null;
  // Tonight's picks, three at a time: Show 3 more and Previous 3 page through them, and
  // Back to top 3 returns to the start. Changing a filter starts again from the top too; Not
  // tonight and Already played keep your place.
  const PER_PAGE = 3;
  let tonight = [], page = 0, pageFor = null;
  function renderPicks() {
    const pages = Math.max(1, Math.ceil(tonight.length / PER_PAGE));
    page = Math.min(page, pages - 1);
    const first = page * PER_PAGE, shown = tonight.slice(first, first + PER_PAGE), n = value => value.toLocaleString();
    $('suggestionCount').textContent = !tonight.length ? '' : page ? `Picks ${n(first + 1)}–${n(first + shown.length)} of ${n(tonight.length)} games that fit` : `Top ${shown.length} of ${n(tonight.length)} games that fit`;
    $('suggestionCards').innerHTML = shown.length ? shown.map((choice, index) => card(choice, 'suggestion', first + index)).join('') : '<p class="suggestion-empty">No games match. Try another system or source, include manually planned games, or add an owned game. Unknown metadata never counts as a filter match.</p>';
    const pager = $('suggestionPager');
    pager.hidden = tonight.length <= PER_PAGE;
    pager.innerHTML = pager.hidden ? '' : `<button type="button" data-picks="start"${page ? '' : ' disabled'}>⇤ Back to top ${PER_PAGE}</button><button type="button" data-picks="-1"${page ? '' : ' disabled'}>← Previous ${PER_PAGE}</button><span>${n(page + 1)} of ${n(pages)}</span><button type="button" data-picks="1"${page < pages - 1 ? '' : ' disabled'}>Show ${PER_PAGE} more →</button>`;
  }
  try {
    const raw = sessionStorage.getItem(storageKey);
    const value = raw && raw.length < 100000 ? JSON.parse(raw) : [];
    if (Array.isArray(value) && value.length <= 10 && value.every(keys => Array.isArray(keys) && keys.length <= 100 && keys.every(key => typeof key === 'string' && key.length <= 2000))) recent = value;
  } catch { sessionOnly = true; }
  // "Not tonight" hides a pick until tomorrow; nothing in your plan changes.
  const tonightKey = () => `retro-library.not-tonight.v1:${client.namespace}:${new Date().toDateString()}`;
  const readTonight = () => { try { const value = JSON.parse(localStorage.getItem(tonightKey()) ?? '[]'); return new Set(Array.isArray(value) ? value.slice(-200) : []); } catch { return new Set(); } };
  const dismissTonight = id => { const ids = readTonight(); ids.add(id); try { localStorage.setItem(tonightKey(), JSON.stringify([...ids])); } catch {} };
  const systemNames = new Map(client.catalog.systems.map(system => [system.id, system.name ?? system.id]));
  // Owned Windows copies share the catalog's classic-PC key; in your library they are simply PC.
  systemNames.set('dos', 'PC');
  function saveRecent() {
    try { sessionStorage.setItem(storageKey, JSON.stringify(recent)); }
    catch { sessionOnly = true; }
  }
  function selectOptions(id, values, current, placeholder) {
    const options = [{ id: '', label: placeholder }, ...values];
    if (current && !options.some(item => item.id === current)) options.push({ id: current, label: `${current} (not in this import)` });
    $(id).innerHTML = options.map(item => `<option value="${esc(item.id)}"${item.id === current ? ' selected' : ''}>${esc(item.label)}</option>`).join('');
  }
  function card(choice, kind, index = 0) {
    const option = choice.option, label = option.platforms.map(id => systemNames.get(id) ?? id).join(' · ') || (option.sources.length ? 'PC' : 'Unknown platform');
    // The score already sits in the badge; the remaining reasons explain the pick.
    const reasons = choice.reasons.filter(reason => !reason.startsWith('Score ') && reason !== option.ownershipReason);
    const cover = option.cover ? `<img src="${esc(option.cover)}" alt="" loading="lazy">` : `<span>${esc(choice.title.slice(0, 2).toUpperCase())}</span>`;
    const ribbon = awardSealHtml(option.awards);
    return `<article class="suggestion-card" data-choice="${esc(choice.id)}"><div class="suggestion-cover">${cover}${ribbon}${option.rating ? `<strong class="suggestion-score"${hoverAttr(ratingHoverHtml(option.rating, { steam: null, vgc: option.vgc }))}>${option.rating.value}</strong>` : ''}</div><div class="suggestion-main"><p class="eyebrow">${kind === 'draw' ? 'Roulette pick' : `Pick ${index + 1}`}</p><h3>${esc(choice.title)}</h3><p class="suggestion-copy">${esc(label)}${option.sources.length ? ` · ${esc(option.sources.join(', '))}` : ''}</p>${vgcLineHtml(option.vgc)}<ul>${reasons.map(reason => `<li>${esc(reason)}</li>`).join('')}</ul><div class="suggestion-actions"><button type="button" data-suggest-open="${esc(choice.id)}">Play this</button>${kind === 'draw' ? '' : `<button type="button" class="is-quiet" data-not-tonight="${esc(choice.id)}">Not tonight</button>`}<button type="button" class="is-quiet" data-played="${esc(choice.id)}" title="Played or finished it before: it leaves suggestions and counts toward what you like">Already played</button></div>${choice.options.length > 1 ? `<p class="suggestion-copy">${choice.options.length} copies — you'll pick one</p>` : ''}</div></article>`;
  }
  // The most common genres among the games that fit the other filters, plus the chosen one.
  // ("Indie" says who made a game, not how it plays; the Genre filter still has it.)
  const GENRE_CHIPS = 8, NOT_A_GENRE = new Set(['Indie', 'Other']);
  function renderTonight(filters) {
    const chips = (key, entries) => [['', { label: 'Any' }], ...Object.entries(entries)].map(([value, item]) =>
      `<button type="button" data-tonight-key="${key}" data-tonight-value="${esc(value)}" aria-pressed="${filters[key] === value}"${item.title ? ` title="${esc(item.title)}"` : ''}>${esc(item.label)}${item.hint ? ` <small>${esc(item.hint)}</small>` : ''}</button>`).join('');
    document.querySelector('[data-tonight="mood"]').innerHTML = chips('mood', MOODS);
    document.querySelector('[data-tonight="length"]').innerHTML = chips('length', LENGTHS);
    const counts = new Map();
    for (const choice of selectSuggestions(choices, { ...filters, genre: '' }, { taste, profile })) for (const genre of new Set(choice.options.flatMap(option => option.genres))) if (!NOT_A_GENRE.has(genre)) counts.set(genre, (counts.get(genre) ?? 0) + 1);
    const genres = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, GENRE_CHIPS);
    if (filters.genre && !genres.some(([genre]) => genre === filters.genre)) genres.push([filters.genre, counts.get(filters.genre) ?? 0]);
    document.querySelector('[data-tonight="genre"]').innerHTML = chips('genre', Object.fromEntries(genres.map(([genre, count]) => [genre, { label: genre, hint: String(count) }])));
    // After your recent games: more of their genres, or something else.
    const group = document.querySelector('[data-tonight="taste"]');
    if (!taste.games.length) { group.innerHTML = '<p class="tonight-note">Start or finish a game and this offers more of the same, or a change of pace.</p>'; return; }
    const hints = { more: taste.top.join(', '), fresh: `not ${taste.top.join(', ')}` };
    group.innerHTML = `${chips('taste', Object.fromEntries(Object.entries(TASTES).map(([key, item]) => [key, { ...item, hint: hints[key], title: `Going by ${taste.games.map(game => game.title).join(', ')}` }])))}<p class="tonight-note">Going by ${esc(taste.games.slice(0, 3).map(game => game.title).join(', '))}${taste.games.length > 3 ? ` and ${taste.games.length - 3} more` : ''}.</p>`;
  }
  function renderDraw() {
    const exclude = $('rouletteRecent').checked, pool = roulettePool(selected, recent, exclude);
    if (drawn) drawn = selected.find(choice => choice.keys.some(key => drawn.keys.includes(key))) ?? null;
    $('rouletteResult').innerHTML = drawn ? card(drawn, 'draw') : '';
    $('rouletteRoll').textContent = drawn ? 'Reroll' : 'Pick a game';
    $('rouletteRoll').disabled = !pool.length;
    $('rouletteClear').disabled = !recent.length;
    $('rouletteStatus').textContent = !selected.length ? 'No eligible choices. Adjust the filters or select more games for your plan.' : !pool.length ? 'Every eligible choice is among the last 10 draws. Clear recent draws or turn off the exclusion to continue.' : `${pool.length} eligible ${pool.length === 1 ? 'choice' : 'choices'} in the draw. Each has the same chance; drawing changes no tracking.`;
    $('rouletteMemory').textContent = sessionOnly ? 'Recent draws are kept on this page only because tab storage is unavailable.' : 'The last 10 draws are remembered in this tab, separately for each workspace.';
  }
  function render() {
    const filters = suggestionFilters(new URLSearchParams(location.search));
    const state = client.snapshot();
    choices = client.suggestionChoices();
    taste = recentTaste({ state, catalog: client.catalog, choices });
    // Your favourite games teach suggestions your taste (favourites.js).
    const favourites = state.settings.favourites ?? [];
    profile = tasteProfile(choices, favourites);
    renderFavourites($('playFavourites'), favourites);
    const facets = suggestionFacets(choices, client.catalog);
    selectOptions('suggestSystem', facets.systems, filters.system, 'All systems');
    selectOptions('suggestSource', facets.sources.map(id => ({ id, label: id })), filters.source, 'Any store / source');
    selectOptions('suggestGenre', facets.genres.map(id => ({ id, label: id })), filters.genre, 'Any genre');
    $('suggestIntent').value = filters.intent; $('suggestOwnership').value = filters.ownership;
    $('suggestFavorites').checked = filters.favorites; $('suggestHidden').checked = filters.hidden;
    renderTonight(filters);
    selected = selectSuggestions(choices, filters, { taste, profile });
    // Games in progress already sit in Continue above. With "Consider everything", Tonight
    // offers games you haven't planned yet (Up Next and your backlog are in My plan); choose
    // "Choose from my backlog" or "Continue playing" to pick from those here instead.
    const skipped = readTonight(), discovering = filters.intent === 'all';
    const fits = selected.filter(choice => !skipped.has(choice.id) && (filters.intent === 'continue' || !['playing', 'paused'].includes(choice.status)));
    tonight = discovering ? fits.filter(choice => choice.tier === 3) : fits;
    if (pageFor !== location.search) { page = 0; pageFor = location.search; }
    const lead = discovering ? 'Games you haven’t planned yet. ' : 'Up Next comes first, then games you\'re playing, then your backlog priorities and favorites. ';
    $('suggestionOrder').textContent = `${lead}${filters.system ? `On ${systemNames.get(filters.system) ?? filters.system}, curated list positions come first. ` : ''}${discovering ? 'Must-play games first' : 'After that, must-play games first'}: the best-rated, most played and most awarded, nudged toward the series and genres you play most.${discovering ? ' Your Up Next and backlog are in My plan, or choose “Choose from my backlog” in the filters.' : ''}${filters.mood ? ' Moods are a guess from each game\'s genres.' : ''}${filters.taste && taste.games.length ? ` ${filters.taste === 'more' ? 'More like' : 'Something other than'} your recent games, by genre.` : ''}${filters.length ? ' Games without a known length are left out while a length is chosen.' : ''}`;
    renderPicks();
    renderDraw();
  }
  $('suggestionFilters').onchange = () => {
    const query = new URLSearchParams(location.search);
    writeSuggestionFilters(query, { system: $('suggestSystem').value, source: $('suggestSource').value, genre: $('suggestGenre').value,
      intent: $('suggestIntent').value, ownership: $('suggestOwnership').value, favorites: $('suggestFavorites').checked, hidden: $('suggestHidden').checked });
    history.pushState({}, '', `${location.pathname}?${query}`); drawn = null; onRouteChange();
  };
  $('tonightChips').onclick = event => {
    const button = event.target.closest('[data-tonight-key]'); if (!button) return;
    const query = new URLSearchParams(location.search);
    writeSuggestionFilters(query, { ...suggestionFilters(query), [button.dataset.tonightKey]: button.dataset.tonightValue });
    history.pushState({}, '', `${location.pathname}?${query}`); drawn = null; onRouteChange();
  };
  $('suggestionReset').onclick = () => {
    const query = new URLSearchParams(location.search);
    for (const key of [...query.keys()]) if (key.startsWith('suggest')) query.delete(key);
    history.pushState({}, '', `${location.pathname}?${query}`); drawn = null; onRouteChange();
  };
  $('rouletteRoll').onclick = () => {
    // Re-evaluate eligibility against the current store before every draw.
    render();
    drawn = drawSuggestion(selected, { recent, excludeRecent: $('rouletteRecent').checked,
      random: () => crypto.getRandomValues(new Uint32Array(1))[0] / 0x100000000 });
    if (drawn) { recent = rememberOffer(recent, drawn); saveRecent(); }
    renderDraw();
  };
  $('rouletteClear').onclick = () => { recent = []; saveRecent(); renderDraw(); };
  $('rouletteRecent').onchange = renderDraw;
  // "Already played": an undated finish on every copy (as in triage), so the game leaves
  // suggestions and counts toward what you like. Undo puts things back exactly.
  let played = null;
  function showPlayed() {
    const notice = $('suggestionPlayed'); if (!notice) return;
    notice.hidden = !played;
    notice.innerHTML = played ? `Marked <strong>${esc(played.choice.title)}</strong> as played before; it now counts toward what you like. <button type="button" class="text-button" data-played-undo>Undo</button>` : '';
  }
  $('playSuggestions').onclick = async event => {
    if (event.target.closest('[data-favourites-edit]')) { if (await openFavourites(client)) render(); return; }
    const turn = event.target.closest('[data-picks]');
    if (turn) {
      page = turn.dataset.picks === 'start' ? 0 : page + Number(turn.dataset.picks); renderPicks();
      // Keep your place: the same button (or the other one, at either end) stays focused.
      const again = $('suggestionPager').querySelector(`[data-picks="${turn.dataset.picks}"]:not(:disabled)`) ?? $('suggestionPager').querySelector('[data-picks]:not(:disabled)');
      again?.focus();
      $('suggestionCount').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return;
    }
    const skip = event.target.closest('[data-not-tonight]');
    if (skip) { dismissTonight(skip.dataset.notTonight); render(); return; }
    const done = event.target.closest('[data-played]');
    if (done) {
      const choice = [...selected, drawn].find(item => item?.id === done.dataset.played); if (!choice) return;
      done.disabled = true;
      const result = await client.run(() => client.triage(choice, 'played', localDate()));
      if (result) { played = { choice, undo: result.undo }; if (drawn?.id === choice.id) drawn = null; }
      render(); showPlayed(); return;
    }
    if (event.target.closest('[data-played-undo]') && played) {
      const { choice, undo } = played; played = null;
      await client.run(() => client.undoTriage(choice, undo));
      render(); showPlayed(); return;
    }
    const button = event.target.closest('[data-suggest-open]'); if (!button) return;
    render();
    const choice = selected.find(choice => choice.id === button.dataset.suggestOpen);
    if (choice) openChoice(choice);
  };
  return { render };
}
