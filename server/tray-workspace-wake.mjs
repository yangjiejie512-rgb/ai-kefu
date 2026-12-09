import { AppError } from './assistant.mjs';

const REVISION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[0-9a-f]{64}$/;
const REVISION_LENGTH = 101;

export function createTrayWorkspaceWake({
  readRevision,
  waitMs = 18_000,
  pollMs = 2_000,
  minMs = 10_000,
  maxPending = 32,
  maxPerActor = 2,
} = {}) {
  const pending = new Set();
  const byActor = new Map();
  const minimumWait = Math.min(waitMs, minMs);
  let timer;
  let closed = false;

  function settle(listener, revision, error) {
    if (!pending.delete(listener)) return;
    listener.signal?.removeEventListener('abort', listener.abort);
    const count = byActor.get(listener.actorId);
    if (count === 1) byActor.delete(listener.actorId);
    else byActor.set(listener.actorId, count - 1);
    if (!pending.size) {
      clearInterval(timer);
      timer = undefined;
    }
    if (error) listener.reject(error);
    else listener.resolve(revision);
  }

  function poll() {
    if (!pending.size) return;
    let revision;
    try {
      // All waiting accounts share this one read. No assignment or snapshot is created.
      revision = readRevision();
    } catch (error) {
      for (const listener of pending) settle(listener, null, error);
      return;
    }
    const now = performance.now();
    for (const listener of pending) {
      if (listener.deadline <= now || (listener.earliest <= now && listener.after !== revision)) settle(listener, revision);
    }
  }

  async function wait({ after = null, actorId, signal } = {}) {
    if (after !== null && (typeof after !== 'string' || after.length !== REVISION_LENGTH || !REVISION.test(after))) {
      throw new AppError('托盘提醒版本无效，请重新连接。', 400);
    }
    if (closed || signal?.aborted) return null;
    if (after === null) return readRevision();
    const count = byActor.get(actorId) || 0;
    if (pending.size >= maxPending || count >= maxPerActor) {
      throw new AppError('托盘提醒连接较多，请稍后重试。', 429);
    }
    return new Promise((resolve, reject) => {
      const now = performance.now();
      const listener = { after, actorId, signal, earliest: now + minimumWait, deadline: now + waitMs, resolve, reject };
      listener.abort = () => settle(listener, null);
      pending.add(listener);
      byActor.set(actorId, count + 1);
      signal?.addEventListener('abort', listener.abort, { once: true });
      timer ??= setInterval(poll, pollMs);
    });
  }

  return { wait, close() {
    closed = true;
    for (const listener of pending) settle(listener, null);
  } };
}
