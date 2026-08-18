// Serializes meta.json read-modify-write sequences per characterId, so concurrent
// requests for the same character (e.g. confirming two directions close together)
// can't silently clobber each other's writes with a stale read.
const chains = new Map();

function withLock(key, task) {
  const prev = chains.get(key) || Promise.resolve();
  const settledPrev = prev.then(
    () => {},
    () => {}
  );
  const result = settledPrev.then(task);
  chains.set(key, result.then(
    () => {},
    () => {}
  ));
  return result;
}

module.exports = { withLock };
