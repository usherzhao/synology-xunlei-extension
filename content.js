// 群晖迅雷一键推送 - Content Script (磁力链接拦截 + Shadow DOM Toast & 文件选择弹窗)

(() => {
  if (window.__SYNO_XUNLEI_EXT_LOADED__) return;
  window.__SYNO_XUNLEI_EXT_LOADED__ = true;

  let currentConfig = {
    interceptClicks: true,
    clickAction: 'direct',
    confirmDialog: false
  };

  // 初始化并实时同步配置
  function safeSendMessage(msg, callback) {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          callback?.({
            ok: false,
            code: 'RUNTIME_ERROR',
            error: chrome.runtime.lastError.message
          });
          return;
        }
        callback?.(res);
      });
    } catch (err) {
      callback?.({
        ok: false,
        code: 'CONTEXT_INVALIDATED',
        error: '扩展刚重新加载，请按 F5 刷新当前网页后再试。'
      });
    }
  }

  safeSendMessage({ type: 'GET_CONFIG' }, (res) => {
    if (res?.ok && res.config) {
      currentConfig = res.config;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.config?.newValue) {
      currentConfig = changes.config.newValue;
    }
  });

  // ==================== 工具函数 ====================

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const val = n / Math.pow(1024, i);
    return `${val >= 100 ? val.toFixed(0) : val.toFixed(2)} ${units[i]}`;
  }

  function extractDn(url) {
    try {
      const m = String(url).match(/[?&]dn=([^&]+)/i);
      if (m && m[1]) return decodeURIComponent(m[1].replace(/\+/g, ' '));
    } catch {
      // ignore
    }
    return String(url).slice(0, 60);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==================== Shadow DOM UI 容器 ====================

  let shadowRoot = null;
  let toastContainer = null;
  let modalContainer = null;

  function ensureShadowRoot() {
    if (shadowRoot) return shadowRoot;
    const host = document.createElement('div');
    host.id = 'syno-xunlei-ext-host';
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    (document.documentElement || document.body).appendChild(host);
    shadowRoot = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
      .toast-wrap {
        position: fixed;
        top: 20px;
        right: 20px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        z-index: 2147483647;
        pointer-events: none;
      }
      .toast {
        pointer-events: auto;
        width: 340px;
        max-width: calc(100vw - 32px);
        background: #0f172a;
        color: #f8fafc;
        border-radius: 12px;
        padding: 13px 15px;
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.35);
        border: 1px solid rgba(148, 163, 184, 0.22);
        display: flex;
        align-items: flex-start;
        gap: 11px;
        animation: sxSlideIn 0.22s ease-out;
      }
      .toast.success { border-left: 4px solid #22c55e; }
      .toast.error { border-left: 4px solid #ef4444; }
      .toast.loading { border-left: 4px solid #38bdf8; }
      .toast-icon {
        width: 22px;
        height: 22px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        margin-top: 1px;
      }
      .spinner {
        width: 17px;
        height: 17px;
        border: 2.5px solid rgba(56, 189, 248, 0.28);
        border-top-color: #38bdf8;
        border-radius: 50%;
        animation: sxSpin 0.75s linear infinite;
      }
      .toast-body { flex: 1; min-width: 0; }
      .toast-title { font-size: 13.5px; font-weight: 600; line-height: 1.35; color: #fff; }
      .toast-msg {
        margin-top: 3px;
        font-size: 12px;
        line-height: 1.45;
        color: #cbd5e1;
        word-break: break-all;
      }
      .toast-actions { margin-top: 8px; display: flex; gap: 8px; }
      .toast-btn {
        background: #0284c7;
        color: #fff;
        border: none;
        border-radius: 6px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
        font-weight: 500;
      }
      .toast-btn:hover { background: #0369a1; }
      .toast-close {
        background: transparent;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        font-size: 16px;
        line-height: 1;
        padding: 0 2px;
      }
      .toast-close:hover { color: #fff; }

      .modal-backdrop {
        pointer-events: auto;
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.56);
        backdrop-filter: blur(3px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        animation: sxFadeIn 0.16s ease-out;
      }
      .modal {
        width: 560px;
        max-width: 100%;
        max-height: 84vh;
        background: #ffffff;
        color: #0f172a;
        border-radius: 14px;
        box-shadow: 0 24px 64px rgba(15, 23, 42, 0.35);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .modal-header {
        padding: 14px 18px;
        background: linear-gradient(135deg, #0ea5e9, #2563eb);
        color: #fff;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .modal-title { font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 7px; }
      .modal-close {
        background: rgba(255, 255, 255, 0.18);
        border: none;
        color: #fff;
        width: 28px;
        height: 28px;
        border-radius: 7px;
        cursor: pointer;
        font-size: 16px;
      }
      .modal-close:hover { background: rgba(255, 255, 255, 0.3); }
      .modal-content {
        padding: 16px 18px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .field-label { font-size: 12px; font-weight: 600; color: #475569; margin-bottom: 4px; }
      .text-input {
        width: 100%;
        padding: 8px 10px;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        font-size: 13px;
        color: #0f172a;
        outline: none;
      }
      .text-input:focus { border-color: #0284c7; box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.14); }
      .path-pill {
        font-size: 12px;
        background: #f1f5f9;
        color: #334155;
        padding: 7px 10px;
        border-radius: 8px;
        word-break: break-all;
      }
      .toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 6px;
      }
      .chip-group { display: flex; gap: 6px; flex-wrap: wrap; }
      .chip {
        background: #f1f5f9;
        border: 1px solid #e2e8f0;
        color: #334155;
        border-radius: 6px;
        padding: 4px 9px;
        font-size: 12px;
        cursor: pointer;
      }
      .chip:hover { background: #e0f2fe; border-color: #7dd3fc; color: #0369a1; }
      .chip.active { background: #0284c7; border-color: #0284c7; color: #fff; font-weight: 600; }
      .file-list {
        border: 1px solid #e2e8f0;
        border-radius: 10px;
        max-height: 260px;
        overflow-y: auto;
      }
      .file-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 11px;
        border-bottom: 1px solid #f1f5f9;
        cursor: pointer;
        font-size: 12.5px;
      }
      .file-item.selected { background: #f0f9ff; }
      .file-item:last-child { border-bottom: none; }
      .file-item:hover { background: #e0f2fe; }
      .file-name { flex: 1; min-width: 0; word-break: break-all; color: #1e293b; }
      .file-size { flex-shrink: 0; color: #64748b; font-size: 12px; font-variant-numeric: tabular-nums; }
      .modal-footer {
        padding: 12px 18px;
        border-top: 1px solid #e2e8f0;
        background: #f8fafc;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .summary-text { font-size: 12.5px; color: #475569; }
      .btn-row { display: flex; gap: 8px; }
      .btn {
        border-radius: 8px;
        padding: 8px 15px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        border: none;
      }
      .btn-secondary { background: #e2e8f0; color: #334155; }
      .btn-secondary:hover { background: #cbd5e1; }
      .btn-primary { background: #0284c7; color: #fff; }
      .btn-primary:hover { background: #0369a1; }
      .btn-primary:disabled { opacity: 0.55; cursor: not-allowed; }
      .center-state {
        padding: 36px 16px;
        text-align: center;
        color: #475569;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        font-size: 13.5px;
      }
      @keyframes sxSpin { to { transform: rotate(360deg); } }
      @keyframes sxSlideIn { from { opacity: 0; transform: translateX(24px); } to { opacity: 1; transform: translateX(0); } }
      @keyframes sxFadeIn { from { opacity: 0; } to { opacity: 1; } }
    `;
    shadowRoot.appendChild(style);

    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-wrap';
    shadowRoot.appendChild(toastContainer);

    modalContainer = document.createElement('div');
    shadowRoot.appendChild(modalContainer);

    return shadowRoot;
  }

  let activeToastEl = null;
  let toastTimer = null;

  function showToast({ status = 'loading', title = '', message = '', showOpenXunlei = false }) {
    ensureShadowRoot();
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }

    if (!activeToastEl) {
      activeToastEl = document.createElement('div');
      toastContainer.appendChild(activeToastEl);
    }

    const iconHtml =
      status === 'loading'
        ? '<div class="spinner"></div>'
        : status === 'success'
        ? '✅'
        : '⚠️';

    activeToastEl.className = `toast ${status}`;
    activeToastEl.innerHTML = `
      <div class="toast-icon">${iconHtml}</div>
      <div class="toast-body">
        <div class="toast-title">${escapeHtml(title)}</div>
        <div class="toast-msg">${escapeHtml(message)}</div>
        ${
          showOpenXunlei
            ? `<div class="toast-actions"><button class="toast-btn" id="sx-open-xunlei">打开群晖迅雷同步登录态</button></div>`
            : ''
        }
      </div>
      <button class="toast-close" title="关闭">×</button>
    `;

    activeToastEl.querySelector('.toast-close')?.addEventListener('click', () => {
      activeToastEl?.remove();
      activeToastEl = null;
    });

    activeToastEl.querySelector('#sx-open-xunlei')?.addEventListener('click', () => {
      safeSendMessage({ type: 'OPEN_XUNLEI' });
    });

    if (status !== 'loading') {
      toastTimer = setTimeout(() => {
        activeToastEl?.remove();
        activeToastEl = null;
      }, status === 'error' ? 8500 : 4500);
    }
  }

  // ==================== 一键直下 ====================

  function handleQuickSend(magnetUrl) {
    showToast({
      status: 'loading',
      title: '正在解析并发送到群晖迅雷...',
      message: extractDn(magnetUrl)
    });

    safeSendMessage({ type: 'QUICK_SEND_MAGNET', url: magnetUrl }, (res) => {
      if (res?.ok) {
        const r = res.result;
        showToast({
          status: 'success',
          title: '已添加到群晖迅雷下载',
          message: `${r.name}（${formatBytes(r.size)}，${r.selectedCount}/${r.totalFileCount} 个文件）`
        });
      } else {
        showToast({
          status: 'error',
          title: '推送失败',
          message: res?.error || '未知错误',
          showOpenXunlei: res?.code === 'AUTH_REQUIRED' || res?.code === 'NETWORK_ERROR'
        });
      }
    });
  }

  // ==================== 弹窗选文件模式 ====================

  function closeModal() {
    if (modalContainer) modalContainer.innerHTML = '';
  }

  function openPickerModal(magnetUrl) {
    ensureShadowRoot();
    modalContainer.innerHTML = `
      <div class="modal-backdrop">
        <div class="modal">
          <div class="modal-header">
            <div class="modal-title">⚡ 发送到群晖迅雷</div>
            <button class="modal-close" title="关闭">×</button>
          </div>
          <div class="modal-content" id="sx-modal-body">
            <div class="center-state">
              <div class="spinner" style="width:26px;height:26px;border-width:3px;"></div>
              <div>正在调用群晖迅雷解析磁力链接...</div>
              <div style="font-size:12px;color:#94a3b8;word-break:break-all;">${escapeHtml(extractDn(magnetUrl))}</div>
            </div>
          </div>
        </div>
      </div>
    `;

    const backdrop = modalContainer.querySelector('.modal-backdrop');
    backdrop.querySelector('.modal-close').addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    safeSendMessage({ type: 'RESOLVE_MAGNET', url: magnetUrl }, (res) => {
      const bodyEl = modalContainer.querySelector('#sx-modal-body');
      if (!bodyEl) return;

      if (!res?.ok) {
        const errMsg = res?.error || '解析失败';
        const needAuth = res?.code === 'AUTH_REQUIRED' || res?.code === 'NETWORK_ERROR';
        bodyEl.innerHTML = `
          <div class="center-state">
            <div style="font-size:28px;">⚠️</div>
            <div style="color:#dc2626;font-weight:600;">${escapeHtml(errMsg)}</div>
            <div class="btn-row">
              ${needAuth ? '<button class="btn btn-primary" id="sx-modal-open">打开群晖迅雷同步登录态</button>' : ''}
              <button class="btn btn-secondary" id="sx-modal-retry">重试</button>
              <button class="btn btn-secondary" id="sx-modal-cancel">关闭</button>
            </div>
          </div>
        `;
        bodyEl.querySelector('#sx-modal-open')?.addEventListener('click', () => {
          safeSendMessage({ type: 'OPEN_XUNLEI' });
        });
        bodyEl.querySelector('#sx-modal-retry')?.addEventListener('click', () => openPickerModal(magnetUrl));
        bodyEl.querySelector('#sx-modal-cancel')?.addEventListener('click', closeModal);
        return;
      }

      const { resolved, defaultSelected, config } = res;
      const rawMinMb = Number(config?.minFileSizeMB);
      const minMb = Number.isFinite(rawMinMb) && rawMinMb > 0 ? rawMinMb : 10;
      const files = (resolved.files || []).map((f, i) => ({
        ...f,
        uid: f.uid !== undefined && f.uid !== null ? String(f.uid) : String(i)
      }));
      const selectedSet = new Set(
        Array.isArray(defaultSelected) && defaultSelected.length > 0
          ? defaultSelected.map(String)
          : files.map((f) => f.uid)
      );

      const modal = modalContainer.querySelector('.modal');
      bodyEl.innerHTML = `
        <div>
          <div class="field-label">任务名称</div>
          <input class="text-input" id="sx-task-name" value="${escapeHtml(resolved.name)}" />
        </div>
        <div>
          <div class="field-label">群晖保存目录</div>
          <div class="path-pill">${escapeHtml(config.parentFolderPath || config.parentFolderId || '未配置（请先在迅雷网页端建一次任务自动捕获）')}</div>
        </div>
        <div class="toolbar">
          <div class="field-label" style="margin:0;">文件列表（共 ${files.length} 个）</div>
          <div class="chip-group">
            <button type="button" class="chip" data-action="all">全选</button>
            <button type="button" class="chip" data-action="video">仅视频</button>
            <button type="button" class="chip" data-action="large">大于 ${minMb}MB</button>
            <button type="button" class="chip" data-action="none">全不选</button>
          </div>
        </div>
        <div class="file-list" id="sx-file-list"></div>
      `;

      const footer = document.createElement('div');
      footer.className = 'modal-footer';
      footer.innerHTML = `
        <div class="summary-text" id="sx-summary"></div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary" id="sx-cancel">取消</button>
          <button type="button" class="btn btn-primary" id="sx-submit">立即下载到群晖</button>
        </div>
      `;
      modal.appendChild(footer);

      const fileListEl = bodyEl.querySelector('#sx-file-list');
      const summaryEl = footer.querySelector('#sx-summary');
      const submitBtn = footer.querySelector('#sx-submit');
      const chipBtns = Array.from(bodyEl.querySelectorAll('.chip'));

      // 渲染一次列表行，后续通过 DOM 属性实时同步勾选状态（保留滚动位置且避免属性不同步）
      fileListEl.innerHTML = files
        .map(
          (f) => `
            <label class="file-item" data-uid="${escapeHtml(f.uid)}">
              <input type="checkbox" data-uid="${escapeHtml(f.uid)}" />
              <span class="file-name">${escapeHtml(f.path)}</span>
              <span class="file-size">${formatBytes(f.size)}</span>
            </label>
          `
        )
        .join('');

      const rowCheckboxes = Array.from(fileListEl.querySelectorAll('input[type="checkbox"]'));

      function syncCheckboxes(emptyHint = '') {
        for (const cb of rowCheckboxes) {
          const uid = cb.getAttribute('data-uid');
          const isChecked = selectedSet.has(uid);
          cb.checked = isChecked;
          cb.closest('.file-item')?.classList.toggle('selected', isChecked);
        }
        updateSummary(emptyHint);
      }

      function updateSummary(emptyHint = '') {
        const chosen = files.filter((f) => selectedSet.has(f.uid));
        const total = chosen.reduce((a, b) => a + (Number(b.size) || 0), 0);
        if (chosen.length === 0 && emptyHint) {
          summaryEl.textContent = emptyHint;
          summaryEl.style.color = '#d97706';
        } else {
          summaryEl.textContent = `已选 ${chosen.length}/${files.length} 个文件，共 ${formatBytes(total)}`;
          summaryEl.style.color = '#475569';
        }
        submitBtn.disabled = chosen.length === 0;
      }

      for (const cb of rowCheckboxes) {
        cb.addEventListener('change', () => {
          const uid = cb.getAttribute('data-uid');
          if (cb.checked) selectedSet.add(uid);
          else selectedSet.delete(uid);
          cb.closest('.file-item')?.classList.toggle('selected', cb.checked);
          chipBtns.forEach((b) => b.classList.remove('active'));
          updateSummary();
        });
      }

      chipBtns.forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const act = btn.getAttribute('data-action');
          chipBtns.forEach((b) => b.classList.toggle('active', b === btn));
          selectedSet.clear();

          let emptyHint = '';
          if (act === 'all') {
            files.forEach((f) => selectedSet.add(f.uid));
          } else if (act === 'video') {
            files.filter((f) => f.isVideo).forEach((f) => selectedSet.add(f.uid));
            if (selectedSet.size === 0) emptyHint = '未匹配到视频文件（已清空勾选）';
          } else if (act === 'large') {
            const minBytes = minMb * 1024 * 1024;
            files
              .filter((f) => (Number(f.size) || 0) >= minBytes)
              .forEach((f) => selectedSet.add(f.uid));
            if (selectedSet.size === 0) emptyHint = `没有大于 ${minMb}MB 的文件（已清空勾选）`;
          }
          syncCheckboxes(emptyHint);
        });
      });

      footer.querySelector('#sx-cancel').addEventListener('click', closeModal);
      submitBtn.addEventListener('click', () => {
        const chosen = files.filter((f) => selectedSet.has(f.uid));
        const taskName = bodyEl.querySelector('#sx-task-name').value.trim() || resolved.name;
        submitBtn.disabled = true;
        submitBtn.textContent = '提交中...';

        safeSendMessage(
          {
            type: 'CREATE_TASK',
            payload: {
              url: magnetUrl,
              name: taskName,
              selectedFiles: chosen,
              totalFileCount: resolved.totalFileCount
            }
          },
          (createRes) => {
            closeModal();
            if (createRes?.ok) {
              const r = createRes.result;
              showToast({
                status: 'success',
                title: '已添加到群晖迅雷下载',
                message: `${r.name}（${formatBytes(r.size)}，${r.selectedCount}/${r.totalFileCount} 个文件）`
              });
            } else {
              showToast({
                status: 'error',
                title: '提交任务失败',
                message: createRes?.error || '未知错误',
                showOpenXunlei:
                  createRes?.code === 'AUTH_REQUIRED' || createRes?.code === 'NETWORK_ERROR'
              });
            }
          }
        );
      });

      syncCheckboxes();
    });
  }

  // ==================== 拦截网页磁力点击 ====================

  document.addEventListener(
    'click',
    (e) => {
      if (!currentConfig.interceptClicks) return;
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;

      const targetEl = e.target instanceof Element ? e.target : e.target?.parentElement;
      const anchor = targetEl?.closest?.('a[href]');
      if (!anchor) return;
      const href = anchor.getAttribute('href') || anchor.href || '';
      if (!/^magnet:\?/i.test(href.trim())) return;

      e.preventDefault();
      e.stopPropagation();

      const usePicker =
        currentConfig.clickAction === 'picker' ||
        (!currentConfig.clickAction && Boolean(currentConfig.confirmDialog));
      // Alt+点击 可临时反转当前点击行为（一键上传 <-> 弹窗选文件）
      const shouldOpenPicker = e.altKey ? !usePicker : usePicker;

      if (shouldOpenPicker) {
        openPickerModal(href.trim());
      } else {
        handleQuickSend(href.trim());
      }
    },
    true
  );

  // ==================== 接收来自 Background 的指令 ====================

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'SHOW_TOAST') {
      showToast(msg);
    } else if (msg.type === 'OPEN_PICKER_MODAL' && msg.url) {
      openPickerModal(msg.url);
    }
  });
})();
