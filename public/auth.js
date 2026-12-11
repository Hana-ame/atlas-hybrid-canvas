(() => {
  'use strict';

  const statusEl = document.getElementById('status');
  const formEl = document.getElementById('auth-form');
  const keyInput = document.getElementById('key-input');
  const pwInput = document.getElementById('pw-input');
  const submitBtn = document.getElementById('submit-btn');
  const logoutBtn = document.getElementById('logout-btn');

  function setStatus(text, kind) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = 'status' + (kind ? ' ' + kind : '');
  }

  function sanitizeNextPath(raw) {
    const val = String(raw || '').trim();
    if (!val || !val.startsWith('/') || val.startsWith('//')) return '/';
    return val;
  }

  function parseAndScrubHash() {
    const rawHash = window.location.hash ? window.location.hash.slice(1) : '';
    if (!rawHash) {
      return { key: '', password: '', next: '/' };
    }

    // 立即抹除地址栏与历史记录中的 #key，防止残留
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      window.location.hash = '';
    }

    if (!rawHash.includes('=')) {
      return { key: decodeURIComponent(rawHash).trim(), password: '', next: '/' };
    }

    const params = new URLSearchParams(rawHash);
    return {
      key: String(params.get('key') || '').trim(),
      password: String(params.get('password') || '').trim(),
      next: sanitizeNextPath(params.get('next')),
    };
  }

  async function exchangeCredentials(key, password, nextPath) {
    if (!key && !password) {
      setStatus('请输入成员/保存密钥或访问口令', 'err');
      return;
    }
    if (submitBtn) submitBtn.disabled = true;
    setStatus('正在兑换专属 HttpOnly Cookie...', '');

    try {
      const resp = await fetch('/api/auth/key-exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          ...(key ? { key } : {}),
          ...(password ? { password } : {}),
        }),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.ok) {
        setStatus((data && data.error) || `兑换失败 (HTTP ${resp.status})`, 'err');
        return;
      }
      if (keyInput) keyInput.value = '';
      if (pwInput) pwInput.value = '';
      const who = data.memberId ? `${data.name || data.memberId} (${data.role})` : data.role || 'member';
      setStatus(`已为 ${who} 写入专属 HttpOnly Cookie，正在跳转...`, 'ok');
      window.setTimeout(() => {
        window.location.replace(sanitizeNextPath(nextPath));
      }, 260);
    } catch {
      setStatus('网络请求失败，请确认 Atlas 后端已启动', 'err');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function refreshStatus() {
    try {
      const resp = await fetch('/api/auth/status', { credentials: 'same-origin' });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.ok) return;
      if (data.noAuth) {
        setStatus('当前后端处于 ATLAS_NO_AUTH 无门禁模式', 'ok');
      } else if (data.hasMemberCookie) {
        const roomLabel = Array.isArray(data.rooms) && data.rooms.length > 0 ? data.rooms.join(', ') : '无';
        setStatus(`当前成员：${data.name || data.memberId}（${data.role}）｜授权房间：${roomLabel}`, 'ok');
      } else if (data.hasSaveCookie && data.hasSessionCookie) {
        setStatus('当前浏览器已持有管理员保存与会话 HttpOnly Cookie', 'ok');
      } else if (data.hasSaveCookie) {
        setStatus('当前浏览器已持有管理员保存 HttpOnly Cookie', 'ok');
      } else if (data.hasSessionCookie) {
        setStatus('当前浏览器已持有会话 Cookie（未兑换成员/保存密钥）', '');
      } else if (data.publicReadOnly) {
        setStatus('当前为公开只读游客模式（可浏览画布与 Git Proxy 互动，不可运行脚本）', '');
      }
    } catch {
      // ignore offline status probe
    }
  }

  const hashPayload = parseAndScrubHash();

  if (formEl) {
    formEl.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const key = keyInput ? keyInput.value.trim() : '';
      const pw = pwInput ? pwInput.value.trim() : '';
      void exchangeCredentials(key, pw, hashPayload.next);
    });
  }

  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      logoutBtn.disabled = true;
      try {
        const resp = await fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'same-origin',
        });
        if (resp.ok) {
          setStatus('已清除当前成员/管理员 HttpOnly Cookie 凭证', 'ok');
        } else {
          setStatus(`清除失败 (HTTP ${resp.status})`, 'err');
        }
      } catch {
        setStatus('清除请求失败', 'err');
      } finally {
        logoutBtn.disabled = false;
      }
    });
  }

  if (hashPayload.key || hashPayload.password) {
    void exchangeCredentials(hashPayload.key, hashPayload.password, hashPayload.next);
  } else {
    void refreshStatus();
  }
})();
