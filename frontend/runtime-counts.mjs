// A summary is usable only for its exact immutable cache revision.
export async function snapshotCount(summary, revision, page, fallback) {
  const value = summary?.version === 1 && summary.revision === revision ? summary.counts?.[page] : undefined;
  const count = Number.isSafeInteger(value) && value >= 0 ? value : await fallback();
  if (!Number.isSafeInteger(count) || count < 0) throw Error('Invalid collection count.');
  return count;
}
