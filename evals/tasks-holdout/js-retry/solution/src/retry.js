const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function withRetry(transport, { retries = 3, baseDelayMs = 100, sleep = defaultSleep, random = Math.random } = {}) {
  return async function retrying(req) {
    const retryable = !(req.method === "POST" && !(req.headers && req.headers["idempotency-key"]));
    const max = retryable ? retries : 0;
    for (let attempt = 0; ; attempt++) {
      let res;
      let error;
      let threw = false;
      try {
        res = await transport(req);
      } catch (e) {
        threw = true;
        error = e;
      }
      const again = threw || res.status === 429 || res.status >= 500;
      if (!again || attempt >= max) {
        if (threw) throw error;
        return res;
      }
      let delay = baseDelayMs * 2 ** attempt + Math.floor(random() * baseDelayMs);
      if (!threw && (res.status === 429 || res.status === 503)) {
        const ra = res.headers && res.headers["retry-after"];
        if (typeof ra === "string" && /^\d+$/.test(ra.trim())) delay = Number(ra.trim()) * 1000;
      }
      await sleep(delay);
    }
  };
}
