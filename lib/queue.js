// Limits how many OpenAI image calls run at once across all requests, so
// opening several character rows and generating in parallel doesn't blast
// past OpenAI's rate limits or overload local sharp/image processing.
const MAX_CONCURRENT = Number(process.env.OPENAI_CONCURRENCY) || 2;
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 1500;

let active = 0;
const waiting = [];

// Transient network hiccups (seen in practice under concurrent multipart uploads to the
// images.edit endpoint) shouldn't force the user to manually re-click generate.
function isRetryable(err) {
  const code = err?.cause?.code || err?.code;
  return code === 'ECONNRESET' || code === 'ETIMEDOUT' || err?.type === 'system';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runWithRetry(task) {
  const attempt = async (retriesLeft) => {
    try {
      return await task();
    } catch (err) {
      if (retriesLeft > 0 && isRetryable(err)) {
        await sleep(RETRY_DELAY_MS);
        return attempt(retriesLeft - 1);
      }
      throw err;
    }
  };
  return attempt(MAX_RETRIES);
}

function schedule(task) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      active += 1;
      try {
        resolve(await runWithRetry(task));
      } catch (err) {
        reject(err);
      } finally {
        active -= 1;
        const next = waiting.shift();
        if (next) next();
      }
    };
    if (active < MAX_CONCURRENT) {
      run();
    } else {
      waiting.push(run);
    }
  });
}

module.exports = { schedule };
