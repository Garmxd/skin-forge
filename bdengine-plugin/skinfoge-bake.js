// ==UserScript==
// @name         SkinForge
// @namespace    skinfoge
// @description  Alternative for MineSkin. Works a little slower, but without limits
// @version      1.5
// @author       TheGarmik
// ==/UserScript==

(() => {
  const editor = window.editor;
  const editorAPI = window.editorAPI;
  const NS = 'skinfoge-bake';

  // ========== НАСТРОЙКИ (меняй здесь при деплое) ==========
  // Можно с https:// или без — плагин сам добавит https://
  const API_BASE = 'skin-forgese.vercel.app';   // пример: skin-forgese.vercel.app
  const SITE_URL = API_BASE;                  // сайт для входа и токена
  // ========================================================

  const log = (...a) => console.log('[SkinForge]', ...a);

  function escapeHTML(value) {
    const chars = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return String(value ?? '').replace(/[&<>"']/g, (ch) => chars[ch]);
  }

  /** href только http(s), иначе # */
  function safeHref(url) {
    const s = String(url ?? '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    return '#';
  }


  editorAPI?.registerTranslations?.(NS, {
    en: { button: 'SkinForge', title: 'SkinForge' },
    ru: { button: 'SkinForge', title: 'SkinForge' }
  });
  const t = (key, fallback) => (window.gT ? gT(`${NS}.${key}`, fallback) : fallback);
  const notify = (text, icon = 'icon-user') => editor?.gui?.notify?.createNotify?.(escapeHTML(text), icon);

  function loadCfg() {
    try { return JSON.parse(localStorage.getItem('skinfoge_cfg') || '{}'); }
    catch { return {}; }
  }
  function saveCfg(cfg) {
    localStorage.setItem('skinfoge_cfg', JSON.stringify(cfg));
  }
  function normalizeUrl(u) {
    let s = String(u || '').trim().replace(/\/$/, '');
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    return s;
  }
  function getApiBase() {
    return normalizeUrl(API_BASE);
  }
  function getSiteUrl() {
    return normalizeUrl(SITE_URL || API_BASE);
  }
  function getToken() { return String(loadCfg().token || '').trim(); }
  function interceptEnabled() { return loadCfg().intercept !== false; }
  function restoreEnabled() { return loadCfg().restore !== false; }
  function restoreMode() { return loadCfg().restoreMode === 'file' ? 'file' : 'auto'; }

  let batchActive = false;
  let backupDone = false;
  let restoreTimer = null;
  let statusEl = null;
  let tokenCheckTimer = null;
  let activeJobs = 0; // сколько job ещё в полёте

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
    log(text);
  }

  function scheduleRestoreSoon(reason, delayMs) {
    if (!restoreEnabled()) return;
    if (restoreTimer) clearTimeout(restoreTimer);
    // длинная пауза: BDEngine шлёт головы по одной, restore только когда пачка реально закончилась
    const delay = delayMs == null ? 25000 : delayMs;
    log('Schedule restore in', delay, 'ms', reason || '');
    restoreTimer = setTimeout(() => maybeRestore(reason || 'idle'), delay);
  }

  function onJobSubmitted() {
    activeJobs += 1;
    batchActive = true;
    if (restoreTimer) {
      clearTimeout(restoreTimer);
      restoreTimer = null;
      log('Restore cancelled — new job');
    }
  }

  function onJobFinished(status) {
    activeJobs = Math.max(0, activeJobs - 1);
    log('Job finished', status, 'activeJobs=', activeJobs);
    if (activeJobs === 0) {
      // 25с без новых job → пачка закончена
      scheduleRestoreSoon('all-jobs-done', 25000);
    }
  }

  const originalFetch = window.fetch.bind(window);

  async function apiFetch(path, opts = {}) {
    const token = getToken();
    const headers = new Headers(opts.headers || {});
    headers.set('User-Agent', 'BDEngine-SkinForge-Plugin/1.4');
    if (token) {
      headers.set('X-Session-Token', token);
      headers.set('Authorization', 'Bearer ' + token);
    }
    return originalFetch(getApiBase() + path, { ...opts, headers });
  }

  async function doBackup() {
    const r = await apiFetch('/v1/skin/backup', { method: 'POST' });
    const ct = (r.headers.get('content-type') || '');
    if (!ct.includes('application/json')) {
      const text = await r.text();
      throw new Error(
        r.status === 404
          ? 'API /v1/skin/backup не найден (задеплой полный сервер, не только статику)'
          : ('Backup HTTP ' + r.status + ': ' + text.slice(0, 80))
      );
    }
    const j = await r.json();
    if (!r.ok || !j.success) throw new Error(j.error || 'backup failed');
    backupDone = true;
    if (j.backup?.url) {
      localStorage.setItem('skinfoge_backup_url', j.backup.url);
      localStorage.setItem('skinfoge_backup_variant', j.backup.variant || 'classic');
    }
    log('Backup saved', j.backup);
    return j.backup;
  }

  let restoreInFlight = false;
  async function maybeRestore(reason) {
    if (!restoreEnabled()) return;
    if (restoreInFlight) return;
    if (activeJobs > 0) {
      log('Restore deferred, activeJobs=', activeJobs);
      scheduleRestoreSoon('wait-jobs', 5000);
      return;
    }
    const mode = restoreMode();
    if (mode === 'file') {
      if (!localStorage.getItem('skinfoge_restore_png')) {
        log('Restore skipped: no PNG in storage');
        return;
      }
    } else if (!backupDone && !localStorage.getItem('skinfoge_backup_url')) {
      log('Restore skipped: no backup yet');
      return;
    }
    restoreInFlight = true;
    try {
      log('Restore start', reason, mode);
      notify('SkinForge: возвращаю оригинальный скин…', 'icon-user');
      let ok = false;
      if (mode === 'file') {
        const b64 = localStorage.getItem('skinfoge_restore_png');
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const body = new FormData();
        body.append('file', new Blob([bytes], { type: 'image/png' }), 'restore.png');
        body.append('variant', loadCfg().restoreVariant || 'classic');
        const r = await apiFetch('/v1/skin/restore', { method: 'POST', body });
        const ct = r.headers.get('content-type') || '';
        if (!ct.includes('json')) throw new Error('Restore endpoint вернул не JSON (HTTP ' + r.status + '). Задеплой полный API.');
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.success) throw new Error(j.error || ('HTTP ' + r.status));
        ok = true;
      } else {
        // auto: сначала server backup, потом URL из localStorage
        let r = await apiFetch('/v1/skin/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fromBackup: true })
        });
        let j = await r.json().catch(() => ({}));
        if (r.ok && j.success) {
          ok = true;
        } else {
          const url = localStorage.getItem('skinfoge_backup_url');
          const variant = localStorage.getItem('skinfoge_backup_variant') || 'classic';
          if (!url) throw new Error(j.error || ('HTTP ' + r.status));
          r = await apiFetch('/v1/skin/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, variant })
          });
          j = await r.json().catch(() => ({}));
          if (!r.ok || !j.success) throw new Error(j.error || ('HTTP ' + r.status));
          ok = true;
        }
      }
      if (ok) {
        notify('SkinForge: скин аккаунта восстановлен', 'icon-save');
        log('Restore OK');
        backupDone = false;
        batchActive = false;
      }
    } catch (e) {
      log('Restore error', e);
      notify('SkinForge: не удалось вернуть скин — ' + (e.message || e), 'icon-ban');
    } finally {
      restoreInFlight = false;
    }
  }

  async function ensureBackupBeforeBatch() {
    if (!restoreEnabled()) return;
    if (restoreMode() === 'file') {
      if (!localStorage.getItem('skinfoge_restore_png')) {
        log('File restore mode but no PNG stored');
        notify('SkinForge: выбери PNG для возврата скина в панели', 'icon-ban');
        return;
      }
      backupDone = true;
      log('File restore armed');
      return;
    }
    if (backupDone) return;
    try {
      await doBackup();
    } catch (e) {
      log('Auto-backup failed (bake продолжается):', e.message || e);
      // не блокируем запекание
    }
  }

  function isMineSkinUrl(url) {
    if (!url) return false;
    const u = String(url);
    return u.includes('/mineskin/') || u.includes('api.mineskin.org') || u.includes('mineskin.org/v2/');
  }

  function rewriteUrl(url) {
    try {
      const parsed = new URL(url, location.href);
      let path = parsed.pathname + parsed.search;
      path = path.replace(/^\/mineskin/, '');
      if (!path.startsWith('/v2/')) {
        const idx = path.indexOf('/v2/');
        if (idx >= 0) path = path.slice(idx);
      }
      return getApiBase() + path;
    } catch {
      return url;
    }
  }

  function mergeHeaders(initHeaders, extra) {
    const h = new Headers(initHeaders || {});
    Object.entries(extra).forEach(([k, v]) => { if (v) h.set(k, v); });
    return h;
  }

  // Кэш ответов job (serverless: GET может попасть на другой инстанс без job)
  const jobResultCache = new Map();

  function jsonResponse(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  async function sleep(ms) {
    await new Promise((r) => setTimeout(r, ms));
  }

  async function fetchSkinForge(target, init, retries) {
    let lastErr;
    const n = retries == null ? 4 : retries;
    for (let i = 1; i <= n; i++) {
      try {
        return await originalFetch(target, init);
      } catch (e) {
        lastErr = e;
        if (e && e.name === 'AbortError') throw e;
        log('fetch retry', i, '/', n, e.message || e);
        if (i < n) await sleep(400 * i);
      }
    }
    throw lastErr || new Error('Failed to fetch');
  }

  window.fetch = async function skinfogeFetch(input, init) {
    const rawUrl = typeof input === 'string' ? input : (input && input.url) ? input.url : String(input);
    const intercept = interceptEnabled() && isMineSkinUrl(rawUrl);

    if (!intercept) {
      return originalFetch(input, init);
    }

    try {
      const token = getToken();
      if (!token) {
        notify('SkinForge: укажи Session Token в панели плагина', 'icon-ban');
        return jsonResponse({
          success: false,
          errors: [{ message: 'SkinForge: no session token' }]
        }, 401);
      }

      let path = '';
      try {
        path = new URL(rawUrl, location.href).pathname.replace(/^\/mineskin/, '');
      } catch (_) {}

      const method = ((init && init.method) || 'GET').toUpperCase();
      const isPostQueue = method === 'POST' && /\/v2\/queue\/?$/.test(path);
      const jobIdMatch = path.match(/\/v2\/queue\/([a-f0-9]+)/i);
      const jobId = jobIdMatch ? jobIdMatch[1] : null;

      // GET job: отдать из кэша если сервер «забыл» job (другой serverless-инстанс)
      if (jobId && method === 'GET' && jobResultCache.has(jobId)) {
        const cached = jobResultCache.get(jobId);
        log('Cache hit job', jobId.slice(0, 8), cached.job && cached.job.status);
        if (cached.job && (cached.job.status === 'completed' || cached.job.status === 'failed')) {
          onJobFinished(cached.job.status);
        }
        return jsonResponse(cached, 200);
      }

      if (isPostQueue) {
        await ensureBackupBeforeBatch();
        onJobSubmitted();
      }

      const target = rewriteUrl(rawUrl);
      const headers = mergeHeaders(init && init.headers, {
        'User-Agent': 'BDEngine-SkinForge-Intercept/1.5',
        'X-Session-Token': token,
        Authorization: 'Bearer ' + token
      });
      for (const key of [...headers.keys()]) {
        if (/^mineskin/i.test(key)) headers.delete(key);
      }

      log('Redirect', rawUrl, '→', target);
      const res = await fetchSkinForge(target, { ...(init || {}), headers }, 4);

      if (res.status === 401) {
        notify('SkinForge: сессия истекла — войди снова на сайте и обнови token', 'icon-ban');
      }

      // кэш POST/GET тел с job
      try {
        const clone = res.clone();
        const j = await clone.json().catch(() => null);
        if (j && j.job && j.job.id) {
          const st = j.job.status;
          if (st === 'completed' || st === 'failed' || st === 'waiting' || st === 'processing') {
            jobResultCache.set(j.job.id, j);
            // лимит кэша
            if (jobResultCache.size > 500) {
              const first = jobResultCache.keys().next().value;
              jobResultCache.delete(first);
            }
          }
          if (st === 'completed' || st === 'failed') {
            onJobFinished(st);
          }
        }
        // GET 404 Job not found → кэш
        if (jobId && (res.status === 404 || res.status === 400) && jobResultCache.has(jobId)) {
          const cached = jobResultCache.get(jobId);
          log('Server lost job, using cache', jobId.slice(0, 8));
          if (cached.job && (cached.job.status === 'completed' || cached.job.status === 'failed')) {
            onJobFinished(cached.job.status);
          }
          return jsonResponse(cached, 200);
        }
      } catch (_) {}

      return res;
    } catch (e) {
      log('intercept error', e);
      // НЕ fallback на mineskin.org — будет 400 без их ключа
      if (e && e.name === 'AbortError') {
        return jsonResponse({
          success: false,
          job: { status: 'failed' },
          errors: [{ message: 'aborted' }]
        }, 499);
      }
      return jsonResponse({
        success: false,
        job: { status: 'failed' },
        errors: [{ message: 'SkinForge network error: ' + (e && e.message ? e.message : String(e)) }]
      }, 503);
    }
  };

  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__sfUrl = url;
    if (interceptEnabled() && isMineSkinUrl(url)) {
      return XO.call(this, method, rewriteUrl(url), ...rest);
    }
    return XO.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (interceptEnabled() && isMineSkinUrl(this.__sfUrl)) {
      try {
        const token = getToken();
        if (token) {
          this.setRequestHeader('X-Session-Token', token);
          this.setRequestHeader('Authorization', 'Bearer ' + token);
        }
      } catch (_) {}
    }
    return XS.call(this, body);
  };

  async function validateTokenField(tokenInput, statusNode) {
    const token = (tokenInput.value || '').trim();
    if (!token) {
      statusNode.textContent = 'Токен не указан';
      statusNode.style.color = '#64748b';
      return;
    }
    statusNode.textContent = 'Проверка токена…';
    statusNode.style.color = '#94a3b8';
    try {
      const url = getApiBase() + '/v1/auth/me';
      const r = await originalFetch(url, {
        headers: {
          'User-Agent': 'BDEngine-SkinForge-Plugin/1.4',
          'X-Session-Token': token,
          Authorization: 'Bearer ' + token
        }
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.success && j.user) {
        statusNode.textContent = '✓ Токен действителен · ' + (j.user.username || 'OK');
        statusNode.style.color = '#4ade80';
      } else if (r.status === 401) {
        statusNode.textContent = '✗ Токен недействителен — войди снова на сайте SkinForge';
        statusNode.style.color = '#f87171';
      } else {
        statusNode.textContent = '✗ Ошибка: ' + (j.error || ('HTTP ' + r.status));
        statusNode.style.color = '#f87171';
      }
    } catch (e) {
      statusNode.textContent = '✗ API недоступен: ' + e.message;
      statusNode.style.color = '#f87171';
    }
  }

  function scheduleTokenCheck(tokenInput, statusNode) {
    if (tokenCheckTimer) clearTimeout(tokenCheckTimer);
    statusNode.textContent = 'Проверка токена…';
    statusNode.style.color = '#94a3b8';
    tokenCheckTimer = setTimeout(() => validateTokenField(tokenInput, statusNode), 450);
  }

  async function queueSkin({ file, variant }) {
    if (!getToken()) throw new Error('Укажи Session Token');
    await ensureBackupBeforeBatch();
    onJobSubmitted();
    const body = new FormData();
    body.append('file', file, file.name || 'skin.png');
    body.append('variant', variant || 'classic');
    const res = await apiFetch('/v2/queue', { method: 'POST', body });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && res.status !== 202) {
      throw new Error(json.errors?.[0]?.message || json.error || 'HTTP ' + res.status);
    }
    const jobId = json.job?.id || json.job?.uuid;
    if (!jobId) throw new Error('Нет job id');
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const pr = await apiFetch('/v2/queue/' + jobId);
      const pj = await pr.json();
      const st = pj.job?.status;
      setStatus('Статус: ' + st + ' (' + (i + 1) + 's)');
      if (st === 'completed') {
        onJobFinished('completed');
        const value = pj.skin?.texture?.data?.value || pj.data?.texture?.value;
        const signature = pj.skin?.texture?.data?.signature || pj.data?.texture?.signature;
        if (!value) throw new Error('Нет texture value');
        return { value, signature };
      }
      if (st === 'failed') {
        onJobFinished('failed');
        throw new Error(pj.error || pj.errors?.[0]?.message || 'Job failed');
      }
    }
    throw new Error('Таймаут');
  }

  function buildUI(container) {
    const cfg = loadCfg();
    const restoreOn = cfg.restore !== false;
    const mode = cfg.restoreMode === 'file' ? 'file' : 'auto';
    const site = getSiteUrl();

    container.innerHTML = `
      <div style="padding:12px;font-family:system-ui,sans-serif;color:#e2e8f0;box-sizing:border-box;height:100%;overflow:auto">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start">
          <div>
            <div style="font-size:12px;font-weight:600;margin:0 0 6px;color:#e2e8f0">Подключение</div>
            <p style="font-size:10px;color:#94a3b8;margin:0 0 8px;line-height:1.35">
              Войди на сайте SkinForge и скопируй Session Token из кабинета.
            </p>
            <a id="sf-site-link" href="${escapeHTML(safeHref(site))}" target="_blank" rel="noopener noreferrer"
              style="display:inline-block;margin:0 0 10px;padding:6px 10px;border-radius:6px;background:#0f766e;color:#fff;text-decoration:none;font-size:11px">
              Открыть SkinForge → вход и токен
            </a>
            <div id="sf-api-label" style="font-size:10px;color:#64748b;margin:0 0 8px;word-break:break-all"></div>
            <label style="font-size:10px;color:#94a3b8">Session Token</label>
            <div style="display:flex;gap:4px;margin:2px 0 4px">
              <input id="sf-token" type="password" autocomplete="off" value="" placeholder="токен из кабинета"
                style="flex:1;min-width:0;padding:6px 8px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font-size:12px" />
              <button type="button" id="sf-token-toggle" title="Показать/скрыть"
                style="padding:6px 8px;border-radius:6px;border:0;background:#334155;color:#fff;cursor:pointer;font-size:11px">👁</button>
              <button type="button" id="sf-paste-token" title="Вставить"
                style="padding:6px 8px;border-radius:6px;border:0;background:#475569;color:#fff;cursor:pointer;font-size:11px">📋</button>
            </div>
            <div id="sf-token-status" style="font-size:10px;margin:0 0 8px;color:#64748b">Токен не проверен</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" id="sf-test"
                style="padding:6px 10px;border-radius:6px;border:0;background:#1d4ed8;color:#fff;cursor:pointer;font-size:11px">Проверить связь</button>
              <button type="button" id="sf-save"
                style="padding:6px 10px;border-radius:6px;border:0;background:#334155;color:#fff;cursor:pointer;font-size:11px">Сохранить</button>
              <button type="button" id="sf-restore-now"
                style="padding:6px 10px;border-radius:6px;border:0;background:#b45309;color:#fff;cursor:pointer;font-size:11px">Вернуть скин сейчас</button>
            </div>
          </div>

          <div>
            <div style="font-size:12px;font-weight:600;margin:0 0 6px;color:#e2e8f0">Опции</div>
            <label style="display:flex;gap:6px;align-items:flex-start;font-size:11px;margin:0 0 8px;cursor:pointer;line-height:1.3">
              <input id="sf-intercept" type="checkbox" ${cfg.intercept !== false ? 'checked' : ''} style="margin-top:2px" />
              <span><b>Перехват MineSkin</b><br><span style="color:#94a3b8;font-size:10px">Bake в редакторе → SkinForge</span></span>
            </label>
            <label style="display:flex;gap:6px;align-items:flex-start;font-size:11px;margin:0 0 6px;cursor:pointer;line-height:1.3">
              <input id="sf-restore" type="checkbox" ${restoreOn ? 'checked' : ''} style="margin-top:2px" />
              <span><b>Сохранить оригинальный скин</b><br><span style="color:#94a3b8;font-size:10px">Вернуть вид аккаунта после пачки</span></span>
            </label>
            <div id="sf-restore-box" style="${restoreOn ? '' : 'display:none;'}margin:0 0 10px;padding:8px;border-radius:6px;border:1px solid #1e293b;background:#020617">
              <label style="display:flex;gap:6px;font-size:11px;margin:0 0 4px;cursor:pointer">
                <input type="radio" name="sf-rmode" value="auto" ${mode === 'auto' ? 'checked' : ''} />
                <span>Авто — текущий скин с аккаунта</span>
              </label>
              <label style="display:flex;gap:6px;font-size:11px;margin:0 0 6px;cursor:pointer">
                <input type="radio" name="sf-rmode" value="file" ${mode === 'file' ? 'checked' : ''} />
                <span>Свой PNG</span>
              </label>
              <div id="sf-file-wrap" style="${mode === 'file' ? '' : 'display:none;'}">
                <input id="sf-restore-file" type="file" accept="image/png" style="width:100%;font-size:11px;color:#cbd5e1" />
              </div>
            </div>
            <div style="font-size:12px;font-weight:600;margin:0 0 4px;color:#e2e8f0">Ручной bake</div>
            <select id="sf-variant" style="width:100%;margin:0 0 6px;padding:5px 6px;border-radius:6px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;font-size:11px">
              <option value="classic">classic</option>
              <option value="slim">slim</option>
            </select>
            <input id="sf-file" type="file" accept="image/png" style="width:100%;margin:0 0 6px;font-size:11px;color:#cbd5e1" />
            <button type="button" id="sf-bake"
              style="padding:6px 10px;border-radius:6px;border:0;background:#16a34a;color:#fff;cursor:pointer;font-size:11px">Bake PNG</button>
          </div>
        </div>
        <div id="sf-status" style="margin-top:10px;font-size:11px;color:#94a3b8">Готово</div>
        <div id="sf-result" style="margin-top:4px;font-size:10px;word-break:break-all;color:#86efac;max-height:48px;overflow:auto"></div>
      </div>
    `;

    statusEl = container.querySelector('#sf-status');
    const resultEl = container.querySelector('#sf-result');
    const tokenInput = container.querySelector('#sf-token');
    const tokenStatus = container.querySelector('#sf-token-status');
    // значения из storage/API — только через value/textContent, не через innerHTML
    const apiLabel = container.querySelector('#sf-api-label');
    if (apiLabel) apiLabel.textContent = 'API: ' + getApiBase();
    if (tokenInput) tokenInput.value = String(cfg.token || '');
    const restoreCb = container.querySelector('#sf-restore');
    const restoreBox = container.querySelector('#sf-restore-box');
    const fileWrap = container.querySelector('#sf-file-wrap');

    function syncRestore() {
      const on = restoreCb.checked;
      restoreBox.style.display = on ? '' : 'none';
      const m = container.querySelector('input[name="sf-rmode"]:checked')?.value || 'auto';
      fileWrap.style.display = on && m === 'file' ? '' : 'none';
    }
    restoreCb.addEventListener('change', syncRestore);
    container.querySelectorAll('input[name="sf-rmode"]').forEach((el) => el.addEventListener('change', syncRestore));

    const persist = () => {
      saveCfg({
        token: container.querySelector('#sf-token').value.trim(),
        intercept: container.querySelector('#sf-intercept').checked,
        restore: restoreCb.checked,
        restoreMode: container.querySelector('input[name="sf-rmode"]:checked')?.value || 'auto',
        restoreVariant: container.querySelector('#sf-variant').value
      });
    };

    async function pasteInto(input) {
      try {
        const text = await navigator.clipboard.readText();
        if (!text) throw new Error('empty');
        input.value = text.trim();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        setStatus('Вставлено из буфера');
      } catch {
        const text = window.prompt('Вставь текст:', '');
        if (text != null) {
          input.value = text.trim();
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }
    container.querySelector('#sf-paste-token').onclick = () => pasteInto(tokenInput);
    container.querySelector('#sf-token-toggle').onclick = () => {
      tokenInput.type = tokenInput.type === 'password' ? 'text' : 'password';
    };

    tokenInput.addEventListener('input', () => scheduleTokenCheck(tokenInput, tokenStatus));
    tokenInput.addEventListener('change', () => scheduleTokenCheck(tokenInput, tokenStatus));
    if ((tokenInput.value || '').trim()) scheduleTokenCheck(tokenInput, tokenStatus);

    container.querySelector('#sf-restore-file')?.addEventListener('change', (ev) => {
      const f = ev.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        localStorage.setItem('skinfoge_restore_png', String(reader.result).split(',')[1] || '');
        setStatus('PNG для восстановления: ' + f.name);
      };
      reader.readAsDataURL(f);
    });

    container.querySelector('#sf-save').onclick = () => {
      persist();
      setStatus('Настройки сохранены');
      notify('SkinForge: настройки сохранены', 'icon-save');
      validateTokenField(tokenInput, tokenStatus);
    };

    container.querySelector('#sf-restore-now').onclick = async () => {
      try {
        persist();
        backupDone = true; // force allow
        activeJobs = 0;
        await maybeRestore('manual');
      } catch (e) {
        setStatus('Restore: ' + e.message);
      }
    };

    container.querySelector('#sf-test').onclick = async () => {
      try {
        persist();
        const r = await originalFetch(getApiBase() + '/health');
        const j = await r.json();
        setStatus(r.ok ? 'API доступен ✓' : 'HTTP ' + r.status);
      } catch (e) {
        setStatus('Нет связи: ' + e.message);
      }
    };

    container.querySelector('#sf-bake').onclick = async () => {
      try {
        persist();
        const file = container.querySelector('#sf-file').files[0];
        if (!file) throw new Error('Выбери PNG');
        setStatus('Запекание…');
        resultEl.textContent = '';
        const out = await queueSkin({ file, variant: container.querySelector('#sf-variant').value });
        resultEl.textContent = (out.value || '').slice(0, 100) + '…';
        try {
          await navigator.clipboard.writeText(out.value);
          setStatus('Готово — value в буфере');
        } catch {
          setStatus('Готово');
        }
      } catch (e) {
        setStatus('Ошибка: ' + e.message);
      }
    };
  }

 
  function openWindow() {
    try {
      const win = editorAPI.createWindow(
        t('title', 'SkinForge'),
        NS,
        'icon-user',
        620,
        380,
        520,
        320
      );
      if (win?.container) {
        buildUI(win.container);
        return;
      }
    } catch (e) {
      log('createWindow', e);
    }
    try {
      const modal = editorAPI.createModalWindow(t('title', 'SkinForge'));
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
      log('Dock OK API=', API_BASE);
    } catch (e) {
      log('dock error', e);
    }
  });

  window.__skinfogeOpen = openWindow;
  log('Plugin v1.5.2 loaded', API_BASE);
})();
