import { referenceKey } from './domain.js';
import { orderedQueue, progress } from './compat.js';
import { connectLibrary, platformKey, isExtra } from '../library/core.js';
import { copyRating, igdbRating, compareRatings, ratingText, beatHours, steamText } from './score.js';
import { awardSummary } from './awards.js';
import { relation } from './anchors.js';
import { genreName } from './gameplay.js';
import { TOP_FAVOURITES } from './favourites.js';

export const SUGGESTION_DEFAULTS = { system: '', source: '', genre: '', intent: 'all', ownership: 'owned', favorites: false, hidden: false, mood: '', length: '', taste: '' };

// Tonight's quick choices. Moods are genre-based guesses, and the cards say so.
export const MOODS = {
  // Playnite/IGDB genre names and the retro catalog's own names ("Platformer", "RPG", …).
  relaxed: { label: 'Relaxed', genres: ['Puzzle', 'Simulator', 'Simulation', 'Card & Board', 'Point-and-click', 'Visual Novel', 'Educational', 'Music', 'Rhythm', 'Pinball', 'Creative'] },
  story: { label: 'Story', genres: ['Role-playing (RPG)', 'RPG', 'Adventure', 'Visual Novel', 'Point-and-click', 'Mystery'] },
  challenge: { label: 'Challenge', genres: ['Platform', 'Platformer', 'Fighting', 'Shooter', 'Shoot ’em up', "Shoot 'em up", "Hack and slash/Beat 'em up", 'Roguelike', 'Tactical', 'Real Time Strategy (RTS)', 'Turn-based strategy (TBS)', 'Strategy'] },
  quick: { label: 'Quick fun', genres: ['Arcade', 'Racing', 'Sport', 'Sports', 'Party', 'Fighting', 'Pinball', 'Music', 'Rhythm', 'Quiz/Trivia'] },
};
const inMood = (mood, genre) => MOODS[mood].genres.some(item => item.toLowerCase() === String(genre).toLowerCase());
// Main-story hours from IGDB time-to-beat. Games of unknown length are left out while a length is chosen.
export const LENGTHS = { short: { label: 'Short', hint: 'under 10h', min: 0, max: 10 }, medium: { label: 'Medium', hint: '10–30h', min: 10, max: 30 }, long: { label: 'Long', hint: '30h+', min: 30, max: Infinity } };
// "After your recent games": more of the genres you've been playing, or a change of pace.
export const TASTES = { more: { label: 'More like them' }, fresh: { label: 'Something different' } };
// Genres too broad to say how a game plays.
const BROAD = new Set(['indie', 'action', 'other', 'adventure']);
const specific = genres => genres.filter(genre => !BROAD.has(String(genre).toLowerCase()));
// The last few games you played or finished (newest first, ones you rated low or said you
// didn't enjoy left out) and the genres they share. Games logged as played before, with
// no date, aren't recent.
export function recentTaste({ state, catalog, choices, limit = 5 }) {
  const byTarget = new Map(choices.map(choice => [choice.id, choice])), catalogById = new Map(catalog.games.map(game => [game.id, game]));
  const disliked = new Set(Object.values(state.annotations).filter(note => note.enjoyed === 'no').map(note => note.targetId));
  const latest = new Map();
  for (const play of Object.values(state.playthroughs)) {
    if (!['playing', 'paused', 'finished'].includes(play.status) || Number.isFinite(play.rating) && play.rating <= 2 || disliked.has(play.targetId)) continue;
    const at = [play.finishedAt, play.startedAt].filter(Boolean).sort().at(-1); if (!at) continue;
    if ((latest.get(play.targetId) ?? '') < at) latest.set(play.targetId, at);
  }
  const genresOf = id => [...new Set([...(byTarget.get(id)?.options.flatMap(option => option.genres) ?? []),
    ...(state.targets[id]?.refs ?? []).filter(ref => ref.provider === 'catalog').flatMap(ref => catalogById.get(ref.id)?.genres ?? [])])];
  const games = [...latest].sort((a, b) => b[1].localeCompare(a[1])).map(([id]) => ({ id, title: byTarget.get(id)?.title ?? state.targets[id]?.title ?? id, genres: specific(genresOf(id)) }))
    .filter(game => game.genres.length).slice(0, limit);
  // Newer games weigh more; the main genres are the ones close to the strongest.
  const weights = new Map();
  games.forEach((game, index) => { for (const genre of game.genres) weights.set(genre, (weights.get(genre) ?? 0) + games.length - index); });
  const ranked = [...weights].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), strongest = ranked[0]?.[1] ?? 0;
  return { games, top: ranked.filter(([, weight]) => weight >= strongest / 2).slice(0, 3).map(([genre]) => genre), all: ranked.map(([genre]) => genre),
    weights: Object.fromEntries(ranked.map(([genre, weight]) => [genre.toLowerCase(), weight])) };
}
// How much of your recent genres a game shares, 0–1, weighted like recentTaste.
function similarity(taste, option) {
  const total = Object.values(taste.weights).reduce((sum, weight) => sum + weight, 0);
  return total ? [...lower(specific(option.genres))].reduce((sum, genre) => sum + (taste.weights[genre] ?? 0), 0) / total : 0;
}
const lower = genres => new Set(genres.map(genre => String(genre).toLowerCase()));
function tasteMatch(taste, filter, option) {
  if (!filter || !taste?.games.length) return true;
  const own = specific(option.genres);
  if (filter === 'more') { const top = lower(taste.top); return own.some(genre => top.has(genre.toLowerCase())); }
  const all = lower(taste.all); return own.length > 0 && !own.some(genre => all.has(genre.toLowerCase()));
}
export function suggestionFilters(query) {
  return {
    system: query.get('suggestSystem') ?? '', source: query.get('suggestSource') ?? '', genre: query.get('suggestGenre') ?? '',
    intent: ['continue', 'queue', 'discover'].includes(query.get('suggestIntent')) ? query.get('suggestIntent') : 'all',
    ownership: query.get('suggestOwnership') === 'planned' ? 'planned' : 'owned',
    favorites: query.get('suggestFavorites') === '1', hidden: query.get('suggestHidden') === '1',
    mood: Object.hasOwn(MOODS, query.get('suggestMood')) ? query.get('suggestMood') : '',
    length: Object.hasOwn(LENGTHS, query.get('suggestLength')) ? query.get('suggestLength') : '',
    taste: Object.hasOwn(TASTES, query.get('suggestTaste')) ? query.get('suggestTaste') : '',
  };
}
export function writeSuggestionFilters(query, filters) {
  for (const [key, value] of Object.entries(filters)) {
    if (!(key in SUGGESTION_DEFAULTS)) continue;
    const name = `suggest${key[0].toUpperCase()}${key.slice(1)}`;
    if (value === SUGGESTION_DEFAULTS[key]) query.delete(name);
    else query.set(name, typeof value === 'boolean' ? '1' : value);
  }
  return query;
}

// This projects choices from current facts. It never ingests ownership or writes
// progress; only reviewed matches or explicit tracking links supply catalog metadata.
export function buildSuggestionChoices({ state, catalog, library }) {
  const byRef = new Map(), annotations = new Map(), owned = new Map(), manualByTarget = new Map(), choices = new Map();
  const catalogById = new Map(catalog.games.map(game => [game.id, game]));
  const reviewed = new Map();
  for (const candidates of Object.values(connectLibrary(catalog, library, state.matchReviews).candidatesByRelease)) {
    for (const item of candidates) if (item.status === 'accepted' && item.sameSystem) {
      if (!reviewed.has(item.copyId)) reviewed.set(item.copyId, []);
      reviewed.get(item.copyId).push(catalogById.get(item.catalogId));
    }
  }
  const append = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };
  for (const target of Object.values(state.targets)) for (const ref of target.refs) byRef.set(referenceKey(ref), target);
  for (const item of Object.values(state.annotations)) append(annotations, item.targetId, item);
  for (const item of Object.values(state.ownership)) {
    owned.set(referenceKey(item.source), item);
    if (item.evidence === 'manual') append(manualByTarget, item.targetId, item);
  }
  const positions = new Map(orderedQueue(state).map((item, index) => [item.targetId, index]));
  // Your best rating of a game's playthroughs (what you play: tasteProfile).
  const playRatings = new Map();
  for (const play of Object.values(state.playthroughs)) if (Number.isFinite(play.rating)) playRatings.set(play.targetId, Math.max(play.rating, playRatings.get(play.targetId) ?? -Infinity));

  function add(desc, option) {
    const target = byRef.get(referenceKey(desc.ref)), id = target?.id ?? `target:${referenceKey(desc.ref)}`;
    if (!choices.has(id)) {
      const entry = state.backlog[id], status = target ? progress(state, id) : 'untracked';
      choices.set(id, { id, title: target?.title ?? desc.title, status, priority: entry?.priority ?? 0,
        queued: Boolean(entry), queuePosition: positions.get(id) ?? null, archived: state.wishlist[id]?.decision === 'archived',
        keys: (target?.refs ?? [desc.ref]).map(referenceKey), playRating: playRatings.get(id) ?? null, options: [] });
    }
    const notes = annotations.get(id) ?? [];
    choices.get(id).triage ??= notes.find(item => item.triage)?.triage ?? null;
    choices.get(id).enjoyed ??= notes.find(item => item.enjoyed)?.enjoyed ?? null;
    const platforms = [...new Set(desc.platforms.map(platformKey))];
    let ranks = (target?.refs ?? [desc.ref]).filter(ref => ref.provider === 'catalog').map(ref => catalogById.get(ref.id))
      .filter(game => game && platforms.includes(game.systemId)).map(game => ({ id: game.id, systemId: game.systemId, rank: game.rank, confirmed: true, genres: game.genres ?? [] }));
    if (!ranks.length && desc.ref.provider === 'playnite') {
      ranks = (reviewed.get(desc.ref.id) ?? []).map(game => ({ id: game.id, systemId: game.systemId, rank: game.rank, confirmed: true, genres: game.genres ?? [] }));
    }
    choices.get(id).options.push({ descriptor: desc, platforms, sources: option.sources ?? [], owned: option.owned,
      ownershipReason: option.ownershipReason, unavailable: option.unavailable === true,
      hidden: option.hidden === true || notes.some(item => item.hidden === true),
      favorite: option.favorite === true || notes.some(item => item.favorite === true), rating: option.rating ?? null, beatHours: option.beatHours ?? null, steam: option.steam ?? null,
      cover: option.cover ?? null, summary: option.summary ?? '', igdb: option.igdb ?? null, awards: option.awards ?? null, vgc: option.vgc ?? null, hours: option.hours ?? 0,
      genres: [...new Set([...(option.genres ?? []), ...ranks.flatMap(rank => rank.genres)])],
      ranks: ranks.filter(rank => Number.isInteger(rank.rank) && rank.rank > 0) });
  }
  for (const game of library) {
    const edit = state.annotations[`owned:${game.id}`] ?? {};
    for (const copy of game.copies) {
      const ref = { provider: 'playnite', id: copy.id };
      add({ ref, title: copy.name ?? game.name, platforms: copy.platforms ?? [], sources: copy.sources ?? [] }, {
        group: game, owned: true, ownershipReason: 'Copy in your current library import',
        sources: copy.sources, genres: game.genres, favorite: edit.favorite ?? game.favorite, rating: copyRating(copy), beatHours: beatHours(copy.igdb), steam: steamText(copy.steamReviews),
        cover: game.cover ?? null, summary: game.summary ?? '', igdb: copy.igdb ?? null, awards: copy.awards ?? game.awards ?? null, vgc: copy.vgc ?? null,
        hours: (copy.timePlayed ?? 0) / 3600, hidden: edit.hidden ?? (game.hidden || copy.hidden), unavailable: copy.available === false || owned.get(referenceKey(ref))?.available === false,
      });
    }
  }
  for (const target of Object.values(state.targets)) {
    const records = manualByTarget.get(target.id) ?? [];
    for (const record of records) {
      // Games marked owned in Game Atlas carry the catalog's IGDB score, genres and cover.
      const game = record.source.provider === 'catalog' ? catalogById.get(record.source.id) : null;
      const cover = game?.cover?.local?.startsWith('./') ? `.${game.cover.local}` : game?.cover?.url ?? null;
      add({ ref: record.source, title: target.title, platforms: record.platforms ?? target.platforms }, {
        owned: true, ownershipReason: game ? 'Marked owned in Game Atlas' : 'Ownership recorded manually; access is not verified',
        sources: record.sources ?? (game ? ['Marked owned'] : []), unavailable: record.available === false,
        genres: game?.genres, rating: game ? igdbRating(game.igdb) : null, beatHours: beatHours(game?.igdb), igdb: game?.igdb ?? null, awards: game?.awards ?? null, cover,
      });
    }
    const tracked = state.backlog[target.id] || ['playing', 'paused', 'not-started'].includes(progress(state, target.id));
    // A missing imported copy is not a playable fallback. Its history stays in the store.
    if (!choices.has(target.id) && tracked && !target.refs.some(ref => ref.provider === 'playnite') && !records.length) {
      add({ ref: target.refs[0], title: target.title, platforms: target.platforms }, {
        owned: false, ownershipReason: 'Selected in your plan; ownership and access are not recorded',
      });
    }
  }
  return [...choices.values()];
}

export function suggestionFacets(choices, catalog) {
  const options = choices.flatMap(choice => choice.options), systems = new Map(catalog.systems.map(system => [system.id, system.name ?? system.id]));
  const unique = values => [...new Set(values)].sort((a, b) => a.localeCompare(b));
  return { systems: unique(options.flatMap(option => option.platforms)).map(id => ({ id, label: id === 'dos' ? 'PC' : systems.get(id) ?? id })).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
    sources: unique(options.flatMap(option => option.sources)), genres: unique(options.flatMap(option => option.genres)) };
}

// IGDB games you have already dealt with through any copy: playing, planned, finished,
// retired or triaged. Other editions of them are not offered as something new.
export function handledGames(choices) {
  const handled = new Set();
  for (const choice of choices) {
    if (choice.status === 'untracked' && !choice.queued && !choice.triage) continue;
    for (const option of choice.options) if (option.igdb?.id) handled.add(option.igdb.id);
  }
  return handled;
}

// ---------- must-play: best-rated, most-played, most awarded ----------
// A game's score (already pulled toward the middle when few rated it) with lifts for how
// widely it's played, its Game of the Year wins and its place on its system's Game Atlas
// list: an acclaimed classic everyone has played outranks a slightly higher score from a
// few hundred ratings. Lifts add 10.5 points at most; an unrated game gets none.
const compactCount = count => count >= 1000 ? `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k` : String(count);
// IGDB counts (comparable on every platform), else Steam reviews: about 30 Steam reviews
// to one IGDB rating for the same games.
const STEAM_PER_RATING = 30;
export function mustPlay(option) {
  const rating = option?.rating; if (!rating) return null;
  const igdb = option.igdb, ratings = igdb ? (igdb.playersCount ?? 0) + (igdb.criticCount ?? 0) : rating.source === 'steam' ? Math.round(rating.weight / STEAM_PER_RATING) : 0;
  const votes = igdb ? (igdb.playersCount ?? 0) + 5 * (igdb.criticCount ?? 0) : ratings;
  // 0 under 100 ratings, 1.5 at 1,000, 3 at 10,000 and more.
  const popularity = Math.max(0, Math.min(3, (Math.log10(Math.max(votes, 1)) - 2) * 1.5));
  const summary = awardSummary(option.awards), goty = summary?.gotyWins.length ?? 0;
  const awards = goty ? 2.5 + 0.75 * (Math.min(goty, 5) - 1) : summary?.categoryWins.length ? Math.min(2, 0.5 + 0.25 * summary.categoryWins.length) : summary ? 0.75 : 0;
  const best = Math.min(Infinity, ...(option.ranks ?? []).map(rank => rank.rank));
  const canon = best <= 10 ? 2 : best <= 25 ? 1.5 : best <= 50 ? 1 : best <= 100 ? 0.5 : 0;
  return { value: rating.exact + popularity + awards + canon, popularity, awards, canon, ratings, goty,
    must: rating.exact >= 88 && (votes >= 1000 || goty > 0) };
}
const mustPlayText = (must, option) => `Must-play: scored ${Math.round(option.rating.exact)}${must.ratings ? ` by ${compactCount(must.ratings)} critics and players` : ''}${must.goty ? `, Game of the Year ×${must.goty}` : ''}`;

// ---------- for you: what you play ----------
// The games you spent time on, finished or enjoyed, with their IGDB records. A game you
// disliked, rated 2 or less, or dropped counts against its series instead. Weight 0–1.6:
// about 1 at 60 hours (half at 7h); a finish counts like 40 hours even with no play time
// recorded (a game you finished years ago, on a console), plus a bit for finishing it and
// for enjoying it. Your favourite games (favourites.js) count most of all: 1.8 for your top
// three, 1.5 for the rest of your top 10, however long ago you played them. Places 11–25, if
// you extended the list, count 1.2: about as much as a game you finished and enjoyed.
const BROAD_GENRES = new Set([31, 32, 33]), CORE = genres => (genres ?? []).filter(id => !BROAD_GENRES.has(id));
// A nudge, not an override: the greatest games stay first, and what you play decides
// between games of about the same standing.
const RELATION_LIFT = { series: 3.5, franchise: 2, similar: 1.5 };
// A favourite game's series, franchise or look-alikes may lift a bit more (6): they say most
// about you, and still don't overtake the greatest games.
const GENRE_LIFT = 2, FIT_LIMIT = 4.5, FAVOURITE_LIMIT = 6, DISLIKED_SERIES = 2;
// Already played for 10 hours or more (and not in your plan): further down the list.
const PLAYED_ALREADY = 6;
const FAVOURITE_WEIGHT = [1.8, 1.8, 1.8], FAVOURITE_REST = 1.5, FAVOURITE_EXTENDED = 1.2;
const profiles = new WeakMap();
export function tasteProfile(choices, favourites = []) {
  const known = profiles.get(choices);
  if (known?.favourites === favourites || known && !known.favourites.length && !favourites.length) return known.profile;
  const played = favourites.map((favourite, index) => ({ id: `favourite:${favourite.igdb.id}`, title: favourite.title, igdb: favourite.igdb, hours: 0, finished: false, liked: true,
    favourite: true, weight: FAVOURITE_WEIGHT[index] ?? (index < TOP_FAVOURITES ? FAVOURITE_REST : FAVOURITE_EXTENDED) }));
  const favouriteIds = new Set(favourites.flatMap(favourite => [favourite.igdb.id, favourite.igdb.versionParent].filter(Boolean)));
  const disliked = [], franchiseSize = new Map(), counted = new Set();
  for (const choice of choices) {
    const option = choice.options.find(item => item.igdb?.id); if (!option) continue;
    // A favourite you also own already counts, as a favourite.
    if (favouriteIds.has(option.igdb.id)) continue;
    if (!counted.has(option.igdb.id)) { counted.add(option.igdb.id); for (const id of option.igdb.franchises ?? []) franchiseSize.set(id, (franchiseSize.get(id) ?? 0) + 1); }
    const hours = Math.max(0, ...choice.options.map(item => item.hours ?? 0)), finished = choice.status === 'finished';
    const liked = choice.enjoyed === 'yes' || choice.playRating >= 4;
    const anchor = { id: choice.id, title: choice.title, igdb: option.igdb, hours, finished, liked };
    if (choice.enjoyed === 'no' || choice.playRating !== null && choice.playRating <= 2 || choice.status === 'retired') { disliked.push(anchor); continue; }
    anchor.weight = Math.max(Math.min(1, Math.log2(1 + hours) / 6), finished ? 0.9 : 0) + (finished ? 0.3 : 0) + (liked ? 0.3 : 0);
    if (hours >= 2 || finished || liked) played.push(anchor);
  }
  // Each genre's share of what you play (by weight), and the games to look up by series,
  // franchise and IGDB's similar games.
  const total = played.reduce((sum, anchor) => sum + anchor.weight, 0), genres = new Map();
  for (const anchor of played) for (const id of CORE(anchor.igdb.genres)) genres.set(id, (genres.get(id) ?? 0) + anchor.weight / (total || 1));
  const index = (anchors, key) => { const map = new Map(); for (const anchor of anchors) for (const id of key(anchor.igdb) ?? []) { if (!map.has(id)) map.set(id, []); map.get(id).push(anchor); } return map; };
  const lookup = anchors => ({ series: index(anchors, igdb => igdb.series), franchises: index(anchors, igdb => igdb.franchises), ids: index(anchors, igdb => [igdb.id]), similar: index(anchors, igdb => igdb.similar) });
  const profile = { played, disliked, genres, franchiseSize, favouriteIds, liked: lookup(played), against: lookup(disliked) };
  profiles.set(choices, { favourites, profile });
  return profile;
}
// The played games a game is related to (series, franchise, IGDB similar), strongest first.
function related(profile, lookup, igdb) {
  const near = new Set([...(igdb.series ?? []).flatMap(id => lookup.series.get(id) ?? []), ...(igdb.franchises ?? []).flatMap(id => lookup.franchises.get(id) ?? []),
    ...(igdb.similar ?? []).flatMap(id => lookup.ids.get(id) ?? []), ...(lookup.similar.get(igdb.id) ?? [])]);
  const found = [];
  for (const anchor of near) {
    // Another copy or version of the same game isn't a related one.
    if (anchor.igdb.id === igdb.id || anchor.igdb.id === igdb.versionParent || anchor.igdb.versionParent === igdb.id) continue;
    const link = relation(igdb, anchor.igdb, profile.franchiseSize);
    if (link) found.push({ anchor, kind: link.kind, lift: RELATION_LIFT[link.kind] * (anchor.weight ?? 1) });
  }
  return found.sort((a, b) => b.lift - a.lift);
}
const playedText = anchor => anchor.favourite ? 'one of your favourite games' : anchor.finished ? 'which you finished' : anchor.liked ? 'which you enjoyed' : `which you played for ${Math.round(anchor.hours)}h`;
const article = name => /^[aeiou]/i.test(name) || /^RPG/.test(name) ? 'an' : 'a';
// How well a game fits what you play: { lift (up to 4.5, 6 through a favourite), reason } or null.
export function fitFor(profile, option) {
  const igdb = option?.igdb; if (!profile?.played.length && !profile?.disliked.length || !igdb?.id) return null;
  const [link] = related(profile, profile.liked, igdb);
  const [against] = link?.kind === 'series' ? [] : related(profile, profile.against, igdb).filter(item => item.kind === 'series');
  // Its genre that takes the biggest share of your play: full lift from about half of it.
  const [genre, share] = CORE(igdb.genres).map(id => [id, profile.genres.get(id) ?? 0]).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  const genreLift = GENRE_LIFT * Math.min(1, Math.max(0, share - 0.1) / 0.4);
  const lift = Math.min(link?.anchor.favourite ? FAVOURITE_LIMIT : FIT_LIMIT, (link?.lift ?? 0) + genreLift) - (against ? DISLIKED_SERIES : 0);
  let reason = null;
  if (link) {
    const order = link.kind === 'series' && igdb.year && link.anchor.igdb.year && igdb.year !== link.anchor.igdb.year ? (igdb.year < link.anchor.igdb.year ? ' (this one came before it)' : ' (this one came after it)') : '';
    reason = `For you: ${{ series: 'same series as', franchise: 'same franchise as', similar: 'plays like' }[link.kind]} ${link.anchor.title}, ${playedText(link.anchor)}${order}`;
  } else if (genreLift >= 1 && genreName(genre)) reason = `For you: ${article(genreName(genre))} ${genreName(genre)}, like much of what you play`;
  if (against) reason = [reason, `Same series as ${against.anchor.title}, which you didn't enjoy`].filter(Boolean).join(' · ');
  return lift || reason ? { lift, reason, link: link ?? null } : null;
}

// `taste` (from recentTaste) is needed for the "after your recent games" choice. `profile`
// (tasteProfile, worked out from `choices` when not given) lifts games like the ones you play.
export function selectSuggestions(choices, input = {}, { taste = null, profile = tasteProfile(choices) } = {}) {
  const filters = { ...SUGGESTION_DEFAULTS, ...input }, result = [], handled = handledGames(choices);
  for (const choice of choices) {
    if (choice.archived || ['finished', 'retired'].includes(choice.status)) continue;
    const continuing = ['playing', 'paused'].includes(choice.status);
    // The games the choice is based on aren't suggestions for it.
    if (filters.taste && taste?.games.some(game => game.id === choice.id)) continue;
    if (filters.intent === 'continue' && !continuing || filters.intent === 'queue' && (!choice.queued || continuing) || filters.intent === 'discover' && (continuing || choice.queued || choice.status === 'not-started')) continue;
    const options = choice.options.filter(option => !option.unavailable && (filters.hidden || !option.hidden) &&
      (!filters.favorites || option.favorite) && (option.owned || filters.ownership === 'planned' && (choice.queued || continuing || choice.status === 'not-started')) &&
      (!filters.system || option.platforms.includes(filters.system)) && (!filters.source || option.sources.includes(filters.source)) && (!filters.genre || option.genres.includes(filters.genre)) &&
      (!filters.mood || option.genres.some(genre => inMood(filters.mood, genre))) && tasteMatch(taste, filters.taste, option) &&
      (!filters.length || option.beatHours !== null && option.beatHours >= LENGTHS[filters.length].min && option.beatHours < LENGTHS[filters.length].max));
    if (!options.length) continue;
    options.sort((a, b) => Number(b.descriptor.ref.provider === 'playnite') - Number(a.descriptor.ref.provider === 'playnite') || Number(b.favorite) - Number(a.favorite) || compareRatings(a.rating, b.rating) || referenceKey(a.descriptor.ref).localeCompare(referenceKey(b.descriptor.ref)));
    const option = options[0], rank = filters.system ? option.ranks.find(rank => rank.systemId === filters.system) : null;
    const tier = choice.queuePosition !== null ? 0 : continuing ? 1 : choice.queued || choice.status === 'not-started' ? 2 : 3;
    // Demos, soundtracks and other extras are never suggested unless you planned them yourself.
    if (tier === 3 && isExtra(choice.title)) continue;
    // Games you triaged as "not for me" stay out of suggestions until you change your mind.
    if (tier === 3 && choice.triage?.decision === 'pass') continue;
    if (tier === 3 && option.igdb?.id && handled.has(option.igdb.id)) continue;
    // Nor your favourite games: you know them already.
    if (tier === 3 && [option.igdb?.id, option.igdb?.versionParent].some(id => id && profile?.favouriteIds?.has(id))) continue;
    const reasons = [tier === 0 ? `Your Up Next choice #${choice.queuePosition + 1}` : continuing ? (choice.status === 'paused' ? 'You paused this playthrough; resume when ready' : 'You marked this playthrough as playing') : tier === 2 ? 'You selected this game for your backlog' : option.ranks.length ? 'Rediscover an owned game from a curated system list' : 'Explore a game you already own', option.ownershipReason];
    if (choice.priority) reasons.push(`Your priority: ${['Normal', 'Interested', 'Want soon', 'Highest'][choice.priority]}`);
    if (option.rating) reasons.push(`${ratingText(option.rating)} · via ${option.rating.via}`);
    const awards = awardSummary(option.awards);
    if (awards) reasons.push(awards.headline);
    if (option.steam && option.rating?.source !== 'steam') reasons.push(option.steam);
    if (option.beatHours) reasons.push(`About ${option.beatHours}h to beat`);
    if (filters.taste === 'more' && taste?.games.length) {
      const top = lower(taste.top), shared = specific(option.genres).filter(genre => top.has(genre.toLowerCase()));
      const like = taste.games.filter(game => lower(game.genres).has(shared[0]?.toLowerCase())).slice(0, 2).map(game => game.title);
      reasons.push(`More ${shared.join(', ')}${like.length ? `, like ${like.join(' and ')}` : ''}`);
    }
    if (filters.taste === 'fresh' && taste?.games.length) reasons.push(`A change from your recent ${taste.top.join(', ')}: ${specific(option.genres).join(', ')}`);
    if (filters.mood) reasons.push(`${MOODS[filters.mood].label} pick, going by its genres: ${option.genres.filter(genre => inMood(filters.mood, genre)).join(', ')}`);
    if (option.favorite) reasons.push('Marked as a favorite');
    if (option.hidden) reasons.push('Hidden game included by your filter');
    if (rank) reasons.push(`List #${rank.rank} on ${rank.systemId} · confirmed catalog match`);
    // Best first: must-play games, lifted toward what you play. A game you've already spent
    // 10 hours on (and aren't tracking) isn't a new discovery, and fitting your taste says nothing.
    const hours = Math.max(0, ...choice.options.map(item => item.hours ?? 0)), again = tier === 3 && hours >= 10;
    const must = mustPlay(option), fit = again ? null : fitFor(profile, option);
    reasons.splice(1, 0, ...[must?.must && mustPlayText(must, option), fit?.reason, again && `You've already played it for ${Math.round(hours)}h`].filter(Boolean));
    const score = must ? must.value + (fit?.lift ?? 0) - (again ? PLAYED_ALREADY : 0) : -1;
    result.push({ ...choice, options, option, tier, rank, reasons, mustPlay: must, fit, score, similarity: filters.taste === 'more' && taste?.games.length ? similarity(taste, option) : 0 });
  }
  result.sort((a, b) => a.tier - b.tier || (a.tier === 0 ? a.queuePosition - b.queuePosition : 0) ||
    // "More like them" puts the closest matches first.
    b.similarity - a.similarity || b.priority - a.priority || Number(b.option.favorite) - Number(a.option.favorite) ||
    (filters.system ? (a.rank?.rank ?? Infinity) - (b.rank?.rank ?? Infinity) : 0) || b.score - a.score || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  // Two editions of one game (matched to the same IGDB entry) take a single slot.
  const seen = new Set();
  return result.filter(choice => { const key = choice.option.igdb?.id; if (!key) return true; if (seen.has(key)) return false; seen.add(key); return true; });
}

export function roulettePool(choices, recent = [], excludeRecent = true) {
  const seen = new Set(recent.flat());
  return choices.filter(choice => !excludeRecent || !choice.keys.some(key => seen.has(key)));
}
export function drawSuggestion(choices, { recent = [], excludeRecent = true, random = Math.random } = {}) {
  const pool = roulettePool(choices, recent, excludeRecent);
  if (!pool.length) return null;
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('Roulette requires a random value between zero and one.');
  return pool[Math.floor(value * pool.length)];
}
export function rememberOffer(recent, choice) { return [...recent, [...choice.keys]].slice(-10); }
