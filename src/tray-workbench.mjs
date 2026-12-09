const BASE_TITLE = 'AI客服';
const REVISION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[0-9a-f]{64}$/;

export function trayWorkbenchRequested(search) {
  const values = new URLSearchParams(search).getAll('tray-reminder');
  return values.length === 1 && values[0] === '1';
}

export function trayWorkbenchTitle({ count, paused, sync }) {
  const stamp = Math.floor(Date.parse(sync?.at) / 1000);
  if (sync?.ok !== true || !Number.isFinite(stamp) || stamp < 1) return BASE_TITLE + ' · 托盘未连接';
  const pending = !paused && Number.isSafeInteger(count) && count > 0 ? `【${count} 条待人工】` : '';
  return `${pending}${BASE_TITLE} · 托盘 ${stamp}`;
}

export function startTrayWorkspaceWake({ api, onWake, onError, retryDelay = 4000 }) {
  let after = '', active = true, retryTimer;

  async function waitForWake() {
    while (active) {
      try {
        const query = after ? '?after=' + encodeURIComponent(after) : '';
        const result = await api('/tray-workspace-wake' + query, 'GET', undefined, { timeoutMs: 28_000 });
        if (!active) return;
        if (typeof result?.revision !== 'string' || result.revision.length !== 101 || !REVISION.test(result.revision)) {
          throw new Error('托盘提醒响应无效。');
        }
        after = result.revision;
        await onWake();
      } catch (error) {
        if (!active) return;
        onError(error);
        if (active) retryTimer = setTimeout(waitForWake, retryDelay);
        return;
      }
    }
  }

  void waitForWake();
  return () => {
    active = false;
    clearTimeout(retryTimer);
  };
}
