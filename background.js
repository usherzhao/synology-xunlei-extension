// 群晖迅雷一键推送 - Background Service Worker (Manifest V3)

const DEFAULT_CONFIG = {
  nasOrigin: 'http://192.168.1.100:5000',
  space: '',
  parentFolderId: '',
  parentFolderPath: '',
  interceptClicks: true,
  clickAction: 'direct', // 'direct' | 'picker'
  confirmDialog: false,
  filterSmallFiles: false,
  minFileSizeMB: 10,
  showDesktopNotify: true
};

const LEGACY_DNR_RULE_ID = 1001;
const DNR_SESSION_RULE_ID = 1002;
const XUNLEI_PATH_PREFIX = '/webman/3rdparty/pan-xunlei-com/index.cgi';
const VIDEO_EXT_RE = /\.(mp4|mkv|avi|mov|wmv|flv|webm|m4v|ts|m2ts|rmvb|iso|mpg|mpeg)$/i;
const JUNK_EXT_RE = /\.(txt|url|htm|html|lnk|nfo|jpg|jpeg|png|gif|bmp|apk|exe|chm)$/i;

// ==================== 基础工具函数 ====================

function normalizeOrigin(url) {
  try {
    const u = new URL((url || '').trim());
    return `${u.protocol}//${u.host}`;
  } catch {
    return DEFAULT_CONFIG.nasOrigin;
  }
}

function getHostname(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function isSameNasHost(url, config) {
  const h1 = getHostname(url);
  const h2 = getHostname(config?.nasOrigin || DEFAULT_CONFIG.nasOrigin);
  return Boolean(h1 && h2 && h1 === h2);
}

function decodeJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr = atob(padded);
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

function getJwtExp(token) {
  const payload = decodeJwtPayload(token);
  return payload && payload.exp ? Number(payload.exp) : 0;
}

function extractMagnetFromText(text) {
  if (!text) return '';
  const match = String(text).match(/magnet:\?[^\s"'<>]+/i);
  if (match) return match[0];
  const ed2k = String(text).match(/ed2k:\/\/\|file\|[^\s"'<>]+/i);
  if (ed2k) return ed2k[0];
  return '';
}

function extractDnFromMagnet(url) {
  try {
    const m = String(url).match(/[?&]dn=([^&]+)/i);
    if (m && m[1]) return decodeURIComponent(m[1].replace(/\+/g, ' '));
    const btih = String(url).match(/btih:([a-zA-Z0-9]+)/i);
    if (btih && btih[1]) return btih[1].slice(0, 16);
  } catch {
    // ignore
  }
  return '磁力下载任务';
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const val = n / Math.pow(1024, i);
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(2)} ${units[i]}`;
}

async function getConfig() {
  const { config } = await chrome.storage.local.get('config');
  const merged = { ...DEFAULT_CONFIG, ...(config || {}) };
  if (!config || !config.clickAction) {
    merged.clickAction = merged.confirmDialog ? 'picker' : 'direct';
  }
  merged.confirmDialog = merged.clickAction === 'picker';
  return merged;
}

async function saveConfig(partial) {
  const current = await getConfig();
  const next = { ...current, ...partial };
  if (partial.clickAction === 'direct' || partial.clickAction === 'picker') {
    next.clickAction = partial.clickAction;
    next.confirmDialog = partial.clickAction === 'picker';
  } else if (typeof partial.confirmDialog === 'boolean') {
    next.confirmDialog = partial.confirmDialog;
    next.clickAction = partial.confirmDialog ? 'picker' : 'direct';
  }
  next.nasOrigin = normalizeOrigin(next.nasOrigin);
  await chrome.storage.local.set({ config: next });
  // 如果用户改了 nasOrigin，清除旧的 effectiveOrigin 缓存
  if (partial.nasOrigin && normalizeOrigin(partial.nasOrigin) !== current.nasOrigin) {
    await saveAuth({ effectiveOrigin: '' });
  }
  await clearLegacyDnrRule();
  return next;
}

async function getAuth() {
  const { auth } = await chrome.storage.local.get('auth');
  return (
    auth || {
      panAuth: '',
      panAuthExp: 0,
      synoToken: '',
      xtoken: '',
      xtokenExp: 0,
      effectiveOrigin: '',
      updatedAt: 0
    }
  );
}

async function saveAuth(partial) {
  const current = await getAuth();
  const next = { ...current, ...partial, updatedAt: Date.now() };
  if (next.panAuth) {
    const exp = getJwtExp(next.panAuth);
    if (exp) next.panAuthExp = exp;
  }
  if (next.xtoken) {
    const exp = getJwtExp(next.xtoken);
    if (exp) next.xtokenExp = exp;
  }
  await chrome.storage.local.set({ auth: next });
  return next;
}

async function appendDebugLog(entry) {
  try {
    const { debugLog = [] } = await chrome.storage.local.get('debugLog');
    debugLog.unshift({
      time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      ...entry
    });
    await chrome.storage.local.set({ debugLog: debugLog.slice(0, 25) });
  } catch {
    // ignore
  }
}

async function appendHistory(item) {
  try {
    const { history = [] } = await chrome.storage.local.get('history');
    history.unshift({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      time: Date.now(),
      ...item
    });
    await chrome.storage.local.set({ history: history.slice(0, 30) });
  } catch {
    // ignore
  }
}

function showNotification(title, message) {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title,
      message: String(message || '').slice(0, 200)
    });
  } catch {
    // ignore
  }
}

function createAppError(code, message, detail = '') {
  const err = new Error(message);
  err.code = code;
  err.detail = detail;
  return err;
}

// ==================== Cookie 读取 & DNR 会话头注入 ====================

async function clearLegacyDnrRule() {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [LEGACY_DNR_RULE_ID]
    });
  } catch {
    // ignore
  }
}

async function collectNasCookies(targetOrigin, auth) {
  const origin = normalizeOrigin(targetOrigin);
  const hostname = getHostname(origin);
  const targetPath = `${XUNLEI_PATH_PREFIX}/drive/v1/task`;

  const byUrl = await chrome.cookies
    .getAll({ url: `${origin}${XUNLEI_PATH_PREFIX}/` })
    .catch(() => []);
  const byDomain = hostname
    ? await chrome.cookies.getAll({ domain: hostname }).catch(() => [])
    : [];

  // 合并 Cookie：优先更长匹配路径的同名 Cookie（同时覆盖 HTTPS Secure Cookie 场景）
  const cookieMap = new Map();
  const all = [...byDomain, ...byUrl];
  for (const c of all) {
    if (!c || !c.name) continue;
    const cPath = c.path || '/';
    if (!targetPath.startsWith(cPath) && cPath !== '/') continue;
    const existing = cookieMap.get(c.name);
    if (!existing || cPath.length >= (existing.path || '/').length) {
      cookieMap.set(c.name, c);
    }
  }

  // 如果从响应头捕获到了更新的 xtoken，优先用更新的那个
  const jarXtoken = cookieMap.get('xtoken')?.value || '';
  const jarXtokenExp = getJwtExp(jarXtoken);
  let effectiveXtoken = jarXtoken;
  let effectiveXtokenExp = jarXtokenExp;

  if (auth?.xtoken && (auth.xtokenExp || 0) > jarXtokenExp) {
    effectiveXtoken = auth.xtoken;
    effectiveXtokenExp = auth.xtokenExp || getJwtExp(auth.xtoken);
    cookieMap.set('xtoken', { name: 'xtoken', value: effectiveXtoken, path: '/' });
  }

  const pairs = [];
  const names = [];
  for (const [name, c] of cookieMap.entries()) {
    pairs.push(`${name}=${c.value}`);
    names.push(name);
  }

  return {
    header: pairs.join('; '),
    names,
    // 只有 `id` 才是群晖 DSM 有效登录态 Cookie（_SSID/did 在退出登录后仍会残留）
    hasDsmId: cookieMap.has('id'),
    xtoken: effectiveXtoken,
    xtokenExp: effectiveXtokenExp
  };
}

// 仅对后台 Service Worker（tabIds: [-1]）生效，注入 Origin / Referer / Cookie
// 彻底解决 Chromium MV3 跨站 POST 丢弃 SameSite=Lax Cookie 的问题
async function applySessionRequestHeaders(targetOrigin, cookieHeader) {
  const origin = normalizeOrigin(targetOrigin);
  const requestHeaders = [
    { header: 'origin', operation: 'set', value: origin },
    { header: 'referer', operation: 'set', value: `${origin}${XUNLEI_PATH_PREFIX}/` }
  ];
  if (cookieHeader) {
    requestHeaders.push({ header: 'cookie', operation: 'set', value: cookieHeader });
  }

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [DNR_SESSION_RULE_ID],
      addRules: [
        {
          id: DNR_SESSION_RULE_ID,
          priority: 10,
          action: {
            type: 'modifyHeaders',
            requestHeaders
          },
          condition: {
            urlFilter: `${origin}/webman/`,
            tabIds: [-1],
            resourceTypes: ['xmlhttprequest', 'other']
          }
        }
      ]
    });
  } catch (err) {
    await appendDebugLog({ step: 'DNR_SESSION', origin, error: String(err) });
  }
}

// ==================== 被动捕获登录态、xtoken、目录与实际端口 ====================

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    // 只捕获浏览器真实标签页发出的请求，避免后台自己循环覆盖
    if (details.tabId < 0) return;
    (async () => {
      try {
        const config = await getConfig();
        if (!isSameNasHost(details.url, config)) return;

        let panAuth = '';
        let synoToken = '';
        const reqOrigin = normalizeOrigin(details.url);

        for (const h of details.requestHeaders || []) {
          const name = h.name.toLowerCase();
          if (name === 'pan-auth' && h.value) panAuth = h.value.trim();
          if (name === 'x-syno-token' && h.value) synoToken = h.value.trim();
        }

        if (!panAuth) {
          try {
            const u = new URL(details.url);
            panAuth = u.searchParams.get('pan_auth') || '';
          } catch {
            // ignore
          }
        }

        if (panAuth || synoToken) {
          const current = await getAuth();
          const patch = {};
          if (panAuth && panAuth !== current.panAuth) patch.panAuth = panAuth;
          if (synoToken && synoToken !== current.synoToken) patch.synoToken = synoToken;
          if (reqOrigin && reqOrigin !== current.effectiveOrigin) {
            patch.effectiveOrigin = reqOrigin;
          }
          if (Object.keys(patch).length > 0) {
            await saveAuth(patch);
            await appendDebugLog({
              step: 'autoCaptureAuth',
              origin: reqOrigin,
              captured: Object.keys(patch).join(', ')
            });
          }
        }
      } catch {
        // ignore
      }
    })();
  },
  { urls: ['http://*/*/pan-xunlei-com/*', 'https://*/*/pan-xunlei-com/*'] },
  ['requestHeaders']
);

function handleResponseHeaders(details) {
  (async () => {
    try {
      const config = await getConfig();
      if (!isSameNasHost(details.url, config)) return;

      let freshXtoken = '';
      let freshPanAuth = '';

      for (const h of details.responseHeaders || []) {
        const name = h.name.toLowerCase();
        const val = h.value || '';
        if (name === 'set-cookie') {
          const m = val.match(/(?:^|;\s*)xtoken=([^;\s]+)/i);
          if (m && m[1]) freshXtoken = m[1];
        } else if ((name === 'pan-auth' || name === 'x-pan-auth') && val) {
          freshPanAuth = val.trim();
        }
      }

      if (freshXtoken || freshPanAuth) {
        const current = await getAuth();
        const patch = {};
        if (freshXtoken && getJwtExp(freshXtoken) > (current.xtokenExp || 0)) {
          patch.xtoken = freshXtoken;
        }
        if (freshPanAuth && freshPanAuth !== current.panAuth) {
          patch.panAuth = freshPanAuth;
        }
        if (Object.keys(patch).length > 0) {
          await saveAuth(patch);
        }
      }
    } catch {
      // ignore
    }
  })();
}

try {
  chrome.webRequest.onHeadersReceived.addListener(
    handleResponseHeaders,
    { urls: ['http://*/*/pan-xunlei-com/*', 'https://*/*/pan-xunlei-com/*'] },
    ['responseHeaders', 'extraHeaders']
  );
} catch {
  chrome.webRequest.onHeadersReceived.addListener(
    handleResponseHeaders,
    { urls: ['http://*/*/pan-xunlei-com/*', 'https://*/*/pan-xunlei-com/*'] },
    ['responseHeaders']
  );
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.method !== 'POST' || details.tabId < 0) return;
    (async () => {
      try {
        const config = await getConfig();
        if (!isSameNasHost(details.url, config)) return;
        const raw = details.requestBody?.raw?.[0]?.bytes;
        if (!raw) return;
        const text = new TextDecoder('utf-8').decode(raw);
        const body = JSON.parse(text);
        const patch = {};
        if (body.space && body.space !== config.space) patch.space = body.space;
        if (body.params?.parent_folder_id && body.params.parent_folder_id !== config.parentFolderId) {
          patch.parentFolderId = body.params.parent_folder_id;
        }
        if (body.params?.parent_folder_path && body.params.parent_folder_path !== config.parentFolderPath) {
          patch.parentFolderPath = body.params.parent_folder_path;
        }
        if (Object.keys(patch).length > 0) {
          await saveConfig(patch);
          await appendDebugLog({
            step: 'autoCaptureFolder',
            detail: JSON.stringify(patch)
          });
        }
      } catch {
        // ignore
      }
    })();
  },
  {
    urls: [
      'http://*/*/pan-xunlei-com/index.cgi/drive/v1/task*',
      'https://*/*/pan-xunlei-com/index.cgi/drive/v1/task*'
    ]
  },
  ['requestBody']
);

// ==================== 从已打开的群晖/迅雷标签页直接提取登录态 ====================

async function extractAuthFromOpenTabs(config) {
  const hostname = getHostname(config.nasOrigin);
  if (!hostname) return null;

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: `*://${hostname}/*` });
  } catch {
    return null;
  }

  let bestPanAuth = '';
  let bestPanAuthExp = 0;
  let bestSynoToken = '';
  let bestOrigin = '';

  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: () => {
          const out = {
            origin: location.origin,
            href: location.href,
            panAuth: '',
            synoToken: ''
          };

          const jwtRe = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
          const isUiAuth = (tok) => {
            try {
              const p = tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
              const j = JSON.parse(atob(p + '='.repeat((4 - (p.length % 4)) % 4)));
              return j && j.key === 'UIAuth';
            } catch {
              return false;
            }
          };

          // 1. 从 performance 资源列表提取（含所有 XHR/fetch URL 里的 pan_auth）
          try {
            const entries = performance.getEntriesByType('resource') || [];
            for (let i = entries.length - 1; i >= 0; i--) {
              const name = entries[i].name || '';
              if (name.includes('pan_auth=')) {
                const u = new URL(name);
                const t = u.searchParams.get('pan_auth');
                if (t && isUiAuth(t)) {
                  out.panAuth = t;
                  out.origin = u.origin;
                  break;
                }
              }
            }
          } catch {
            // ignore
          }

          // 2. 扫描 localStorage & sessionStorage
          const scanStorage = (st) => {
            try {
              for (let i = 0; i < st.length; i++) {
                const k = st.key(i);
                const v = st.getItem(k) || '';
                if (!out.panAuth && v.includes('eyJ')) {
                  const m = v.match(jwtRe) || [];
                  for (const tok of m) {
                    if (isUiAuth(tok)) {
                      out.panAuth = tok;
                      break;
                    }
                  }
                }
                if (!out.synoToken && /syno[_-]?token/i.test(k) && v.length >= 6 && v.length <= 64) {
                  out.synoToken = v.replace(/^"|"$/g, '');
                }
              }
            } catch {
              // ignore
            }
          };
          scanStorage(localStorage);
          scanStorage(sessionStorage);

          // 3. 尝试读取 DSM 全局 SynoToken
          try {
            const dsmToken = window.SYNO?.SDS?.Session?.SynoToken;
            if (!out.synoToken && typeof dsmToken === 'string' && dsmToken) {
              out.synoToken = dsmToken;
            }
          } catch {
            // ignore
          }

          return out;
        }
      });

      for (const item of results || []) {
        const r = item?.result;
        if (!r) continue;
        if (r.panAuth) {
          const exp = getJwtExp(r.panAuth);
          if (exp >= bestPanAuthExp) {
            bestPanAuth = r.panAuth;
            bestPanAuthExp = exp;
            if (r.origin) bestOrigin = r.origin;
          }
        }
        if (r.synoToken && !bestSynoToken) {
          bestSynoToken = r.synoToken;
        }
        if (!bestOrigin && r.href && r.href.includes('pan-xunlei-com') && r.origin) {
          bestOrigin = r.origin;
        }
      }
    } catch {
      // 忽略无法注入的帧
    }
  }

  if (bestPanAuth || bestSynoToken || bestOrigin) {
    const patch = {};
    if (bestPanAuth) patch.panAuth = bestPanAuth;
    if (bestSynoToken) patch.synoToken = bestSynoToken;
    if (bestOrigin) patch.effectiveOrigin = bestOrigin;
    await appendDebugLog({
      step: 'extractFromTabs',
      found: Object.keys(patch).join(', '),
      origin: bestOrigin || ''
    });
    return await saveAuth(patch);
  }
  return null;
}

// ==================== 主动刷新认证信息 & 60s xtoken 续期 ====================

function extractUiAuthJwtFromText(text) {
  if (!text) return '';
  const matches = text.match(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g);
  if (!matches) return '';
  for (const token of matches) {
    const payload = decodeJwtPayload(token);
    if (payload && payload.key === 'UIAuth') {
      return token;
    }
  }
  return '';
}

function isPanAuthValid(auth) {
  if (!auth || !auth.panAuth) return false;
  if (!auth.panAuthExp) return true;
  const nowSec = Math.floor(Date.now() / 1000);
  return auth.panAuthExp > nowSec + 120;
}

function isXtokenValid(expSec) {
  if (!expSec) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return expSec > nowSec + 12;
}

async function getEffectiveOrigin(config, auth) {
  if (auth?.effectiveOrigin && isSameNasHost(auth.effectiveOrigin, config)) {
    return normalizeOrigin(auth.effectiveOrigin);
  }
  return normalizeOrigin(config.nasOrigin);
}

async function refreshXtokenOnly(effectiveOrigin, auth) {
  const cookies = await collectNasCookies(effectiveOrigin, auth);
  await applySessionRequestHeaders(effectiveOrigin, cookies.header);

  const headers = {};
  if (auth.synoToken) headers['x-syno-token'] = auth.synoToken;

  try {
    const res = await fetch(`${effectiveOrigin}${XUNLEI_PATH_PREFIX}/`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers
    });
    const finalOrigin = res.url ? normalizeOrigin(res.url) : effectiveOrigin;
    const html = res.ok ? await res.text().catch(() => '') : '';
    const foundPanAuth =
      res.headers.get('pan-auth') ||
      res.headers.get('x-pan-auth') ||
      extractUiAuthJwtFromText(html);

    const patch = {};
    if (finalOrigin && finalOrigin !== effectiveOrigin) {
      patch.effectiveOrigin = finalOrigin;
    }
    if (foundPanAuth) patch.panAuth = foundPanAuth;
    if (Object.keys(patch).length > 0) {
      await saveAuth(patch);
    }

    await appendDebugLog({
      step: 'refreshIndexCgi',
      status: res.status,
      redirected: res.redirected,
      finalOrigin,
      hasPanAuthInHtml: Boolean(foundPanAuth)
    });
    return finalOrigin;
  } catch (err) {
    await appendDebugLog({ step: 'refreshIndexCgi', error: String(err) });
    return effectiveOrigin;
  }
}

async function refreshAuthActive(config) {
  // 1. 先尝试从已打开的群晖/迅雷标签页无损提取
  await extractAuthFromOpenTabs(config);
  let auth = await getAuth();
  let effectiveOrigin = await getEffectiveOrigin(config, auth);
  let synoToken = auth.synoToken || '';
  let panAuth = auth.panAuth || '';

  // 2. 读取群晖 Cookie 并配置后台 DNR 会话规则
  let cookies = await collectNasCookies(effectiveOrigin, auth);
  await applySessionRequestHeaders(effectiveOrigin, cookies.header);

  // 3. 调用 DSM login.cgi 探测连通性、跳转情况并刷新 x-syno-token
  try {
    let loginRes = await fetch(`${effectiveOrigin}/webman/login.cgi`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store'
    });
    const loginFinalOrigin = loginRes.url ? normalizeOrigin(loginRes.url) : effectiveOrigin;
    if (loginFinalOrigin && loginFinalOrigin !== effectiveOrigin) {
      await appendDebugLog({
        step: 'redirectDetected',
        from: effectiveOrigin,
        to: loginFinalOrigin
      });
      effectiveOrigin = loginFinalOrigin;
      cookies = await collectNasCookies(effectiveOrigin, auth);
      await applySessionRequestHeaders(effectiveOrigin, cookies.header);
      // 跳转后用新地址的 Cookie/Origin 规则再拉一次，确保拿到 SynoToken
      loginRes = await fetch(`${effectiveOrigin}/webman/login.cgi`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store'
      });
    }

    const loginText = await loginRes.text();
    let loginJson = null;
    try {
      loginJson = JSON.parse(loginText);
    } catch {
      // ignore
    }

    await appendDebugLog({
      step: 'login.cgi',
      origin: effectiveOrigin,
      status: loginRes.status,
      cookiesCount: cookies.names.length,
      hasDsmId: cookies.hasDsmId,
      hasSynoToken: Boolean(loginJson?.SynoToken),
      snippet: loginText.slice(0, 180)
    });

    if (loginJson && loginJson.SynoToken) {
      synoToken = loginJson.SynoToken;
    }
  } catch (err) {
    await appendDebugLog({
      step: 'login.cgi',
      origin: effectiveOrigin,
      error: String(err)
    });
    throw createAppError(
      'NETWORK_ERROR',
      `无法连接群晖 ${effectiveOrigin}（请确认处于同一内网；若是 HTTPS 请先在浏览器中放行证书）`,
      String(err)
    );
  }

  // 先把已拿到的 synoToken 和 effectiveOrigin 保存下来
  const prelimPatch = {};
  if (synoToken) prelimPatch.synoToken = synoToken;
  if (effectiveOrigin) prelimPatch.effectiveOrigin = effectiveOrigin;
  if (Object.keys(prelimPatch).length > 0) {
    auth = await saveAuth(prelimPatch);
  }

  // 4. 请求 index.cgi/ 刷新 60 秒短效 xtoken Cookie，同时尝试提取 pan-auth
  const afterIndexOrigin = await refreshXtokenOnly(effectiveOrigin, auth);
  if (afterIndexOrigin && afterIndexOrigin !== effectiveOrigin) {
    effectiveOrigin = afterIndexOrigin;
    await saveAuth({ effectiveOrigin });
  }

  auth = await getAuth();
  if (!panAuth && auth.panAuth) panAuth = auth.panAuth;

  return auth;
}

async function ensureAuth(config, forceRefresh = false) {
  let auth = await getAuth();
  let effectiveOrigin = await getEffectiveOrigin(config, auth);
  let cookies = await collectNasCookies(effectiveOrigin, auth);

  const needFullRefresh =
    forceRefresh || !isPanAuthValid(auth) || !auth.synoToken || !cookies.hasDsmId;

  if (needFullRefresh) {
    auth = await refreshAuthActive(config);
    effectiveOrigin = await getEffectiveOrigin(config, auth);
    cookies = await collectNasCookies(effectiveOrigin, auth);
  } else if (!isXtokenValid(cookies.xtokenExp)) {
    // pan-auth 仍在 72h 内，但 60s 的 xtoken 已过期，自动续期一次
    effectiveOrigin = await refreshXtokenOnly(effectiveOrigin, auth);
    auth = await getAuth();
    cookies = await collectNasCookies(effectiveOrigin, auth);
  }

  if (!cookies.hasDsmId) {
    throw createAppError(
      'AUTH_REQUIRED',
      `浏览器尚未登录群晖 DSM（缺少登录 Cookie），请先打开 ${effectiveOrigin} 登录群晖（建议勾选「保持我的登录状态」）。`
    );
  }

  if (!isPanAuthValid(auth)) {
    throw createAppError(
      'AUTH_REQUIRED',
      '尚未同步迅雷登录态（pan-auth），请点「打开迅雷」进入群晖迅雷界面刷新一下（无需重新扫码），插件会自动捕获并保持 72 小时有效。'
    );
  }

  // 每次请求前用最新 Cookie 刷新 DNR 会话规则
  await applySessionRequestHeaders(effectiveOrigin, cookies.header);

  return { auth, effectiveOrigin, cookies };
}

// ==================== 核心 API 调用 ====================

async function xunleiFetch(config, apiPath, bodyObj, retried = false) {
  const { auth, effectiveOrigin, cookies } = await ensureAuth(config, retried);

  const sep = apiPath.includes('?') ? '&' : '?';
  const url = `${effectiveOrigin}${XUNLEI_PATH_PREFIX}${apiPath}${sep}pan_auth=${encodeURIComponent(
    auth.panAuth
  )}&device_space=`;

  const headers = {
    accept: '*/*',
    'content-type': 'application/json',
    'device-space': '',
    'pan-auth': auth.panAuth
  };
  if (auth.synoToken) {
    headers['x-syno-token'] = auth.synoToken;
  }

  let res;
  try {
    res = await fetch(url, {
      method: bodyObj !== undefined ? 'POST' : 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers,
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined
    });
  } catch (err) {
    await appendDebugLog({
      step: apiPath,
      origin: effectiveOrigin,
      error: String(err)
    });
    throw createAppError(
      'NETWORK_ERROR',
      `请求群晖 ${effectiveOrigin} 失败（请确认内网连通，若是 HTTPS 请先访问一次放行证书）。`,
      String(err)
    );
  }

  // 如果 POST 被群晖 302 跳转到了另一个端口/协议（例如 5000 -> 5001），记录新地址并用 POST 重发
  if (res.redirected && res.url) {
    const redirectedOrigin = normalizeOrigin(res.url);
    if (redirectedOrigin && redirectedOrigin !== effectiveOrigin) {
      await appendDebugLog({
        step: `${apiPath}:redirect`,
        from: effectiveOrigin,
        to: redirectedOrigin
      });
      await saveAuth({ effectiveOrigin: redirectedOrigin });
      if (!retried) {
        return xunleiFetch(config, apiPath, bodyObj, true);
      }
    }
  }

  const rawText = await res.text();
  let data = null;
  try {
    data = JSON.parse(rawText);
  } catch {
    // 非 JSON 响应，通常是 DSM 会话过期被重定向到登录页 HTML
  }

  await appendDebugLog({
    step: apiPath,
    origin: effectiveOrigin,
    status: res.status,
    cookies: cookies.names.join(','),
    xtokenRemainSec: cookies.xtokenExp
      ? Math.max(0, Math.round(cookies.xtokenExp - Date.now() / 1000))
      : 0,
    snippet: rawText.slice(0, 450)
  });

  const errStr = String(data?.error || data?.error_description || '');
  const isSynoUnauth =
    data?.error === 'syno_unauthorised' || /群晖登录态校验失败/i.test(errStr);
  const isAuthError =
    res.status === 401 ||
    res.status === 403 ||
    !data ||
    isSynoUnauth ||
    data.error === 'unauthenticated' ||
    data.error_code === 16 ||
    data.error_code === 401 ||
    data.error_code === 403 ||
    /unauthenticated|invalid.*token|token.*expired|need.*login|uiauth/i.test(errStr);

  if (isAuthError && !retried) {
    return xunleiFetch(config, apiPath, bodyObj, true);
  }

  if (isAuthError) {
    throw createAppError(
      'AUTH_REQUIRED',
      isSynoUnauth
        ? `群晖 DSM 登录态已失效，请先打开 ${effectiveOrigin} 重新登录群晖（建议勾选「保持我的登录状态」）。`
        : `群晖或迅雷登录态校验未通过（HTTP ${res.status}），请先打开群晖页面确认登录状态后再试。`,
      rawText.slice(0, 260)
    );
  }

  if (!res.ok || data.error || (data.error_code && data.error_code !== 0)) {
    const msg =
      data.error_description || data.error || data.message || `接口返回错误 (HTTP ${res.status})`;
    throw createAppError('API_ERROR', msg, rawText.slice(0, 350));
  }

  return data;
}

// ==================== 连接诊断 ====================

async function testConnection() {
  const config = await getConfig();
  let auth = await refreshAuthActive(config);
  const effectiveOrigin = await getEffectiveOrigin(config, auth);
  const cookies = await collectNasCookies(effectiveOrigin, auth);

  const report = {
    configuredOrigin: config.nasOrigin,
    effectiveOrigin,
    redirected: effectiveOrigin !== normalizeOrigin(config.nasOrigin),
    hasDsmId: cookies.hasDsmId,
    cookieNames: cookies.names,
    hasSynoToken: Boolean(auth.synoToken),
    panAuthValid: isPanAuthValid(auth),
    panAuthRemainHours: auth.panAuthExp
      ? Math.max(0, Math.floor((auth.panAuthExp - Date.now() / 1000) / 3600))
      : 0,
    xtokenRemainSec: cookies.xtokenExp
      ? Math.max(0, Math.floor(cookies.xtokenExp - Date.now() / 1000))
      : 0,
    apiCheckOk: false,
    apiCheckMsg: ''
  };

  if (report.hasDsmId && report.panAuthValid) {
    try {
      await xunleiFetch(
        config,
        '/drive/v1/about?with_quotas=CREATE_USER_DOWNLOAD_TASK_LIMIT_INTERNAL',
        undefined
      );
      report.apiCheckOk = true;
      report.apiCheckMsg = '接口连通且鉴权通过，可正常推送下载';
    } catch (err) {
      report.apiCheckOk = false;
      report.apiCheckMsg = err.message || String(err);
    }
  } else if (!report.hasDsmId) {
    report.apiCheckMsg = '未检测到群晖登录 Cookie，请先点击「打开迅雷」登录 DSM';
  } else {
    report.apiCheckMsg = '缺少迅雷 pan-auth，请点击「打开迅雷」让页面加载完成后自动捕获';
  }

  return report;
}

// ==================== 磁力资源树解析 ====================

function parseFileSize(node) {
  const candidates = [
    node?.file_size,
    node?.size,
    node?.fileSize,
    node?.length,
    node?.filesize,
    node?.meta?.file_size,
    node?.meta?.size
  ];
  for (const v of candidates) {
    if (v === undefined || v === null || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function parseResourceListResponse(data, magnetUrl) {
  const rootList =
    data?.list?.resources ||
    data?.resources ||
    (Array.isArray(data?.list) ? data.list : null) ||
    [];

  if (!Array.isArray(rootList) || rootList.length === 0) {
    throw createAppError(
      'PARSE_EMPTY',
      '迅雷未能解析出该磁力链接的文件列表（可能是死链、无源或格式不支持）。',
      JSON.stringify(data).slice(0, 300)
    );
  }

  const root = rootList[0];
  const rootName = root.name || root.file_name || extractDnFromMagnet(magnetUrl);
  const files = [];

  function walk(node, parentPath) {
    const children =
      node?.dir?.resources ||
      node?.dir?.files ||
      node?.sub_resources ||
      node?.resources ||
      node?.children ||
      node?.files ||
      null;

    const nodeName = node?.name || node?.file_name || '';
    const isFolder =
      Boolean(node?.is_dir) ||
      node?.kind === 'drive#folder' ||
      (Array.isArray(children) && children.length > 0);

    if (isFolder && Array.isArray(children) && children.length > 0) {
      const nextParent = parentPath ? `${parentPath}/${nodeName}` : nodeName;
      for (const child of children) {
        walk(child, nextParent);
      }
      return;
    }

    const rawIdxVal =
      node?.file_index !== undefined && node?.file_index !== null && node?.file_index !== ''
        ? String(node.file_index)
        : node?.index !== undefined && node?.index !== null && node?.index !== ''
        ? String(node.index)
        : node?.sub_index !== undefined && node?.sub_index !== null && node?.sub_index !== ''
        ? String(node.sub_index)
        : '';

    const size = parseFileSize(node);
    const displayPath = parentPath ? `${parentPath}/${nodeName}` : nodeName || rootName;

    files.push({
      rawIndex: rawIdxVal,
      name: nodeName || rootName,
      path: displayPath,
      size,
      isVideo: VIDEO_EXT_RE.test(nodeName || ''),
      isJunk: JUNK_EXT_RE.test(nodeName || '')
    });
  }

  walk(root, '');

  if (files.length === 0) {
    files.push({
      rawIndex: root.file_index !== undefined && root.file_index !== null ? String(root.file_index) : '0',
      name: rootName,
      path: rootName,
      size: parseFileSize(root),
      isVideo: VIDEO_EXT_RE.test(rootName),
      isJunk: false
    });
  }

  // 校验接口返回的 file_index 是否全部存在且互不重复；若出现全为 0 或跨子目录重复，则回退为全局顺序索引 0,1,2...
  const nonEmptyRaw = files.map((f) => f.rawIndex).filter((v) => v !== '');
  const useRawIndex =
    nonEmptyRaw.length === files.length && new Set(nonEmptyRaw).size === files.length;

  const normalizedFiles = files.map((f, i) => ({
    uid: String(i),
    index: useRawIndex ? f.rawIndex : String(i),
    rawIndex: f.rawIndex,
    name: f.name,
    path: f.path,
    size: f.size,
    isVideo: f.isVideo,
    isJunk: f.isJunk
  }));

  const sumSize = normalizedFiles.reduce((acc, f) => acc + (f.size || 0), 0);
  const totalSize = parseFileSize(root) || sumSize;
  const totalFileCount =
    Number(root.file_count ?? root.total_file_count ?? normalizedFiles.length) ||
    normalizedFiles.length;

  return {
    url: magnetUrl,
    name: rootName,
    totalSize,
    totalFileCount,
    usedRawIndex: useRawIndex,
    files: normalizedFiles
  };
}

function selectFilesByConfig(files, config) {
  if (!files || files.length === 0) return [];
  if (!config.filterSmallFiles || files.length === 1) {
    return files;
  }

  const rawMinMb = Number(config.minFileSizeMB);
  const minMb = Number.isFinite(rawMinMb) && rawMinMb > 0 ? rawMinMb : 10;
  const minBytes = minMb * 1024 * 1024;
  // 严格按自定义体积阈值过滤（不再对视频文件绕过阈值）
  const filtered = files.filter((f) => (Number(f.size) || 0) >= minBytes);

  if (filtered.length > 0) return filtered;

  // 保底：如果全部文件都小于阈值，仅保留体积最大的文件，防止空选报错
  const sorted = [...files].sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
  return [sorted[0]];
}

async function resolveMagnet(magnetUrl) {
  const config = await getConfig();
  const data = await xunleiFetch(config, '/drive/v1/resource/list', {
    page_size: 2000,
    urls: magnetUrl
  });
  const parsed = parseResourceListResponse(data, magnetUrl);
  await appendDebugLog({
    step: 'resolveMagnet',
    totalFiles: parsed.files.length,
    usedRawIndex: parsed.usedRawIndex,
    filesPreview: parsed.files
      .slice(0, 8)
      .map((f) => `[uid=${f.uid},idx=${f.index},raw=${f.rawIndex}] ${f.name} (${formatBytes(f.size)})`)
  });
  return parsed;
}

async function createDownloadTask({
  url,
  name,
  selectedFiles,
  totalFileCount,
  parentFolderId,
  parentFolderPath
}) {
  const config = await getConfig();

  const targetSpace = (config.space || '').trim();
  const targetFolderId = (parentFolderId || config.parentFolderId || '').trim();
  const targetFolderPath = (parentFolderPath || config.parentFolderPath || '').trim();

  if (!targetSpace || !targetFolderId) {
    throw createAppError(
      'CONFIG_REQUIRED',
      '尚未配置设备 Space 或下载目录 ID：请先在群晖迅雷网页端手动新建一次下载任务（插件会自动捕获并保存），或在插件「设置」页手动填写。'
    );
  }

  const chosen = Array.isArray(selectedFiles) && selectedFiles.length > 0 ? selectedFiles : [];
  const subFileIndex = chosen.length > 0 ? chosen.map((f) => String(f.index)).join(',') : '0';
  const totalSize = chosen.reduce((acc, f) => acc + (Number(f.size) || 0), 0);
  const taskName = (name || extractDnFromMagnet(url)).trim();

  const payload = {
    type: 'user#download-url',
    name: taskName,
    file_name: taskName,
    file_size: String(totalSize),
    space: targetSpace,
    params: {
      target: targetSpace,
      url,
      total_file_count: String(totalFileCount || chosen.length || 1),
      parent_folder_id: targetFolderId,
      parent_folder_path: targetFolderPath,
      sub_file_index: subFileIndex,
      mime_type: '',
      file_id: ''
    }
  };

  const result = await xunleiFetch(config, '/drive/v1/task', payload);

  await appendHistory({
    url,
    name: taskName,
    size: totalSize,
    fileCount: chosen.length || 1,
    totalFileCount: totalFileCount || chosen.length || 1,
    status: 'success',
    message: '已推送至群晖迅雷'
  });

  if (config.showDesktopNotify) {
    showNotification(
      '已发送到群晖迅雷',
      `${taskName}（${formatBytes(totalSize)}，${chosen.length || 1}/${totalFileCount || 1} 个文件）`
    );
  }

  return {
    ok: true,
    name: taskName,
    size: totalSize,
    selectedCount: chosen.length || 1,
    totalFileCount: totalFileCount || chosen.length || 1,
    task: result?.task || result
  };
}

async function quickSendMagnet(magnetUrl) {
  const config = await getConfig();
  try {
    const resolved = await resolveMagnet(magnetUrl);
    const selectedFiles = selectFilesByConfig(resolved.files, config);
    await appendDebugLog({
      step: 'fileFilter',
      enabled: Boolean(config.filterSmallFiles),
      minFileSizeMB: Number(config.minFileSizeMB) || 10,
      totalFiles: resolved.files.length,
      selectedIndices: selectedFiles.map((f) => f.index).join(','),
      filesPreview: resolved.files
        .slice(0, 10)
        .map((f) => `${f.index}:${f.name}(${formatBytes(f.size)})`)
    });
    return await createDownloadTask({
      url: magnetUrl,
      name: resolved.name,
      selectedFiles,
      totalFileCount: resolved.totalFileCount
    });
  } catch (err) {
    await appendHistory({
      url: magnetUrl,
      name: extractDnFromMagnet(magnetUrl),
      size: 0,
      status: 'error',
      message: err.message || String(err)
    });
    if (config.showDesktopNotify) {
      showNotification('发送到群晖迅雷失败', err.message || String(err));
    }
    throw err;
  }
}

async function openXunleiTab() {
  const config = await getConfig();
  const auth = await getAuth();
  const origin = normalizeOrigin(config.nasOrigin);
  const hostname = getHostname(origin);
  const cookies = await collectNasCookies(origin, auth);

  // 未登录群晖 DSM 时（缺少 id Cookie），必须先打开 DSM 首页登录，不能直接开 index.cgi/
  if (!cookies.hasDsmId) {
    const existing = hostname
      ? await chrome.tabs.query({ url: `*://${hostname}/*` }).catch(() => [])
      : [];
    const dsmTab = existing.find((t) => !(t.url || '').includes('pan-xunlei-com'));
    if (dsmTab && dsmTab.id) {
      await chrome.tabs.update(dsmTab.id, { active: true });
      if (dsmTab.windowId) {
        await chrome.windows.update(dsmTab.windowId, { focused: true });
      }
      return dsmTab;
    }
    return chrome.tabs.create({ url: `${origin}/` });
  }

  const targetUrl = `${origin}${XUNLEI_PATH_PREFIX}/`;
  const existing = hostname
    ? await chrome.tabs.query({ url: `*://${hostname}/*` }).catch(() => [])
    : [];
  const xunleiTab = existing.find((t) => (t.url || '').includes('pan-xunlei-com'));
  if (xunleiTab && xunleiTab.id) {
    await chrome.tabs.update(xunleiTab.id, { active: true });
    await chrome.tabs.reload(xunleiTab.id);
    if (xunleiTab.windowId) {
      await chrome.windows.update(xunleiTab.windowId, { focused: true });
    }
    return xunleiTab;
  }
  return chrome.tabs.create({ url: targetUrl });
}

// ==================== 右键菜单 ====================

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'xunlei-send-direct',
      title: '⚡ 一键发送到群晖迅雷下载',
      contexts: ['link', 'selection']
    });
    chrome.contextMenus.create({
      id: 'xunlei-send-pick',
      title: '📂 发送到群晖迅雷（选择文件...）',
      contexts: ['link', 'selection']
    });
  });
}

async function sendTabMessageSafe(tabId, msg) {
  if (!tabId || tabId < 0) return false;
  try {
    await chrome.tabs.sendMessage(tabId, msg);
    return true;
  } catch {
    return false;
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const rawLink = info.linkUrl || extractMagnetFromText(info.selectionText);
  if (!rawLink) {
    showNotification('未识别到磁力链接', '请右键点击磁力链接（magnet:?）或先选中磁力文本。');
    return;
  }

  const tabId = tab?.id;
  if (info.menuItemId === 'xunlei-send-pick') {
    const sent = await sendTabMessageSafe(tabId, {
      type: 'OPEN_PICKER_MODAL',
      url: rawLink
    });
    if (!sent) {
      await quickSendMagnet(rawLink).catch(() => {});
    }
    return;
  }

  if (info.menuItemId === 'xunlei-send-direct') {
    await sendTabMessageSafe(tabId, {
      type: 'SHOW_TOAST',
      status: 'loading',
      title: '正在解析并推送至群晖迅雷...',
      message: extractDnFromMagnet(rawLink)
    });
    try {
      const res = await quickSendMagnet(rawLink);
      await sendTabMessageSafe(tabId, {
        type: 'SHOW_TOAST',
        status: 'success',
        title: '已添加到群晖迅雷',
        message: `${res.name}（${formatBytes(res.size)}，${res.selectedCount}/${res.totalFileCount} 个文件）`
      });
    } catch (err) {
      await sendTabMessageSafe(tabId, {
        type: 'SHOW_TOAST',
        status: 'error',
        title: '推送失败',
        message: err.message || String(err),
        showOpenXunlei: err.code === 'AUTH_REQUIRED' || err.code === 'NETWORK_ERROR'
      });
    }
  }
});

// ==================== 生命周期 & 消息路由 ====================

chrome.runtime.onInstalled.addListener(async () => {
  setupContextMenus();
  await clearLegacyDnrRule();
});

chrome.runtime.onStartup.addListener(async () => {
  await clearLegacyDnrRule();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'GET_CONFIG': {
          const config = await getConfig();
          sendResponse({ ok: true, config });
          break;
        }
        case 'SAVE_CONFIG': {
          const config = await saveConfig(message.config || {});
          sendResponse({ ok: true, config });
          break;
        }
        case 'GET_STATUS': {
          const [config, auth, store] = await Promise.all([
            getConfig(),
            getAuth(),
            chrome.storage.local.get(['history', 'debugLog'])
          ]);
          const effectiveOrigin = await getEffectiveOrigin(config, auth);
          const cookies = await collectNasCookies(effectiveOrigin, auth);
          sendResponse({
            ok: true,
            config,
            auth: {
              hasPanAuth: Boolean(auth.panAuth),
              panAuthValid: isPanAuthValid(auth),
              panAuthExp: auth.panAuthExp || 0,
              hasSynoToken: Boolean(auth.synoToken),
              hasDsmId: cookies.hasDsmId,
              xtokenExp: cookies.xtokenExp || 0,
              effectiveOrigin,
              updatedAt: auth.updatedAt || 0
            },
            history: store.history || [],
            debugLog: store.debugLog || []
          });
          break;
        }
        case 'REFRESH_AUTH': {
          const config = await getConfig();
          const auth = await refreshAuthActive(config);
          const effectiveOrigin = await getEffectiveOrigin(config, auth);
          const cookies = await collectNasCookies(effectiveOrigin, auth);
          sendResponse({
            ok: true,
            auth: {
              hasPanAuth: Boolean(auth.panAuth),
              panAuthValid: isPanAuthValid(auth),
              panAuthExp: auth.panAuthExp || 0,
              hasSynoToken: Boolean(auth.synoToken),
              hasDsmId: cookies.hasDsmId,
              xtokenExp: cookies.xtokenExp || 0,
              effectiveOrigin,
              updatedAt: auth.updatedAt || 0
            }
          });
          break;
        }
        case 'TEST_CONNECTION': {
          const report = await testConnection();
          sendResponse({ ok: true, report });
          break;
        }
        case 'OPEN_XUNLEI': {
          await openXunleiTab();
          sendResponse({ ok: true });
          break;
        }
        case 'RESOLVE_MAGNET': {
          const resolved = await resolveMagnet(message.url);
          const config = await getConfig();
          const defaultSelected = selectFilesByConfig(resolved.files, config).map((f) => f.uid);
          sendResponse({ ok: true, resolved, defaultSelected, config });
          break;
        }
        case 'CREATE_TASK': {
          const res = await createDownloadTask(message.payload);
          sendResponse({ ok: true, result: res });
          break;
        }
        case 'QUICK_SEND_MAGNET': {
          const res = await quickSendMagnet(message.url);
          sendResponse({ ok: true, result: res });
          break;
        }
        case 'CLEAR_HISTORY': {
          await chrome.storage.local.set({ history: [] });
          sendResponse({ ok: true });
          break;
        }
        case 'CLEAR_DEBUG_LOG': {
          await chrome.storage.local.set({ debugLog: [] });
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: '未知消息类型' });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        code: err.code || 'UNKNOWN',
        error: err.message || String(err),
        detail: err.detail || ''
      });
    }
  })();
  return true;
});
