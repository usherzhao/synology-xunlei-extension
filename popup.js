// 群晖迅雷一键推送 - Popup 脚本

const $ = (id) => document.getElementById(id);

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const val = n / Math.pow(1024, i);
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(2)} ${units[i]}`;
}

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sendMsg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(res || { ok: false, error: '无响应' });
      }
    });
  });
}

let cachedDebugText = '';

function renderAuthStatus(auth) {
  const dot = $('status-dot');
  const text = $('status-text');
  const openBtn = $('btn-open-xunlei');

  if (auth?.effectiveOrigin) {
    $('nas-host-label').textContent = auth.effectiveOrigin;
  }

  if (openBtn) {
    openBtn.textContent = auth?.hasDsmId ? '打开迅雷' : '登录群晖';
  }

  if (auth?.hasDsmId && auth?.panAuthValid) {
    dot.className = 'dot ok';
    let remainText = '登录态就绪';
    if (auth.panAuthExp) {
      const remainHours = Math.max(
        0,
        Math.floor((auth.panAuthExp - Date.now() / 1000) / 3600)
      );
      remainText = `登录态就绪（约剩余 ${remainHours} 小时）`;
    }
    text.textContent = remainText;
  } else if (!auth?.hasDsmId) {
    dot.className = 'dot warn';
    text.textContent = '群晖 DSM 未登录，请先点右上角「登录群晖」';
  } else {
    dot.className = 'dot warn';
    text.textContent = '未同步迅雷 pan-auth，请点「刷新」或「打开迅雷」';
  }
}

function renderHistory(history) {
  const listEl = $('history-list');
  if (!history || history.length === 0) {
    listEl.innerHTML = '<div class="empty-state">还没有推送记录</div>';
    return;
  }
  listEl.innerHTML = history
    .map((item) => {
      const isOk = item.status === 'success';
      const meta = isOk
        ? `${formatBytes(item.size)} · ${item.fileCount || 1}/${item.totalFileCount || 1} 个文件 · ${formatTime(item.time)}`
        : `${item.message || '推送失败'} · ${formatTime(item.time)}`;
      return `
        <div class="history-item">
          <div class="history-top">
            <div class="history-name">${escapeHtml(item.name || item.url)}</div>
            <span class="badge ${isOk ? 'ok' : 'err'}">${isOk ? '成功' : '失败'}</span>
          </div>
          <div class="history-meta">${escapeHtml(meta)}</div>
        </div>
      `;
    })
    .join('');
}

function renderDebug(debugLog) {
  const pre = $('debug-pre');
  if (!debugLog || debugLog.length === 0) {
    cachedDebugText = '';
    pre.textContent = '暂无日志';
    return;
  }
  cachedDebugText = JSON.stringify(debugLog, null, 2);
  pre.textContent = cachedDebugText;
}

function parseMinMb(val, fallback = 10) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(102400, Math.round(n * 100) / 100);
}

let currentClickAction = 'direct';

function renderClickMode(interceptEnabled, clickAction) {
  currentClickAction = clickAction === 'picker' ? 'picker' : 'direct';
  const box = $('click-mode-box');
  const desc = $('click-mode-desc');
  if (box) {
    box.classList.toggle('disabled', !interceptEnabled);
  }
  document.querySelectorAll('.seg-btn[data-click-action]').forEach((btn) => {
    const act = btn.getAttribute('data-click-action');
    btn.classList.toggle('active', act === currentClickAction);
  });
  if (desc) {
    desc.textContent =
      currentClickAction === 'picker'
        ? '点击磁力先弹窗预览并勾选子文件（按住 Alt+点击 可临时一键上传）'
        : '点击磁力直接推送至群晖（按住 Alt+点击 可临时弹窗选文件）';
  }
}

async function loadStatus() {
  const res = await sendMsg({ type: 'GET_STATUS' });
  if (!res.ok) return;

  const { config, auth, history, debugLog } = res;
  const minMb = parseMinMb(config.minFileSizeMB, 10);
  const clickAction =
    config.clickAction === 'picker' || (!config.clickAction && config.confirmDialog)
      ? 'picker'
      : 'direct';

  $('nas-host-label').textContent = config.nasOrigin;
  $('opt-intercept').checked = Boolean(config.interceptClicks);
  renderClickMode(Boolean(config.interceptClicks), clickAction);
  $('opt-filter').checked = Boolean(config.filterSmallFiles);
  $('opt-min-mb').value = String(minMb);

  $('cfg-origin').value = config.nasOrigin || '';
  $('cfg-space').value = config.space || '';
  $('cfg-folder-id').value = config.parentFolderId || '';
  $('cfg-folder-path').value = config.parentFolderPath || '';
  $('cfg-min-mb').value = String(minMb);
  $('cfg-filter').checked = Boolean(config.filterSmallFiles);
  $('cfg-notify').checked = Boolean(config.showDesktopNotify);

  renderAuthStatus(auth);
  renderHistory(history);
  renderDebug(debugLog);
}

// ==================== 事件绑定 ====================

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    const target = tab.getAttribute('data-tab');
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    $(`panel-${target}`).classList.add('active');
    if (target === 'history' || target === 'settings') {
      loadStatus();
    }
  });
});

$('btn-open-xunlei').addEventListener('click', async () => {
  await sendMsg({ type: 'OPEN_XUNLEI' });
});

$('btn-refresh-auth').addEventListener('click', async () => {
  const btn = $('btn-refresh-auth');
  btn.textContent = '刷新中...';
  btn.disabled = true;
  const res = await sendMsg({ type: 'REFRESH_AUTH' });
  btn.textContent = '刷新';
  btn.disabled = false;
  if (res.ok) {
    renderAuthStatus(res.auth);
  } else {
    $('status-dot').className = 'dot warn';
    $('status-text').textContent = res.error || '刷新失败，请先打开群晖迅雷';
  }
  loadStatus();
});

$('btn-test-conn').addEventListener('click', async () => {
  const btn = $('btn-test-conn');
  const banner = $('diag-banner');
  btn.textContent = '诊断中...';
  btn.disabled = true;
  banner.hidden = false;
  banner.className = 'diag-banner';
  banner.textContent = '正在测试群晖连接、Cookie、xtoken 与迅雷接口...';

  const res = await sendMsg({ type: 'TEST_CONNECTION' });
  btn.textContent = '诊断';
  btn.disabled = false;

  if (!res.ok) {
    banner.className = 'diag-banner err';
    banner.textContent = `连接失败：${res.error || '未知错误'}`;
    loadStatus();
    return;
  }

  const r = res.report;
  const lines = [
    `生效地址：${r.effectiveOrigin}${r.redirected ? `（由 ${r.configuredOrigin} 自动跳转）` : ''}`,
    `群晖 Cookie：${r.hasDsmId ? `正常 (${r.cookieNames.length}项)` : '缺失'} | x-syno-token：${r.hasSynoToken ? '已获取' : '缺失'}`,
    `pan-auth：${r.panAuthValid ? `有效 (余${r.panAuthRemainHours}h)` : '缺失/过期'} | xtoken：${r.xtokenRemainSec > 0 ? `有效 (余${r.xtokenRemainSec}s)` : '待续期'}`,
    `接口实测：${r.apiCheckMsg}`
  ];
  banner.className = `diag-banner ${r.apiCheckOk ? 'ok' : 'err'}`;
  banner.textContent = lines.join('\n');
  loadStatus();
});

async function saveQuickOptions() {
  const interceptEnabled = $('opt-intercept').checked;
  const minMb = parseMinMb($('opt-min-mb').value, 10);
  $('opt-min-mb').value = String(minMb);
  $('cfg-min-mb').value = String(minMb);
  $('cfg-filter').checked = $('opt-filter').checked;
  renderClickMode(interceptEnabled, currentClickAction);
  await sendMsg({
    type: 'SAVE_CONFIG',
    config: {
      interceptClicks: interceptEnabled,
      clickAction: currentClickAction,
      confirmDialog: currentClickAction === 'picker',
      filterSmallFiles: $('opt-filter').checked,
      minFileSizeMB: minMb
    }
  });
}

$('opt-intercept').addEventListener('change', saveQuickOptions);
document.querySelectorAll('.seg-btn[data-click-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const act = btn.getAttribute('data-click-action');
    if (act !== 'direct' && act !== 'picker') return;
    currentClickAction = act;
    saveQuickOptions();
  });
});
$('opt-filter').addEventListener('change', saveQuickOptions);
$('opt-min-mb').addEventListener('change', saveQuickOptions);
$('opt-min-mb').addEventListener('input', () => {
  const n = Number($('opt-min-mb').value);
  if (Number.isFinite(n) && n > 0) {
    const minMb = parseMinMb(n, 10);
    $('cfg-min-mb').value = String(minMb);
    sendMsg({ type: 'SAVE_CONFIG', config: { minFileSizeMB: minMb } });
  }
});

$('btn-manual-send').addEventListener('click', async () => {
  const textarea = $('manual-magnet');
  const feedback = $('send-feedback');
  const btn = $('btn-manual-send');

  const lines = textarea.value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => /^(magnet:\?|ed2k:\/\/|thunder:\/\/|https?:\/\/)/i.test(s));

  if (lines.length === 0) {
    feedback.className = 'hint-text err';
    feedback.textContent = '请输入有效的 magnet:? 磁力链接';
    return;
  }

  btn.disabled = true;
  btn.textContent = '推送中...';
  feedback.className = 'hint-text';
  feedback.textContent = `正在推送 ${lines.length} 条任务...`;

  let okCount = 0;
  let lastErr = '';
  for (const url of lines) {
    const res = await sendMsg({ type: 'QUICK_SEND_MAGNET', url });
    if (res.ok) {
      okCount += 1;
    } else {
      lastErr = res.error || '推送失败';
    }
  }

  btn.disabled = false;
  btn.textContent = '立即推送';

  if (okCount === lines.length) {
    textarea.value = '';
    feedback.className = 'hint-text ok';
    feedback.textContent = `成功推送 ${okCount} 条任务到群晖迅雷`;
  } else {
    feedback.className = 'hint-text err';
    feedback.textContent = `成功 ${okCount}/${lines.length}：${lastErr}`;
  }

  loadStatus();
});

$('btn-save-config').addEventListener('click', async () => {
  const feedback = $('save-feedback');
  const minMb = parseMinMb($('cfg-min-mb').value, 10);
  const filterEnabled = $('cfg-filter').checked;
  const res = await sendMsg({
    type: 'SAVE_CONFIG',
    config: {
      nasOrigin: $('cfg-origin').value.trim(),
      space: $('cfg-space').value.trim(),
      parentFolderId: $('cfg-folder-id').value.trim(),
      parentFolderPath: $('cfg-folder-path').value.trim(),
      minFileSizeMB: minMb,
      filterSmallFiles: filterEnabled,
      showDesktopNotify: $('cfg-notify').checked
    }
  });

  if (res.ok) {
    feedback.className = 'hint-text ok';
    feedback.textContent = filterEnabled
      ? `设置已保存（已启用过滤 < ${minMb}MB）`
      : '设置已保存（注意：小文件过滤开关当前未勾选）';
    loadStatus();
  } else {
    feedback.className = 'hint-text err';
    feedback.textContent = res.error || '保存失败';
  }
});

$('btn-clear-history').addEventListener('click', async () => {
  await sendMsg({ type: 'CLEAR_HISTORY' });
  loadStatus();
});

$('btn-clear-debug').addEventListener('click', async () => {
  await sendMsg({ type: 'CLEAR_DEBUG_LOG' });
  loadStatus();
});

$('btn-copy-debug').addEventListener('click', async () => {
  if (!cachedDebugText) return;
  try {
    await navigator.clipboard.writeText(cachedDebugText);
    $('btn-copy-debug').textContent = '已复制';
    setTimeout(() => {
      $('btn-copy-debug').textContent = '复制日志';
    }, 1500);
  } catch {
    // ignore
  }
});

loadStatus();
