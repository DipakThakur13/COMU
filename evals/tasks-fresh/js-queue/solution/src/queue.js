// Runs async tasks with at most `concurrency` of them running at once.
export function createQueue(concurrency) {
  const waiting = [];
  let running = 0;
  let idle = [];

  function settle() {
    if (running === 0 && waiting.length === 0 && idle.length > 0) {
      const fns = idle;
      idle = [];
      fns.forEach(fn => fn());
    }
  }

  function next() {
    while (running < concurrency && waiting.length > 0) {
      const { task, resolve, reject } = waiting.shift();
      running++;
      let result;
      try {
        result = Promise.resolve(task());
      } catch (err) {
        result = Promise.reject(err);
      }
      result.then(resolve, reject).finally(() => {
        running--;
        next();
        settle();
      });
    }
  }

  return {
    add(task) {
      return new Promise((resolve, reject) => {
        waiting.push({ task, resolve, reject });
        next();
      });
    },
    onIdle() {
      return new Promise(resolve => {
        idle.push(resolve);
        settle();
      });
    },
    get size() {
      return waiting.length;
    },
    get pending() {
      return running;
    }
  };
}
