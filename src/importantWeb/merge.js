// Folds a freshly loaded newest page into the messages already on screen. `known` is ascending.
// The page is the newest `limit` messages, so when it shares no message with `known` and more
// history exists behind it, anything between the two is unknown: keep only the page, so scrolling
// up loads the gap instead of jumping over it.
export function mergeLatest(known, page, pageHasMore, knownHasMore) {
  const first = page[0];
  const older = known.filter((item) => first
    && (item.ts < first.ts || (item.ts === first.ts && item.id < first.id)));
  const ids = new Set(known.map((item) => item.id));
  const overlaps = page.some((item) => ids.has(item.id));
  if (older.length && !overlaps && pageHasMore) return { messages: page, hasMore: pageHasMore };
  return { messages: [...older, ...page], hasMore: older.length ? knownHasMore : pageHasMore };
}
