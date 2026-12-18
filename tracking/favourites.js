// Your favourite games of all time (Play → What should I play?): a top 10, in order, which
// you may extend to a top 25. Each
// keeps its title and the IGDB facts suggestions compare (series, franchises, similar games,
// genres, themes, camera), so a game you no longer own, or played years ago on a console,
// still says what you like. Stored in your tracking settings, so phones and backups have it.
export const TOP_FAVOURITES = 10, MAX_FAVOURITES = 25;
const LISTS = ['series', 'franchises', 'similar', 'genres', 'themes', 'perspectives'];
const isId = value => Number.isSafeInteger(value) && value > 0;

// The stored form, from an IGDB record: a copy's `igdb`, or compactGame (ranking/igdb-match.mjs).
export function favouriteFrom(title, igdb) {
  const name = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!name || !isId(igdb?.id)) throw new Error('Level Select doesn’t know this game’s series and genres yet, so it can’t learn from it.');
  return { title: name, igdb: { id: igdb.id, year: Number.isInteger(igdb.year) ? igdb.year : null, type: Number.isInteger(igdb.type) ? igdb.type : null,
    versionParent: isId(igdb.versionParent) ? igdb.versionParent : null,
    ...Object.fromEntries(LISTS.map(key => [key, [...new Set((Array.isArray(igdb[key]) ? igdb[key] : []).filter(isId))].slice(0, 100)])) } };
}

// Only the stored form is accepted, each game once.
export function validateFavourites(list) {
  if (list === undefined) return;
  if (!Array.isArray(list) || list.length > MAX_FAVOURITES) throw new Error('Invalid favourite games.');
  for (const item of list) if (JSON.stringify(favouriteFrom(item?.title, item?.igdb)) !== JSON.stringify(item)) throw new Error('Invalid favourite game.');
  if (new Set(list.map(item => item.igdb.id)).size !== list.length) throw new Error('A favourite game is listed twice.');
}
