(() => {
  const SUPABASE_URL = 'https://abpvncfdcdojvmnqbvpx.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_GDucIorPZ-AKzM3XEvp8AA_18W-vitq';
  const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/malt-storage`;

  const app = document.querySelector('[data-app]');
  const locked = document.querySelector('[data-locked]');
  const account = document.querySelector('[data-account]');
  const list = document.querySelector('[data-list]');
  const empty = document.querySelector('[data-empty]');
  const usageEl = document.querySelector('[data-usage]');
  const meter = document.querySelector('[data-meter]');
  const meterBar = document.querySelector('[data-meter-bar]');
  const statusEl = document.querySelector('[data-status]');
  const fileInput = document.querySelector('[data-file-input]');
  const drop = document.querySelector('[data-drop]');
  const uploadTop = document.querySelector('[data-upload-top]');
  const uploadButtons = [...document.querySelectorAll('[data-upload-open]')];

  if (!app || !locked || !window.supabase?.createClient) return;

  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });

  let session = null;
  let quota = 5 * 1024 ** 3;
  let files = [];
  let busy = false;

  function formatBytes(n) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    if (!n) return '0 B';
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
    const value = n / 1024 ** i;
    const shown = i === 0 || value >= 10 ? Math.round(value) : value.toFixed(1);
    return `${shown} ${units[i]}`;
  }

  function setStatus(message, kind = 'info') {
    statusEl.textContent = message || '';
    statusEl.hidden = !message;
    statusEl.dataset.kind = kind;
  }

  function setBusy(next) {
    busy = next;
    for (const button of uploadButtons) button.disabled = next;
    document.body.dataset.busy = next ? 'true' : 'false';
  }

  function showLocked() {
    session = null;
    app.hidden = true;
    locked.hidden = false;
    account.hidden = true;
    if (uploadTop) uploadTop.hidden = true;
    setBusy(false);
  }

  function showSignedIn(next) {
    session = next;
    app.hidden = false;
    locked.hidden = true;
    account.hidden = false;
    account.textContent = `Signed in as ${next.user.email?.split('@')[0] || 'malt'}`;
    if (uploadTop) uploadTop.hidden = false;
    setBusy(false);
  }

  async function api(action, payload = {}, mayRefresh = true) {
    const { data: { session: current } } = await client.auth.getSession();
    if (!current) {
      showLocked();
      const error = new Error('Log in to use your files.');
      error.signedOut = true;
      throw error;
    }
    session = current;

    const res = await fetch(FUNCTION_URL, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        authorization: `Bearer ${current.access_token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json().catch(() => ({}));

    if (res.status === 401 && mayRefresh) {
      const { data: { session: refreshed } } = await client.auth.refreshSession();
      if (refreshed) return api(action, payload, false);
    }
    if (res.status === 401) {
      // Drop a session the server no longer accepts so the rest of the site
      // agrees that this browser is logged out.
      await client.auth.signOut({ scope: 'local' }).catch(() => {});
      showLocked();
      const error = new Error(data.error || 'Log in to use your files.');
      error.signedOut = true;
      throw error;
    }
    if (!res.ok) throw new Error(data.error || `Storage request failed (${res.status}).`);
    return data;
  }

  function paintMeter(usage) {
    const total = quota || 1;
    const percent = Math.min(100, (usage / total) * 100);
    usageEl.textContent = `${formatBytes(usage)} used`;
    meter.style.width = `${percent.toFixed(2)}%`;
    meter.dataset.high = percent >= 90 ? 'true' : 'false';
    meterBar.setAttribute('aria-valuenow', String(Math.round(percent)));
  }

  function paintFiles() {
    list.replaceChildren();
    empty.hidden = files.length !== 0;

    for (const file of files) {
      const row = document.createElement('article');
      row.className = 'file-row';

      const meta = document.createElement('div');
      meta.className = 'file-meta';
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = file.name;
      const sub = document.createElement('span');
      sub.className = 'file-sub';
      const date = file.lastModified ? new Date(file.lastModified).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
      sub.textContent = [formatBytes(file.size), date].filter(Boolean).join(' · ');
      meta.append(name, sub);

      const actions = document.createElement('div');
      actions.className = 'file-actions';

      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'file-action';
      download.textContent = 'Download';
      download.addEventListener('click', () => void downloadFile(file.name, download));

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'file-action file-action-danger';
      remove.textContent = 'Delete';
      remove.addEventListener('click', () => void deleteFile(file.name, remove));

      actions.append(download, remove);
      row.append(meta, actions);
      list.append(row);
    }
  }

  async function refresh() {
    const data = await api('list');
    files = Array.isArray(data.files) ? data.files : [];
    quota = Number(data.quota) || quota;
    paintMeter(Number(data.usage) || 0);
    paintFiles();
  }

  async function downloadFile(name, button) {
    if (busy) return;
    button.disabled = true;
    try {
      setStatus(`Preparing ${name}…`);
      const { url } = await api('download', { name });

      // Stream to disk where the File System Access API exists; otherwise
      // open the presigned file in a new tab so the Files page is not lost.
      if (window.showSaveFilePicker) {
        try {
          const handle = await window.showSaveFilePicker({ suggestedName: name });
          const writable = await handle.createWritable();
          const response = await fetch(url);
          if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
          await response.body.pipeTo(writable);
          setStatus('');
          return;
        } catch (error) {
          if (error.name === 'AbortError') {
            setStatus('');
            return;
          }
        }
      }
      window.open(url, '_blank', 'noopener');
      setStatus('');
    } catch (error) {
      if (!error.signedOut) setStatus(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function deleteFile(name, button) {
    if (busy) return;
    if (!window.confirm(`Delete "${name}"?`)) return;
    button.disabled = true;
    try {
      setStatus(`Deleting ${name}…`);
      await api('delete', { name });
      await refresh();
      setStatus(`Deleted ${name}.`);
    } catch (error) {
      if (!error.signedOut) setStatus(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function putFile(file, signed, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', signed.url);
      xhr.setRequestHeader('Content-Type', signed.headers?.['content-type'] || file.type || 'application/octet-stream');
      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) onProgress(event.loaded / event.total);
      });
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(`Upload failed (${xhr.status}).`));
      });
      xhr.addEventListener('error', () => reject(new Error('Upload failed. Check your connection.')));
      xhr.addEventListener('abort', () => reject(new Error('Upload cancelled.')));
      xhr.send(file);
    });
  }

  async function uploadFiles(fileList) {
    if (busy) return;
    const uploads = [...fileList];
    if (!uploads.length) return;

    setBusy(true);
    try {
      for (const file of uploads) {
        if (file.size > quota) {
          setStatus(`${file.name} is larger than your 5 GB limit.`, 'error');
          continue;
        }
        setStatus(`Uploading ${file.name}…`);
        const signed = await api('upload', {
          name: file.name,
          size: file.size,
          type: file.type || 'application/octet-stream'
        });
        await putFile(file, signed, (fraction) => {
          setStatus(`Uploading ${file.name}… ${Math.round(fraction * 100)}%`);
        });
        const done = await api('complete', { name: file.name });
        quota = Number(done.quota) || quota;
        setStatus(`Uploaded ${file.name}.`);
        await refresh();
      }
    } catch (error) {
      if (!error.signedOut) setStatus(error.message, 'error');
    } finally {
      setBusy(false);
      fileInput.value = '';
    }
  }

  for (const button of uploadButtons) {
    button.addEventListener('click', () => fileInput.click());
  }

  fileInput.addEventListener('change', () => void uploadFiles(fileInput.files));

  if (drop) {
    drop.addEventListener('dragover', (event) => {
      event.preventDefault();
      drop.dataset.over = 'true';
    });
    drop.addEventListener('dragleave', () => {
      delete drop.dataset.over;
    });
    drop.addEventListener('drop', (event) => {
      event.preventDefault();
      delete drop.dataset.over;
      void uploadFiles(event.dataTransfer?.files || []);
    });
  }

  client.auth.onAuthStateChange((_event, next) => {
    if (!next) showLocked();
    else if (!session) {
      showSignedIn(next);
      void refresh().catch((error) => {
        if (!error.signedOut) setStatus(error.message, 'error');
      });
    }
  });

  (async () => {
    const { data: { session: current } } = await client.auth.getSession();
    if (!current) {
      showLocked();
      return;
    }
    showSignedIn(current);
    try {
      await refresh();
    } catch (error) {
      if (!error.signedOut) setStatus(error.message, 'error');
    }
  })();
})();
