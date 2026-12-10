/** A token bucket: `capacity` tokens, refilled at `refillPerSecond`. */
export function createLimiter({ capacity, refillPerSecond, now = Date.now }) {
  let tokens = capacity;
  let last = now();

  function refill() {
    const seconds = Math.floor((now() - last) / 1000);
    if (seconds > 0) {
      tokens += seconds * refillPerSecond;
      last = now();
    }
  }

  return {
    tryTake(n = 1) {
      if (n > capacity) return false;
      refill();
      if (tokens >= n) {
        tokens -= n;
        return true;
      }
      return false;
    },
    available() {
      refill();
      return tokens;
    },
    msUntil(n = 1) {
      refill();
      return ((n - tokens) / refillPerSecond) * 1000;
    }
  };
}
