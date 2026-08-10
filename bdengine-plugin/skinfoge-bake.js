// ==UserScript==
// @name         SkinForge Bake
// @namespace    skinfoge-bake
// @description  Redirect MineSkin bake requests to local SkinForge + manual bake UI
// @version      1.2
// @author       SkinForge
// ==/UserScript==

(() => {
  const editor = window.editor;
  const editorAPI = window.editorAPI;
  const NS = 'skinfoge-bake';
  const DEFAULT_API = 'http://localhost:3000';

  const log = (...a) => console.log('[SkinForge]', ...a);

  editorAPI?.registerTranslations?.(NS, {
    en: { button: 'SkinForge', title: 'SkinForge Bake' },
    ru: { button: 'SkinForge', title: 'SkinForge Bake' }
  });

  const t = (key, fallback) => (window.gT ? gT(`${NS}.${key}`, fallback) : fallback);
  const notify = (text, icon = 'icon-user') => {
    editor?.gui?.notify?.createNotify?.(text, icon);
  };

  function loadCfg() {
    try {
      return JSON.parse(localStorage.getItem('skinfoge_cfg') || '{}');
    } catch {
      return {};
    }
  }
  function saveCfg(cfg) {
    localStorage.setItem('skinfoge_cfg', JSON.stringify(cfg));
  }
  function getApiBase() {
    return (loadCfg().apiBase || DEFAULT_API).replace(/\/$/, '');
  }
  function getToken() {
    return loadCfg().token || '';
  }
  function interceptEnabled() {
    const c = loadCfg();
    return c.intercept !== false; // default ON
  }

  // ---------- MineSkin URL → SkinForge ----------
  function isMineSkinUrl(url) {
    if (!url) return false;
    const u = String(url);
    return (
      u.includes('/mineskin/') ||
      u.includes('api.mineskin.org') ||
      u.includes('mineskin.org/v2/')
    );
  }

  function rewriteUrl(url) {
    const base = getApiBase();
    try {
      const parsed = new URL(url, location.href);
      // Keep path from /v2/... if present
      let path = parsed.pathname + parsed.search;
      // bdengine proxy: /mineskin/v2/queue → /v2/queue
      path = path.replace(/^\/mineskin/, '');
      if (!path.startsWith('/v2/')) {
        // e.g. full api.mineskin.org/v2/queue
        const idx = path.indexOf('/v2/');
        if (idx >= 0) path = path.slice(idx);
      }
      return base + path;
    } catch {
      return url;
    }
  }

  function mergeHeaders(initHeaders, extra) {
    const h = new Headers(initHeaders || {});
    Object.entries(extra).forEach(([k, v]) => {
      if (v) h.set(k, v);
    });
    return h;
  }

  // Patch fetch as early as possible
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function skinfogeFetch(input, init) {
    try {
      const rawUrl =
        typeof input === 'string'
          ? input
          : input && input.url
            ? input.url
            : String(input);

      if (interceptEnabled() && isMineSkinUrl(rawUrl)) {
        const token = getToken();
        if (!token) {
          log('MineSkin request blocked: no Session Token. Open SkinForge panel and set token.');
          notify('SkinForge: задайте Session Token в панели плагина', 'icon-ban');
          return new Response(
            JSON.stringify({
              success: false,
              errors: [{ message: 'SkinForge: no session token configured in plugin' }]
            }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const target = rewriteUrl(rawUrl);
        const headers = mergeHeaders(init && init.headers, {
          'User-Agent': 'BDEngine-SkinForge-Intercept/1.2',
          'X-Session-Token': token
        });

        // Strip MineSkin Authorization if present — use our token
        headers.delete('Authorization');

        const nextInit = { ...(init || {}), headers };
        log('Redirect', rawUrl, '→', target);
        return originalFetch(target, nextInit);
      }
    } catch (e) {
      log('intercept error', e);
    }
    return originalFetch(input, init);
  };

  // Also patch XHR (на случай если используют не fetch)
  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__sfUrl = url;
    this.__sfMethod = method;
    if (interceptEnabled() && isMineSkinUrl(url)) {
      const target = rewriteUrl(url);
      log('XHR Redirect', url, '→', target);
      return XO.call(this, method, target, ...rest);
    }
    return XO.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (interceptEnabled() && isMineSkinUrl(this.__sfUrl)) {
      try {
        const token = getToken();
        if (token) {
          this.setRequestHeader('X-Session-Token', token);
          this.setRequestHeader('User-Agent', 'BDEngine-SkinForge-Intercept/1.2');
        }
      } catch (_) {
        /* headers may be already sent in edge cases */
      }
    }
    return XS.call(this, body);
  };

  // ---------- Manual UI ----------
  let statusEl = null;
  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
    log(text);
  }

  async function queueSkin({ file, variant }) {
    const base = getApiBase();
    const token = getToken();
    if (!token) throw new Error('Укажите Session Token');

    const headers = {
      'User-Agent': 'BDEngine-SkinForge-Plugin/1.2',
      'X-Session-Token': token
    };
    const body = new FormData();
    body.append('file', file, file.name || 'skin.png');
    body.append('variant', variant || 'classic');

    const res = await originalFetch(base + '/v2/queue', { method: 'POST', headers, body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 202) {
      throw new Error(json.errors?.[0]?.message || json.error || 'HTTP ' + res.status);
    }
    const jobId = json.job?.id || json.job?.uuid;
    if (!jobId) throw new Error('Нет job id');

    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const pr = await originalFetch(base + '/v2/queue/' + jobId, {
        headers: {
          'User-Agent': 'BDEngine-SkinForge-Plugin/1.2',
          'X-Session-Token': token
        }
      });
      const pj = await pr.json();
      const st = pj.job?.status;
      setStatus('Статус: ' + st + ' (' + (i + 1) + 's)');
      if (st === 'completed') {
        const value =
          pj.skin?.texture?.data?.value ||
          pj.texture?.data?.value ||
          pj.data?.texture?.value;
        const signature =
          pj.skin?.texture?.data?.signature ||
          pj.texture?.data?.signature ||
          pj.data?.texture?.signature;
        if (!value) throw new Error('Нет texture value');
        return { value, signature };
      }
      if (st === 'failed') {
        throw new Error(pj.error || pj.errors?.[0]?.message || 'Job failed');
      }
    }
    throw new Error('Таймаут');
  }

  function buildUI(container) {
    const cfg = loadCfg();
    const interceptOn = cfg.intercept !== false;
    container.innerHTML = `
      <div style="padding:14px;font-family:system-ui,sans-serif;color:#e2e8f0;box-sizing:border-box">
        <h3 style="margin:0 0 6px;font-size:16px">SkinForge Bake</h3>
        <p style="font-size:12px;color:#94a3b8;margin:0 0 12px;line-height:1.4">
          Перехват встроенного MineSkin bake + ручной Bake.<br>
          API: localhost SkinForge. Нужен Session Token.
        </p>
        <label style="font-size:11px;color:#94a3b8">API Base</label>
        <input id="sf-api" value="${cfg.apiBase || DEFAULT_API}"
          style="width:100%;box-sizing:border-box;margin:4px 0 10px;padding:8px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0" />
        <label style="font-size:11px;color:#94a3b8">Session Token</label>
        <input id="sf-token" value="${cfg.token || ''}" placeholder="из Кабинета SkinForge"
          style="width:100%;box-sizing:border-box;margin:4px 0 10px;padding:8px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0" />
        <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#cbd5e1;margin:0 0 12px;cursor:pointer">
          <input id="sf-intercept" type="checkbox" ${interceptOn ? 'checked' : ''} />
          Перехватывать запросы MineSkin → SkinForge
        </label>
        <label style="font-size:11px;color:#94a3b8">Модель (ручной bake)</label>
        <select id="sf-variant"
          style="width:100%;box-sizing:border-box;margin:4px 0 10px;padding:8px;border-radius:8px;border:1px solid #334155;background:#0f172a;color:#e2e8f0">
          <option value="classic">classic</option>
          <option value="slim">slim</option>
        </select>
        <label style="font-size:11px;color:#94a3b8">PNG (ручной bake)</label>
        <input id="sf-file" type="file" accept="image/png"
          style="width:100%;margin:4px 0 12px;font-size:12px;color:#cbd5e1" />
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="sf-save" type="button"
            style="padding:8px 12px;border-radius:8px;border:0;background:#334155;color:#fff;cursor:pointer;font-size:12px">Сохранить</button>
          <button id="sf-bake" type="button"
            style="padding:8px 12px;border-radius:8px;border:0;background:#16a34a;color:#fff;cursor:pointer;font-size:12px">Bake</button>
          <button id="sf-test" type="button"
            style="padding:8px 12px;border-radius:8px;border:0;background:#1d4ed8;color:#fff;cursor:pointer;font-size:12px">Проверить API</button>
        </div>
        <div id="sf-status" style="margin-top:12px;font-size:12px;color:#94a3b8">Перехват: ${interceptOn ? 'ВКЛ' : 'ВЫКЛ'}</div>
        <div id="sf-result" style="margin-top:8px;font-size:11px;word-break:break-all;color:#86efac;max-height:120px;overflow:auto"></div>
        <p style="font-size:11px;color:#64748b;margin-top:12px;line-height:1.4">
          Если BDEngine на HTTPS, а API на HTTP — браузер может блокировать (mixed content).
          Тогда нужен HTTPS-туннель (ngrok/cloudflared) до SkinForge.
        </p>
      </div>
    `;

    statusEl = container.querySelector('#sf-status');
    const resultEl = container.querySelector('#sf-result');

    const persist = () => {
      saveCfg({
        apiBase: container.querySelector('#sf-api').value.trim(),
        token: container.querySelector('#sf-token').value.trim(),
        intercept: container.querySelector('#sf-intercept').checked
      });
    };

    container.querySelector('#sf-save').onclick = () => {
      persist();
      setStatus('Сохранено. Перехват: ' + (interceptEnabled() ? 'ВКЛ' : 'ВЫКЛ'));
      notify('SkinForge: настройки сохранены', 'icon-save');
    };

    container.querySelector('#sf-intercept').onchange = () => {
      persist();
      setStatus('Перехват: ' + (interceptEnabled() ? 'ВКЛ' : 'ВЫКЛ'));
    };

    container.querySelector('#sf-test').onclick = async () => {
      try {
        persist();
        const base = getApiBase();
        setStatus('Проверка ' + base + ' ...');
        const r = await originalFetch(base + '/health');
        const j = await r.json();
        setStatus(r.ok ? 'API OK: ' + JSON.stringify(j) : 'HTTP ' + r.status);
      } catch (e) {
        setStatus('Нет доступа: ' + e.message);
      }
    };

    container.querySelector('#sf-bake').onclick = async () => {
      try {
        persist();
        const file = container.querySelector('#sf-file').files[0];
        if (!file) throw new Error('Выберите PNG');
        const variant = container.querySelector('#sf-variant').value;
        setStatus('Очередь...');
        resultEl.textContent = '';
        const out = await queueSkin({ file, variant });
        resultEl.textContent = 'value:\n' + out.value + '\n\nsignature:\n' + (out.signature || '—');
        try {
          await navigator.clipboard.writeText(out.value);
          setStatus('Готово! textureValue в буфере');
        } catch {
          setStatus('Готово');
        }
      } catch (e) {
        setStatus('Ошибка: ' + e.message);
        log(e);
      }
    };
  }

  function openWindow() {
    try {
      const win = editorAPI.createWindow(
        t('title', 'SkinForge Bake'),
        NS,
        'icon-user',
        480,
        600,
        360,
        400
      );
      if (win?.container) {
        buildUI(win.container);
        return;
      }
    } catch (e) {
      log('createWindow', e);
    }
    try {
      const modal = editorAPI.createModalWindow(t('title', 'SkinForge Bake'));
      if (modal?.container) {
        buildUI(modal.container);
        modal.showModal?.();
      }
    } catch (e) {
      log('createModalWindow', e);
    }
  }

  window.addEventListener('bde:started', () => {
    try {
      editorAPI.addButtonDockMenu('icon-user', t('button', 'SkinForge'), () => openWindow());
      log('Dock OK. Intercept active:', interceptEnabled());
      if (interceptEnabled() && getToken()) {
        notify('SkinForge: перехват MineSkin активен', 'icon-user');
      }
    } catch (e) {
      log('dock error', e);
    }
  });

  window.__skinfogeOpen = openWindow;
  log('Plugin loaded (intercept fetch/XHR). Waiting bde:started');
})();
