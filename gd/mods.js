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

  var VERSION = '1.1.0';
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
      qol: { autoRetry: false, retryDelay: 600, speed: 1, overlay: false }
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
    if (runtimeReady()) patchSpeed(value);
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
    if (retryTimer || !settings.qol.autoRetry) return;
    retryTimer = setTimeout(function () {
      retryTimer = null;
      if (!settings.qol.autoRetry) return;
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
      if (settings.qol.autoRetry) scheduleRetry();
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
    overlayElement.hidden = !settings.qol.overlay;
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
    if (auto) auto.checked = settings.qol.autoRetry;
    if (delay) delay.value = String(settings.qol.retryDelay);
    if (delayValue) delayValue.textContent = settings.qol.retryDelay + ' ms';
    if (speed) speed.value = String(settings.qol.speed);
    if (speedValueLabel) speedValueLabel.textContent = settings.qol.speed.toFixed(1) + '\u00d7';
    if (overlay) overlay.checked = settings.qol.overlay;
    if (enabled) enabled.checked = settings.jukebox.enabled;
    updateOverlayText();
  }

  function showTab(name) {
    if (!panelElement) return;
    var tabs = panelElement.querySelectorAll('[data-gdmods-tab]');
    var panes = panelElement.querySelectorAll('[data-gdmods-pane]');
    Array.prototype.forEach.call(tabs, function (tab) {
      var active = tab.getAttribute('data-gdmods-tab') === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Array.prototype.forEach.call(panes, function (pane) {
      pane.hidden = pane.getAttribute('data-gdmods-pane') !== name;
    });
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
    if (tab) showTab(tab);
    refreshSongs().catch(function () {});
    renderRecent();
    renderDetail();
    syncQolControls();
    setTimeout(function () {
      var target = panelElement.querySelector('.gdModsTab.is-active') || panelElement;
      try { target.focus({ preventScroll: true }); } catch (e) {}
    }, 0);
  }

  function closePanel() {
    if (!panelElement || panelElement.hidden) return;
    panelElement.hidden = true;
    window.__gdModsPanelOpen = false;
    stopPreview();
    if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    lastFocus = null;
  }

  function togglePanel() {
    if (panelElement && !panelElement.hidden) closePanel();
    else openPanel('download');
  }

  function initUI() {
    if (document.getElementById('gdModsPanel')) {
      panelElement = document.getElementById('gdModsPanel');
      return;
    }

    var style = document.createElement('style');
    style.id = 'gdModsStyles';
    style.textContent = [
      '#gdModsBtn{position:fixed;left:12px;bottom:12px;z-index:79;display:inline-flex;align-items:center;gap:7px;padding:8px 12px;border:1px solid #a78bfa88;border-radius:8px;background:linear-gradient(180deg,#7c3aed,#5b21b6);color:#f8f3ff;font:600 11px/1 monospace;letter-spacing:.05em;cursor:pointer;box-shadow:0 4px 18px #4c1d9566;backdrop-filter:blur(5px)}',
      '#gdModsBtn,#gdModsFps,#gdModsToast{font-family:ScSans,sans-serif!important;font-weight:400!important}',
      '#gdModsBtn:hover{background:linear-gradient(180deg,#8b5cf6,#6d28d9);border-color:#d8b4febb}',
      '#gdModsBtn[hidden]{display:none!important}',
      '#gdModsBtn .gdModsBtnGem{width:10px;height:10px;border-radius:2px;background:linear-gradient(135deg,#f5d0fe,#c084fc 45%,#7e22ce);transform:rotate(45deg);box-shadow:0 0 7px #e9d5ff99;flex-shrink:0}',
      '#gdModsBtn .gdModsBtnLabel{transform:translateY(-1px)}',
      '#gdModsPanel{position:fixed;left:12px;bottom:12px;z-index:80;display:flex;flex-direction:column;width:min(760px,calc(100vw - 24px));max-height:calc(100vh - 80px);box-sizing:border-box;background:rgba(16,12,24,.985);border:1px solid #4a3574;border-radius:12px;box-shadow:0 24px 70px #000d,inset 0 0 0 1px #8b5cf61f;color:#e6e0f0;font:12px/1.45 monospace;overflow:hidden}',
      '#gdModsPanel[hidden]{display:none!important}',
      '#gdModsPanel,#gdModsPanel *{font-family:ScSans,sans-serif!important;font-weight:400!important;box-sizing:border-box}',
      '#gdModsPanel h2,#gdModsPanel h3,#gdModsPanel p{margin:0}',
      '.gdModsHead{display:flex;align-items:center;gap:12px;padding:10px 12px;border-bottom:1px solid #352650;background:linear-gradient(180deg,#251a3d,#1a132b)}',
      '.gdModsBrand{display:flex;align-items:center;gap:9px;min-width:0}',
      '.gdModsGem{width:14px;height:14px;border-radius:3px;background:linear-gradient(135deg,#f0abfc,#a855f7 50%,#6b21a8);transform:rotate(45deg);box-shadow:0 0 10px #a855f788;flex-shrink:0}',
      '.gdModsBrand strong{color:#fff;font:700 14px monospace;letter-spacing:.06em;white-space:nowrap}',
      '.gdModsVer{color:#9b8db8;font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.gdModsTabs{display:flex;gap:4px;margin-left:auto}',
      '#gdModsPanel .gdModsTab{padding:5px 9px;border:1px solid transparent;border-radius:6px;background:transparent;color:#9f94b8;font:11px monospace;cursor:pointer}',
      '#gdModsPanel .gdModsTab:hover{background:#2a2040;color:#eee6ff}',
      '#gdModsPanel .gdModsTab.is-active{background:#3b2a60;border-color:#7c5fb0;color:#f5ecff;box-shadow:inset 0 0 0 1px #a855f733}',
      '#gdModsPanel .gdModsClose{border:0;background:transparent;color:#9b8db8;font:18px/1 monospace;cursor:pointer;padding:3px 5px;border-radius:4px}',
      '#gdModsPanel .gdModsClose:hover{background:#2f2249;color:#fff}',
      '.gdModsBody{overflow:auto;padding:12px}',
      '.gdModsPane[hidden]{display:none!important}',
      '.gdModsLead{color:#b6a9cf;margin-bottom:10px}',
      '.gdModsRow{display:flex;gap:6px;align-items:center;margin:8px 0;flex-wrap:wrap}',
      '.gdModsTextInput{flex:1;min-width:130px;min-height:31px;padding:7px 8px;border:1px solid #43325f;border-radius:5px;background:#140f20;color:#eee6ff;font:12px/1.5 ScSans,sans-serif!important;font-weight:400!important;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:text;outline:none;position:relative}',
      '.gdModsTextInput:focus{border-color:#a78bfa;box-shadow:0 0 0 1px #a78bfa55}',
      '.gdModsTextPlaceholder{position:absolute;left:9px;top:50%;transform:translateY(-50%);color:#756a8f;pointer-events:none;white-space:nowrap;font-family:ScSans,sans-serif!important;font-weight:400!important}',
      '.gdModsTextInput.is-narrow{flex:0 1 150px;min-width:110px}',
      '.gdModsRow input:focus,.gdModsRow button:focus-visible,#gdModsPanel .gdModsTab:focus-visible,#gdModsPanel .gdModsClose:focus-visible,.gdModsSong button:focus-visible,.gdModsTextInput:focus-visible,#gdModsPanel input:focus-visible,#gdModsPanel .gdGeodeAction:focus-visible{outline:1px solid #c4b5fd;outline-offset:1px}',
      '#gdModsPanel button{padding:6px 9px;border:1px solid #453263;border-radius:5px;background:#241a38;color:#e6dcf7;font:11px monospace;cursor:pointer}',
      '#gdModsPanel button:hover:not(:disabled){background:#322349;border-color:#7c5fb0}',
      '#gdModsPanel button:disabled{opacity:.5;cursor:wait}',
      '#gdModsPanel button.gdModsPrimary{background:#4c1d95;border-color:#7c3aed;color:#f3e8ff}',
      '#gdModsPanel button.gdModsPrimary:hover{background:#5b21b6}',
      '#gdModsPanel button.is-danger{color:#ffb7b7;border-color:#5d3939}',
      '#gdModsPanel button.is-danger:hover{background:#3a2525}',
      '.gdGeodeCards{display:flex;flex-direction:column;gap:8px;margin:10px 0}',
      '.gdGeodeCard{display:flex;gap:11px;align-items:flex-start;padding:10px;border:1px solid #3b2d5c;border-radius:9px;background:linear-gradient(180deg,#1e172e,#181222)}',
      '.gdGeodeIcon{width:40px;height:40px;border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:11px;letter-spacing:.03em;color:#fff;flex-shrink:0;box-shadow:inset 0 0 0 1px #ffffff26,0 3px 10px #0006}',
      '.gdGeodeIcon-audio{background:linear-gradient(135deg,#2563eb,#7c3aed)}',
      '.gdGeodeIcon-qol{background:linear-gradient(135deg,#0f766e,#7c3aed)}',
      '.gdGeodeInfo{min-width:0;flex:1}',
      '.gdGeodeTitleRow{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap}',
      '.gdGeodeTitleRow strong{color:#f6f0ff;font-size:13px;letter-spacing:.02em}',
      '.gdGeodeVersion{color:#8f84a8;font-size:9px}',
      '.gdGeodeBadge{padding:2px 6px;border:1px solid #3f7a58;border-radius:999px;background:#16301f;color:#8ee0a8;font-size:9px}',
      '.gdGeodeAuthor{color:#a191c4!important;font-size:10px!important;margin:2px 0 4px!important}',
      '.gdGeodeDesc{color:#c3b8d8!important;font-size:10px!important;line-height:1.5!important;margin:0 0 6px!important}',
      '.gdGeodeTags{display:flex;gap:4px;flex-wrap:wrap}',
      '.gdGeodeTags span{padding:2px 6px;border:1px solid #3b2d59;border-radius:4px;background:#1c1529;color:#ad9eca;font-size:9px}',
      '#gdModsPanel .gdGeodeAction{align-self:center;flex-shrink:0;background:#3b2566;border-color:#6d4aa8;color:#eadcff}',
      '#gdModsPanel .gdGeodeAction:hover{background:#4a2f7d;border-color:#a78bfa}',
      '.gdModsRecent{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin:8px 0;color:#8f84a8}',
      '.gdModsRecentLabel{font-size:10px;color:#82779d}',
      '.gdModsRecent button{padding:3px 6px!important;font-size:10px!important;background:#1b1529!important}',
      '.gdModsList{display:flex;flex-direction:column;gap:5px;max-height:33vh;overflow:auto;margin-top:6px;border-top:1px solid #2c2044;padding-top:7px}',
      '.gdModsList.is-empty,.gdModsDetail.is-empty,.gdModsMuted{color:#8c80a4;padding:8px 0}',
      '.gdModsSong{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:7px 8px;border:1px solid #32254a;border-radius:6px;background:#191224}',
      '.gdModsSong.is-selected{border-color:#7c5fb0;background:#231736}',
      '.gdModsSongMain{min-width:0}',
      '.gdModsSongName{color:#eee6ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.gdModsSongMeta{color:#9488ad;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:min(440px,48vw)}',
      '.gdModsSongActions{display:flex;gap:4px;flex-shrink:0}',
      '.gdModsSongActions button{padding:4px 7px!important;font-size:10px!important}',
      '.gdModsDetail{margin-top:9px;padding:9px;border:1px solid #3a2a58;border-radius:6px;background:#181123}',
      '.gdModsDetailHead{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px}',
      '.gdModsDetail p{color:#9f93b8;font-size:10px;margin:4px 0 7px}',
      '.gdModsChips{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0}',
      '.gdModsChip{display:inline-flex;align-items:center;gap:3px;padding:3px 5px;border:1px solid #4a376b;border-radius:4px;background:#201635;color:#d6c7f0;font-size:10px}',
      '.gdModsChip button{border:0!important;background:transparent!important;padding:0 2px!important;color:#ff9f9f!important;font-size:12px!important}',
      '.gdModsDetailActions{margin-bottom:0}',
      '.gdModsSetting{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid #2c2044}',
      '.gdModsSetting label{color:#eee6ff;font-weight:700}',
      '.gdModsSetting p{color:#9488ad;font-size:10px;margin-top:2px}',
      '.gdModsSetting input[type=checkbox]{width:15px;height:15px;accent-color:#a855f7;margin-top:2px}',
      '.gdModsSub{display:grid;grid-template-columns:1fr auto;gap:4px 10px;align-items:center}',
      '.gdModsSub input[type=range]{grid-column:1/-1}',
      '#gdModsPanel input[type=range]{width:100%;accent-color:#a855f7}',
      '.gdModsSpeedRow{justify-content:space-between}',
      '.gdModsStats{display:flex;gap:18px;padding:8px 0;color:#a99cc2;font-size:11px}',
      '.gdModsStats b{color:#f0e8ff}',
      '.gdModsNote{color:#8c80a4!important;font-size:10px!important;margin-top:8px!important}',
      '.gdModsFoot{display:flex;justify-content:space-between;gap:10px;padding:7px 12px;border-top:1px solid #2c2044;background:#120d1c;color:#9488ad;font-size:10px;min-height:28px;align-items:center}',
      '#gdModsStatus{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#gdModsStatus.is-error{color:#ffb0b0}',
      '.gdModsHint{color:#756a8f;white-space:nowrap}',
      '#gdModsFps{position:fixed;left:12px;top:52px;z-index:60;padding:3px 6px;border-radius:4px;background:#0009;color:#9be3a9;font:10px/1.3 monospace;pointer-events:none;text-shadow:0 1px 1px #000}',
      '#gdModsFps[hidden]{display:none!important}',
      '#gdModsToast{position:fixed;left:50%;bottom:16px;z-index:81;transform:translate(-50%,10px);max-width:80vw;padding:6px 10px;border:1px solid #6d4aa8;border-radius:6px;background:#1d1430ee;color:#eadcff;font:11px monospace;opacity:0;pointer-events:none;transition:opacity .16s ease,transform .16s ease;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '#gdModsToast.is-open{opacity:1;transform:translate(-50%,0)}',
      '@media (max-width:620px){.gdModsVer{display:none}.gdModsBrand strong{font-size:12px}.gdModsHead{gap:6px;padding:8px}.gdModsBody{padding:9px}#gdModsPanel .gdModsTab{padding:4px 6px;font-size:10px}.gdModsSongMeta{max-width:36vw}.gdModsList{max-height:30vh}.gdGeodeCard{flex-wrap:wrap}.gdGeodeAction{width:100%}}'
    ].join('\n');
    document.head.appendChild(style);
    try {
      if (document.fonts && document.fonts.load) document.fonts.load('12px ScSans').catch(function () {});
    } catch (e) {}

    var button = document.createElement('button');
    button.id = 'gdModsBtn';
    button.type = 'button';
    button.innerHTML = '<span class="gdModsBtnGem" aria-hidden="true"></span><span class="gdModsBtnLabel">Geode</span>';
    button.title = 'Geode web mods (F8)';
    button.setAttribute('aria-haspopup', 'dialog');
    button.addEventListener('click', function () { openPanel('download'); });
    document.body.appendChild(button);

    panelElement = document.createElement('section');
    panelElement.id = 'gdModsPanel';
    panelElement.hidden = true;
    panelElement.tabIndex = -1;
    panelElement.setAttribute('role', 'dialog');
    panelElement.setAttribute('aria-modal', 'false');
    panelElement.setAttribute('aria-label', 'Geode web mods');
    panelElement.innerHTML = [
      '<header class="gdModsHead">',
        '<div class="gdModsBrand"><span class="gdModsGem" aria-hidden="true"></span><strong>Geode</strong><span class="gdModsVer">web mods \u00b7 v' + VERSION + '</span></div>',
        '<div class="gdModsTabs" role="tablist" aria-label="Geode web mods">',
          '<button type="button" class="gdModsTab is-active" data-gdmods-tab="download" role="tab" aria-selected="true">Download</button>',
          '<button type="button" class="gdModsTab" data-gdmods-tab="jukebox" role="tab" aria-selected="false">Jukebox</button>',
          '<button type="button" class="gdModsTab" data-gdmods-tab="qol" role="tab" aria-selected="false">QoLMod</button>',
          '<button type="button" class="gdModsTab" data-gdmods-tab="about" role="tab" aria-selected="false">About</button>',
        '</div>',
        '<button type="button" class="gdModsClose" id="gdModsClose" aria-label="Close Geode mods">\u00d7</button>',
      '</header>',
      '<div class="gdModsBody">',
        '<section class="gdModsPane" data-gdmods-pane="download">',
          '<p class="gdModsLead">The mods ported to this browser build are listed below. They are built in and ready to configure.</p>',
          '<div class="gdGeodeCards">',
            '<article class="gdGeodeCard">',
              '<div class="gdGeodeIcon gdGeodeIcon-audio" aria-hidden="true">JB</div>',
              '<div class="gdGeodeInfo">',
                '<div class="gdGeodeTitleRow"><strong>Jukebox</strong><span class="gdGeodeVersion">v' + VERSION + '</span><span class="gdGeodeBadge">Installed</span></div>',
                '<p class="gdGeodeAuthor">Malt web port \u00b7 Audio</p>',
                '<p class="gdGeodeDesc">Replace Newgrounds song downloads with your own MP3 library, stored in this browser.</p>',
                '<div class="gdGeodeTags"><span>Newgrounds</span><span>MP3</span><span>IndexedDB</span></div>',
              '</div>',
              '<button type="button" class="gdGeodeAction" data-geode-open="jukebox">Configure</button>',
            '</article>',
            '<article class="gdGeodeCard">',
              '<div class="gdGeodeIcon gdGeodeIcon-qol" aria-hidden="true">QoL</div>',
              '<div class="gdGeodeInfo">',
                '<div class="gdGeodeTitleRow"><strong>QoLMod</strong><span class="gdGeodeVersion">v' + VERSION + '</span><span class="gdGeodeBadge">Installed</span></div>',
                '<p class="gdGeodeAuthor">Malt web port \u00b7 Gameplay</p>',
                '<p class="gdGeodeDesc">Auto Retry, a 0.5\u00d7\u20133\u00d7 game-speed slider and an FPS / attempt overlay.</p>',
                '<div class="gdGeodeTags"><span>Auto Retry</span><span>Speed</span><span>Overlay</span></div>',
              '</div>',
              '<button type="button" class="gdGeodeAction" data-geode-open="qol">Configure</button>',
            '</article>',
          '</div>',
          '<p class="gdModsNote">Geode-style interface for the browser. Jukebox and QoLMod are native JavaScript ports; Windows .geode DLLs cannot run in the WASM build.</p>',
        '</section>',
        '<section class="gdModsPane" data-gdmods-pane="jukebox" hidden>',
          '<p class="gdModsLead">Replace a Newgrounds song download with an MP3 from your library. Files stay in this browser.</p>',
          '<div class="gdModsRow">',
            '<button type="button" id="gdModsAddFile" class="gdModsPrimary">Add MP3\u2026</button>',
            '<input id="gdModsFile" type="file" accept="audio/mpeg,.mp3" hidden>',
            '<div id="gdModsUrl" class="gdModsTextInput" contenteditable="plaintext-only" role="textbox" aria-label="Song URL" spellcheck="false" data-placeholder="https://\u2026/song.mp3"></div>',
            '<button type="button" id="gdModsAddUrl">Import URL</button>',
          '</div>',
          '<label class="gdModsRow" style="color:#999;font-size:10px"><input type="checkbox" id="gdModsJukeboxEnabled"> Replace Newgrounds downloads</label>',
          '<div class="gdModsRecent" id="gdModsRecent" hidden></div>',
          '<div class="gdModsList is-empty" id="gdModsList">Loading library\u2026</div>',
          '<div class="gdModsDetail is-empty" id="gdModsDetail">Select a song to map it to a Newgrounds song ID.</div>',
        '</section>',
        '<section class="gdModsPane" data-gdmods-pane="qol" hidden>',
          '<div class="gdModsSetting">',
            '<div><label for="gdModsAutoRetry">Auto Retry</label><p>Restart automatically after the player explodes.</p></div>',
            '<input type="checkbox" id="gdModsAutoRetry">',
          '</div>',
          '<div class="gdModsSetting gdModsSub">',
            '<label for="gdModsRetryDelay">Retry delay</label><span id="gdModsRetryDelayVal">600 ms</span>',
            '<input type="range" id="gdModsRetryDelay" min="150" max="2000" step="50">',
          '</div>',
          '<div class="gdModsSetting">',
            '<div><label for="gdModsSpeed">Game speed</label><p>Scales the game clock. High values can make physics unstable.</p></div>',
            '<span id="gdModsSpeedVal">1.0\u00d7</span>',
          '</div>',
          '<input type="range" id="gdModsSpeed" min="0.5" max="3" step="0.1" aria-label="Game speed">',
          '<div class="gdModsRow gdModsSpeedRow">',
            '<button type="button" data-speed="0.5">0.5\u00d7</button>',
            '<button type="button" data-speed="1">1\u00d7</button>',
            '<button type="button" data-speed="1.5">1.5\u00d7</button>',
            '<button type="button" data-speed="2">2\u00d7</button>',
            '<button type="button" data-speed="3">3\u00d7</button>',
          '</div>',
          '<div class="gdModsSetting">',
            '<div><label for="gdModsOverlay">FPS &amp; attempts overlay</label><p>A small readout during play.</p></div>',
            '<input type="checkbox" id="gdModsOverlay">',
          '</div>',
          '<div class="gdModsStats"><span>Session deaths <b id="gdModsDeaths">0</b></span><span>Attempt <b id="gdModsAttempt">\u2013</b></span></div>',
          '<p class="gdModsNote">QoLMod web port: Auto Retry, speed control, FPS/attempt readout. Browser-native JavaScript, not a .geode DLL.</p>',
        '</section>',
        '<section class="gdModsPane" data-gdmods-pane="about" hidden>',
          '<p><strong>Geode</strong> here is a Geode-style interface for mods ported natively into this web build. It is not the Geode mod loader and does not load .geode files.</p>',
          '<ul style="margin:8px 0 0 18px;padding:0;color:#b3a5cc">',
            '<li>Jukebox and QoLMod run as JavaScript with access to the page audio bridge, the network layer and the WASM instance.</li>',
            '<li>Windows x64 .geode DLLs cannot run in the WASM build, so there is no external mod file to handle.</li>',
            '<li>Custom songs are stored in IndexedDB in this browser.</li>',
            '<li>Login, gjp2 and cloud-sync bodies are never inspected or redirected by mods.</li>',
          '</ul>',
          '<p class="gdModsNote">Developer API: <code>GDMods.on("sound", fn)</code>, <code>GDMods.native.wrapImport(name, fn)</code>, <code>GDMods.native.instance</code>.</p>',
        '</section>',
      '</div>',
      '<footer class="gdModsFoot"><span id="gdModsStatus"></span><span class="gdModsHint">Tab \u2192 Geode \u00b7 F8</span></footer>'
    ].join('');
    document.body.appendChild(panelElement);
    setupTextField(document.getElementById('gdModsUrl'), {
      placeholder: 'https://\u2026/song.mp3',
      ariaLabel: 'Song URL'
    });

    var fps = document.createElement('div');
    fps.id = 'gdModsFps';
    fps.hidden = true;
    document.body.appendChild(fps);
    overlayElement = fps;

    var toast = document.createElement('div');
    toast.id = 'gdModsToast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);

    /* Tabs and close. */
    panelElement.addEventListener('click', function (event) {
      var geodeOpen = event.target.closest('[data-geode-open]');
      if (geodeOpen) { showTab(geodeOpen.getAttribute('data-geode-open')); return; }
      var tab = event.target.closest('[data-gdmods-tab]');
      if (tab) { showTab(tab.getAttribute('data-gdmods-tab')); return; }
      if (event.target.closest('#gdModsClose')) { closePanel(); return; }
    });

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
      settings.jukebox.enabled = event.target.checked;
      saveSettings();
      setStatus(settings.jukebox.enabled ? 'Song replacement enabled.' : 'Song replacement disabled.');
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
      var button = event.target.closest('[data-recent-id]');
      if (!button) return;
      var id = button.getAttribute('data-recent-id');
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

    panelElement.querySelectorAll('[data-speed]').forEach(function (button) {
      button.addEventListener('click', function () {
        setSpeed(button.getAttribute('data-speed'));
      });
    });

    document.getElementById('gdModsOverlay').addEventListener('change', function (event) {
      settings.qol.overlay = event.target.checked;
      saveSettings();
      updateOverlayText();
    });

    /* Keyboard handling for the panel itself. */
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
        closePanel();
        return;
      }
      if (event.code === 'Tab') {
        var focusables = Array.prototype.slice.call(panelElement.querySelectorAll(
          'button:not(:disabled),input:not([type=hidden]),select,textarea,a[href]'
        )).filter(function (element) { return element.offsetParent !== null; });
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (!panelElement.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }, true);

    /* Add a Mods button to the page's existing Tab tools menu. */
    (function attachUtilityButton() {
      var tried = 0;
      function attach() {
        tried += 1;
        var box = document.querySelector('#gdUtilityMenu .gdMenuButtons');
        if (box && !document.getElementById('gdModsMenuBtn')) {
          var button = document.createElement('button');
          button.type = 'button';
          button.id = 'gdModsMenuBtn';
          button.textContent = 'Geode';
          button.addEventListener('click', function () { openPanel('download'); });
          box.appendChild(button);
          return;
        }
        if (!box && tried < 100) setTimeout(attach, 200);
      }
      attach();
    })();

    /* Embedded copies use Malt's own Mods button; standalone copies get one. */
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
    patchSpeed(settings.qol.speed);
    syncQolControls();
  }
  var speedWait = setInterval(function () {
    applySavedSpeed();
    if (speedReady) clearInterval(speedWait);
  }, 500);
  applySavedSpeed();

  refreshSongs().catch(function () {});
})();
