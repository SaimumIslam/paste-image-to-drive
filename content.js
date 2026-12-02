// Paste Image to Drive — Ctrl/Cmd+V an image in a Google Drive folder to upload it there.
// Works by handing the pasted file to Drive's own drag-and-drop uploader,
// so it lands in whatever folder is currently open. No OAuth/API setup needed.
(() => {
  if (window.__drivePasteImageLoaded) return;
  window.__drivePasteImageLoaded = true;

  // Quiet by default. Enable step-by-step logs from the Drive console with:
  //   localStorage.pasteToDriveDebug = '1'   (then reload)
  let DEBUG = false;
  try { DEBUG = localStorage.getItem('pasteToDriveDebug') === '1'; } catch {}
  const LOG = (...a) => { if (DEBUG) console.log('[Paste Image to Drive]', ...a); };
  const WARN = (...a) => console.warn('[Paste Image to Drive]', ...a);

  const EXT = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif',
    'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
  };

  const isEditable = (el) =>
    !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

  const inFolderView = () => /\/drive\//.test(location.pathname);

  const stamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
           `${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
  };

  function imagesFrom(cd) {
    const out = [];
    for (const item of cd?.items || []) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) out.push(f);
      }
    }
    return out;
  }

  // Screenshots come in as "image.png" — give them a useful, unique name.
  // Real files copied from the file manager keep their own name.
  const usedNames = new Set();
  function named(files) {
    const ts = stamp();
    return files.map((f) => {
      if (f.name && !/^image\.\w+$/i.test(f.name)) return f;
      const ext = EXT[f.type] || 'png';
      let name = `Pasted image ${ts}.${ext}`;
      for (let n = 2; usedNames.has(name); n++) name = `Pasted image ${ts} (${n}).${ext}`;
      usedNames.add(name);
      return new File([f], name, { type: f.type, lastModified: Date.now() });
    });
  }

  // ---- Upload via Drive's own "New > File upload" flow ----------------------
  // Drive ignores synthetic drop events, so instead we open its upload menu and
  // intercept the file picker it tries to open, handing it our files directly.
  // The upload then goes into the current folder exactly like a manual upload.

  let pending = null; // { files, fed } while an upload is being started

  function feed(input) {
    const p = pending;
    pending = null;
    const dt = new DataTransfer();
    p.files.forEach((f) => dt.items.add(f));
    input.files = dt.files;
    p.fed = true;
    // We are inside Drive's own click handler here. Firing "change" right away
    // re-enters Drive before its menu has finished closing, which leaves the
    // menu system stuck: "New" and the right-click menu stop opening. Let the
    // handler return first, like a real file picker would.
    // A real picker also takes focus away from the page and gives it back when
    // it closes. Drive appears to wait for that return before finishing its
    // upload panel; without it the last upload stays "Uploading" and the panel
    // blocks Drive's menus, right-click included.
    origDispatch.call(window, new FocusEvent('blur'));
    setTimeout(() => {
      // "change" only: Drive starts an upload for "input" too, so firing both
      // uploaded every image twice. The duplicate hit a name clash ("Keep as
      // separate file"), hung at "Starting upload..." and blocked the New menu.
      input.dispatchEvent(new Event('change', { bubbles: true }));
      origDispatch.call(window, new FocusEvent('focus'));
      origDispatch.call(document, new Event('visibilitychange'));
      LOG('handed files to Drive file input');
    }, 0);
  }

  const isFileInput = (el) => el instanceof HTMLInputElement && el.type === 'file';

  // Patched at document_start, before Drive's code loads.
  const origClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (...a) {
    if (pending && isFileInput(this)) return feed(this);
    return origClick.apply(this, a);
  };
  const origPicker = HTMLInputElement.prototype.showPicker;
  if (origPicker) {
    HTMLInputElement.prototype.showPicker = function (...a) {
      if (pending && isFileInput(this)) return feed(this);
      return origPicker.apply(this, a);
    };
  }
  const origDispatch = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function (ev) {
    if (pending && ev?.type === 'click' && isFileInput(this)) { feed(this); return true; }
    return origDispatch.call(this, ev);
  };

  function fakeClick(el) {
    const r = el.getBoundingClientRect();
    const o = {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    for (const t of ['pointerover', 'mouseover', 'pointerdown', 'mousedown',
                     'pointerup', 'mouseup', 'click']) {
      const ev = t.startsWith('pointer')
        ? new PointerEvent(t, { ...o, pointerType: 'mouse', isPrimary: true })
        : new MouseEvent(t, o);
      origDispatch.call(el, ev);
    }
  }

  // Closed menus can stay in the DOM, hidden by visibility/opacity, and still
  // have layout boxes. Treating those as open would break every later upload.
  const visible = (el) => !!el && el.getClientRects().length > 0 &&
    (el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true);

  function findNewButton() {
    const direct = document.querySelector(
      '[guidedhelpid="new_menu_button"], [aria-label="New"], [data-tooltip="New"]'
    );
    if (visible(direct)) return direct;
    return [...document.querySelectorAll('button, [role="button"]')].find((b) => {
      if (!visible(b)) return false;
      const label = (b.getAttribute('aria-label') || '').trim();
      const text = (b.innerText || b.textContent || '').trim();
      return /^new$/i.test(label) || /^new$/i.test(text);
    });
  }

  function findUploadItem() {
    const items = [...document.querySelectorAll('[role="menuitem"]')].filter(visible);
    return items.find((i) => /file\s*upload|upload\s*file/i.test(i.textContent || '')) ||
           items.find((i) => /upload/i.test(i.textContent || '') && !/folder/i.test(i.textContent || ''));
  }

  const waitFor = (fn, ms) => new Promise((res) => {
    const t0 = Date.now();
    (function tick() {
      const v = fn();
      if (v || Date.now() - t0 > ms) return res(v || null);
      setTimeout(tick, 50);
    })();
  });

  function escape() {
    const target = document.activeElement || document.body;
    for (const type of ['keydown', 'keyup']) {
      origDispatch.call(target,
        new KeyboardEvent(type, { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true }));
    }
  }

  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

  // One pass through the menu. Returns what went wrong, or null on success.
  async function attempt(job, reopen) {
    // Menu may already be open; otherwise wait for Drive to render "New".
    if (reopen || !findUploadItem()) {
      const btn = await waitFor(findNewButton, 3000);
      if (!btn) return '"New" button not found';
      if (job.fed) return null;
      fakeClick(btn);
    }
    const item = await waitFor(findUploadItem, 3000);
    if (!item) return '"File upload" menu item not found';
    if (job.fed) return null;
    fakeClick(item);
    return (await waitFor(() => job.fed, 3000)) ? null : 'timed out waiting for Drive file input';
  }

  // Drive's upload panel. While it shows an upload starting or in progress,
  // Drive won't take a new one: "New" stops opening and the next upload hangs.
  const BUSY = /starting upload|uploading|preparing/i;

  // Returns the busy panel's text (for logging), or null when Drive is idle.
  function driveBusy() {
    const panel = [...document.querySelectorAll('[role="dialog"], [role="region"], [aria-modal="true"]')]
      .filter(visible)
      .find((d) => BUSY.test(d.textContent || ''));
    return panel ? (panel.textContent || '').trim().slice(0, 120) : null;
  }

  async function upload(files) {
    const busyText = driveBusy();
    if (busyText) {
      WARN('waiting for Drive to finish the current upload; panel says:', busyText);
      status(`Waiting for Drive to finish the previous upload…${waiting()}`);
      const idle = await waitFor(() => !driveBusy(), 15000);
      if (!idle) WARN('Drive still looks busy after 15s, uploading anyway');
      await sleep(500);
    }
    const job = { files, fed: false };
    pending = job;
    try {
      // Second pass closes whatever is open and starts again from "New".
      for (const reopen of [false, true]) {
        const error = await attempt(job, reopen);
        if (job.fed) return true;
        WARN(error);
        escape();
        await sleep(600);
        if (job.fed) return true;
      }
      return false;
    } finally {
      pending = null; // never leave later pastes blocked
    }
  }

  // One status pill, reused, so messages replace each other instead of
  // stacking. status() stays up while uploads run; toast() fades.
  let pill = null;
  let pillTimer = 0;

  function status(msg, fade = false) {
    if (!document.body) return;
    if (!pill) {
      pill = document.createElement('div');
      Object.assign(pill.style, {
        position: 'fixed', bottom: '24px', left: '50%', transform: 'translateX(-50%)',
        background: '#202124', color: '#fff', padding: '10px 18px', borderRadius: '8px',
        font: '14px/1.4 system-ui, sans-serif', zIndex: 2147483647, maxWidth: '80vw',
        boxShadow: '0 4px 12px rgba(0,0,0,.3)', transition: 'opacity .3s',
      });
    }
    if (!pill.isConnected) document.body.appendChild(pill);
    pill.textContent = msg;
    pill.style.opacity = '1';
    clearTimeout(pillTimer);
    if (fade) {
      pillTimer = setTimeout(() => {
        pill.style.opacity = '0';
        pillTimer = setTimeout(() => pill.remove(), 300);
      }, 2600);
    }
  }

  const toast = (msg) => status(msg, true);

  // ---- Queue: only one trip through Drive's menu can run at a time ----------
  const queue = []; // { file, path }
  let busy = false;

  const describe = (files) => (files.length === 1 ? files[0].name : `${files.length} images`);
  const waiting = () => (queue.length ? ` · ${queue.length} waiting` : '');

  function handle(images, via) {
    const files = named(images);
    const path = location.pathname; // folder the user pasted into
    queue.push(...files.map((file) => ({ file, path })));
    LOG(`queued ${files.length} file(s) via ${via}:`, files.map((f) => f.name));
    if (busy) status(`Queued ${describe(files)}${waiting()}`);
    else drain();
  }

  // Images already handed to Drive since page load, as "folder|content hash".
  const uploaded = new Set();

  async function hashOf(file) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (err) {
      WARN('could not hash image, skipping duplicate check:', err);
      return null; // upload it rather than lose it
    }
  }

  async function drain() {
    busy = true;
    try {
      while (queue.length) {
        // Everything waiting goes in one batch. Drive uploads into the folder
        // that is open now, so skip anything pasted into a different one.
        const batch = queue.splice(0);
        const hashes = await Promise.all(batch.map((q) => hashOf(q.file)));
        const files = [];
        const keys = new Set(); // new in this batch
        let moved = 0;
        let duplicates = 0;
        batch.forEach(({ file, path }, i) => {
          if (path !== location.pathname) return moved++;
          const key = hashes[i] && `${path}|${hashes[i]}`;
          if (key && (uploaded.has(key) || keys.has(key))) return duplicates++;
          if (key) keys.add(key);
          files.push(file);
        });

        const notes = []; // one toast per batch, so messages don't cover each other
        if (duplicates) {
          LOG(`skipped ${duplicates} duplicate(s)`);
          notes.push(`Skipped ${duplicates} already uploaded image(s)`);
        }
        if (moved) {
          WARN(`folder changed, ${moved} queued file(s) not uploaded`);
          notes.push(`Folder changed: ${moved} image(s) not uploaded. Paste again.`);
        }
        if (files.length) {
          status(`Uploading ${describe(files)}…${waiting()}`);
          if (findUploadItem()) { escape(); await sleep(400); } // stale open menu
          const ok = await upload(files);
          if (ok) keys.forEach((k) => uploaded.add(k)); // failed ones can be pasted again
          notes.push(ok
            ? `Uploading ${describe(files)}`
            : `Couldn’t start the upload of ${describe(files)}. Paste again.`);
        }
        const summary = notes.join(' · ') + waiting();
        if (queue.length) status(summary); else toast(summary);
        if (queue.length) await sleep(1500); // let Drive's menu close and start the upload
      }
    } finally {
      busy = false;
    }
  }

  // 1) Normal path: the browser's paste event.
  let pasteCount = 0;
  window.addEventListener('paste', (e) => {
    pasteCount++;
    if (!inFolderView() || isEditable(document.activeElement)) return;
    const images = imagesFrom(e.clipboardData);
    if (!images.length) {
      LOG('paste: clipboard has no image, types =', [...(e.clipboardData?.types || [])]);
      return; // let Drive handle its own paste
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    handle(images, 'paste event');
  }, true);

  // 2) Fallback: Drive swallows Ctrl/Cmd+V for its own file copy/paste, which
  //    stops the paste event from firing. If no paste event follows the keypress,
  //    read the clipboard directly (Chrome asks once for clipboard permission).
  window.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    if ((e.key || '').toLowerCase() !== 'v') return;
    if (!inFolderView() || isEditable(document.activeElement)) return;
    if (e.repeat) return e.preventDefault(); // held keys must not flood the queue
    const before = pasteCount;
    setTimeout(() => { if (pasteCount === before) readClipboardFallback(); }, 150);
  }, true);

  async function readClipboardFallback() {
    LOG('no paste event (Drive blocked it), reading clipboard directly');
    if (!navigator.clipboard?.read) return WARN('Clipboard API unavailable');
    try {
      const items = await navigator.clipboard.read();
      const images = [];
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        images.push(new File([blob], `image.${EXT[type] || 'png'}`, { type }));
      }
      if (images.length) handle(images, 'clipboard API');
      else LOG('clipboard has no image');
    } catch (err) {
      WARN('clipboard read failed:', err);
      toast('Allow clipboard access for drive.google.com to paste images');
    }
  }

  LOG('loaded');
})();
