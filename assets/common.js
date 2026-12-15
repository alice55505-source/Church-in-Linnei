async function registerSW() {
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('/sw.js'); } catch (e) {}
  }
}

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - base64.length % 4) % 4);
  const base64safe = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64safe);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

async function enablePushNotifications() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    toast('此瀏覽器不支援推播通知', true);
    return false;
  }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('未取得通知權限', true); return false; }
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api('/api/push/vapid-public-key');
    if (!key) { toast('系統尚未設定推播金鑰（VAPID_PUBLIC_KEY）', true); return false; }
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
    }
    await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
    toast('已啟用提醒通知');
    return true;
  } catch (e) {
    toast(e.message || '啟用通知失敗', true);
    return false;
  }
}

async function api(path, options = {}) {
  const opts = Object.assign({ credentials: 'include' }, options);
  if (opts.body && typeof opts.body !== 'string' && !(opts.body instanceof FormData)) {
    opts.body = JSON.stringify(opts.body);
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  }
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) {
    const err = new Error((data && data.error) || `錯誤 (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function fmtMoney(n) {
  n = Number(n) || 0;
  return 'NT$ ' + Math.round(n).toLocaleString();
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function thisMonthStr() {
  return new Date().toISOString().slice(0, 7);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 刪除類操作用：需手動輸入「刪除」兩個字才視為確認，避免誤按
function confirmDelete(message) {
  const input = prompt((message || '確定要刪除嗎？此動作無法復原。') + '\n\n請輸入「刪除」兩個字以確認：');
  return input === '刪除';
}

function toast(msg, isError) {
  let el = document.getElementById('__toast');
  if (!el) {
    el = document.createElement('div');
    el.id = '__toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:999;padding:12px 20px;border-radius:12px;font-weight:700;font-size:17px;color:#fff;transition:opacity .2s;max-width:90vw;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,.15);';
    document.body.appendChild(el);
  }
  el.style.background = isError ? '#dc2626' : '#059669';
  el.textContent = msg;
  el.style.opacity = '1';
  clearTimeout(el.__t);
  el.__t = setTimeout(() => { el.style.opacity = '0'; }, 2600);
}

function makeSignaturePad(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#1e293b';
  let drawing = false, hasDrawn = false, last = null;

  // 畫布底色填白，避免存出透明背景的 PNG，在深色底的預覽視窗變成一片全黑
  function fillWhite() {
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  fillWhite();

  function pos(e) {
    const rect = canvas.getBoundingClientRect();
    const t = e.touches ? e.touches[0] : e;
    return {
      x: (t.clientX - rect.left) * (canvas.width / rect.width),
      y: (t.clientY - rect.top) * (canvas.height / rect.height)
    };
  }
  function start(e) { e.preventDefault(); drawing = true; last = pos(e); }
  function move(e) {
    if (!drawing) return;
    e.preventDefault();
    const p = pos(e);
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    last = p;
    hasDrawn = true;
  }
  function end() { drawing = false; }

  canvas.addEventListener('mousedown', start);
  canvas.addEventListener('mousemove', move);
  canvas.addEventListener('mouseup', end);
  canvas.addEventListener('mouseleave', end);
  canvas.addEventListener('touchstart', start, { passive: false });
  canvas.addEventListener('touchmove', move, { passive: false });
  canvas.addEventListener('touchend', end);

  return {
    clear() { ctx.clearRect(0, 0, canvas.width, canvas.height); fillWhite(); hasDrawn = false; },
    isEmpty() { return !hasDrawn; },
    getDataURL() { return canvas.toDataURL('image/png'); }
  };
}

// 手機拍照常常是好幾 MB 甚至超過 10MB，上傳慢、容易被伺服器擋掉或逾時，
// 看起來就像按了沒反應。上傳前先縮圖壓縮，體積通常可以降到幾百 KB。
// 某些瀏覽器（尤其部分手機 WebView）在圖片格式無法解碼時，canvas.toBlob
// 或 <img> 的 onload/onerror 可能都不會觸發，導致整個流程卡住不動、沒有
// 任何錯誤訊息。所以整段壓縮都包在時限內，超過時間就直接放棄壓縮、
// 改用原始檔案上傳，不讓使用者卡在「按了沒反應」。
async function compressImageFile(file, maxDim = 1600, quality = 0.8) {
  if (!file.type || !file.type.startsWith('image/') || file.type === 'image/gif') return file;
  const compress = (async () => {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('讀取圖片失敗'));
      reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('圖片格式無法讀取'));
      im.src = dataUrl;
    });
    const { width, height } = img;
    if (width <= maxDim && height <= maxDim && file.size <= 1.5 * 1024 * 1024) return file;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('壓縮失敗')), 'image/jpeg', quality);
    });
    if (blob.size >= file.size) return file;
    return new File([blob], (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  })();
  const timeout = new Promise(resolve => setTimeout(() => resolve(file), 8000));
  try {
    return await Promise.race([compress, timeout]);
  } catch (e) {
    return file;
  }
}

async function uploadFile(file) {
  file = await compressImageFile(file);
  const fd = new FormData();
  fd.append('file', file);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);
  let res;
  try {
    res = await fetch('/api/upload', { method: 'POST', credentials: 'include', body: fd, signal: controller.signal });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('上傳逾時，請檢查網路後再試一次');
    throw new Error('上傳失敗，請檢查網路後再試一次');
  } finally {
    clearTimeout(timeoutId);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '上傳失敗');
  return data.key;
}

function fileUrl(key) {
  return key ? '/api/files/' + key : '';
}

// 點圖片放大預覽；支援雙指縮放、拖曳移動、雙擊放大，右上角 ✕ 關閉
// （頁面本身關閉了 user-scalable 避免誤縮放整頁，所以這裡要自己做手指縮放）
function openImagePreview(url) {
  if (!url) return;
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.85);z-index:600;display:flex;align-items:center;justify-content:center;padding:20px;overflow:hidden;touch-action:none;';
  overlay.innerHTML = `
    <img src="${url}" style="max-width:100%;max-height:100%;border-radius:12px;background:#fff;touch-action:none;user-select:none;-webkit-user-drag:none;">
    <button data-act="close" style="position:fixed;top:16px;right:16px;width:40px;height:40px;border-radius:999px;background:rgba(255,255,255,.9);color:#334155;font-weight:900;font-size:20px;border:none;">✕</button>
  `;
  document.body.appendChild(overlay);
  const img = overlay.querySelector('img');

  let scale = 1, originX = 0, originY = 0;
  let startDist = 0, startScale = 1;
  let dragging = false, lastX = 0, lastY = 0, moved = false;
  let lastTapAt = 0;

  function setTransform() {
    img.style.transform = `translate(${originX}px, ${originY}px) scale(${scale})`;
  }
  function resetZoom() { scale = 1; originX = 0; originY = 0; setTransform(); }
  function dist(touches) {
    return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  }

  img.addEventListener('touchstart', e => {
    moved = false;
    if (e.touches.length === 2) {
      startDist = dist(e.touches);
      startScale = scale;
    } else if (e.touches.length === 1) {
      dragging = true;
      lastX = e.touches[0].clientX;
      lastY = e.touches[0].clientY;
    }
  }, { passive: false });

  img.addEventListener('touchmove', e => {
    e.preventDefault();
    moved = true;
    if (e.touches.length === 2) {
      scale = Math.min(Math.max(startScale * (dist(e.touches) / startDist), 1), 5);
      setTransform();
    } else if (e.touches.length === 1 && dragging && scale > 1) {
      originX += e.touches[0].clientX - lastX;
      originY += e.touches[0].clientY - lastY;
      lastX = e.touches[0].clientX;
      lastY = e.touches[0].clientY;
      setTransform();
    }
  }, { passive: false });

  img.addEventListener('touchend', e => {
    dragging = false;
    if (e.touches.length > 0 || moved) return;
    const now = Date.now();
    if (now - lastTapAt < 300) {
      scale > 1 ? resetZoom() : (scale = 2, setTransform());
      lastTapAt = 0;
    } else {
      lastTapAt = now;
    }
  });

  overlay.addEventListener('click', e => {
    const act = e.target.getAttribute('data-act');
    if (act === 'close' || (e.target === overlay && scale <= 1)) overlay.remove();
  });
}

// 簡易簽名對話框；resolve(dataURL) 或使用者取消則 resolve(null)
// 防止手誤連點造成多個簽名框疊在一起（疊起來時按「取消」只會關掉最上面那個，
// 看起來像按不掉）：同時間只允許一個簽名框存在。
let __signatureOverlayOpen = false;
function askForSignature(title) {
  document.querySelectorAll('[data-sig-overlay]').forEach(el => el.remove());
  if (__signatureOverlayOpen) return Promise.resolve(null);
  __signatureOverlayOpen = true;
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.dataset.sigOverlay = '1';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:500;display:flex;align-items:flex-end;justify-content:center;';
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:20px 20px 0 0;width:100%;max-width:480px;padding:20px;">
        <h3 style="font-weight:900;font-size:18px;color:#334155;margin-bottom:10px;">${esc(title || '請簽名')}</h3>
        <canvas width="440" height="180" style="width:100%;height:180px;background:#f8fafc;border:1.5px dashed #cbd5e1;border-radius:12px;touch-action:none;"></canvas>
        <div style="display:flex;gap:8px;margin-top:12px;">
          <button data-act="clear" style="flex:1;padding:12px;border-radius:10px;background:#f1f5f9;color:#475569;font-weight:800;font-size:16px;border:none;">清除</button>
          <button data-act="cancel" style="flex:1;padding:12px;border-radius:10px;background:#f1f5f9;color:#475569;font-weight:800;font-size:16px;border:none;">取消</button>
          <button data-act="ok" style="flex:2;padding:12px;border-radius:10px;background:#4f46e5;color:#fff;font-weight:800;font-size:16px;border:none;">確認簽名</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const canvas = overlay.querySelector('canvas');
    const pad = makeSignaturePad(canvas);
    function close(value) {
      overlay.remove();
      __signatureOverlayOpen = false;
      resolve(value);
    }
    overlay.querySelector('[data-act="clear"]').addEventListener('click', () => pad.clear());
    overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => close(null));
    overlay.querySelector('[data-act="ok"]').addEventListener('click', () => {
      if (pad.isEmpty()) { toast('請先簽名', true); return; }
      close(pad.getDataURL());
    });
  });
}
