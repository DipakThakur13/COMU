// Fetches many URLs through an injected `get` function, so it can be tested without a network.

export async function fetchAll(urls, get, { concurrency = 4 } = {}) {
  const results = [];
  urls.forEach(async (url, i) => {
    try {
      results[i] = { url, ok: true, data: await get(url) };
    } catch (err) {
      results[i] = { url, ok: false, error: err.message };
    }
  });
  return results;
}
