export function createApiClient({ token, fetchImpl = fetch, onToken = () => {}, getTimeoutMs = 12000, writeTimeoutMs = 75000 }) {
  let currentToken = token, recovering;
  async function request(url, init, timeout, format = 'json') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      return { response, data: await response[response.ok?format:'json']() };
    } catch (error) {
      if (controller.signal.aborted) throw new Error(init.method === 'GET' ? '工作台连接超时，请重试连接。' : '请求超时，请先核对消息发送状态，避免重复发送。');
      throw new Error('暂时无法连接客服后台，请检查网络和后台服务是否运行。');
    } finally { clearTimeout(timer); }
  }
  async function recoverSession() {
    if (!recovering) recovering = (async () => {
      const { response, data } = await request('/', { method: 'GET' }, getTimeoutMs, 'text');
      const next = data.match(/name="local-token"\s+content="([a-f0-9]{32,128})"/)?.[1];
      if (!response.ok || !next) throw new Error('工作台连接已失效，请刷新页面恢复。');
      currentToken = next; onToken(next);
    })().finally(() => { recovering = undefined; });
    return recovering;
  }
  return async function api(path, method = 'GET', body, options = {}) {
    const send = () => request('/api' + path, {
      method, headers: { 'X-Local-Token': currentToken, ...(body ? { 'Content-Type': options.raw?'application/octet-stream':'application/json' } : {}) },
      ...(body ? { body: options.raw?body:JSON.stringify(body) } : {}),
    }, options.timeoutMs||(/(?:^|\/)preview$/.test(path)?Math.max(writeTimeoutMs,150000):(method === 'GET' ? getTimeoutMs : writeTimeoutMs)),options.responseFormat||'json');
    let result = await send();
    if (result.response.status === 403 && !['ACCESS_FORBIDDEN','STORE_ACCESS_REQUIRED'].includes(result.data.code)) {
      await recoverSession();
      if (method !== 'GET') throw new Error('服务连接已更新，内容已保留。请核对状态后重新操作。');
      result = await send();
    }
    if(result.response.status===401&&!path.startsWith('/access/')&&typeof window!=='undefined')window.dispatchEvent(new Event('zhiyu-auth-required'));
    if(result.response.status===403&&result.data.code==='STORE_ACCESS_REQUIRED'&&typeof window!=='undefined')window.dispatchEvent(new Event('zhiyu-membership-changed'));
    if (!result.response.ok) {const error=new Error(result.data.error || '请求失败');error.status=result.response.status;error.code=result.data.code;error.details=result.data.details;throw error;}
    return result.data;
  };
}
