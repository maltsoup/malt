/*
 * Native web mods for the Geometry Dash Malt port.
 *
 * This is not a .geode loader. The .geode format is a Windows x64 DLL and
 * cannot run in this WASM build. The mods here are JavaScript ports that use
 * the page's own hooks: the Web Audio bridge, the network layer, the frame
 * loop and the WASM import/instance boundary.
 *
 * Shipped mods:
 *   - Jukebox: custom MP3 library in IndexedDB, replaces Newgrounds song
 *     downloads by song ID.
 *   - QoLMod: Auto Retry, game speed, FPS / attempt readout.
 *
 * Nothing here reads or forwards account passwords, gjp2 or session tokens.
 */
(function () {
  'use strict';
  if (window.GDMods) return;

  var VERSION = '1.2.0';
  var SETTINGS_KEY = 'gdmods.settings.v1';
  var RECENT_KEY = 'gdmods.jukebox.recent.v1';
  var DB_NAME = 'gdmods';
  var DB_VERSION = 1;

  /* ------------------------------------------------------------------ */
  /* Settings                                                           */
  /* ------------------------------------------------------------------ */

  function defaults() {
    return {
      jukebox: { enabled: true, global: null, map: {} },
      qol: { enabled: true, autoRetry: false, retryDelay: 600, speed: 1, overlay: false }
    };
  }

  function clampNumber(value, min, max, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function mergeSettings(raw) {
    var out = defaults();
    if (!raw || typeof raw !== 'object') return out;
    var j = raw.jukebox;
    var q = raw.qol;
    if (j && typeof j === 'object') {
      out.jukebox.enabled = j.enabled !== false;
      if (j.map && typeof j.map === 'object') {
        for (var key in j.map) {
          if (!Object.prototype.hasOwnProperty.call(j.map, key)) continue;
          if (!/^\d{1,12}$/.test(key)) continue;
          if (typeof j.map[key] === 'string') out.jukebox.map[key] = j.map[key];
        }
      }
      if (typeof j.global === 'string' || j.global === null) out.jukebox.global = j.global;
    }
    if (q && typeof q === 'object') {
      out.qol.enabled = q.enabled !== false;
      out.qol.autoRetry = q.autoRetry === true;
      out.qol.retryDelay = Math.round(clampNumber(q.retryDelay, 150, 2000, 600));
      out.qol.speed = Math.round(clampNumber(q.speed, 0.5, 3, 1) * 10) / 10;
      out.qol.overlay = q.overlay === true;
    }
    return out;
  }

  function readSettings() {
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      return mergeSettings(raw ? JSON.parse(raw) : null);
    } catch (e) {
      return defaults();
    }
  }

  var settings = readSettings();
  var saveTimer = null;

  function saveSettings() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      } catch (e) {
        setStatus('Could not save mod settings: ' + e.message, true);
      }
    }, 150);
  }

  function cloneSettings() {
    return JSON.parse(JSON.stringify(settings));
  }

  /* ------------------------------------------------------------------ */
  /* Small event bus                                                    */
  /* ------------------------------------------------------------------ */

  var listeners = Object.create(null);

  function on(name, fn) {
    if (typeof fn !== 'function') return function () {};
    (listeners[name] || (listeners[name] = [])).push(fn);
    return function () { off(name, fn); };
  }

  function off(name, fn) {
    var list = listeners[name];
    if (!list) return;
    var index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  }

  function emit(name, data) {
    var list = listeners[name];
    if (!list || !list.length) return;
    list.slice().forEach(function (fn) {
      try { fn(data); }
      catch (e) { console.error('[gdmods] listener failed', e); }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Sound tracking                                                     */
  /* ------------------------------------------------------------------ */

  var soundNames = new WeakMap();

  function baseSoundName(name) {
    return String(name || '').replace(/^.*[\\/]/, '').toLowerCase();
  }

  function soundNameForBuffer(buffer) {
    if (!buffer) return '';
    var cached = soundNames.get(buffer);
    if (cached !== undefined) return cached;
    var name = '';
    try {
      var audio = window.Module && window.Module.__gdAudio;
      var sounds = audio && audio.sounds;
      if (sounds) {
        var ids = Object.keys(sounds);
        for (var i = 0; i < ids.length; i++) {
          var sound = sounds[ids[i]];
          if (sound && sound.buf === buffer && typeof sound.name === 'string') {
            name = baseSoundName(sound.name);
            break;
          }
        }
      }
    } catch (e) {}
    soundNames.set(buffer, name);
    return name;
  }

  (function installSoundHook() {
    var proto = window.AudioBufferSourceNode && window.AudioBufferSourceNode.prototype;
    if (!proto || typeof proto.start !== 'function' || proto.start.__gdModsHook) return;
    var original = proto.start;
    function wrapped() {
      try {
        var name = soundNameForBuffer(this.buffer);
        if (name) emit('sound', { name: name, source: this });
      } catch (e) {}
      return original.apply(this, arguments);
    }
    wrapped.__gdModsHook = true;
    proto.start = wrapped;
  })();

  /* ------------------------------------------------------------------ */
  /* Jukebox storage (metadata and blobs are separate stores)           */
  /* ------------------------------------------------------------------ */

  var dbPromise = null;
  var songs = [];
  var songById = Object.create(null);
  var songsLoaded = false;
  var libraryError = '';
  var selectedSongId = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var request;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        reject(e);
        return;
      }
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
      };
      request.onsuccess = function () {
        var db = request.result;
        db.onversionchange = function () {
          try { db.close(); } catch (e) {}
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = function () { reject(request.error || new Error('IndexedDB is unavailable.')); };
      request.onblocked = function () { reject(new Error('IndexedDB is blocked by another tab.')); };
    }).catch(function (error) {
      dbPromise = null;
      throw error;
    });
    return dbPromise;
  }

  function requestResult(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('IndexedDB request failed.')); };
    });
  }

  function transactionDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = tx.onabort = function () { reject(tx.error || new Error('IndexedDB transaction failed.')); };
    });
  }

  function newSongId() {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function toArrayBuffer(value) {
    if (value instanceof ArrayBuffer) return value;
    if (value && value.buffer instanceof ArrayBuffer) {
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    }
    throw new Error('Unsupported data.');
  }

  function refreshSongs() {
    return openDb().then(function (db) {
      var tx = db.transaction('songs', 'readonly');
      return requestResult(tx.objectStore('songs').getAll());
    }).then(function (all) {
      songs = (all || []).slice().sort(function (a, b) {
        return (b.added || 0) - (a.added || 0);
      });
      songById = Object.create(null);
      songs.forEach(function (song) { songById[song.id] = song; });
      if (selectedSongId && !songById[selectedSongId]) selectedSongId = null;
      songsLoaded = true;
      libraryError = '';
      renderLibrary();
      return songs;
    }).catch(function (error) {
      songsLoaded = true;
      libraryError = error && error.message ? error.message : String(error);
      renderLibrary();
      throw error;
    });
  }

  function addSongBytes(bytes, meta) {
    bytes = toArrayBuffer(bytes);
    meta = meta || {};
    if (!bytes.byteLength) return Promise.reject(new Error('The file is empty.'));
    if (bytes.byteLength > 64 * 1024 * 1024) return Promise.reject(new Error('Songs must be 64 MB or smaller.'));
    var tags = parseId3(bytes);
    var filename = String(meta.filename || 'song.mp3').replace(/^.*[\\/]/, '').slice(0, 120);
    var name = String(meta.name || tags.title || filename.replace(/\.[^.]+$/, '') || 'Custom song').trim();
    var artist = String(meta.artist || tags.artist || '').trim();
    var record = {
      id: newSongId(),
      name: (name || 'Custom song').slice(0, 120),
      artist: artist.slice(0, 120),
      filename: filename || 'song.mp3',
      size: bytes.byteLength,
      added: Date.now()
    };
    return openDb().then(function (db) {
      var tx = db.transaction(['songs', 'blobs'], 'readwrite');
      tx.objectStore('songs').put(record);
      tx.objectStore('blobs').put({ id: record.id, bytes: bytes });
      return transactionDone(tx);
    }).then(function () {
      return refreshSongs();
    }).then(function () {
      return record.id;
    });
  }

  function getSongBytes(songId) {
    if (!songId) return Promise.resolve(null);
    return openDb().then(function (db) {
      var tx = db.transaction('blobs', 'readonly');
      return requestResult(tx.objectStore('blobs').get(songId));
    }).then(function (record) {
      return record && record.bytes && record.bytes.byteLength ? record.bytes : null;
    }).catch(function () {
      return null;
    });
  }

  function removeSong(songId) {
    return openDb().then(function (db) {
      var tx = db.transaction(['songs', 'blobs'], 'readwrite');
      tx.objectStore('songs').delete(songId);
      tx.objectStore('blobs').delete(songId);
      return transactionDone(tx);
    }).then(function () {
      var map = settings.jukebox.map;
      for (var id in map) {
        if (Object.prototype.hasOwnProperty.call(map, id) && map[id] === songId) delete map[id];
      }
      if (settings.jukebox.global === songId) settings.jukebox.global = null;
      if (selectedSongId === songId) selectedSongId = null;
      saveSettings();
      return refreshSongs();
    }).then(function () {
      renderDetail();
      renderRecent();
    });
  }

  /* ------------------------------------------------------------------ */
  /* ID3 tags (best effort, never required)                             */
  /* ------------------------------------------------------------------ */

  function decodeTagText(bytes) {
    if (!bytes || !bytes.length) return '';
    var encoding = bytes[0];
    var body = bytes.subarray(1);
    var decoder;
    try {
      if (encoding === 1) {
        if (body.length >= 2 && body[0] === 0xff && body[1] === 0xfe) {
          decoder = new TextDecoder('utf-16le');
          body = body.subarray(2);
        } else if (body.length >= 2 && body[0] === 0xfe && body[1] === 0xff) {
          decoder = new TextDecoder('utf-16be');
          body = body.subarray(2);
        } else {
          decoder = new TextDecoder('utf-16le');
        }
      } else if (encoding === 2) {
        decoder = new TextDecoder('utf-16be');
      } else if (encoding === 3) {
        decoder = new TextDecoder('utf-8');
      } else {
        decoder = new TextDecoder('iso-8859-1');
      }
      return decoder.decode(body).replace(/\0+$/g, '').replace(/^\uFEFF/, '').trim();
    } catch (e) {
      return '';
    }
  }

  function parseId3(buffer) {
    var out = {};
    try {
      var bytes = new Uint8Array(buffer);
      if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
        var size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) |
                   ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
        var pos = 10;
        var flags = bytes[5];
        if (flags & 0x40 && pos + 4 <= bytes.length) {
          var extSize = ((bytes[pos] & 0x7f) << 21) | ((bytes[pos + 1] & 0x7f) << 14) |
                        ((bytes[pos + 2] & 0x7f) << 7) | (bytes[pos + 3] & 0x7f);
          pos += 4 + extSize;
        }
        var end = Math.min(bytes.length, 10 + size);
        while (pos + 10 <= end) {
          var id = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
          if (!/^[A-Z0-9]{4}$/.test(id)) break;
          var frameSize = (bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) |
                          (bytes[pos + 6] << 8) | bytes[pos + 7];
          if (frameSize <= 0 || frameSize > 16 * 1024 * 1024) break;
          var start = pos + 10;
          if (start + frameSize > bytes.length) break;
          if (id === 'TIT2' && !out.title) out.title = decodeTagText(bytes.subarray(start, start + frameSize));
          else if (id === 'TPE1' && !out.artist) out.artist = decodeTagText(bytes.subarray(start, start + frameSize));
          pos = start + frameSize;
        }
      }
      if ((!out.title || !out.artist) && bytes.length >= 128) {
        var tag = bytes.subarray(bytes.length - 128, bytes.length - 125);
        if (tag[0] === 0x54 && tag[1] === 0x41 && tag[2] === 0x47) {
          var latin = new TextDecoder('iso-8859-1');
          if (!out.title) out.title = latin.decode(bytes.subarray(bytes.length - 125, bytes.length - 95)).replace(/\0+.*$/, '').trim();
          if (!out.artist) out.artist = latin.decode(bytes.subarray(bytes.length - 95, bytes.length - 65)).replace(/\0+.*$/, '').trim();
        }
      }
    } catch (e) {}
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Recent Newgrounds song requests                                    */
  /* ------------------------------------------------------------------ */

  function readRecent() {
    try {
      var parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(function (item) {
        return item && /^\d{1,12}$/.test(String(item.id));
      }).map(function (item) {
        return { id: String(item.id), t: Number(item.t) || 0 };
      }).slice(0, 8);
    } catch (e) {
      return [];
    }
  }

  var recentIds = readRecent();

  function writeRecent() {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentIds)); } catch (e) {}
  }

  function noteRecent(id) {
    if (id == null) return;
    var key = String(id);
    if (!/^\d{1,12}$/.test(key)) return;
    recentIds = recentIds.filter(function (item) { return item.id !== key; });
    recentIds.unshift({ id: key, t: Date.now() });
    recentIds = recentIds.slice(0, 8);
    writeRecent();
    renderRecent();
  }

  /* ------------------------------------------------------------------ */
  /* Network interception                                               */
  /* ------------------------------------------------------------------ */

  function parseSongUrl(url) {
    var value = String(url || '');
    /* The game builds /__proxy?url=... itself for HTTP requests. Unwrap it
       so Jukebox sees the underlying Newgrounds URL before the page proxy. */
    var marker = '/__proxy?url=';
    var at = value.indexOf(marker);
    if (at >= 0) {
      try { value = decodeURIComponent(value.slice(at + marker.length)); }
      catch (e) { return null; }
    }
    if (!/newgrounds\.com|ngfiles\.com/i.test(value)) return null;
    var clean = value.split('#')[0].split('?')[0];
    var match = /\/audio\/download\/(\d{1,12})(?:\/|$)/i.exec(clean);
    if (!match) match = /\/(?:audio|audio-download)\.ngfiles\.com\/(?:.*\/)?(\d{1,12})(?:[_-][^/]*)?\.mp3$/i.exec(clean);
    if (!match) match = /\/(\d{1,12})(?:[_-][^/]*)?\.mp3$/i.exec(clean);
    if (!match) return null;
    return { id: Number(match[1]), url: value };
  }

  var nativeFetch = window.fetch;

  function makeAudioResponse(bytes) {
    var headers = { 'Content-Type': 'audio/mpeg' };
    try { headers['Content-Length'] = String(bytes.byteLength); } catch (e) {}
    return new Response(bytes, { status: 200, statusText: 'OK', headers: headers });
  }

  window.fetch = function (input, init) {
    try {
      var method = (init && init.method) || (input && input.method) || 'GET';
      if (String(method).toUpperCase() !== 'GET') return nativeFetch.apply(this, arguments);
      var url = typeof input === 'string' ? input : (input && input.url);
      var info = parseSongUrl(url);
      if (!info || !settings.jukebox.enabled) return nativeFetch.apply(this, arguments);
      noteRecent(info.id);
      var songId = settings.jukebox.global ||
        (Object.prototype.hasOwnProperty.call(settings.jukebox.map, String(info.id))
          ? settings.jukebox.map[String(info.id)]
          : null);
      if (!songId) return nativeFetch.apply(this, arguments);
      var self = this;
      var args = arguments;
      return getSongBytes(songId).then(function (bytes) {
        if (!bytes) return nativeFetch.apply(self, args);
        var record = songById[songId];
        var label = record ? record.name : 'custom song';
        setStatus('Jukebox replaced Newgrounds song ' + info.id + ' with ' + label + '.');
        showToast('Jukebox \u00b7 ' + label);
        return makeAudioResponse(bytes);
      }, function () {
        return nativeFetch.apply(self, args);
      });
    } catch (e) {
      return nativeFetch.apply(this, arguments);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Jukebox imports                                                    */
  /* ------------------------------------------------------------------ */

  function fetchSongUrl(url) {
    return nativeFetch(url, { mode: 'cors', credentials: 'omit', cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.arrayBuffer();
      })
      .catch(function (directError) {
        if (typeof window.__gdEpoxyFetch !== 'function') throw directError;
        return window.__gdEpoxyFetch(url, { method: 'GET' }).then(function (response) {
          if (!response || !response.ok) throw new Error('Could not download the song.');
          return response.arrayBuffer();
        });
      });
  }

  function filenameFromUrl(url) {
    try {
      var name = new URL(url).pathname.split('/').pop() || 'song.mp3';
      name = decodeURIComponent(name).replace(/[?#].*$/, '');
      if (!/\.mp3$/i.test(name)) name += '.mp3';
      return name;
    } catch (e) {
      return 'song.mp3';
    }
  }

  function importUrl(url) {
    url = String(url || '').trim();
    if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error('Enter an http(s) URL.'));
    setStatus('Downloading song\u2026');
    return fetchSongUrl(url).then(function (bytes) {
      return addSongBytes(bytes, { filename: filenameFromUrl(url) });
    }).then(function (id) {
      selectedSongId = id;
      setStatus('Imported ' + (songById[id] ? songById[id].name : 'song') + '.');
      renderDetail();
      return id;
    });
  }

  /* ------------------------------------------------------------------ */
  /* QoLMod: speedhack                                                  */
  /* ------------------------------------------------------------------ */

  var realNow = performance.now.bind(performance);
  var speedPatched = false;
  var speedValue = 1;
  var speedVirtualBase = 0;
  var speedRealBase = 0;

  function currentNow() {
    return speedPatched ? speedVirtualBase + (realNow() - speedRealBase) * speedValue : realNow();
  }

  function patchSpeed(value) {
    value = clampNumber(value, 0.5, 3, 1);
    // Anchor at the clock value the game has already seen, so changing the
    // multiplier never makes performance.now() jump backwards. Once patched,
    // keep the descriptor installed (at 1x it simply advances with real time)
    // instead of restoring the native function and rewinding the clock.
    var virtual = currentNow();
    speedVirtualBase = virtual;
    speedRealBase = realNow();
    speedValue = value;
    if (!speedPatched) {
      var descriptor = { configurable: true, enumerable: false, writable: true, value: function () {
        return speedVirtualBase + (realNow() - speedRealBase) * speedValue;
      } };
      try { Object.defineProperty(Performance.prototype, 'now', descriptor); } catch (e) { return; }
      speedPatched = true;
    }
  }

  function setSpeed(value) {
    value = Math.round(clampNumber(value, 0.5, 3, 1) * 10) / 10;
    settings.qol.speed = value;
    saveSettings();
    if (runtimeReady()) patchSpeed(settings.qol.enabled ? value : 1);
    syncQolControls();
  }

  function runtimeReady() {
    return !!window.__gdRuntimeReady;
  }

  /* ------------------------------------------------------------------ */
  /* QoLMod: auto retry and stats                                       */
  /* ------------------------------------------------------------------ */

  var levelActive = false;
  var retryTimer = null;
  var stats = { levelDeaths: 0, sessionDeaths: 0 };

  function tapSpace() {
    var init = { key: ' ', code: 'Space', keyCode: 32, which: 32, bubbles: true, cancelable: true };
    try { window.dispatchEvent(new KeyboardEvent('keydown', init)); } catch (e) {}
    setTimeout(function () {
      try { window.dispatchEvent(new KeyboardEvent('keyup', init)); } catch (e) {}
    }, 55);
  }

  function scheduleRetry() {
    if (retryTimer || !settings.qol.enabled || !settings.qol.autoRetry) return;
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (!settings.qol.enabled || !settings.qol.autoRetry) return;
      if (!(window.gdInLevel || levelActive) || window.gdLevelComplete) return;
      var audio = window.Module && window.Module.__gdAudio;
      var group = audio && audio.groups && audio.groups[1];
      if (group && group.paused === true) return;
      tapSpace();
    }, Math.max(0, Math.min(5000, Number(settings.qol.retryDelay) || 0)));
  }

  function updateStats() {
    var deaths = document.getElementById('gdModsDeaths');
    var attempt = document.getElementById('gdModsAttempt');
    if (deaths) deaths.textContent = String(stats.sessionDeaths);
    if (attempt) {
      attempt.textContent = (window.gdInLevel || levelActive || window.gdLevelComplete)
        ? String(stats.levelDeaths + 1)
        : '\u2013';
    }
    updateOverlayText();
  }

  on('sound', function (event) {
    var name = event && event.name;
    if (!name) return;
    if (name === 'playsound_01.ogg') {
      levelActive = true;
      stats.levelDeaths = 0;
      updateStats();
      stopPreview();
      return;
    }
    if (name === 'quitsound_01.ogg' || name === 'menuloop.mp3') {
      levelActive = false;
      updateStats();
      return;
    }
    if (name === 'endstart_02.ogg') {
      updateStats();
      return;
    }
    if (/^explode[_-]?.*\.ogg$/.test(name) && !window.gdLevelComplete) {
      if (!(window.gdInLevel || levelActive)) return;
      stats.levelDeaths += 1;
      stats.sessionDeaths += 1;
      updateStats();
      if (settings.qol.enabled && settings.qol.autoRetry) scheduleRetry();
    }
  });

  window.addEventListener('gd-inlevel', updateStats);
  window.addEventListener('gd-levelcomplete', updateStats);
  window.addEventListener('gd-levelcomplete-exit', updateStats);

  /* ------------------------------------------------------------------ */
  /* FPS / attempts overlay                                             */
  /* ------------------------------------------------------------------ */

  var overlayElement = null;
  var fpsFrames = 0;
  var fpsWindowStart = Date.now();
  var fpsValue = 0;

  function updateOverlayText() {
    if (!overlayElement) return;
    var text = fpsValue ? fpsValue + ' fps' : '-- fps';
    if (window.gdInLevel || levelActive) text += ' \u00b7 attempt ' + (stats.levelDeaths + 1);
    overlayElement.textContent = text;
    overlayElement.hidden = !settings.qol.enabled || !settings.qol.overlay;
  }

  function frameLoop() {
    fpsFrames += 1;
    var now = Date.now();
    if (now - fpsWindowStart >= 500) {
      fpsValue = Math.round(fpsFrames * 1000 / (now - fpsWindowStart));
      fpsFrames = 0;
      fpsWindowStart = now;
      updateOverlayText();
    }
    requestAnimationFrame(frameLoop);
  }

  (function startFrameLoop() {
    requestAnimationFrame(function () {
      fpsWindowStart = Date.now();
      fpsFrames = 0;
      requestAnimationFrame(frameLoop);
    });
  })();

  /* ------------------------------------------------------------------ */
  /* Native WASM access                                                 */
  /* ------------------------------------------------------------------ */

  var nativeState = { instance: null, module: null, imports: null };
  var importHooks = Object.create(null);
  var importWrapped = new WeakSet();
  var instanceListeners = [];
  var origInstantiate = WebAssembly.instantiate;

  function isGameImports(imports) {
    return !!(imports && imports.env &&
      (typeof imports.env.gd_http_start === 'function' || typeof imports.env.gd_js_audio === 'function'));
  }

  function wrapRegisteredImports(imports) {
    if (!imports || !imports.env || !isGameImports(imports)) return imports;
    if (importWrapped.has(imports)) return imports;
    importWrapped.add(imports);
    nativeState.imports = imports;
    Object.keys(importHooks).forEach(function (name) {
      var original = imports.env[name];
      var hook = importHooks[name];
      imports.env[name] = function () {
        var args = Array.prototype.slice.call(arguments);
        try {
          return hook(original, args);
        } catch (e) {
          if (typeof original === 'function') return original.apply(this, args);
          throw e;
        }
      };
    });
    return imports;
  }

  function captureInstance(result) {
    var instance = result && result.instance ? result.instance : result;
    if (!instance || !instance.exports || !instance.exports.memory) return;
    nativeState.instance = instance;
    var payload = {
      instance: instance,
      exports: instance.exports,
      table: instance.exports.__indirect_function_table || null
    };
    instanceListeners.splice(0).forEach(function (fn) {
      try { fn(payload); } catch (e) { console.error('[gdmods] instance listener failed', e); }
    });
    emit('wasm', payload);
  }

  WebAssembly.instantiate = function (source, imports) {
    var wrapped = wrapRegisteredImports(imports);
    var result = origInstantiate.call(this, source, wrapped);
    if (result && typeof result.then === 'function') {
      return result.then(function (value) {
        captureInstance(value);
        return value;
      });
    }
    captureInstance(result);
    return result;
  };

  function wrapImport(name, fn) {
    if (nativeState.instance) throw new Error('Imports are already linked; register hooks before the game loads.');
    if (typeof name !== 'string' || !name || typeof fn !== 'function') throw new Error('wrapImport(name, fn) needs a name and a function.');
    importHooks[name] = fn;
  }

  function onInstance(fn) {
    if (typeof fn !== 'function') return;
    if (nativeState.instance) {
      fn(nativeState.instance);
      return;
    }
    instanceListeners.push(fn);
  }

  /* ------------------------------------------------------------------ */
  /* Preview player                                                     */
  /* ------------------------------------------------------------------ */

  var preview = { audio: null, url: '', songId: null };

  function stopPreview() {
    if (preview.audio) {
      try { preview.audio.pause(); } catch (e) {}
      try { preview.audio.src = ''; } catch (e) {}
    }
    if (preview.url) {
      try { URL.revokeObjectURL(preview.url); } catch (e) {}
    }
    preview = { audio: null, url: '', songId: null };
    renderDetail();
  }

  function playPreview(song) {
    if (!song) return Promise.resolve();
    stopPreview();
    return getSongBytes(song.id).then(function (bytes) {
      if (!bytes) throw new Error('The song data is missing.');
      var url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      var audio = new Audio();
      audio.src = url;
      audio.volume = 0.85;
      audio.addEventListener('ended', function () { stopPreview(); });
      preview = { audio: audio, url: url, songId: song.id };
      renderDetail();
      setStatus('Previewing ' + song.name + '.');
      return audio.play().catch(function (error) {
        setStatus('Could not play the preview: ' + (error && error.message ? error.message : error), true);
      });
    }).catch(function (error) {
      setStatus(error.message || String(error), true);
    });
  }

  /* ------------------------------------------------------------------ */
  /* UI helpers                                                         */
  /* ------------------------------------------------------------------ */

  var panelElement = null;
  var statusTimer = null;
  var toastTimer = null;
  var lastFocus = null;

  function setStatus(text, isError) {
    var element = document.getElementById('gdModsStatus');
    if (!element) return;
    element.textContent = text || '';
    element.classList.toggle('is-error', !!isError);
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(function () {
      statusTimer = null;
      if (element.textContent === (text || '')) {
        element.textContent = '';
        element.classList.remove('is-error');
      }
    }, isError ? 9000 : 6000);
  }

  function showToast(text) {
    var toast = document.getElementById('gdModsToast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.add('is-open');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('is-open');
      toastTimer = null;
    }, 2800);
  }

  function formatSize(bytes) {
    bytes = Number(bytes) || 0;
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
    return bytes + ' B';
  }

  function mapKeysFor(songId) {
    var keys = [];
    var map = settings.jukebox.map;
    for (var id in map) {
      if (Object.prototype.hasOwnProperty.call(map, id) && map[id] === songId) keys.push(id);
    }
    keys.sort(function (a, b) { return Number(a) - Number(b); });
    return keys;
  }

  function selectedSong() {
    return selectedSongId ? songById[selectedSongId] : null;
  }

  function setSelectedSong(songId) {
    selectedSongId = songId;
    renderLibrary();
    renderDetail();
    setTimeout(function () {
      var detail = document.getElementById('gdModsDetail');
      if (detail) detail.scrollIntoView({ block: 'nearest' });
    }, 0);
  }

  function mapSong(ngId, songId) {
    var key = String(ngId == null ? '' : ngId).trim();
    if (!/^\d{1,12}$/.test(key)) {
      setStatus('Enter a numeric Newgrounds song ID.', true);
      return false;
    }
    if (!songId || !songById[songId]) {
      setStatus('Select a song first.', true);
      return false;
    }
    settings.jukebox.map[key] = songId;
    saveSettings();
    renderLibrary();
    renderDetail();
    setStatus('Song ' + key + ' now uses ' + songById[songId].name + '.');
    return true;
  }

  function unmapSong(ngId) {
    var key = String(ngId);
    if (Object.prototype.hasOwnProperty.call(settings.jukebox.map, key)) {
      delete settings.jukebox.map[key];
      saveSettings();
      renderLibrary();
      renderDetail();
      setStatus('Stopped replacing song ' + key + '.');
    }
  }

  function setGlobalSong(songId) {
    if (!songId || !songById[songId]) return;
    settings.jukebox.global = settings.jukebox.global === songId ? null : songId;
    saveSettings();
    renderLibrary();
    renderDetail();
    setStatus(settings.jukebox.global
      ? 'Every Newgrounds song will use ' + songById[songId].name + '.'
      : 'Stopped replacing every song.');
  }

  function renderLibrary() {
    if (panelElement) {
      renderModList();
      if (uiState.view === 'detail') renderDetailView();
    }
    var list = document.getElementById('gdModsList');
    if (!list) return;
    if (!songsLoaded) {
      list.textContent = 'Loading library\u2026';
      return;
    }
    if (libraryError) {
      list.textContent = 'Song library unavailable: ' + libraryError;
      return;
    }
    if (!songs.length) {
      list.textContent = 'No custom songs yet. Add an MP3 or import a URL.';
      list.className = 'gdModsList is-empty';
      return;
    }
    list.className = 'gdModsList';
    list.textContent = '';
    songs.forEach(function (song) {
      var card = document.createElement('div');
      card.className = 'gdModsSong' + (selectedSongId === song.id ? ' is-selected' : '');
      card.setAttribute('data-song-id', song.id);

      var main = document.createElement('div');
      main.className = 'gdModsSongMain';
      var title = document.createElement('div');
      title.className = 'gdModsSongName';
      title.textContent = song.name;
      var meta = document.createElement('div');
      meta.className = 'gdModsSongMeta';
      var bits = [];
      if (song.artist) bits.push(song.artist);
      bits.push(formatSize(song.size));
      bits.push(song.filename);
      var mapped = mapKeysFor(song.id);
      if (settings.jukebox.global === song.id) bits.push('ALL songs');
      if (mapped.length) bits.push('song ' + mapped.join(', '));
      else if (settings.jukebox.global !== song.id) bits.push('not mapped');
      meta.textContent = bits.join(' \u00b7 ');
      main.appendChild(title);
      main.appendChild(meta);

      var actions = document.createElement('div');
      actions.className = 'gdModsSongActions';
      var play = document.createElement('button');
      play.type = 'button';
      play.setAttribute('data-song-action', 'play');
      play.textContent = preview.songId === song.id ? 'Playing' : 'Play';
      var use = document.createElement('button');
      use.type = 'button';
      use.setAttribute('data-song-action', 'select');
      use.textContent = selectedSongId === song.id ? 'Selected' : 'Use';
      var del = document.createElement('button');
      del.type = 'button';
      del.setAttribute('data-song-action', 'delete');
      del.className = 'is-danger';
      del.textContent = 'Delete';
      actions.appendChild(play);
      actions.appendChild(use);
      actions.appendChild(del);

      card.appendChild(main);
      card.appendChild(actions);
      list.appendChild(card);
    });
  }

  /*
   * Native <input> and <textarea> elements are rendered through the page's
   * scrambled font pipeline on /gd/, while plain and contenteditable elements
   * are not. Mod text fields are therefore contenteditable divs that mimic
   * inputs. Values stay accessible through getTextFieldValue().
   */
  function getFieldOwnText(field) {
    if (!field) return '';
    var clone = field.cloneNode(true);
    var placeholder = clone.querySelector('.gdModsTextPlaceholder');
    if (placeholder) placeholder.remove();
    return clone.textContent || '';
  }

  function makeTextField(options) {
    var field = document.createElement('div');
    field.id = options.id;
    setupTextField(field, options);
    return field;
  }

  function setupTextField(field, options) {
    field.classList.add('gdModsTextInput');
    if (options.narrow) field.classList.add('is-narrow');
    field.setAttribute('contenteditable', 'plaintext-only');
    field.setAttribute('role', 'textbox');
    field.setAttribute('aria-label', options.ariaLabel || field.id);
    field.setAttribute('spellcheck', 'false');

    var placeholder = null;
    function updatePlaceholder() {
      var empty = !getFieldOwnText(field).trim();
      if (empty && document.activeElement !== field && options.placeholder) {
        if (!placeholder) {
          placeholder = document.createElement('span');
          placeholder.className = 'gdModsTextPlaceholder';
          placeholder.setAttribute('contenteditable', 'false');
          placeholder.setAttribute('aria-hidden', 'true');
          placeholder.textContent = options.placeholder;
          field.appendChild(placeholder);
        }
      } else if (placeholder) {
        placeholder.remove();
        placeholder = null;
      }
    }
    function clearPlaceholder() {
      if (!placeholder) return;
      placeholder.remove();
      placeholder = null;
    }

    if (options.numeric) {
      field.setAttribute('inputmode', 'numeric');
      field.addEventListener('input', function () {
        clearPlaceholder();
        var current = getFieldOwnText(field);
        var digits = current.replace(/\D+/g, '').slice(0, 12);
        if (current === digits) return;
        field.textContent = digits;
        var range = document.createRange();
        range.selectNodeContents(field);
        range.collapse(false);
        var selection = window.getSelection();
        if (selection) {
          selection.removeAllRanges();
          selection.addRange(range);
        }
        updatePlaceholder();
      });
    }
    field.addEventListener('focus', clearPlaceholder);
    field.addEventListener('blur', updatePlaceholder);
    field.addEventListener('input', updatePlaceholder);
    field.addEventListener('paste', function (event) {
      var clip = event.clipboardData || window.clipboardData;
      if (!clip) return;
      event.preventDefault();
      clearPlaceholder();
      var text = String(clip.getData('text') || '');
      if (options.numeric) text = text.replace(/\D+/g, '');
      document.execCommand('insertText', false, text);
    });
    updatePlaceholder();
    return field;
  }

  function getTextFieldValue(field) {
    return getFieldOwnText(field).trim();
  }

  function renderDetail() {
    var detail = document.getElementById('gdModsDetail');
    if (!detail) return;
    var song = selectedSong();
    detail.textContent = '';
    if (!song) {
      detail.className = 'gdModsDetail is-empty';
      detail.textContent = 'Select a song to map it to a Newgrounds song ID.';
      return;
    }
    detail.className = 'gdModsDetail';

    var head = document.createElement('div');
    head.className = 'gdModsDetailHead';
    var title = document.createElement('strong');
    title.textContent = song.name;
    var close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('data-detail-action', 'stop');
    close.textContent = preview.songId === song.id ? 'Stop preview' : 'Preview';
    head.appendChild(title);
    head.appendChild(close);
    detail.appendChild(head);

    var hint = document.createElement('p');
    hint.textContent = 'Map this song to a Newgrounds song ID. When the game downloads that ID, these MP3 bytes are used instead.';
    detail.appendChild(hint);

    var row = document.createElement('div');
    row.className = 'gdModsRow';
    var input = makeTextField({
      id: 'gdModsNgId',
      placeholder: recentIds.length ? String(recentIds[0].id) : '568699',
      ariaLabel: 'Newgrounds song ID',
      numeric: true,
      narrow: true
    });
    var mapButton = document.createElement('button');
    mapButton.type = 'button';
    mapButton.className = 'gdModsPrimary';
    mapButton.setAttribute('data-detail-action', 'map');
    mapButton.textContent = 'Map song ID';
    row.appendChild(input);
    row.appendChild(mapButton);
    detail.appendChild(row);

    var mapped = mapKeysFor(song.id);
    var chips = document.createElement('div');
    chips.className = 'gdModsChips';
    if (settings.jukebox.global === song.id) {
      var all = document.createElement('span');
      all.className = 'gdModsChip';
      all.textContent = 'ALL songs';
      chips.appendChild(all);
    }
    mapped.forEach(function (id) {
      var chip = document.createElement('span');
      chip.className = 'gdModsChip';
      var label = document.createElement('span');
      label.textContent = id;
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('data-detail-action', 'unmap');
      remove.setAttribute('data-ng-id', id);
      remove.setAttribute('aria-label', 'Stop replacing song ' + id);
      remove.textContent = '\u00d7';
      chip.appendChild(label);
      chip.appendChild(remove);
      chips.appendChild(chip);
    });
    if (!mapped.length && settings.jukebox.global !== song.id) {
      var none = document.createElement('span');
      none.className = 'gdModsMuted';
      none.textContent = 'No song IDs mapped yet.';
      chips.appendChild(none);
    }
    detail.appendChild(chips);

    var actions = document.createElement('div');
    actions.className = 'gdModsRow gdModsDetailActions';
    var globalButton = document.createElement('button');
    globalButton.type = 'button';
    globalButton.setAttribute('data-detail-action', 'global');
    globalButton.textContent = settings.jukebox.global === song.id
      ? 'Stop using for every song'
      : 'Use for every song';
    var deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'is-danger';
    deleteButton.setAttribute('data-detail-action', 'delete');
    deleteButton.textContent = 'Delete song';
    actions.appendChild(globalButton);
    actions.appendChild(deleteButton);
    detail.appendChild(actions);
  }

  function renderRecent() {
    var box = document.getElementById('gdModsRecent');
    if (!box) return;
    box.textContent = '';
    if (!recentIds.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    var label = document.createElement('span');
    label.className = 'gdModsRecentLabel';
    label.textContent = 'Song IDs seen:';
    box.appendChild(label);
    recentIds.forEach(function (item) {
      var button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-recent-id', item.id);
      button.textContent = item.id;
      button.title = 'Use this ID for the selected song';
      box.appendChild(button);
    });
  }

  function syncQolControls() {
    var auto = document.getElementById('gdModsAutoRetry');
    var delay = document.getElementById('gdModsRetryDelay');
    var delayValue = document.getElementById('gdModsRetryDelayVal');
    var speed = document.getElementById('gdModsSpeed');
    var speedValueLabel = document.getElementById('gdModsSpeedVal');
    var overlay = document.getElementById('gdModsOverlay');
    var enabled = document.getElementById('gdModsJukeboxEnabled');
    var qolEnabled = document.getElementById('gdModsQolEnabled');
    if (auto) auto.checked = settings.qol.autoRetry;
    if (delay) delay.value = String(settings.qol.retryDelay);
    if (delayValue) delayValue.textContent = settings.qol.retryDelay + ' ms';
    if (speed) speed.value = String(settings.qol.speed);
    if (speedValueLabel) speedValueLabel.textContent = settings.qol.speed.toFixed(1) + '\u00d7';
    if (overlay) overlay.checked = settings.qol.overlay;
    if (enabled) enabled.checked = settings.jukebox.enabled;
    if (qolEnabled) qolEnabled.checked = settings.qol.enabled !== false;
    updateOverlayText();
  }

  var ASSET_BASE = location.origin + '/gd/geode/';
  var uiState = {
    tab: 'download',
    query: '',
    sort: 'order',
    filter: 'all',
    view: 'browser',
    mod: null,
    detailTab: 'description',
    settingsMod: null
  };

  var ICONS = {
    star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2 2.9 6.2 6.8.9-5 4.8 1.3 6.8-6-3.3-6 3.3 1.3-6.8-5-4.8 6.8-.9z" fill="#ffd94a" stroke="#fff" stroke-width="1.4"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="#d4f6ff" stroke-width="2.6"/><path d="M12 7v6l4 2" fill="none" stroke="#d4f6ff" stroke-width="2.6" stroke-linecap="round"/></svg>',
    gem: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 21 9l-3 12H6L3 9z" fill="#65e82c" stroke="#0b4b06" stroke-width="1.4"/><path d="M3 9h18M12 2v19" fill="none" stroke="#b9ff8f" stroke-width="1.1" opacity=".7"/></svg>',
    note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l9-2v12" fill="none" stroke="#fff" stroke-width="2"/><circle cx="6.5" cy="18" r="3" fill="#fff"/><circle cx="15.5" cy="16" r="3" fill="#fff"/></svg>',
    sliders: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><circle cx="9" cy="7" r="2.6" fill="#fff"/><circle cx="15" cy="12" r="2.6" fill="#fff"/><circle cx="8" cy="17" r="2.6" fill="#fff"/></svg>',
    folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill="#ffd94a" stroke="#fff" stroke-width="1.4"/><path d="M3 10h18" stroke="#b8860b" stroke-width="1.5"/></svg>',
    sort: '<svg viewBox="0 0 24 24" width="25" height="25" aria-hidden="true"><path d="M8 3v15m0 0-4-4m4 4 4-4M16 21V6m0 0-4 4m4-4 4 4" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    filter: '<svg viewBox="0 0 24 24" width="25" height="25" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z" fill="#fff"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M5 5l14 14M19 5 5 19" stroke="#1a0b0b" stroke-width="3.2" stroke-linecap="round"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="25" height="25" aria-hidden="true"><path d="m15 4-8 8 8 8" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    gear: '<svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm9.4 4a7.6 7.6 0 0 1-.1 1.2l2 1.6-2 3.4-2.4-1a7.5 7.5 0 0 1-2 1.2l-.4 2.6h-4l-.4-2.6a7.5 7.5 0 0 1-2-1.2l-2.4 1-2-3.4 2-1.6A7.6 7.6 0 0 1 2.6 12c0-.4 0-.8.1-1.2l-2-1.6 2-3.4 2.4 1a7.5 7.5 0 0 1 2-1.2L7.5 3h4l.4 2.6a7.5 7.5 0 0 1 2 1.2l2.4-1 2 3.4-2 1.6c.1.4.1.8.1 1.2z" fill="#fff"/></svg>',
    chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v13H9l-5 4z" fill="#3b3742" stroke="#fff" stroke-width="1.5"/></svg>',
    changelog: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z" fill="#3b3742" stroke="#fff" stroke-width="1.5"/></svg>',
    tag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12 12 3h9v9l-9 9z" fill="none" stroke="#cfd3d6" stroke-width="2"/><circle cx="16.5" cy="7.5" r="1.6" fill="#cfd3d6"/></svg>',
    book: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H4zm16 0h-7a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h7z" fill="none" stroke="#cfd3d6" stroke-width="1.8"/></svg>',
    homepage: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11 12 3l9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" fill="none" stroke="#cfd3d6" stroke-width="2"/></svg>',
    github: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.8c-2.8.6-3.4-1.2-3.4-1.2-.4-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 0 1.6 1.1 1.6 1.1.9 1.6 2.4 1.1 3 .9.1-.7.4-1.1.6-1.4-2.3-.3-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.7 0 0 .8-.3 2.8 1a9.6 9.6 0 0 1 5 0c1.9-1.3 2.8-1 2.8-1 .5 1.4.2 2.4.1 2.7.6.7 1 1.6 1 2.7 0 3.9-2.3 4.7-4.6 5 .4.3.7.9.7 1.9v2.9c0 .3.2.6.7.5A10 10 0 0 0 12 2z" fill="#cfd3d6"/></svg>'
  };

  var MOD_INFO = {
    jukebox: {
      id: 'malt.jukebox',
      key: 'jukebox',
      name: 'Jukebox',
      author: 'MALT WEB PORT',
      short: 'Replace Newgrounds song downloads with your own MP3 library.',
      logo: 'jb',
      featured: true,
      order: 1,
      tags: [['AUDIO', 'p'], ['NEWGROUNDS', 'g'], ['MP3', 'b']],
      metric: function () { return (songs.length || 0) + ' SONGS'; },
      stats: function () {
        return [
          [ICONS.gem, 'SONGS', String(songs.length || 0)],
          [ICONS.sliders, 'REPLACEMENT', settings.jukebox.enabled ? 'ON' : 'OFF'],
          [ICONS.book, 'VERSION', 'v' + VERSION],
          [ICONS.tag, 'BUILT-IN', 'YES']
        ];
      },
      description: [
        '<h1>Jukebox</h1><hr>',
        '<p>Replaces Newgrounds song downloads with MP3 files from a library stored in this browser. Map a Newgrounds song ID to your file, or use one song for every download.</p>',
        '<h2>Usage</h2>',
        '<p>Open <b>Settings</b>, add MP3s, then select a song and map it to the Newgrounds ID you want to replace. When the game requests that ID, the mod supplies your bytes instead.</p>',
        '<p>Files never leave this device. Playback works in online levels, practice mode and the level editor.</p>',
        '<p class="gdGeodeNote">This is a native JavaScript port for the browser build. Windows .geode DLLs cannot run in the WASM game.</p>'
      ].join(''),
      changelog: [
        '<h1>Changelog</h1><hr>',
        '<h2>v1.2.0</h2><ul>',
        '<li>Rebuilt the mod menu in the Geode style.</li>',
        '<li>Added Installed, Featured, Download and Recent views with search.</li>',
        '<li>Mod details now show stats, tags and settings.</li>',
        '</ul>',
        '<h2>v1.1.0</h2><ul><li>Custom song mapping, previews and ID3 metadata.</li><li>Library stored in IndexedDB.</li></ul>',
        '<h2>v1.0.0</h2><ul><li>First web port of Jukebox.</li></ul>'
      ].join('')
    },
    qol: {
      id: 'malt.qolmod',
      key: 'qol',
      name: 'QoLMod',
      author: 'MALT WEB PORT',
      short: 'Auto Retry, a 0.5x-3x speed slider and an FPS / attempt overlay.',
      logo: 'qol',
      featured: false,
      order: 2,
      tags: [['GAMEPLAY', 'g'], ['AUTOMATION', 'p'], ['OVERLAY', 'b']],
      metric: function () { return '3 FEATURES'; },
      stats: function () {
        return [
          [ICONS.sliders, 'FEATURES', '3'],
          [ICONS.clock, 'SESSION DEATHS', String(stats.sessionDeaths)],
          [ICONS.book, 'VERSION', 'v' + VERSION],
          [ICONS.tag, 'BUILT-IN', 'YES']
        ];
      },
      description: [
        '<h1>QoLMod</h1><hr>',
        '<p>Small quality-of-life features ported natively to this browser build, using the page clock and the game event bridge.</p>',
        '<h2>Features</h2>',
        '<ul>',
        '<li><b>Auto Retry</b> restarts after the death animation, with a configurable delay.</li>',
        '<li><b>Game speed</b> scales the game clock from 0.5x to 3x.</li>',
        '<li><b>FPS and attempts</b> shows a compact readout during play.</li>',
        '</ul>',
        '<p>Open <b>Settings</b> to enable the features and adjust the delay or speed.</p>',
        '<p class="gdGeodeNote">This is a native JavaScript port for the browser build. Windows .geode DLLs cannot run in the WASM game.</p>'
      ].join(''),
      changelog: [
        '<h1>Changelog</h1><hr>',
        '<h2>v1.2.0</h2><ul>',
        '<li>Rebuilt the mod menu in the Geode style.</li>',
        '<li>Added a master enable switch and per-mod settings pages.</li>',
        '<li>Session death count is shown on the mod page.</li>',
        '</ul>',
        '<h2>v1.1.0</h2><ul><li>Speed presets, retry delay and session death counter.</li></ul>',
        '<h2>v1.0.0</h2><ul><li>First web port of QoLMod.</li></ul>'
      ].join('')
    }
  };

  function modInfo(id) {
    return MOD_INFO[id] || null;
  }

  function isModEnabled(id) {
    if (id === 'jukebox') return settings.jukebox.enabled !== false;
    if (id === 'qol') return settings.qol.enabled !== false;
    return false;
  }

  function setModEnabled(id, value) {
    value = !!value;
    if (id === 'jukebox') {
      settings.jukebox.enabled = value;
    } else if (id === 'qol') {
      settings.qol.enabled = value;
      if (!value && retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (runtimeReady()) patchSpeed(value ? settings.qol.speed : 1);
      updateOverlayText();
      syncQolControls();
    } else {
      return;
    }
    saveSettings();
    renderModList();
    renderDetailView();
    if (uiState.view === 'settings') syncQolControls();
    setStatus((modInfo(id) ? modInfo(id).name : 'Mod') + (value ? ' enabled.' : ' disabled.'));
  }

  function modLogoHtml(id, large) {
    var info = modInfo(id);
    if (!info) return '';
    var glyph = id === 'jukebox' ? ICONS.note : ICONS.sliders;
    return '<span class="gdGeodeLogo ' + (id === 'jukebox' ? 'is-jb' : 'is-qol') +
      (large ? ' is-large' : '') + '" aria-hidden="true">' + glyph + '</span>';
  }

  function toggleHtml(id) {
    var enabled = isModEnabled(id);
    return '<button type="button" class="gdGeodeSwitch' + (enabled ? ' is-on' : '') +
      '" data-gd-toggle="' + id + '" role="switch" aria-checked="' + enabled +
      '" aria-label="Toggle ' + modInfo(id).name + '"><span></span></button>';
  }

  function renderModList() {
    var list = document.getElementById('gdGeodeList');
    if (!list) return;
    var query = String(uiState.query || '').trim().toLowerCase();
    var items = [MOD_INFO.jukebox, MOD_INFO.qol];
    if (uiState.tab === 'featured') {
      items = items.filter(function (info) { return info.featured; });
    }
    if (uiState.filter === 'enabled') {
      items = items.filter(function (info) { return isModEnabled(info.key); });
    } else if (uiState.filter === 'disabled') {
      items = items.filter(function (info) { return !isModEnabled(info.key); });
    }
    if (query) {
      items = items.filter(function (info) {
        var haystack = [info.name, info.author, info.short, info.id].concat(info.tags.map(function (tag) {
          return tag[0];
        })).join(' ').toLowerCase();
        return haystack.indexOf(query) >= 0;
      });
    }
    items.sort(function (a, b) {
      if (uiState.sort === 'name') return a.name.localeCompare(b.name);
      return a.order - b.order;
    });

    var showToggle = uiState.tab === 'installed';
    list.innerHTML = items.length ? items.map(function (info) {
      var enabled = isModEnabled(info.key);
      return [
        '<div class="gdGeodeItem" data-gd-mod="' + info.key + '" tabindex="0" role="button" aria-label="View ' + info.name + '">',
          modLogoHtml(info.key, false),
          '<div class="gdGeodeInfo">',
            '<div class="gdGeodeNameRow">',
              '<span class="gdGeodeName">' + info.name + '</span>',
              '<span class="gdGeodeVersion">v' + VERSION + '</span>',
              info.featured ? '<span class="gdGeodeStar" title="Featured">' + ICONS.star + '</span>' : '',
            '</div>',
            '<div class="gdGeodeAuthor">BY ' + info.author + '</div>',
            '<div class="gdGeodeDesc">' + info.short + '</div>',
          '</div>',
          '<div class="gdGeodeItemRight">',
            '<span class="gdGeodeMetric"><span class="gdGeodeGem" aria-hidden="true"></span>' + info.metric() + '</span>',
            showToggle ? toggleHtml(info.key) : '<span class="gdGeodePill' + (enabled ? '' : ' is-off') + '">' + (enabled ? 'INSTALLED' : 'DISABLED') + '</span>',
            '<button type="button" class="gdGeodeBtn">VIEW</button>',
          '</div>',
        '</div>'
      ].join('');
    }).join('') : '<div class="gdGeodeEmpty">No mods match your search.</div>';

    var pageText = document.getElementById('gdGeodePageInfoText');
    if (pageText) pageText.textContent = 'PAGE 1/1 (TOTAL ' + items.length + ')';
    updateGeodeChrome();
  }

  function updateGeodeChrome() {
    if (!panelElement) return;
    var tabs = panelElement.querySelectorAll('[data-gdmods-tab]');
    Array.prototype.forEach.call(tabs, function (tab) {
      var active = tab.getAttribute('data-gdmods-tab') === uiState.tab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    var sortBtn = document.getElementById('gdGeodeSort');
    if (sortBtn) {
      sortBtn.title = uiState.sort === 'name' ? 'Sorted by name' : 'Sorted by default order';
      sortBtn.classList.toggle('is-on', uiState.sort === 'name');
    }
    var filterBtn = document.getElementById('gdGeodeFilter');
    if (filterBtn) {
      filterBtn.title = 'Filter: ' + uiState.filter;
      filterBtn.classList.toggle('is-on', uiState.filter !== 'all');
    }
    var pageInfo = document.getElementById('gdGeodePageInfo');
    var side = document.getElementById('gdGeodeSide');
    var back = document.getElementById('gdGeodeBack');
    var browser = uiState.view === 'browser';
    if (pageInfo) pageInfo.hidden = !browser;
    if (side) side.hidden = !browser;
    if (back) back.hidden = !browser;
  }

  function renderDetailView() {
    var frame = document.getElementById('gdGeodeDetailFrame');
    var info = modInfo(uiState.mod);
    if (!frame || !info) return;
    frame.setAttribute('data-gd-mod', info.key);
    var logo = document.getElementById('gdGeodeDetailLogo');
    if (logo) logo.innerHTML = modLogoHtml(info.key, true);
    var name = document.getElementById('gdGeodeDetailName');
    if (name) name.textContent = info.name;
    var author = document.getElementById('gdGeodeDetailAuthor');
    if (author) author.textContent = 'BY ' + info.author;
    var id = document.getElementById('gdGeodeDetailId');
    if (id) id.textContent = '(ID: ' + info.id + ')';
    var statsBox = document.getElementById('gdGeodeStats');
    if (statsBox) {
      statsBox.innerHTML = info.stats().map(function (row) {
        return '<div class="gdGeodeStat">' + row[0] + '<span>' + row[1] + '</span><b>' + row[2] + '</b></div>';
      }).join('');
    }
    var tags = document.getElementById('gdGeodeDetailTags');
    if (tags) {
      tags.innerHTML = info.tags.map(function (tag) {
        return '<span class="gdGeodeTag is-' + tag[1] + '">' + tag[0] + '</span>';
      }).join('');
    }
    var enabled = isModEnabled(info.key);
    var toggle = document.getElementById('gdGeodeDetailToggle');
    if (toggle) {
      toggle.classList.toggle('is-on', enabled);
      toggle.setAttribute('aria-checked', enabled ? 'true' : 'false');
      toggle.setAttribute('aria-label', (enabled ? 'Disable ' : 'Enable ') + info.name);
    }
    var state = document.getElementById('gdGeodeDetailState');
    if (state) state.textContent = 'INSTALLED AND ' + (enabled ? 'ENABLED' : 'DISABLED');
    var settingsButton = document.getElementById('gdGeodeSettingsBtn');
    if (settingsButton) settingsButton.innerHTML = ICONS.gear + 'SETTINGS';
    var content = document.getElementById('gdGeodeDetailContent');
    if (content) content.innerHTML = uiState.detailTab === 'changelog' ? info.changelog : info.description;
    var tabs = panelElement.querySelectorAll('[data-gd-detail-tab]');
    Array.prototype.forEach.call(tabs, function (tab) {
      var active = tab.getAttribute('data-gd-detail-tab') === uiState.detailTab;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  function showView(view) {
    uiState.view = view;
    if (!panelElement) return;
    var views = panelElement.querySelectorAll('[data-gd-view]');
    Array.prototype.forEach.call(views, function (section) {
      section.hidden = section.getAttribute('data-gd-view') !== view;
    });
    updateGeodeChrome();
  }

  function openMod(id) {
    if (!modInfo(id)) return;
    uiState.mod = id;
    uiState.detailTab = 'description';
    showView('detail');
    renderDetailView();
    var close = document.getElementById('gdGeodeCloseDetail');
    if (close) {
      try { close.focus({ preventScroll: true }); } catch (e) {}
    }
  }

  function openSettings(id) {
    if (!modInfo(id)) id = 'jukebox';
    uiState.mod = id;
    uiState.settingsMod = id;
    var panes = panelElement.querySelectorAll('[data-gd-settings-pane]');
    Array.prototype.forEach.call(panes, function (pane) {
      pane.hidden = pane.getAttribute('data-gd-settings-pane') !== id;
    });
    var info = modInfo(id);
    var logo = document.getElementById('gdGeodeSettingsLogo');
    if (logo) logo.innerHTML = modLogoHtml(id, false);
    var title = document.getElementById('gdGeodeSettingsTitle');
    if (title) title.textContent = info.name + ' Settings';
    var sub = document.getElementById('gdGeodeSettingsSub');
    if (sub) sub.textContent = 'Native web mod \u00b7 v' + VERSION;
    if (id === 'jukebox') {
      refreshSongs().catch(function () {});
      renderRecent();
      renderDetail();
    }
    syncQolControls();
    showView('settings');
  }

  function showTab(name) {
    if (!/^(installed|featured|download|recent)$/.test(name)) name = 'download';
    uiState.tab = name;
    showView('browser');
    renderModList();
  }

  function openPanel(tab) {
    if (!panelElement) return;
    lastFocus = document.activeElement;
    if (window.__gdMenuOpen) {
      try {
        window.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
          bubbles: true, cancelable: true
        }));
      } catch (e) {}
    }
    if (typeof window.__gdReleaseGameKeys === 'function') {
      try { window.__gdReleaseGameKeys(); } catch (e) {}
    }
    window.__gdModsPanelOpen = true;
    panelElement.hidden = false;
    document.body.classList.add('gdModsOpen');
    if (tab === 'jukebox' || tab === 'qol') {
      openSettings(tab);
    } else if (tab === 'settings') {
      openSettings('jukebox');
    } else {
      showTab(tab || 'download');
    }
    refreshSongs().catch(function () {});
    renderRecent();
    renderDetail();
    syncQolControls();
    renderModList();
    renderDetailView();
    setTimeout(function () {
      var target = panelElement.querySelector('.gdGeodeTab.is-active') || panelElement;
      try { target.focus({ preventScroll: true }); } catch (e) {}
    }, 0);
  }

  function closePanel() {
    if (!panelElement || panelElement.hidden) return;
    panelElement.hidden = true;
    window.__gdModsPanelOpen = false;
    document.body.classList.remove('gdModsOpen');
    stopPreview();
    showView('browser');
    if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    lastFocus = null;
  }

  function togglePanel() {
    if (panelElement && !panelElement.hidden) closePanel();
    else openPanel(uiState.tab || 'download');
  }

  function initUI() {
    if (document.getElementById('gdModsPanel')) {
      panelElement = document.getElementById('gdModsPanel');
      return;
    }

    var style = document.createElement('style');
    style.id = 'gdModsStyles';
    style.textContent = `
@font-face{font-family:GeodePusab;src:url("${ASSET_BASE}fonts/Pusab.woff2") format("woff2");font-display:swap}
@font-face{font-family:GeodeUbuntu;src:url("${ASSET_BASE}fonts/Ubuntu-Regular.woff2") format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:GeodeUbuntu;src:url("${ASSET_BASE}fonts/Ubuntu-Bold.woff2") format("woff2");font-weight:700;font-display:swap}
#gdModsBtn{position:fixed;left:12px;bottom:12px;z-index:79;display:inline-flex;align-items:center;gap:8px;padding:9px 14px;border:2px solid #f3f0f6;border-radius:8px;background:linear-gradient(180deg,#4b2a7a,#2a1148);color:#fff;font:400 14px/1 GeodePusab,Impact,sans-serif;letter-spacing:.06em;cursor:pointer;box-shadow:0 0 0 2px #08040e,0 5px 0 #0007,0 8px 22px #0008;text-shadow:0 2px 0 #0009}
#gdModsBtn:hover{background:linear-gradient(180deg,#613894,#36175c)}
#gdModsBtn[hidden]{display:none!important}
body.gdModsOpen #gdModsBtn{display:none!important}
#gdModsBtn .gdModsBtnGem{width:12px;height:16px;background:linear-gradient(135deg,#d9ffb0,#65e82c 45%,#179a16);clip-path:polygon(50% 0,100% 38%,82% 100%,18% 100%,0 38%);box-shadow:0 0 8px #8cff5a88;flex-shrink:0}
#gdModsBtn .gdModsBtnLabel{transform:translateY(-1px)}
#gdModsPanel{position:fixed;inset:0;z-index:80;color:#fff;font:14px/1.45 GeodeUbuntu,sans-serif;overflow:hidden}
#gdModsPanel[hidden]{display:none!important}
#gdModsPanel *{box-sizing:border-box}
#gdModsPanel [hidden]{display:none!important}
#gdModsPanel button{font-family:GeodePusab,Impact,sans-serif;border:0;background:none;color:inherit;padding:0;cursor:pointer;text-shadow:inherit}
#gdModsPanel button:focus-visible,#gdModsPanel [tabindex="0"]:focus-visible,#gdModsPanel [contenteditable]:focus-visible{outline:2px solid #b7f58c;outline-offset:2px}
#gdModsPanel .gdGeodeShade{position:absolute;inset:0;background:rgba(8,3,18,.34)}
#gdModsPanel .gdGeodeView{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px}
#gdModsPanel .gdGeodeFrame{position:relative;width:min(1725px,68vw);height:min(1190px,82vh);display:flex;flex-direction:column;padding:0 24px;background:#191125;border:3px solid #f4f2f6;border-radius:12px;box-shadow:0 0 0 3px #060509,0 26px 80px #000c;overflow:visible}
#gdModsPanel .gdGeodeFrame:before,#gdModsPanel .gdGeodeFrame:after{content:"";position:absolute;top:7px;bottom:7px;width:22px;background:url("${ASSET_BASE}img/mods-list-side.png") center/100% 100% repeat-y;z-index:1;pointer-events:none;opacity:.95}
#gdModsPanel .gdGeodeFrame:before{left:2px}
#gdModsPanel .gdGeodeFrame:after{right:2px;transform:scaleX(-1)}
#gdModsPanel .gdGeodeTopArt{position:absolute;left:-3px;right:-3px;top:-38px;height:78px;background:url("${ASSET_BASE}img/mods-list-top.png") center top/100% 100% no-repeat;pointer-events:none;z-index:0}
#gdModsPanel .gdGeodeTabs{position:relative;z-index:2;display:flex;gap:12px;margin:24px 2px 11px}
#gdModsPanel .gdGeodeTab{flex:1;min-width:0;height:52px;display:flex;align-items:center;justify-content:center;gap:9px;border:2px solid #e9e9e9;border-radius:9px;background:linear-gradient(#232027,#17151a);color:#fff;font-family:GeodePusab,Impact,sans-serif;font-size:20px;letter-spacing:.03em;text-shadow:0 2px 0 #0008;box-shadow:0 0 0 2px #050409,inset 0 2px 0 #ffffff1f;white-space:nowrap}
#gdModsPanel .gdGeodeTab:hover{background:linear-gradient(#34303a,#211e26)}
#gdModsPanel .gdGeodeTab.is-active{background:linear-gradient(#c7b6d6,#a38db7);border-color:#fff;box-shadow:0 0 0 2px #050409,inset 0 2px 0 #ffffff80,inset 0 -3px 0 #6f5a84}
#gdModsPanel .gdGeodeTab img{width:25px;height:25px;object-fit:contain;filter:drop-shadow(0 2px 0 #0008);flex-shrink:0}
#gdModsPanel .gdGeodeTab svg{width:23px;height:23px;filter:drop-shadow(0 2px 0 #0008);flex-shrink:0}
#gdModsPanel .gdGeodeTab.is-active svg{filter:drop-shadow(0 2px 0 #0004) brightness(1.12)}
#gdModsPanel .gdGeodeSearchRow{position:relative;z-index:2;display:flex;gap:8px;margin-bottom:10px}
#gdModsPanel .gdGeodeSearchWrap{flex:1;min-width:0;height:54px;display:flex;align-items:center;gap:11px;padding:0 16px;border-radius:6px;background:linear-gradient(#5d4978,#4a3961);box-shadow:inset 0 3px 0 #ffffff14,inset 0 -3px 0 #1a1025,0 2px 0 #0b0810}
#gdModsPanel .gdGeodeSearchWrap>svg{width:24px;height:24px;opacity:.85;flex-shrink:0}
#gdModsPanel .gdGeodeSquare{width:54px;height:54px;flex-shrink:0;border-radius:7px;border:2px solid #dcdcdc;background:linear-gradient(#29252e,#171519);box-shadow:0 0 0 2px #060509,inset 0 2px 0 #ffffff16;display:flex;align-items:center;justify-content:center;color:#fff}
#gdModsPanel .gdGeodeSquare:hover{background:linear-gradient(#39343f,#211e25)}
#gdModsPanel .gdGeodeSquare.is-on{border-color:#ffe36b;box-shadow:0 0 0 2px #060509,inset 0 0 0 2px #ffe36b55}
#gdModsPanel .gdGeodeSquare.is-close{background:linear-gradient(#6c2626,#421717);border-color:#c9a1a1}
#gdModsPanel .gdGeodeList{position:relative;z-index:2;flex:1;min-height:0;overflow:auto;padding:2px 2px 8px;scrollbar-width:thin;scrollbar-color:#6a5488 #120d1c}
#gdModsPanel .gdGeodeList::-webkit-scrollbar{width:9px}
#gdModsPanel .gdGeodeList::-webkit-scrollbar-thumb{background:#6a5488;border-radius:5px}
#gdModsPanel .gdGeodeList::-webkit-scrollbar-track{background:#120d1c}
#gdModsPanel .gdGeodeItem{display:flex;align-items:center;gap:15px;min-height:90px;padding:11px 15px;margin-bottom:9px;border-radius:8px;background:linear-gradient(#201b27,#1b1721);box-shadow:inset 0 0 0 1px #0007,0 2px 0 #0d0a12;cursor:pointer}
#gdModsPanel .gdGeodeItem:hover{background:linear-gradient(#292231,#221c2b);box-shadow:inset 0 0 0 1px #a893b955,0 2px 0 #0d0a12}
#gdModsPanel .gdGeodeLogo{width:58px;height:58px;flex-shrink:0;display:flex;align-items:center;justify-content:center;border-radius:11px;border:2px solid #f3f3f3;box-shadow:0 0 0 2px #0007,0 5px 10px #0007;position:relative;overflow:hidden}
#gdModsPanel .gdGeodeLogo.is-large{width:64px;height:64px}
#gdModsPanel .gdGeodeLogo:after{content:"";position:absolute;inset:0;background:linear-gradient(145deg,#ffffff3d,#ffffff00 45%,#0000003d);pointer-events:none}
#gdModsPanel .gdGeodeLogo svg{width:34px;height:34px;position:relative;z-index:1;filter:drop-shadow(0 2px 1px #0006)}
#gdModsPanel .gdGeodeLogo.is-jb{background:linear-gradient(145deg,#39c5ff,#3372e8 46%,#7a3cf0)}
#gdModsPanel .gdGeodeLogo.is-qol{background:linear-gradient(145deg,#63e6b0,#19a88c 45%,#7c4de0)}
#gdModsPanel .gdGeodeInfo{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
#gdModsPanel .gdGeodeNameRow{display:flex;align-items:center;gap:9px;min-width:0}
#gdModsPanel .gdGeodeName{font-family:GeodePusab,Impact,sans-serif;font-size:25px;line-height:1.1;letter-spacing:.02em;color:#fff;text-shadow:0 2px 0 #0009,1px 1px 0 #000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gdModsPanel .gdGeodeVersion{font-family:GeodePusab,Impact,sans-serif;font-size:16px;color:#70eb29;text-shadow:0 2px 0 #0008;letter-spacing:.03em;white-space:nowrap}
#gdModsPanel .gdGeodeStar{width:18px;height:18px;flex-shrink:0;display:inline-flex}
#gdModsPanel .gdGeodeStar svg{width:100%;height:100%;filter:drop-shadow(0 1px 0 #0008)}
#gdModsPanel .gdGeodeAuthor{font-family:GeodePusab,Impact,sans-serif;font-size:14px;color:#ffd23f;letter-spacing:.035em;text-shadow:0 2px 0 #0009;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gdModsPanel .gdGeodeDesc{font-size:12px;color:#b9aec8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gdModsPanel .gdGeodeItemRight{display:flex;align-items:center;gap:14px;flex-shrink:0}
#gdModsPanel .gdGeodeMetric{display:flex;align-items:center;gap:5px;font-family:GeodePusab,Impact,sans-serif;font-size:15px;color:#8ef14b;text-shadow:0 2px 0 #0009;white-space:nowrap}
#gdModsPanel .gdGeodeGem{width:13px;height:17px;background:linear-gradient(135deg,#c8ffa0,#65e82c 45%,#199a16);clip-path:polygon(50% 0,100% 36%,82% 100%,18% 100%,0 36%);filter:drop-shadow(0 1px 0 #0008)}
#gdModsPanel .gdGeodeSwitch{width:46px;height:25px;flex-shrink:0;border-radius:13px;border:2px solid #0a0810;background:#3b3444;position:relative;box-shadow:inset 0 2px 3px #0008,0 0 0 1px #8a8a8a55;cursor:pointer}
#gdModsPanel .gdGeodeSwitch span{position:absolute;top:2px;left:2px;width:17px;height:17px;border-radius:50%;background:linear-gradient(#fff,#c9c9c9);box-shadow:0 1px 2px #000a;transition:left .14s ease}
#gdModsPanel .gdGeodeSwitch.is-on{background:#2f9e38}
#gdModsPanel .gdGeodeSwitch.is-on span{left:23px}
#gdModsPanel .gdGeodeBtn{font-family:GeodePusab,Impact,sans-serif;font-size:16px;letter-spacing:.04em;color:#fff;text-shadow:0 2px 0 #0008;padding:8px 18px;border-radius:7px;border:2px solid #fff;background:linear-gradient(#322d39,#1a171d);box-shadow:0 0 0 2px #060509,inset 0 2px 0 #ffffff16;white-space:nowrap}
#gdModsPanel .gdGeodeBtn:hover{background:linear-gradient(#443c4e,#241f2a)}
#gdModsPanel .gdGeodePill{font-family:GeodePusab,Impact,sans-serif;font-size:11px;letter-spacing:.05em;color:#9bf0a8;background:#14361d;border:1px solid #4e9a5c;border-radius:12px;padding:3px 8px;text-shadow:0 1px 0 #0008;white-space:nowrap}
#gdModsPanel .gdGeodePill.is-off{color:#ffb3a8;background:#3a1b18;border-color:#9c4e44}
#gdModsPanel .gdGeodeEmpty{display:flex;align-items:center;justify-content:center;min-height:140px;color:#9488a8;font-size:14px;border:2px dashed #3b2d5c;border-radius:8px;margin-top:6px}
#gdModsPanel .gdGeodeFoot{position:relative;z-index:2;flex-shrink:0;height:60px;margin:0 -20px;background:url("${ASSET_BASE}img/mods-list-bottom.png") center bottom/100% 100% no-repeat;pointer-events:none}
#gdModsPanel .gdGeodeBack{position:absolute;left:2.6vw;top:2.6vh;width:5.2vw;min-width:66px;max-width:104px;height:auto;z-index:4;filter:drop-shadow(0 6px 0 #0007);cursor:pointer}
#gdModsPanel .gdGeodeBack svg{width:100%;height:100%}
#gdModsPanel .gdGeodePageInfo{position:absolute;right:1.6vw;top:1.8vh;z-index:4;display:flex;align-items:center;gap:9px;font-family:GeodePusab,Impact,sans-serif;font-size:22px;letter-spacing:.03em;color:#ffd95e;text-shadow:0 2px 0 #0009,1px 1px 0 #000;white-space:nowrap}
#gdModsPanel .gdGeodePageInfo i{width:16px;height:16px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#b8ffff,#19d7e8 50%,#078b9e);box-shadow:0 0 0 2px #063c44,0 2px 0 #0008}
#gdModsPanel .gdGeodeSide{position:absolute;left:2.6vw;top:66%;transform:translateY(-50%);z-index:3;display:flex;flex-direction:column;gap:18px}
#gdModsPanel .gdGeodeCircle{width:60px;height:60px;border-radius:50%;border:2px solid #f2f2f2;background:radial-gradient(circle at 35% 30%,#4b4455,#26212c 65%,#161219);box-shadow:0 0 0 2px #07060a,0 5px 0 #0007,inset 0 2px 0 #ffffff1c;display:flex;align-items:center;justify-content:center;cursor:pointer}
#gdModsPanel .gdGeodeCircle:hover{background:radial-gradient(circle at 35% 30%,#5c5368,#302938 65%,#1b1620)}
#gdModsPanel .gdGeodeCircle img,#gdModsPanel .gdGeodeCircle svg{width:34px;height:34px;object-fit:contain;filter:drop-shadow(0 2px 0 #0008)}
`;
    document.head.appendChild(style);
    try {
      if (document.fonts && document.fonts.load) {
        document.fonts.load('16px GeodePusab').catch(function () {});
        document.fonts.load('14px GeodeUbuntu').catch(function () {});
      }
    } catch (e) {}
    var detailStyle = document.createElement('style');
    detailStyle.textContent = `
#gdModsPanel .gdGeodeDetailFrame{width:min(1000px,78vw);height:min(780px,87vh);display:flex;flex-direction:row;padding:0;background:#28262c;border:4px solid #fff;border-radius:8px;overflow:visible}
#gdModsPanel .gdGeodeDetailFrame:before,#gdModsPanel .gdGeodeDetailFrame:after,#gdModsPanel .gdGeodeSettingsFrame:before,#gdModsPanel .gdGeodeSettingsFrame:after{display:none}
#gdModsPanel .gdGeodeCloseDetail{position:absolute;left:-38px;top:-48px;width:80px;height:80px;border-radius:50%;border:3px solid #e9e9e9;background:radial-gradient(circle at 34% 28%,#4c4651,#262229 68%,#141116);box-shadow:0 0 0 3px #07060a,0 6px 0 #0008;display:flex;align-items:center;justify-content:center;z-index:5}
#gdModsPanel .gdGeodeCloseDetail img{width:52px;height:52px;filter:drop-shadow(0 2px 0 #0008)}
#gdModsPanel .gdGeodeDetailLeft{width:min(380px,38%);flex-shrink:0;display:flex;flex-direction:column;gap:13px;padding:60px 18px 18px;background:#252329;border-right:2px solid #111014;border-radius:4px 0 0 4px;overflow:auto;scrollbar-width:thin;scrollbar-color:#5e4d73 #1b191e}
#gdModsPanel .gdGeodeDetailHead{display:flex;align-items:center;gap:13px;min-width:0}
#gdModsPanel .gdGeodeDetailName{font-family:GeodePusab,Impact,sans-serif;font-size:26px;line-height:1;color:#fff;letter-spacing:.02em;text-shadow:0 2px 0 #0009,1px 1px 0 #000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gdModsPanel .gdGeodeDetailAuthor{font-family:GeodePusab,Impact,sans-serif;font-size:13px;color:#ffd23f;letter-spacing:.035em;text-shadow:0 2px 0 #0009;margin-top:5px}
#gdModsPanel .gdGeodeDetailId{font-size:11px;color:#8f8898;margin-top:-4px}
#gdModsPanel .gdGeodeStatPanel{display:flex;flex-direction:column;gap:9px;padding:11px 12px;background:#1b191e;border-radius:4px;box-shadow:inset 0 0 0 1px #0a090c}
#gdModsPanel .gdGeodeStat{display:flex;align-items:center;gap:8px;font-family:GeodePusab,Impact,sans-serif;font-size:12px;letter-spacing:.035em;color:#d8d2df;text-shadow:0 1px 0 #0008;white-space:nowrap}
#gdModsPanel .gdGeodeStat svg{width:16px;height:16px;flex-shrink:0}
#gdModsPanel .gdGeodeStat span{overflow:hidden;text-overflow:ellipsis}
#gdModsPanel .gdGeodeStat b{margin-left:auto;font-family:GeodeUbuntu,sans-serif;font-weight:700;font-size:15px;color:#fff;text-shadow:none;letter-spacing:0}
#gdModsPanel .gdGeodeDetailState{font-family:GeodePusab,Impact,sans-serif;font-size:10px;letter-spacing:.05em;text-align:center;color:#77d989;text-shadow:0 1px 0 #0008}
#gdModsPanel .gdGeodeLabel{font-family:GeodePusab,Impact,sans-serif;font-size:11px;letter-spacing:.06em;color:#b9b2c1;text-shadow:0 1px 0 #0008;margin-bottom:5px}
#gdModsPanel .gdGeodeTags{display:flex;gap:5px;flex-wrap:wrap}
#gdModsPanel .gdGeodeTag{font-family:GeodePusab,Impact,sans-serif;font-size:10px;letter-spacing:.04em;padding:4px 7px;border-radius:3px;border:1px solid #ffffff2e;color:#fff;text-shadow:0 1px 0 #0007;background:#4a3d58}
#gdModsPanel .gdGeodeTag.is-p{background:#6d4f8e}
#gdModsPanel .gdGeodeTag.is-g{background:#3f7d55}
#gdModsPanel .gdGeodeTag.is-b{background:#41668f}
#gdModsPanel .gdGeodeManage{margin-top:auto;display:flex;flex-direction:column;gap:5px}
#gdModsPanel .gdGeodeManageRow{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
#gdModsPanel .gdGeodeBlueButton{display:inline-flex;align-items:center;gap:7px;font-family:GeodePusab,Impact,sans-serif;font-size:15px;letter-spacing:.04em;color:#fff;text-shadow:0 2px 0 #0008;padding:8px 14px;border-radius:6px;border:2px solid #dff3ff;background:linear-gradient(#3aa8f7,#176bd6);box-shadow:0 0 0 2px #061a2c,inset 0 2px 0 #ffffff4d;white-space:nowrap}
#gdModsPanel .gdGeodeBlueButton:hover{background:linear-gradient(#54b8ff,#207adf)}
#gdModsPanel .gdGeodeBlueButton:disabled{opacity:.55;cursor:wait}
#gdModsPanel .gdGeodeDetailRight{flex:1;min-width:0;display:flex;flex-direction:column;padding:14px 16px 16px 10px;gap:10px}
#gdModsPanel .gdGeodeDetailTabs{display:flex;gap:9px;flex-shrink:0;padding-left:2px}
#gdModsPanel .gdGeodeDetailTab{display:flex;align-items:center;gap:7px;font-family:GeodePusab,Impact,sans-serif;font-size:15px;letter-spacing:.03em;color:#fff;text-shadow:0 2px 0 #0008;border:2px solid #e9e9e9;border-radius:16px;background:linear-gradient(#242128,#151318);box-shadow:0 0 0 2px #060509,inset 0 2px 0 #ffffff15;padding:7px 14px}
#gdModsPanel .gdGeodeDetailTab:hover{background:linear-gradient(#35313a,#1d1a20)}
#gdModsPanel .gdGeodeDetailTab.is-active{background:linear-gradient(#d6d2da,#b6b0bd);color:#242128;text-shadow:0 1px 0 #ffffff66;box-shadow:0 0 0 2px #060509,inset 0 2px 0 #fff}
#gdModsPanel .gdGeodeDetailTab svg{width:18px;height:18px}
#gdModsPanel .gdGeodeDetailContent{flex:1;min-height:0;overflow:auto;padding:24px 28px;background:#1e1c21;border-radius:4px;box-shadow:inset 0 0 0 1px #0b0a0e;color:#d4cfda;font-size:14px;line-height:1.55;scrollbar-width:thin;scrollbar-color:#5e4d73 #1e1c21}
#gdModsPanel .gdGeodeDetailContent::-webkit-scrollbar{width:9px}
#gdModsPanel .gdGeodeDetailContent::-webkit-scrollbar-thumb{background:#5e4d73;border-radius:5px}
#gdModsPanel .gdGeodeDetailContent h1{font-family:GeodeUbuntu,sans-serif;font-size:33px;font-weight:700;line-height:1.15;letter-spacing:0;color:#fff;margin:0 0 10px;text-shadow:none}
#gdModsPanel .gdGeodeDetailContent h2{font-family:GeodeUbuntu,sans-serif;font-size:23px;font-weight:700;line-height:1.25;color:#fff;margin:19px 0 6px;text-shadow:none}
#gdModsPanel .gdGeodeDetailContent hr{border:0;border-top:1px solid #ffffff2b;margin:12px 0 17px}
#gdModsPanel .gdGeodeDetailContent p{margin:0 0 11px}
#gdModsPanel .gdGeodeDetailContent ul{margin:0 0 12px 19px;padding:0}
#gdModsPanel .gdGeodeDetailContent li{margin:3px 0}
#gdModsPanel .gdGeodeDetailContent b{color:#fff}
#gdModsPanel .gdGeodeNote{font-size:12px;color:#8e8897;border-top:1px solid #ffffff1c;padding-top:10px;margin-top:16px}
#gdModsPanel .gdGeodeAboutFrame{width:min(680px,calc(100vw - 48px));height:auto;max-height:min(620px,calc(100vh - 80px));padding:0;display:flex;flex-direction:column;background:#28262c}
#gdModsPanel .gdGeodeAboutHead{display:flex;align-items:center;gap:12px;padding:14px 18px;border-bottom:2px solid #111014;background:#252329}
#gdModsPanel .gdGeodeAboutHead img{width:44px;height:44px;filter:drop-shadow(0 3px 0 #0008)}
#gdModsPanel .gdGeodeAboutTitle{font-family:GeodePusab,Impact,sans-serif;font-size:23px;color:#fff;text-shadow:0 2px 0 #0009;letter-spacing:.03em}
#gdModsPanel .gdGeodeAboutSub{font-size:11px;color:#9d93ab;margin-top:2px}
#gdModsPanel .gdGeodeAboutBody{overflow:auto;padding:18px 22px 22px;color:#cfc7d8;font-size:14px;line-height:1.55}
#gdModsPanel .gdGeodeAboutBody h3{font-family:GeodePusab,Impact,sans-serif;font-size:18px;font-weight:400;color:#fff;margin:15px 0 5px;text-shadow:0 2px 0 #0008}
#gdModsPanel .gdGeodeAboutBody p{margin:0 0 10px}
#gdModsPanel .gdGeodeAboutBody ul{margin:0 0 12px 19px;padding:0}
#gdModsPanel .gdGeodeAboutActions{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
#gdModsPanel .gdGeodeSettingsFrame{width:min(980px,78vw);height:min(780px,87vh);padding:0;background:#191125;overflow:hidden;border-radius:12px}
#gdModsPanel .gdGeodeSettingsHead{display:flex;align-items:center;gap:11px;padding:12px 16px;border-bottom:2px solid #0a0810;background:linear-gradient(#2a2138,#1d152a);flex-shrink:0}
#gdModsPanel .gdGeodeSettingsHead .gdGeodeLogo{width:42px;height:42px;border-radius:8px}
#gdModsPanel .gdGeodeSettingsHead .gdGeodeLogo svg{width:25px;height:25px}
#gdModsPanel .gdGeodeRoundBack{width:38px;height:38px;flex-shrink:0;border-radius:50%;border:2px solid #fff;background:linear-gradient(#3b3446,#211c28);box-shadow:0 0 0 2px #060509,inset 0 2px 0 #ffffff16;display:flex;align-items:center;justify-content:center}
#gdModsPanel .gdGeodeRoundBack:hover{background:linear-gradient(#4c4358,#2a2433)}
#gdModsPanel .gdGeodeSettingsTitleWrap{min-width:0;flex:1}
#gdModsPanel .gdGeodeSettingsTitle{font-family:GeodePusab,Impact,sans-serif;font-size:21px;color:#fff;text-shadow:0 2px 0 #0009;letter-spacing:.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gdModsPanel .gdGeodeSettingsSub{font-size:11px;color:#9d93ab;margin-top:1px}
#gdModsPanel .gdGeodeCloseSmall{width:38px;height:38px;flex-shrink:0;border-radius:8px;border:2px solid #c9a1a1;background:linear-gradient(#6c2626,#421717);box-shadow:0 0 0 2px #060509,inset 0 2px 0 #ffffff1a;display:flex;align-items:center;justify-content:center}
#gdModsPanel .gdGeodeCloseSmall svg{width:20px;height:20px}
#gdModsPanel .gdGeodeSettingsBody{flex:1;min-height:0;overflow:auto;padding:16px 20px 20px;scrollbar-width:thin;scrollbar-color:#6a5488 #120d1c}
#gdModsPanel .gdGeodeSettingsBody::-webkit-scrollbar{width:9px}
#gdModsPanel .gdGeodeSettingsBody::-webkit-scrollbar-thumb{background:#6a5488;border-radius:5px}
#gdModsPanel .gdGeodeLead{color:#a99cbb;font-size:12.5px;margin:0 0 12px}
#gdModsPanel .gdGeodeSetting{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 14px;margin-bottom:8px;background:#1e1926;border-radius:6px;box-shadow:inset 0 0 0 1px #0007}
#gdModsPanel .gdGeodeSetting .copy{min-width:0}
#gdModsPanel .gdGeodeSetting strong{display:block;font-family:GeodePusab,Impact,sans-serif;font-size:14px;letter-spacing:.02em;color:#fff;text-shadow:0 1px 0 #0008;font-weight:400}
#gdModsPanel .gdGeodeSetting small{display:block;color:#9d92ad;font-size:11px;margin-top:2px}
#gdModsPanel .gdGeodeSliderRow{display:grid;grid-template-columns:1fr auto;gap:3px 10px;align-items:center;padding:12px 14px;margin-bottom:8px;background:#1e1926;border-radius:6px;box-shadow:inset 0 0 0 1px #0007}
#gdModsPanel .gdGeodeSliderRow label{font-family:GeodePusab,Impact,sans-serif;font-size:14px;letter-spacing:.02em;color:#fff;text-shadow:0 1px 0 #0008}
#gdModsPanel .gdGeodeSliderRow>span{font-family:GeodeUbuntu,sans-serif;font-weight:700;font-size:16px;color:#8ef14b}
#gdModsPanel .gdGeodeSliderRow input{grid-column:1/-1;margin-top:6px}
#gdModsPanel input[type=checkbox]{appearance:none;-webkit-appearance:none;width:46px;height:25px;flex-shrink:0;margin:0;border-radius:13px;border:2px solid #0a0810;background:radial-gradient(circle at 12px 50%,#fff 0 7px,transparent 7.5px),#3b3444;box-shadow:inset 0 2px 3px #0008,0 0 0 1px #8a8a8a55;cursor:pointer}
#gdModsPanel input[type=checkbox]:checked{background:radial-gradient(circle at 31px 50%,#fff 0 7px,transparent 7.5px),#2f9e38}
#gdModsPanel input[type=range]{appearance:none;-webkit-appearance:none;width:100%;height:8px;border-radius:4px;background:#3a2d4d;outline:none;margin:0;cursor:pointer}
#gdModsPanel input[type=range]::-webkit-slider-thumb{appearance:none;-webkit-appearance:none;width:18px;height:18px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#eaffd9,#8ef14b 55%,#3e9e24);border:2px solid #0a0810;box-shadow:0 2px 3px #0008}
#gdModsPanel input[type=range]::-moz-range-thumb{width:16px;height:16px;border-radius:50%;background:#8ef14b;border:2px solid #0a0810}
#gdModsPanel .gdGeodePresets{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 10px}
#gdModsPanel .gdGeodePresets button{font-family:GeodePusab,Impact,sans-serif;font-size:13px;color:#e7ddf1;padding:5px 9px;border-radius:5px;border:1px solid #4d3a68;background:#221a30;box-shadow:inset 0 1px 0 #ffffff14}
#gdModsPanel .gdGeodePresets button:hover{background:#322447;border-color:#a893b9}
#gdModsPanel .gdGeodeStatsRow{display:flex;gap:16px;flex-wrap:wrap;padding:10px 12px;margin-top:8px;border-radius:6px;background:#15111e;color:#a99cbb;font-size:12px}
#gdModsPanel .gdGeodeStatsRow b{color:#fff;font-size:14px}
#gdModsPanel .gdGeodeAddRow{display:flex;gap:7px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
#gdModsPanel .gdGeodeAddRow .gdModsTextInput{flex:1;min-width:180px}
#gdModsPanel .gdModsTextInput{min-height:34px;padding:7px 9px;border:2px solid #0a0810;border-radius:5px;background:#15111e;color:#eee6ff;font:13px/1.4 GeodeUbuntu,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:text;outline:none;position:relative;box-shadow:inset 0 2px 3px #0006}
#gdModsPanel .gdModsTextInput:focus{border-color:#a893b9;box-shadow:inset 0 2px 3px #0006,0 0 0 1px #a893b955}
#gdModsPanel .gdModsTextPlaceholder{position:absolute;left:9px;top:50%;transform:translateY(-50%);color:#756a8f;pointer-events:none;white-space:nowrap;font-family:GeodeUbuntu,sans-serif}
#gdModsPanel .gdGeodeSearchField{min-height:0;height:100%;flex:1;padding:0;border:0;background:none;box-shadow:none;font-family:GeodePusab,Impact,sans-serif;font-size:23px;color:#e4d9ef;letter-spacing:.02em}
#gdModsPanel .gdGeodeSearchField:focus{border:0;box-shadow:none}
#gdModsPanel .gdGeodeSearchField .gdModsTextPlaceholder{position:static;transform:none;color:#c9bad8;opacity:.85;font-family:GeodePusab,Impact,sans-serif;font-size:23px;letter-spacing:.02em}
#gdModsPanel .gdGeodeRecent{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin:8px 0}
#gdModsPanel .gdGeodeRecent button{font-family:GeodeUbuntu,sans-serif;font-size:11px;padding:3px 7px;border-radius:4px;border:1px solid #4d3a68;background:#221a30;color:#e1d5ef}
#gdModsPanel .gdModsRecentLabel{font-size:11px;color:#8f84a3;margin-right:3px}
#gdModsPanel .gdModsList{display:flex;flex-direction:column;gap:5px;max-height:28vh;overflow:auto;margin-top:6px;border-top:1px solid #2c2044;padding-top:7px;scrollbar-width:thin}
#gdModsPanel .gdModsList.is-empty,#gdModsPanel .gdModsDetail.is-empty,#gdModsPanel .gdModsMuted{color:#8c80a4;padding:8px 0;font-size:12px}
#gdModsPanel .gdModsSong{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:6px;background:#1e1926;box-shadow:inset 0 0 0 1px #0007}
#gdModsPanel .gdModsSong.is-selected{background:#291f3a;box-shadow:inset 0 0 0 2px #a893b9}
#gdModsPanel .gdModsSongMain{min-width:0}
#gdModsPanel .gdModsSongName{color:#eee6ff;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gdModsPanel .gdModsSongMeta{color:#9488ad;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:min(440px,48vw)}
#gdModsPanel .gdModsSongActions{display:flex;gap:4px;flex-shrink:0}
#gdModsPanel .gdModsSongActions button,#gdModsPanel .gdModsRow button,#gdModsPanel .gdModsDetail button{font-family:GeodeUbuntu,sans-serif;font-size:11px;padding:4px 8px;border-radius:4px;border:1px solid #4d3a68;background:#221a30;color:#e1d5ef;box-shadow:none;text-shadow:none}
#gdModsPanel .gdModsSongActions button:hover,#gdModsPanel .gdModsRow button:hover,#gdModsPanel .gdModsDetail button:hover{background:#322447;border-color:#a893b9}
#gdModsPanel .gdModsRow{display:flex;gap:6px;align-items:center;margin:8px 0;flex-wrap:wrap}
#gdModsPanel .gdModsRow .gdModsPrimary{background:#2e6fb0;border-color:#5aa7ea;color:#eaf6ff}
#gdModsPanel .gdModsDetail{margin-top:9px;padding:10px;border-radius:6px;background:#1a1522;box-shadow:inset 0 0 0 1px #33264a}
#gdModsPanel .gdModsDetailHead{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px}
#gdModsPanel .gdModsDetailHead strong{color:#fff;font-size:13px}
#gdModsPanel .gdModsDetail p{color:#9f93b8;font-size:11px;margin:4px 0 7px}
#gdModsPanel .gdModsChips{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0}
#gdModsPanel .gdModsChip{display:inline-flex;align-items:center;gap:3px;padding:3px 5px;border:1px solid #4a376b;border-radius:4px;background:#201635;color:#d6c7f0;font-size:10px}
#gdModsPanel .gdModsChip button{border:0!important;background:transparent!important;padding:0 2px!important;color:#ff9f9f!important;font-size:12px!important}
#gdModsPanel .gdModsDetailActions{margin-bottom:0}
#gdModsPanel .gdModsDetail button.is-danger{color:#ffb7b7;border-color:#5d3939}
#gdModsPanel #gdModsStatus{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);z-index:8;max-width:70vw;padding:6px 12px;border:1px solid #a893b9;border-radius:5px;background:#120d1acc;color:#f0e9f7;font:12px GeodeUbuntu,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
#gdModsPanel #gdModsStatus:empty{display:none}
#gdModsPanel #gdModsStatus.is-error{color:#ffb0b0;border-color:#b05f5f}
#gdModsFps{position:fixed;left:12px;top:52px;z-index:60;padding:3px 6px;border-radius:4px;background:#0009;color:#9be3a9;font:11px/1.3 GeodeUbuntu,monospace;pointer-events:none;text-shadow:0 1px 1px #000}
#gdModsFps[hidden]{display:none!important}
#gdModsToast{position:fixed;left:50%;bottom:16px;z-index:90;transform:translate(-50%,10px);max-width:80vw;padding:7px 11px;border:2px solid #a893b9;border-radius:6px;background:#171120ee;color:#efe6fb;font:12px GeodeUbuntu,sans-serif;opacity:0;pointer-events:none;transition:opacity .16s ease,transform .16s ease;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#gdModsToast.is-open{opacity:1;transform:translate(-50%,0)}
@media (max-width:1100px){
  #gdModsPanel .gdGeodeSide{display:none}
  #gdModsPanel .gdGeodeBack{width:68px;height:54px;left:10px;top:12px}
  #gdModsPanel .gdGeodePageInfo{font-size:16px;right:14px;top:12px}
  #gdModsPanel .gdGeodeFrame{width:calc(100vw - 40px)}
  #gdModsPanel .gdGeodeFrame:before,#gdModsPanel .gdGeodeFrame:after{display:none}
  #gdModsPanel .gdGeodeDetailFrame{width:calc(100vw - 64px)}
}
@media (max-width:820px){
  #gdModsPanel .gdGeodeBack,#gdModsPanel .gdGeodePageInfo{display:none!important}
  #gdModsPanel .gdGeodeView{padding:8px}
  #gdModsPanel .gdGeodeFrame{width:calc(100vw - 16px);height:calc(100vh - 20px);padding:0 10px;border-width:2px}
  #gdModsPanel .gdGeodeFrame:before,#gdModsPanel .gdGeodeFrame:after{display:none}
  #gdModsPanel .gdGeodeTopArt{display:none}
  #gdModsPanel .gdGeodeTabs{gap:5px;margin-bottom:7px}
  #gdModsPanel .gdGeodeTab{height:42px;font-size:12px;gap:5px;border-width:1.5px;border-radius:6px}
  #gdModsPanel .gdGeodeTab img,#gdModsPanel .gdGeodeTab svg{width:17px;height:17px}
  #gdModsPanel .gdGeodeSearchWrap{height:44px;padding:0 10px}
  #gdModsPanel .gdGeodeSearchField,#gdModsPanel .gdGeodeSearchField .gdModsTextPlaceholder{font-size:16px}
  #gdModsPanel .gdGeodeSquare{width:44px;height:44px}
  #gdModsPanel .gdGeodeItem{flex-wrap:wrap;gap:10px;padding:9px}
  #gdModsPanel .gdGeodeLogo{width:46px;height:46px}
  #gdModsPanel .gdGeodeName{font-size:19px}
  #gdModsPanel .gdGeodeItemRight{width:100%;justify-content:flex-end;gap:9px}
  #gdModsPanel .gdGeodeMetric{margin-right:auto}
  #gdModsPanel .gdGeodeDesc{display:none}
  #gdModsPanel .gdGeodeFoot{height:42px;margin:0 -10px}
  #gdModsPanel .gdGeodeDetailFrame{width:calc(100vw - 16px);height:calc(100vh - 20px);flex-direction:column;border-width:2px}
  #gdModsPanel .gdGeodeCloseDetail{width:56px;height:56px;left:6px;top:6px;border-width:2px;z-index:6}
  #gdModsPanel .gdGeodeCloseDetail img{width:36px;height:36px}
  #gdModsPanel .gdGeodeDetailLeft{width:100%;max-height:42%;padding:10px 12px;border-right:0;border-bottom:2px solid #111014;border-radius:2px 2px 0 0}
  #gdModsPanel .gdGeodeDetailHead{padding-left:56px}
  #gdModsPanel .gdGeodeDetailName{font-size:21px}
  #gdModsPanel .gdGeodeDetailRight{padding:8px}
  #gdModsPanel .gdGeodeDetailTab{font-size:12px;padding:5px 9px}
  #gdModsPanel .gdGeodeDetailContent{padding:14px}
  #gdModsPanel .gdGeodeDetailContent h1{font-size:26px}
  #gdModsPanel .gdGeodeManage{margin-top:2px}
  #gdModsPanel .gdGeodeSettingsFrame{width:calc(100vw - 16px);height:calc(100vh - 20px);border-width:2px}
  #gdModsPanel .gdGeodeSettingsBody{padding:10px}
  #gdModsPanel .gdGeodeSetting{padding:9px 10px}
  #gdModsPanel .gdGeodeAboutFrame{width:calc(100vw - 16px);max-height:calc(100vh - 20px)}
}
`;
    document.head.appendChild(detailStyle);
    var button = document.createElement('button');
    button.id = 'gdModsBtn';
    button.setAttribute('data-noscramble', '');
    button.type = 'button';
    button.innerHTML = '<span class="gdModsBtnGem" aria-hidden="true"></span><span class="gdModsBtnLabel">Geode</span>';
    button.title = 'Geode web mods (F8)';
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', function () { openPanel('download'); });
    document.body.appendChild(button);

    panelElement = document.createElement('section');
    panelElement.id = 'gdModsPanel';
    panelElement.hidden = true;
    panelElement.setAttribute('data-noscramble', '');
    panelElement.tabIndex = -1;
    panelElement.setAttribute('role', 'dialog');
    panelElement.setAttribute('aria-modal', 'true');
    panelElement.setAttribute('aria-label', 'Geode web mods');
    panelElement.innerHTML = [
      '<div class="gdGeodeShade" aria-hidden="true"></div>',
      '<button type="button" class="gdGeodeBack" id="gdGeodeBack" aria-label="Close Geode">',
        '<svg viewBox="0 0 96 74" aria-hidden="true"><defs><linearGradient id="gdGeodeBackGrad" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ffb3ef"/><stop offset="1" stop-color="#d34fce"/></linearGradient></defs><path d="M92 8 20 37l72 29z" fill="url(#gdGeodeBackGrad)" stroke="#fff" stroke-width="5" stroke-linejoin="round"/><path d="M92 8 20 37l72 29z" fill="none" stroke="#120716" stroke-width="2"/></svg>',
      '</button>',
      '<div class="gdGeodePageInfo" id="gdGeodePageInfo"><i aria-hidden="true"></i><span id="gdGeodePageInfoText">PAGE 1/1 (TOTAL 2)</span></div>',
      '<div class="gdGeodeSide" id="gdGeodeSide">',
        '<button type="button" class="gdGeodeCircle" id="gdGeodeSideInstalled" title="Installed mods">' + ICONS.folder + '</button>',
        '<button type="button" class="gdGeodeCircle" id="gdGeodeSideSettings" title="About Geode"><img src="' + ASSET_BASE + 'img/settings.png" alt=""></button>',
        '<button type="button" class="gdGeodeCircle" id="gdGeodeSideReload" title="Reload mods"><img src="' + ASSET_BASE + 'img/reload.png" alt=""></button>',
      '</div>',

      '<div class="gdGeodeView" data-gd-view="browser">',
        '<div class="gdGeodeFrame">',
          '<div class="gdGeodeTopArt" aria-hidden="true"></div>',
          '<div class="gdGeodeTabs" role="tablist" aria-label="Geode mods">',
            '<button type="button" class="gdGeodeTab" data-gdmods-tab="installed" role="tab" aria-selected="false"><img src="' + ASSET_BASE + 'img/download.png" alt="">Installed</button>',
            '<button type="button" class="gdGeodeTab" data-gdmods-tab="featured" role="tab" aria-selected="false">' + ICONS.star + 'Featured</button>',
            '<button type="button" class="gdGeodeTab is-active" data-gdmods-tab="download" role="tab" aria-selected="true"><img src="' + ASSET_BASE + 'img/globe.png" alt="">Download</button>',
            '<button type="button" class="gdGeodeTab" data-gdmods-tab="recent" role="tab" aria-selected="false">' + ICONS.clock + 'Recent</button>',
          '</div>',
          '<div class="gdGeodeSearchRow">',
            '<div class="gdGeodeSearchWrap">',
              '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.2" fill="none" stroke="#d9cae7" stroke-width="2.4"/><path d="m15.2 15.2 5 5" stroke="#d9cae7" stroke-width="2.4" stroke-linecap="round"/></svg>',
              '<div id="gdGeodeSearch"></div>',
            '</div>',
            '<button type="button" class="gdGeodeSquare" id="gdGeodeSort" title="Sort mods">' + ICONS.sort + '</button>',
            '<button type="button" class="gdGeodeSquare" id="gdGeodeFilter" title="Filter mods">' + ICONS.filter + '</button>',
            '<button type="button" class="gdGeodeSquare is-close" id="gdGeodeClose" title="Close Geode" aria-label="Close Geode">' + ICONS.close + '</button>',
          '</div>',
          '<div class="gdGeodeList" id="gdGeodeList"></div>',
          '<div class="gdGeodeFoot" aria-hidden="true"></div>',
        '</div>',
      '</div>',

      '<div class="gdGeodeView" data-gd-view="detail" hidden>',
        '<div class="gdGeodeFrame gdGeodeDetailFrame" id="gdGeodeDetailFrame" data-gd-mod="jukebox">',
          '<button type="button" class="gdGeodeCloseDetail" id="gdGeodeCloseDetail" aria-label="Back to mod list"><img src="' + ASSET_BASE + 'img/close.png" alt=""></button>',
          '<div class="gdGeodeDetailLeft">',
            '<div class="gdGeodeDetailHead"><span id="gdGeodeDetailLogo"></span><div style="min-width:0"><div class="gdGeodeDetailName" id="gdGeodeDetailName">Jukebox</div><div class="gdGeodeDetailAuthor" id="gdGeodeDetailAuthor">BY MALT WEB PORT</div></div></div>',
            '<div class="gdGeodeDetailId" id="gdGeodeDetailId">(ID: malt.jukebox)</div>',
            '<div class="gdGeodeStatPanel" id="gdGeodeStats"></div>',
            '<div><div class="gdGeodeLabel">TAGS</div><div class="gdGeodeTags" id="gdGeodeDetailTags"></div></div>',
            '<div class="gdGeodeManage">',
              '<div class="gdGeodeLabel">MANAGE</div>',
              '<div class="gdGeodeManageRow"><button type="button" class="gdGeodeBlueButton" id="gdGeodeSettingsBtn">SETTINGS</button><button type="button" class="gdGeodeSwitch is-on" id="gdGeodeDetailToggle" role="switch" aria-checked="true" aria-label="Toggle mod"><span></span></button></div>',
              '<div class="gdGeodeDetailState" id="gdGeodeDetailState">INSTALLED AND ENABLED</div>',
              '<div class="gdGeodeLabel" style="margin-top:8px">LINKS</div>',
              '<div style="display:flex;gap:6px">',
                '<button type="button" class="gdGeodeSquare" style="width:40px;height:36px" data-gd-link="https://geode-sdk.org" title="Geode SDK">' + ICONS.homepage + '</button>',
                '<button type="button" class="gdGeodeSquare" style="width:40px;height:36px" data-gd-link="https://github.com/Ale7208/Geometry-Dash-Webport" title="Webport source">' + ICONS.github + '</button>',
              '</div>',
            '</div>',
          '</div>',
          '<div class="gdGeodeDetailRight">',
            '<div class="gdGeodeDetailTabs" role="tablist" aria-label="Mod details">',
              '<button type="button" class="gdGeodeDetailTab is-active" data-gd-detail-tab="description" role="tab" aria-selected="true">' + ICONS.chat + 'DESCRIPTION</button>',
              '<button type="button" class="gdGeodeDetailTab" data-gd-detail-tab="changelog" role="tab" aria-selected="false">' + ICONS.changelog + 'CHANGELOG</button>',
            '</div>',
            '<div class="gdGeodeDetailContent" id="gdGeodeDetailContent"></div>',
          '</div>',
        '</div>',
      '</div>',

      '<div class="gdGeodeView" data-gd-view="settings" hidden>',
        '<div class="gdGeodeFrame gdGeodeSettingsFrame">',
          '<div class="gdGeodeSettingsHead">',
            '<button type="button" class="gdGeodeRoundBack" id="gdGeodeSettingsBack" aria-label="Back to mod page">' + ICONS.back + '</button>',
            '<span id="gdGeodeSettingsLogo"></span>',
            '<div class="gdGeodeSettingsTitleWrap"><div class="gdGeodeSettingsTitle" id="gdGeodeSettingsTitle">Jukebox Settings</div><div class="gdGeodeSettingsSub" id="gdGeodeSettingsSub">Native web mod</div></div>',
            '<button type="button" class="gdGeodeCloseSmall" id="gdGeodeSettingsClose" aria-label="Close Geode">' + ICONS.close + '</button>',
          '</div>',
          '<div class="gdGeodeSettingsBody">',
            '<section data-gd-settings-pane="jukebox">',
              '<p class="gdGeodeLead">Replace a Newgrounds song download with an MP3 from your library. Files stay in this browser.</p>',
              '<div class="gdGeodeAddRow">',
                '<button type="button" id="gdModsAddFile" class="gdGeodeBlueButton">ADD MP3\u2026</button>',
                '<input id="gdModsFile" type="file" accept="audio/mpeg,.mp3" hidden>',
                '<div id="gdModsUrl"></div>',
                '<button type="button" id="gdModsAddUrl" class="gdGeodeBtn">IMPORT URL</button>',
              '</div>',
              '<label class="gdGeodeSetting"><div class="copy"><strong>Replace Newgrounds downloads</strong><small>Serve mapped MP3 bytes when the game requests a song ID.</small></div><input type="checkbox" id="gdModsJukeboxEnabled"></label>',
              '<div class="gdGeodeRecent" id="gdModsRecent" hidden></div>',
              '<div class="gdModsList is-empty" id="gdModsList">Loading library\u2026</div>',
              '<div class="gdModsDetail is-empty" id="gdModsDetail">Select a song to map it to a Newgrounds song ID.</div>',
            '</section>',
            '<section data-gd-settings-pane="qol" hidden>',
              '<label class="gdGeodeSetting"><div class="copy"><strong>QoLMod enabled</strong><small>Master switch for Auto Retry, speed and the overlay.</small></div><input type="checkbox" id="gdModsQolEnabled"></label>',
              '<label class="gdGeodeSetting"><div class="copy"><strong>Auto Retry</strong><small>Restart automatically after the player explodes.</small></div><input type="checkbox" id="gdModsAutoRetry"></label>',
              '<div class="gdGeodeSliderRow"><label for="gdModsRetryDelay">Retry delay</label><span id="gdModsRetryDelayVal">600 ms</span><input type="range" id="gdModsRetryDelay" min="150" max="2000" step="50"></div>',
              '<div class="gdGeodeSliderRow"><label for="gdModsSpeed">Game speed</label><span id="gdModsSpeedVal">1.0\u00d7</span><input type="range" id="gdModsSpeed" min="0.5" max="3" step="0.1" aria-label="Game speed"></div>',
              '<div class="gdGeodePresets"><button type="button" data-speed="0.5">0.5\u00d7</button><button type="button" data-speed="1">1\u00d7</button><button type="button" data-speed="1.5">1.5\u00d7</button><button type="button" data-speed="2">2\u00d7</button><button type="button" data-speed="3">3\u00d7</button></div>',
              '<label class="gdGeodeSetting"><div class="copy"><strong>FPS &amp; attempts overlay</strong><small>A small readout during play.</small></div><input type="checkbox" id="gdModsOverlay"></label>',
              '<div class="gdGeodeStatsRow"><span>Session deaths <b id="gdModsDeaths">0</b></span><span>Attempt <b id="gdModsAttempt">\u2013</b></span></div>',
              '<p class="gdGeodeLead" style="margin-top:10px">QoLMod web port: Auto Retry, speed control, FPS/attempt readout. Browser-native JavaScript, not a .geode DLL.</p>',
            '</section>',
          '</div>',
        '</div>',
      '</div>',

      '<div class="gdGeodeView" data-gd-view="about" hidden>',
        '<div class="gdGeodeFrame gdGeodeAboutFrame">',
          '<div class="gdGeodeAboutHead">',
            '<img src="' + ASSET_BASE + 'img/geode-logo-color.png" alt="">',
            '<div style="flex:1;min-width:0"><div class="gdGeodeAboutTitle">GEODE</div><div class="gdGeodeAboutSub">Geode-style mod menu for the web \u00b7 v' + VERSION + '</div></div>',
            '<button type="button" class="gdGeodeCloseSmall" id="gdGeodeAboutClose" aria-label="Close about">' + ICONS.close + '</button>',
          '</div>',
          '<div class="gdGeodeAboutBody">',
            '<p>This menu is styled after the real Geode mod loader. It manages native JavaScript ports that are built into this page.</p>',
            '<h3>What this is</h3>',
            '<ul><li>Jukebox and QoLMod run against the page audio bridge, network layer and WASM instance.</li><li>Windows x64 .geode DLLs cannot run in the WASM build, so there is no external mod file to handle.</li><li>Custom songs stay in IndexedDB in this browser.</li><li>Login, gjp2 and cloud-sync bodies are never inspected by mods.</li></ul>',
            '<h3>Shortcuts</h3>',
            '<p><b>F8</b> opens or closes this menu. <b>Esc</b> goes back one page, then closes the menu.</p>',
            '<h3>Developer API</h3>',
            '<p><code>GDMods.on("sound", fn)</code>, <code>GDMods.native.wrapImport(name, fn)</code>, <code>GDMods.native.instance</code>.</p>',
            '<div class="gdGeodeAboutActions"><button type="button" class="gdGeodeBlueButton" data-gd-about-jukebox>JUKEBOX SETTINGS</button><button type="button" class="gdGeodeBlueButton" data-gd-about-qol>QOLMOD SETTINGS</button></div>',
            '<p class="gdGeodeNote">Geode is a separate project by the Geode SDK team. This is an independent browser interface, not the Geode loader.</p>',
          '</div>',
        '</div>',
      '</div>',

      '<div id="gdModsStatus" role="status" aria-live="polite"></div>'
    ].join('');
    document.body.appendChild(panelElement);

    setupTextField(document.getElementById('gdModsUrl'), {
      placeholder: 'https://\u2026/song.mp3',
      ariaLabel: 'Song URL'
    });
    var searchField = document.getElementById('gdGeodeSearch');
    setupTextField(searchField, {
      placeholder: 'Search Mods',
      ariaLabel: 'Search mods'
    });
    searchField.classList.add('gdGeodeSearchField');
    var fps = document.createElement('div');
    fps.id = 'gdModsFps';
    fps.setAttribute('data-noscramble', '');
    fps.hidden = true;
    document.body.appendChild(fps);
    overlayElement = fps;

    var toast = document.createElement('div');
    toast.id = 'gdModsToast';
    toast.setAttribute('data-noscramble', '');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);

    panelElement.addEventListener('click', function (event) {
      var target = event.target;

      var toggle = target.closest('[data-gd-toggle]');
      if (toggle) {
        var toggleId = toggle.getAttribute('data-gd-toggle');
        setModEnabled(toggleId, !isModEnabled(toggleId));
        event.stopPropagation();
        return;
      }
      if (target.closest('#gdGeodeDetailToggle')) {
        if (uiState.mod) setModEnabled(uiState.mod, !isModEnabled(uiState.mod));
        return;
      }

      var tab = target.closest('[data-gdmods-tab]');
      if (tab) { showTab(tab.getAttribute('data-gdmods-tab')); return; }

      var row = target.closest('#gdGeodeList [data-gd-mod]');
      if (row) { openMod(row.getAttribute('data-gd-mod')); return; }

      var detailTab = target.closest('[data-gd-detail-tab]');
      if (detailTab) {
        uiState.detailTab = detailTab.getAttribute('data-gd-detail-tab');
        renderDetailView();
        return;
      }

      if (target.closest('#gdGeodeBack') || target.closest('#gdGeodeClose')) { closePanel(); return; }
      if (target.closest('#gdGeodeCloseDetail')) { showView('browser'); return; }
      if (target.closest('#gdGeodeSettingsBtn')) { openSettings(uiState.mod || 'jukebox'); return; }
      if (target.closest('#gdGeodeSettingsBack')) { openMod(uiState.mod || 'jukebox'); return; }
      if (target.closest('#gdGeodeSettingsClose')) { closePanel(); return; }
      if (target.closest('#gdGeodeSideInstalled')) { showTab('installed'); return; }
      if (target.closest('#gdGeodeSideSettings')) { showView('about'); return; }
      if (target.closest('#gdGeodeSideReload')) {
        refreshSongs().then(function () {
          renderRecent();
          renderDetail();
          renderModList();
          setStatus('Mod list refreshed.');
        }).catch(function (error) {
          setStatus(error.message || String(error), true);
        });
        return;
      }
      if (target.closest('#gdGeodeAboutClose')) { showView('browser'); return; }
      if (target.closest('[data-gd-about-jukebox]')) { openSettings('jukebox'); return; }
      if (target.closest('[data-gd-about-qol]')) { openSettings('qol'); return; }

      var link = target.closest('[data-gd-link]');
      if (link) {
        try { window.open(link.getAttribute('data-gd-link'), '_blank', 'noopener'); } catch (e) {}
        return;
      }
    });

    document.getElementById('gdGeodeSort').addEventListener('click', function () {
      uiState.sort = uiState.sort === 'name' ? 'order' : 'name';
      renderModList();
      setStatus(uiState.sort === 'name' ? 'Sorted by name.' : 'Sorted by default order.');
    });

    document.getElementById('gdGeodeFilter').addEventListener('click', function () {
      var order = ['all', 'enabled', 'disabled'];
      uiState.filter = order[(order.indexOf(uiState.filter) + 1) % order.length];
      renderModList();
      setStatus('Filter: ' + uiState.filter + '.');
    });

    searchField.addEventListener('input', function () {
      uiState.query = getTextFieldValue(searchField);
      renderModList();
    });
    searchField.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      var first = document.querySelector('#gdGeodeList [data-gd-mod]');
      if (first) openMod(first.getAttribute('data-gd-mod'));
    });

    panelElement.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      var row = event.target.closest && event.target.closest('#gdGeodeList [data-gd-mod]');
      if (!row) return;
      event.preventDefault();
      openMod(row.getAttribute('data-gd-mod'));
    });

    panelElement.addEventListener('pointerdown', function (event) {
      if (event.target === panelElement || event.target.classList.contains('gdGeodeShade')) {
        closePanel();
      }
    });

    window.addEventListener('keydown', function (event) {
      if (event.code === 'F8' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        togglePanel();
        return;
      }
      if (!window.__gdModsPanelOpen) return;
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (uiState.view === 'settings') openMod(uiState.settingsMod || uiState.mod || 'jukebox');
        else if (uiState.view === 'detail' || uiState.view === 'about') showView('browser');
        else closePanel();
        return;
      }
      if (event.code === 'Tab') {
        var focusables = Array.prototype.slice.call(panelElement.querySelectorAll(
          'button:not(:disabled),input:not([type=hidden]),select,textarea,[contenteditable],[tabindex="0"]'
        )).filter(function (element) {
          return element.offsetParent !== null;
        });
        if (!focusables.length) return;
        event.preventDefault();
        event.stopPropagation();
        var current = focusables.indexOf(document.activeElement);
        var next = current === -1
          ? (event.shiftKey ? focusables.length - 1 : 0)
          : (current + (event.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
        try { focusables[next].focus({ preventScroll: true }); } catch (e) { focusables[next].focus(); }
      }
    }, true);
    var fileButton = document.getElementById('gdModsAddFile');
    var fileInput = document.getElementById('gdModsFile');
    fileButton.addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      if (!/\.mp3$/i.test(file.name)) {
        setStatus('Choose an MP3 file.', true);
        return;
      }
      setStatus('Reading ' + file.name + '\u2026');
      file.arrayBuffer().then(function (bytes) {
        return addSongBytes(bytes, { filename: file.name });
      }).then(function (id) {
        selectedSongId = id;
        setStatus('Added ' + (songById[id] ? songById[id].name : file.name) + '.');
        renderDetail();
      }).catch(function (error) {
        setStatus(error.message || String(error), true);
      });
    });

    var urlButton = document.getElementById('gdModsAddUrl');
    var urlInput = document.getElementById('gdModsUrl');
    var importing = false;
    function importFromInput() {
      if (importing) return;
      importing = true;
      urlButton.disabled = true;
      importUrl(getTextFieldValue(urlInput)).then(function () {
        urlInput.textContent = '';
        urlInput.dispatchEvent(new Event('blur'));
      }).catch(function (error) {
        setStatus(error.message || String(error), true);
      }).then(function () {
        importing = false;
        urlButton.disabled = false;
      });
    }
    urlButton.addEventListener('click', importFromInput);
    urlInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); importFromInput(); }
    });

    document.getElementById('gdModsJukeboxEnabled').addEventListener('change', function (event) {
      setModEnabled('jukebox', event.target.checked);
    });

    document.getElementById('gdModsQolEnabled').addEventListener('change', function (event) {
      setModEnabled('qol', event.target.checked);
    });

    document.getElementById('gdModsList').addEventListener('click', function (event) {
      var actionButton = event.target.closest('[data-song-action]');
      if (!actionButton) return;
      var card = actionButton.closest('[data-song-id]');
      if (!card) return;
      var song = songById[card.getAttribute('data-song-id')];
      if (!song) return;
      var action = actionButton.getAttribute('data-song-action');
      if (action === 'play') {
        if (preview.songId === song.id) stopPreview();
        else playPreview(song);
      } else if (action === 'select') {
        setSelectedSong(song.id);
      } else if (action === 'delete') {
        if (!confirm('Delete "' + song.name + '" from the Jukebox library?')) return;
        removeSong(song.id).then(function () {
          setStatus('Deleted ' + song.name + '.');
        }).catch(function (error) {
          setStatus(error.message || String(error), true);
        });
      }
    });

    document.getElementById('gdModsDetail').addEventListener('click', function (event) {
      var actionButton = event.target.closest('[data-detail-action]');
      if (!actionButton) return;
      var song = selectedSong();
      if (!song) return;
      var action = actionButton.getAttribute('data-detail-action');
      if (action === 'map') {
        var input = document.getElementById('gdModsNgId');
        mapSong(getTextFieldValue(input), song.id);
      } else if (action === 'unmap') {
        unmapSong(actionButton.getAttribute('data-ng-id'));
      } else if (action === 'global') {
        setGlobalSong(song.id);
      } else if (action === 'delete') {
        if (!confirm('Delete "' + song.name + '" from the Jukebox library?')) return;
        removeSong(song.id).then(function () {
          setStatus('Deleted ' + song.name + '.');
        }).catch(function (error) {
          setStatus(error.message || String(error), true);
        });
      } else if (action === 'stop') {
        if (preview.songId === song.id) stopPreview();
        else playPreview(song);
      }
    });

    document.getElementById('gdModsDetail').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && event.target && event.target.id === 'gdModsNgId') {
        event.preventDefault();
        var song = selectedSong();
        if (song) mapSong(getTextFieldValue(event.target), song.id);
      }
    });

    document.getElementById('gdModsRecent').addEventListener('click', function (event) {
      var recentButton = event.target.closest('[data-recent-id]');
      if (!recentButton) return;
      var id = recentButton.getAttribute('data-recent-id');
      if (selectedSongId) {
        mapSong(id, selectedSongId);
      } else {
        var input = document.getElementById('gdModsNgId');
        if (input) { input.textContent = id; input.focus(); }
        setStatus('Song ID ' + id + ' filled in. Select a song and press Map song ID.');
      }
    });

    document.getElementById('gdModsAutoRetry').addEventListener('change', function (event) {
      settings.qol.autoRetry = event.target.checked;
      saveSettings();
      if (!settings.qol.autoRetry && retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      setStatus(settings.qol.autoRetry ? 'Auto Retry on.' : 'Auto Retry off.');
    });

    document.getElementById('gdModsRetryDelay').addEventListener('input', function (event) {
      settings.qol.retryDelay = Math.round(clampNumber(event.target.value, 150, 2000, 600));
      saveSettings();
      syncQolControls();
    });

    document.getElementById('gdModsSpeed').addEventListener('input', function (event) {
      setSpeed(event.target.value);
    });

    panelElement.querySelectorAll('[data-speed]').forEach(function (speedButton) {
      speedButton.addEventListener('click', function () {
        setSpeed(speedButton.getAttribute('data-speed'));
      });
    });

    document.getElementById('gdModsOverlay').addEventListener('change', function (event) {
      settings.qol.overlay = event.target.checked;
      saveSettings();
      updateOverlayText();
    });

    /* Add a Geode entry to the page's Tab tools menu. */
    (function attachUtilityButton() {
      var tried = 0;
      function attach() {
        tried += 1;
        var box = document.querySelector('#gdUtilityMenu .gdMenuButtons');
        if (box && !document.getElementById('gdModsMenuBtn')) {
          var menuButton = document.createElement('button');
          menuButton.type = 'button';
          menuButton.id = 'gdModsMenuBtn';
          menuButton.textContent = 'Geode';
          menuButton.addEventListener('click', function () { openPanel('download'); });
          box.appendChild(menuButton);
          return;
        }
        if (!box && tried < 100) setTimeout(attach, 200);
      }
      attach();
    })();

    /* Embedded copies use Malt's own Geode button; standalone copies get one. */
    var embedded = window.parent && window.parent !== window;
    function updateButtonVisibility() {
      button.hidden = embedded || (window.gdInLevel === true && window.gdLevelComplete !== true);
      postState();
    }
    window.addEventListener('gd-inlevel', updateButtonVisibility);
    window.addEventListener('gd-levelcomplete', updateButtonVisibility);
    window.addEventListener('gd-levelcomplete-exit', updateButtonVisibility);
    updateButtonVisibility();

    function postState() {
      if (!embedded) return;
      try {
        window.parent.postMessage({
          type: 'gdmods-state',
          inLevel: window.gdInLevel === true,
          complete: window.gdLevelComplete === true
        }, location.origin);
      } catch (e) {}
    }
    setInterval(postState, 1500);

    refreshSongs().catch(function () {});
    renderRecent();
    renderDetail();
    syncQolControls();
    showView('browser');
    renderModList();
    renderDetailView();

    /* Open automatically when Malt or a link asks for it. */
    var params = new URLSearchParams(location.search);
    if (params.get('mods') === '1' || location.hash === '#mods') {
      setTimeout(function () { openPanel('download'); }, 0);
    }
    window.addEventListener('message', function (event) {
      if (event.source !== window.parent) return;
      if (event.origin !== location.origin) return;
      var type = event.data && event.data.type;
      if (type === 'malt-gd-mods') openPanel('download');
    });
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                         */
  /* ------------------------------------------------------------------ */

  window.GDMods = {
    version: VERSION,
    on: on,
    off: off,
    emit: emit,
    settings: {
      get: cloneSettings,
      set: function (path, value) {
        var parts = String(path || '').split('.');
        if (parts.length !== 2) throw new Error('Use "jukebox.key" or "qol.key".');
        var group = parts[0];
        var key = parts[1];
        if (!settings[group] || typeof settings[group] !== 'object') throw new Error('Unknown settings group.');
        settings[group][key] = value;
        saveSettings();
      }
    },
    jukebox: {
      list: function () { return songs.slice(); },
      addBytes: addSongBytes,
      addUrl: importUrl,
      remove: removeSong,
      bytes: getSongBytes,
      map: mapSong,
      unmap: unmapSong,
      setGlobal: setGlobalSong,
      recent: function () { return recentIds.slice(); },
      parseUrl: parseSongUrl,
      refresh: refreshSongs
    },
    qol: {
      setSpeed: setSpeed,
      setAutoRetry: function (value) {
        settings.qol.autoRetry = !!value;
        saveSettings();
        if (!value && retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        syncQolControls();
      },
      setRetryDelay: function (value) {
        settings.qol.retryDelay = Math.round(clampNumber(value, 150, 2000, 600));
        saveSettings();
        syncQolControls();
      },
      stats: function () { return { levelDeaths: stats.levelDeaths, sessionDeaths: stats.sessionDeaths }; }
    },
    ui: {
      open: openPanel,
      close: closePanel,
      toggle: togglePanel,
      isOpen: function () { return !!(panelElement && !panelElement.hidden); }
    },
    native: {
      get instance() { return nativeState.instance; },
      get exports() { return nativeState.instance && nativeState.instance.exports; },
      get imports() { return nativeState.imports; },
      wrapImport: wrapImport,
      onInstance: onInstance,
      table: function () {
        return nativeState.instance && nativeState.instance.exports &&
          nativeState.instance.exports.__indirect_function_table;
      }
    }
  };

  /* Boot. */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initUI, { once: true });
  } else {
    initUI();
  }

  /* Apply the saved speed once the game runtime exists. */
  var speedReady = false;
  function applySavedSpeed() {
    if (speedReady) return;
    if (!runtimeReady()) return;
    speedReady = true;
    patchSpeed(settings.qol.enabled ? settings.qol.speed : 1);
    syncQolControls();
  }
  var speedWait = setInterval(function () {
    applySavedSpeed();
    if (speedReady) clearInterval(speedWait);
  }, 500);
  applySavedSpeed();

  refreshSongs().catch(function () {});
})();
