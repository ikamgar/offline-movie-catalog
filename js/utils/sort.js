/**
 * Centralized Type-Aware Sorting Module
 *
 * Single source of truth for all movie list ordering.
 * Each media type has its own sorting strategy.
 */

// ─── Helper Functions ────────────────────────────────────────────────────────

/**
 * Shared Persian collator (P5a / D3).
 * Single string-comparison mechanism for titles and genres:
 * Persian-aware ordering, numeric digit sequences, case/diacritic-insensitive.
 * Type-specific rules (I11) and genre pinning are unaffected — this only
 * replaces the old localeCompare(..., 'en', ...) mechanism.
 */
const faCollator = new Intl.Collator('fa', { numeric: true, sensitivity: 'base' });

/**
 * Extract the numeric value from an ID string.
 * Preserves leading zeros for display but compares numerically.
 *   "00452" → 452
 *   "9821"  → 9821
 *   null    → -1
 */
function numericId(id) {
  if (id === null || id === undefined) return -1;
  const str = String(id);
  const num = parseInt(str, 10);
  return isNaN(num) ? -1 : num;
}

/**
 * Normalize a Series title for alphabetical comparison.
 * - Converts to lowercase
 * - Strips leading articles: The, A, An (English and Persian variants)
 * - Trims whitespace
 *
 * Examples:
 *   "The Boys"       → "boys"
 *   "A Quiet Place"   → "quiet place"
 *   "An Education"    → "education"
 *   "Breaking Bad"    → "breaking bad"
 */
function normalizedSeriesTitle(title) {
  if (title === null || title === undefined || title === '') return '';
  let t = String(title).toLowerCase().trim();
  // Strip leading articles (English)
  t = t.replace(/^(the|a|an)\s+/i, '');
  // Strip leading articles (Persian)
  t = t.replace(/^(یک|آن)\s+/i, '');
  return t.trim();
}

/**
 * Normalize a production year to a positive finite number, or 0 when missing,
 * empty, invalid, non-positive, or NaN so empty/invalid/zero years always sort
 * after valid positive years.
 */
function normalizedYear(year) {
  if (typeof year === 'number') {
    return Number.isFinite(year) && year > 0 ? year : 0;
  }
  if (typeof year === 'string') {
    const trimmed = year.trim();
    if (!trimmed) return 0;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

function compareTitleDeterministic(a, b, { normalizeFirst = true } = {}) {
  const rawA = String(a?.title ?? '').trim();
  const rawB = String(b?.title ?? '').trim();

  if (normalizeFirst) {
    const normCmp = faCollator.compare(normalizedSeriesTitle(rawA), normalizedSeriesTitle(rawB));
    if (normCmp !== 0) return normCmp;
  }

  const rawCmp = faCollator.compare(rawA, rawB);
  if (rawCmp !== 0) return rawCmp;

  if (!normalizeFirst) {
    const normCmp = faCollator.compare(normalizedSeriesTitle(rawA), normalizedSeriesTitle(rawB));
    if (normCmp !== 0) return normCmp;
  }

  if (rawA !== rawB) return rawA < rawB ? -1 : 1;

  const uidA = String(a?.uid ?? '');
  const uidB = String(b?.uid ?? '');
  if (uidA !== uidB) return uidA < uidB ? -1 : 1;

  return 0;
}

// ─── Type Comparators ────────────────────────────────────────────────────────

/**
 * Movie comparator:
 *   Year DESC → ID DESC
 *
 * Animation comparator:
 *   Same as Movie: Year DESC → ID DESC
 *   (IDs may have leading zeros; always compare numerically)
 */
function compareMovie(a, b) {
  // Year DESC
  const ya = a.year || 0;
  const yb = b.year || 0;
  if (ya !== yb) return yb - ya;

  // ID DESC (numeric)
  const na = numericId(a.id);
  const nb = numericId(b.id);
  return nb - na;
}

/**
 * Iranian comparator:
 *   Ignore year. ID DESC only.
 */
function compareIranian(a, b) {
  const na = numericId(a.id);
  const nb = numericId(b.id);
  return nb - na;
}

/**
 * Series comparator:
 *   Alphabetical by normalized title (case-insensitive, ignoring articles).
 *   Uses locale-aware comparison for natural ordering.
 */
function compareSeries(a, b) {
  const ta = normalizedSeriesTitle(a.title);
  const tb = normalizedSeriesTitle(b.title);
  return faCollator.compare(ta, tb);
}

// ─── Main Sorting Entry Point ────────────────────────────────────────────────

/**
 * Compare two movies using type-aware logic.
 * Used for category-specific views.
 *
 * Stable: if a and b are equal according to type rules, returns 0
 * (preserves insertion order in stable sort implementations).
 */
function compareMovies(a, b) {
  const type = a.type;

  switch (type) {
    case 'Movie':
    case 'Animation':
      return compareMovie(a, b);
    case 'Iranian':
      return compareIranian(a, b);
    case 'Series':
      return compareSeries(a, b);
    default: {
      // Fallback: year DESC, then title ASC
      const ya = a.year || 0;
      const yb = b.year || 0;
      if (ya !== yb) return yb - ya;
      return faCollator.compare(a.title || '', b.title || '');
    }
  }
}

/**
 * Compare two catalog items for the global "All" view (and All-catalog search tie-breaks).
 * Total-order comparator with no type-based grouping:
 *   1. Valid positive production year descending (missing/empty/invalid/zero at the end)
 *   2. ID-bearing items before items without numeric IDs, then numeric ID descending
 *   3. Normalized title via faCollator, with raw-title & uid deterministic fallbacks
 */
function compareAllMovies(a, b) {
  const ya = normalizedYear(a?.year);
  const yb = normalizedYear(b?.year);
  if (ya !== yb) return yb - ya;

  const na = numericId(a?.id);
  const nb = numericId(b?.id);
  const hasIdA = na >= 0;
  const hasIdB = nb >= 0;
  if (hasIdA !== hasIdB) return hasIdA ? -1 : 1;
  if (hasIdA && na !== nb) return nb - na;

  return compareTitleDeterministic(a, b, { normalizeFirst: true });
}

/**
 * Compare two games for the Games catalog and platform views:
 *   1. Valid positive production year descending (missing/empty/invalid/zero at the end)
 *   2. Persian-aware alphabetical title ascending (faCollator)
 *   3. Normalized title & raw/uid deterministic fallbacks
 */
function compareGames(a, b) {
  const ya = normalizedYear(a?.year);
  const yb = normalizedYear(b?.year);
  if (ya !== yb) return yb - ya;

  return compareTitleDeterministic(a, b, { normalizeFirst: false });
}

/**
 * Sort an array of movies in-place using type-aware logic.
 * Returns the same array for chaining.
 *
 * @param {Array<object>} movies - Array of movie objects
 * @returns {Array<object>} - The sorted array (same reference)
 */
function sortMovies(movies) {
  movies.sort(compareMovies);
  return movies;
}

/**
 * Create a type-aware comparator function suitable for Array.prototype.sort().
 * Useful when you need to pass a comparator to third-party code.
 *
 * @returns {function} Comparator function
 */
function getMovieComparator() {
  return compareMovies;
}

// ─── Exports ─────────────────────────────────────────────────────────────────

export {
  faCollator,
  numericId,
  normalizedSeriesTitle,
  normalizedYear,
  compareMovie,
  compareIranian,
  compareSeries,
  compareMovies,
  compareAllMovies,
  compareGames,
  sortMovies,
  getMovieComparator
};
