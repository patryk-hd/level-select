import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState } from '../tracking/domain.js';
import { validateState, createBackup, parseBackup, previewMerge } from '../tracking/backup.js';
import { favouriteFrom, validateFavourites, TOP_FAVOURITES, MAX_FAVOURITES } from '../tracking/favourites.js';
import { buildSuggestionChoices, selectSuggestions, tasteProfile } from '../tracking/suggestions.js';

const ff7 = { id: 427, name: 'Final Fantasy VII', year: 1997, type: 0, versionParent: null, series: [72, 72], franchises: [], similar: [428], genres: [12], themes: [17], perspectives: [3], cover: 'x', summary: 'long text' };

test('a favourite keeps its title and the IGDB facts suggestions compare, in one stored form', () => {
  const item = favouriteFrom('  Final   Fantasy VII ', ff7);
  assert.deepEqual(item, { title: 'Final Fantasy VII', igdb: { id: 427, year: 1997, type: 0, versionParent: null, series: [72], franchises: [], similar: [428], genres: [12], themes: [17], perspectives: [3] } });
  assert.throws(() => favouriteFrom('No record', null), /doesn’t know this game/);
  validateFavourites([item]);
  assert.throws(() => validateFavourites([item, item]), /listed twice/);
  assert.throws(() => validateFavourites([{ ...item, extra: 1 }]), /Invalid favourite game/);
  assert.throws(() => validateFavourites(Array.from({ length: MAX_FAVOURITES + 1 }, (_, i) => favouriteFrom(`Game ${i}`, { id: i + 1 }))), /Invalid favourite games/);
});

test('favourites are part of your tracking: validated, backed up, and a difference is a conflict to choose', () => {
  const state = emptyState('personal'); state.settings.favourites = [favouriteFrom('Final Fantasy VII', ff7)];
  validateState(structuredClone(state));
  const restored = parseBackup(JSON.stringify(createBackup(state, '2026-12-10T10:00:00.000Z')), 'personal');
  assert.deepEqual((restored.state ?? restored).settings.favourites, state.settings.favourites);
  const bad = structuredClone(state); bad.settings.favourites[0].igdb.series = ['72'];
  assert.throws(() => validateState(bad), /Invalid favourite game/);
  const other = emptyState('personal');
  assert.ok(previewMerge(other, state).conflicts.some(conflict => conflict.section === 'settings'));
  assert.ok(!previewMerge(structuredClone(state), state).conflicts.some(conflict => conflict.section === 'settings'));
});

// ---------- in suggestions ----------
const record = (id, year, players, playersCount, more = {}) => ({ id, year, players, playersCount, critic: null, criticCount: 0, genres: [12], themes: [17], perspectives: [3], series: [], franchises: [], similar: [], ...more });
const owned = (id, name, igdb) => ({ id, name, platforms: ['PC (Windows)'], genres: [], hidden: false, favorite: false, copies: [{ id: `${id}-copy`, name, platforms: ['PC (Windows)'], sources: ['Steam'], hidden: false, igdb }] });
const titles = list => list.map(choice => choice.title);
const pick = (library, favourites) => { const choices = buildSuggestionChoices({ state: emptyState(), catalog: { systems: [], games: [] }, library }); return selectSuggestions(choices, {}, { profile: tasteProfile(choices, favourites) }); };

test('your favourite games teach suggestions your taste, even ones you never logged or don\'t own', () => {
  const ff9 = owned('ff9', 'Final Fantasy IX', record(428, 2000, 87, 990, { series: [72] }));
  const shooter = owned('shooter', 'Peer Shooter', record(50, 2000, 87, 990, { genres: [5], themes: [], perspectives: [1] }));
  // No play time anywhere: nothing to go by.
  assert.ok(pick([ff9, shooter], []).every(choice => !choice.reasons.some(reason => reason.startsWith('For you'))));
  // Final Fantasy VII as a favourite (from the PlayStation, not in this library).
  const result = pick([ff9, shooter], [favouriteFrom('Final Fantasy VII', ff7)]);
  assert.deepEqual(titles(result), ['Final Fantasy IX', 'Peer Shooter']);
  assert.ok(result[0].reasons.includes('For you: same series as Final Fantasy VII, one of your favourite games (this one came after it)'));  // More than finishing it: a favourite's series may lift up to 6, a finished game's up to 4.5.
  assert.ok(result[0].fit.lift > 4.5 && result[0].fit.lift <= 6);
});

test('a favourite you own isn\'t suggested, and the best-rated games still lead', () => {
  const mine = owned('ff7pc', 'Final Fantasy VII', record(427, 1997, 91, 1600, { series: [72] }));
  const ff9 = owned('ff9', 'Final Fantasy IX', record(428, 2000, 87, 990, { series: [72] }));
  const best = owned('best', 'Masterpiece', record(60, 2017, 97, 9000, { genres: [5], themes: [], perspectives: [1] }));
  const result = pick([mine, ff9, best], [favouriteFrom('Final Fantasy VII', ff7)]);
  assert.deepEqual(titles(result), ['Masterpiece', 'Final Fantasy IX']);
});

test('favourites count more than hours played, and the top five more than the rest', () => {
  const choices = buildSuggestionChoices({ state: emptyState(), catalog: { systems: [], games: [] }, library: [owned('long', 'Played A Lot', { ...record(70, 2010, 80, 500), id: 70 })] });
  choices[0].options[0].hours = 200;
  const list = Array.from({ length: 6 }, (_, i) => favouriteFrom(`Favourite ${i + 1}`, { id: 100 + i, genres: [12] }));
  const profile = tasteProfile(choices, list), weights = Object.fromEntries(profile.played.map(anchor => [anchor.title, anchor.weight]));
  assert.ok(weights['Favourite 1'] > weights['Played A Lot'] && weights['Favourite 5'] > weights['Favourite 6']);
  // Worked out once per set of choices and favourites.
  assert.equal(tasteProfile(choices, list), profile);
  assert.notEqual(tasteProfile(choices, []), profile);
});

test('a top 10 can grow to a top 25; after the top five, each one counts as much as the game you played most', () => {
  assert.deepEqual([TOP_FAVOURITES, MAX_FAVOURITES], [10, 25]);
  const list = Array.from({ length: MAX_FAVOURITES }, (_, i) => favouriteFrom(`Favourite ${i + 1}`, { id: 100 + i, genres: [12] }));
  assert.doesNotThrow(() => validateFavourites(list));
  const choices = buildSuggestionChoices({ state: emptyState(), catalog: { systems: [], games: [] }, library: [] });
  const weight = Object.fromEntries(tasteProfile(choices, list).played.map(anchor => [anchor.title, anchor.weight]));
  assert.ok(weight['Favourite 5'] > weight['Favourite 6']);
  assert.equal(weight['Favourite 6'], weight['Favourite 25']);
  // A game played for 100+ hours, finished and enjoyed: 1 + 0.3 + 0.3.
  assert.equal(weight['Favourite 25'], 1.6);
});
