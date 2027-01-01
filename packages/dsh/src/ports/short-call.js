// D212：第一眼和改写的宿主流可能无视 AbortSignal，不能让一个挂起的 next()
// 长期占住本地队列。只在调用已经取消时才做兜底，给同一轮的用量回执一个事件循环。
import { anySignal, abortError } from '../host/util.js';

export function createShortCalls() {
  const leases = new Set();
  const pending = new Set();
  const counts = { forced: 0, blocked: 0, beforeSend: 0, beforeText: 0, afterText: 0, cancelled: 0 };

  function changed(all = false) {
    for (const entry of pending) {
      if (all || (entry.current && !entry.current())) entry.controller.abort();
    }
  }
  function open(use, key, limit, upstream, current) {
    const entry = { current, controller: new AbortController() };
    pending.add(entry);
    const signal = anySignal([upstream, entry.controller.signal]);
    let forced = false;

    // Promise.race 也负责接住迟到的失败。退出时撤掉监听和定时器。
    async function bounded(fn, onStall) {
      if (signal.aborted) throw abortError();
      let tick;
      let onAbort;
      const stop = new Promise((_, reject) => {
        onAbort = () => {
          tick = setImmediate(() => {
            forced = true;
            counts.forced++;
            onStall?.();
            reject(abortError());
          });
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try { return await Promise.race([fn(), stop]); }
      finally {
        signal.removeEventListener('abort', onAbort);
        if (tick) clearImmediate(tick);
      }
    }
    async function read(start, accept) {
      // 每个用途和模型只给一个额外名额处理没有确认关闭的旧流。
      // 若连清理也卡住，最多保留 60 秒的占位。正常调用的并发仍归 TaskQueue 管。
      const at = performance.now();
      let busy = 0;
      for (const l of leases) {
        if (l.until <= at) leases.delete(l);
        else if (l.key === key && l.use === use) busy++;
      }
      if (busy >= Math.max(1, limit) + 1) {
        counts.blocked++;
        throw Object.assign(new Error('LLM_BUSY'), { code: 'LLM_BUSY', kind: 'transient' });
      }
      const lease = { key, use, until: Infinity };
      leases.add(lease);
      const release = () => leases.delete(lease);
      let iterator;
      let closing = false;
      function close() {
        if (closing) return;
        closing = true;
        lease.until = performance.now() + 60_000;
        try {
          if (iterator?.return) Promise.resolve(iterator.return()).then(r => { if (r?.done) release(); }, () => {});
        } catch { /* 关闭不是第二次调用，保留有限占位 */ }
      }
      try {
        await bounded(async () => {
          try {
            const stream = start();
            iterator = stream[Symbol.asyncIterator]?.() ?? stream[Symbol.iterator]();
            let draining = 0;
            while (!forced) {
              const chunk = await iterator.next();
              if (forced || chunk.done) return;
              accept(chunk.value);
              // 有些适配器被取消后还会同步吐出一整串分块，不能无限读下去。
              if (signal.aborted && ++draining >= 4) { close(); return; }
            }
          } finally { release(); }
        }, close);
      } catch (e) {
        if (!iterator) release();
        throw e;
      }
    }
    function finish(code, sent, text) {
      pending.delete(entry);
      if (code === 'TIMEOUT') counts[!sent ? 'beforeSend' : text ? 'afterText' : 'beforeText']++;
      else if (code === 'ABORTED') counts.cancelled++;
    }
    return { signal, bounded, read, finish };
  }
  return { open, changed, status: () => ({ ...counts, active: pending.size }) };
}
