export async function fetchAll(urls, get, { concurrency = 4 } = {}) {
  const results = new Array(urls.length);
  let next = 0;
  async function worker() {
    while (next < urls.length) {
      const i = next++;
      const url = urls[i];
      try {
        results[i] = { url, ok: true, data: await get(url) };
      } catch (err) {
        results[i] = { url, ok: false, error: err.message };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
  return results;
}
