/*
 * Standalone Jukebox for the Geometry Dash Malt port.
 *
 * This is not a Geode loader and not a mod menu. It keeps a small local MP3
 * library in IndexedDB and serves the selected bytes when the game requests a
 * Newgrounds song ID. Nothing is uploaded; no account body is touched.
 */
(function () {
  'use strict';
  if (window.GDJukebox) return;

  var VERSION = '1.1.0';
  var SETTINGS_KEY = 'gd.jukebox.v1';
  var LEGACY_SETTINGS_KEY = 'gdmods.settings.v1';
  var RECENT_KEY = 'gd.jukebox.recent.v1';
  var LEGACY_RECENT_KEY = 'gdmods.jukebox.recent.v1';
  var DB_NAME = 'gdmods';
  var DB_VERSION = 1;
  var INDEX_DB_NAME = 'gdjukebox_indexes';
  var INDEX_TTL = 24 * 60 * 60 * 1000;
  var MAX_RECENT = 12;
  var MAX_SONG_BYTES = 64 * 1024 * 1024;
  var MAX_INDEX_BYTES = 48 * 1024 * 1024;
  var INDEX_SOURCES = [
    {
      id: 'song-file-hub-index',
      name: 'Song File Hub',
      url: 'https://raw.githubusercontent.com/FlafyDev/auto-nong-indexes/v2/sfh-index.min.json'
    },
    {
      id: 'auto-nong-index',
      name: 'Auto Nong',
      url: 'https://raw.githubusercontent.com/FlafyDev/auto-nong-indexes/v2/auto-nong-index.min.json'
    }
  ];

  /* NONG browser state. The index lists are per original GD song ID, just
     like the Jukebox mod's "Download NONGs" section. */
  var indexState = {
    loading: false,
    loaded: false,
    error: '',
    entries: Object.create(null),
    byKey: Object.create(null),
    fetchedAt: 0,
    sources: []
  };
  var indexFetchPromise = null;
  var browseId = null;
  var nongQuery = '';
  var nongLimit = 25;
  var indexDownloadKey = null;
  var nativeFetchFrame = null;
  var nativeFetchFn = null;

  /* ------------------------------------------------------------------ */
  /* Settings                                                           */
  /* ------------------------------------------------------------------ */

  function defaults() {
    return { enabled: true, global: null, map: {} };
  }

  function mergeSettings(raw) {
    var out = defaults();
    if (!raw || typeof raw !== 'object') return out;
    var source = raw.jukebox && typeof raw.jukebox === 'object' ? raw.jukebox : raw;
    out.enabled = source.enabled !== false;
    if (source.map && typeof source.map === 'object') {
      for (var key in source.map) {
        if (!Object.prototype.hasOwnProperty.call(source.map, key)) continue;
        if (!/^\d{1,12}$/.test(key)) continue;
        if (typeof source.map[key] === 'string') out.map[key] = source.map[key];
      }
    }
    if (typeof source.global === 'string' || source.global === null)
      out.global = source.global;
    return out;
  }

  function readSettings() {
    var raw = null;
    try { raw = localStorage.getItem(SETTINGS_KEY); } catch (e) {}
    if (raw) {
      try { return mergeSettings(JSON.parse(raw)); } catch (e) {}
    }
    try {
      var legacy = localStorage.getItem(LEGACY_SETTINGS_KEY);
      if (legacy) {
        var parsed = JSON.parse(legacy);
        if (parsed && parsed.jukebox) return mergeSettings(parsed);
      }
    } catch (e) {}
    return defaults();
  }

  var settings = readSettings();

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
    catch (e) { setStatus('Could not save Jukebox settings: ' + e.message, true); }
  }

  /* ------------------------------------------------------------------ */
  /* Recent level song IDs                                              */
  /* ------------------------------------------------------------------ */

  function parseRecent(raw) {
    try {
      var parsed = JSON.parse(raw || '[]');
      if (!Array.isArray(parsed)) return [];
      var seen = Object.create(null);
      var out = [];
      for (var i = 0; i < parsed.length && out.length < MAX_RECENT; i++) {
        var item = parsed[i];
        var id = item && typeof item === 'object' ? String(item.id) : '';
        if (!/^\d{1,12}$/.test(id) || seen[id]) continue;
        seen[id] = true;
        out.push({ id: id, t: Number(item.t) || 0 });
      }
      return out;
    } catch (e) {
      return [];
    }
  }

  function readRecent() {
    var raw = null;
    try { raw = localStorage.getItem(RECENT_KEY); } catch (e) {}
    if (!raw) {
      try { raw = localStorage.getItem(LEGACY_RECENT_KEY); } catch (e) {}
    }
    return parseRecent(raw);
  }

  var recentIds = readRecent();

  function writeRecent() {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentIds)); } catch (e) {}
  }

  function songIdValue(value) {
    var id = String(value == null ? '' : value).trim();
    return /^\d{1,12}$/.test(id) ? id : null;
  }

  function noteRecent(value, quiet) {
    var id = songIdValue(value);
    if (!id) return;
    if (recentIds.length && recentIds[0].id === id) {
      if (!quiet) renderRecent();
      return;
    }
    for (var i = 0; i < recentIds.length; i++) {
      if (recentIds[i].id === id) {
        recentIds.splice(i, 1);
        break;
      }
    }
    recentIds.unshift({ id: id, t: Date.now() });
    if (recentIds.length > MAX_RECENT) recentIds.length = MAX_RECENT;
    writeRecent();
    if (!quiet) renderRecent();
  }

  function syncRecentFromInfo() {
    var cache = window.__gdSongInfoCache;
    if (!cache) return;
    var keys = Object.keys(cache);
    for (var i = 0; i < keys.length; i++) {
      if (songIdValue(keys[i])) noteRecent(keys[i], true);
    }
    if (keys.length) renderRecent();
  }

  /* ------------------------------------------------------------------ */
  /* Library storage (metadata and blobs are separate stores)           */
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
      try { request = indexedDB.open(DB_NAME, DB_VERSION); }
      catch (e) { reject(e); return; }
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains('songs'))
          db.createObjectStore('songs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs'))
          db.createObjectStore('blobs', { keyPath: 'id' });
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
    if (ArrayBuffer.isView(value)) {
      var view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      var copy = new Uint8Array(view.byteLength);
      copy.set(view);
      return copy.buffer;
    }
    /* fetch() inside the hidden iframe returns an ArrayBuffer from that
       realm, so instanceof fails here. Copy it into this realm. */
    if (value && typeof value.byteLength === 'number') {
      var bytes = new Uint8Array(value.byteLength);
      bytes.set(new Uint8Array(value));
      return bytes.buffer;
    }
    throw new Error('Unsupported song data.');
  }

  function refreshSongs() {
    songsLoaded = false;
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
      renderAll();
      return songs;
    }).catch(function (error) {
      songsLoaded = true;
      libraryError = error && error.message ? error.message : String(error);
      renderAll();
      throw error;
    });
  }

  function addSongBytes(bytes, meta) {
    bytes = toArrayBuffer(bytes);
    meta = meta || {};
    if (!bytes.byteLength) return Promise.reject(new Error('The file is empty.'));
    if (bytes.byteLength > MAX_SONG_BYTES)
      return Promise.reject(new Error('Songs must be 64 MB or smaller.'));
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
    if (meta.indexKey) record.indexKey = String(meta.indexKey).slice(0, 200);
    if (meta.sourceUrl && /^https?:\/\//i.test(meta.sourceUrl))
      record.sourceUrl = String(meta.sourceUrl).slice(0, 2048);
    if (meta.startOffset) record.startOffset = Number(meta.startOffset) || 0;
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
      var map = settings.map;
      var removedIds = [];
      for (var id in map) {
        if (Object.prototype.hasOwnProperty.call(map, id) && map[id] === songId) {
          removedIds.push(id);
          delete map[id];
        }
      }
      if (settings.global === songId) {
        settings.global = null;
        if (typeof window.__gdDeleteAllCachedSongs === 'function')
          window.__gdDeleteAllCachedSongs();
      }
      removedIds.forEach(removeCachedSong);
      if (selectedSongId === songId) selectedSongId = null;
      saveSettings();
      return refreshSongs();
    }).then(function () {
      stopPreview(true);
      renderAll();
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
  /* Newgrounds request interception                                    */
  /* ------------------------------------------------------------------ */

  function parseSongUrl(url) {
    var value = String(url || '');
    if (value.indexOf('newgrounds') < 0 && value.indexOf('ngfiles') < 0) return null;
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

  function makeAudioResponse(bytes) {
    var headers = { 'Content-Type': 'audio/mpeg' };
    try { headers['Content-Length'] = String(bytes.byteLength); } catch (e) {}
    return new Response(bytes, { status: 200, statusText: 'OK', headers: headers });
  }

  var nativeFetch = window.fetch;

  window.fetch = function (input, init) {
    try {
      var method = (init && init.method) || (input && input.method) || 'GET';
      if (String(method).toUpperCase() !== 'GET') return nativeFetch.apply(this, arguments);
      var url = typeof input === 'string' ? input : (input && (input.url || input.href));
      var info = parseSongUrl(url);
      if (!info) return nativeFetch.apply(this, arguments);
      noteRecent(info.id);
      if (!settings.enabled) return nativeFetch.apply(this, arguments);
      var mappedId = settings.global ||
        (Object.prototype.hasOwnProperty.call(settings.map, String(info.id))
          ? settings.map[String(info.id)]
          : null);
      if (!mappedId) return nativeFetch.apply(this, arguments);
      var self = this, args = arguments;
      return getSongBytes(mappedId).then(function (bytes) {
        if (!bytes) return nativeFetch.apply(self, args);
        var record = songById[mappedId];
        var label = record ? record.name : 'custom song';
        setStatus('Replaced song ' + info.id + ' with ' + label + '.');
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
  /* Download helpers                                                   */
  /* ------------------------------------------------------------------ */

  function transportInfo(id) {
    var cached = window.__gdSongInfoCache && window.__gdSongInfoCache[id];
    if (typeof window.__gdSongInfo === 'function') {
      return window.__gdSongInfo(id).catch(function () {
        return cached || { id: id };
      });
    }
    return Promise.resolve(cached || {
      id: id,
      source: window.__gdSongSources && window.__gdSongSources[id]
    });
  }

  function transportDownload(id) {
    if (typeof window.__gdDownloadSong === 'function')
      return window.__gdDownloadSong(id);
    return nativeFetch('https://www.newgrounds.com/audio/download/' + id, { method: 'GET' });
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

  function downloadSongId(value) {
    var id = songIdValue(value);
    if (!id) {
      setStatus('Enter a numeric Newgrounds song ID.', true);
      return Promise.reject(new Error('invalid song id'));
    }
    if (downloadBusy) return Promise.resolve();
    downloadBusy = true;
    setStatus('Checking song ' + id + '\u2026');
    return transportInfo(id).then(function (info) {
      info = info || { id: id };
      var label = info.name || ('song ' + id);
      setStatus('Downloading ' + label + '\u2026');
      return transportDownload(id).then(function (response) {
        if (!response || !response.ok)
          throw new Error('Song ' + id + ' could not be downloaded' +
            (response && response.status ? ' (HTTP ' + response.status + ')' : '') + '.');
        return response.arrayBuffer().then(function (bytes) {
          return { bytes: bytes, info: info };
        });
      });
    }).then(function (result) {
      return addSongBytes(result.bytes, {
        filename: id + '.mp3',
        name: result.info.name || ('Song ' + id),
        artist: result.info.artist || ''
      });
    }).then(function (songId) {
      selectSong(songId);
      setStatus('Downloaded ' + (songById[songId] ? songById[songId].name : 'song') +
        '. Select a level song ID, then press Use.');
    }).catch(function (error) {
      if (error && error.message !== 'invalid song id')
        setStatus(error.message || String(error), true);
    }).then(function () {
      downloadBusy = false;
    });
  }

  function importUrl(value) {
    var url = String(value || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      setStatus('Enter an http(s) MP3 URL.', true);
      return Promise.reject(new Error('invalid url'));
    }
    if (downloadBusy) return Promise.resolve();
    downloadBusy = true;
    setStatus('Downloading song\u2026');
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
      })
      .then(function (bytes) {
        return addSongBytes(bytes, { filename: filenameFromUrl(url) });
      })
      .then(function (songId) {
        selectSong(songId);
        setStatus('Imported ' + (songById[songId] ? songById[songId].name : 'song') + '.');
      })
      .catch(function (error) {
        if (error && error.message !== 'invalid url')
          setStatus(error.message || String(error), true);
      })
      .then(function () {
        downloadBusy = false;
      });
  }

  function importFile(file) {
    if (!file) return;
    if (file.size > MAX_SONG_BYTES) {
      setStatus('Songs must be 64 MB or smaller.', true);
      return;
    }
    setStatus('Reading ' + file.name + '\u2026');
    file.arrayBuffer().then(function (bytes) {
      return addSongBytes(bytes, { filename: file.name });
    }).then(function (songId) {
      selectSong(songId);
      setStatus('Added ' + (songById[songId] ? songById[songId].name : 'song') + '.');
    }).catch(function (error) {
      setStatus(error.message || String(error), true);
    });
  }

  /* ------------------------------------------------------------------ */
  /* NONG indexes (the Song File Hub / Auto Nong lists from Jukebox)    */
  /* ------------------------------------------------------------------ */

  /* Use a same-origin about:blank iframe so index and MP3 requests go
     straight to the CDN instead of through the game's CORS relays. Those
     relays are for Boomlings and Newgrounds traffic and would add needless
     load; hosted NONG files already send Access-Control-Allow-Origin: *. */
  function getNativeFetch() {
    if (nativeFetchFn) return nativeFetchFn;
    try {
      var frame = document.createElement('iframe');
      frame.style.display = 'none';
      frame.setAttribute('aria-hidden', 'true');
      frame.setAttribute('title', 'Jukebox network');
      frame.tabIndex = -1;
      (document.body || document.documentElement).appendChild(frame);
      var fn = frame.contentWindow && frame.contentWindow.fetch;
      if (typeof fn === 'function') {
        nativeFetchFrame = frame;
        nativeFetchFn = fn.bind(frame.contentWindow);
        return nativeFetchFn;
      }
      frame.remove();
    } catch (e) {}
    nativeFetchFn = window.fetch.bind(window);
    return nativeFetchFn;
  }

  function fetchOne(fn, url, mode, timeoutMs) {
    var limit = mode === 'text' ? MAX_INDEX_BYTES : MAX_SONG_BYTES;
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error('The request timed out.'));
      }, timeoutMs || 60000);
      fn(url, { cache: 'no-store', credentials: 'omit' }).then(function (response) {
        if (!response || !response.ok)
          throw new Error('HTTP ' + (response && response.status ? response.status : 'error'));
        var length = Number(response.headers.get('content-length') || 0);
        if (length > limit) throw new Error('The file is too large.');
        return (mode === 'text' ? response.text() : response.arrayBuffer());
      }).then(function (body) {
        var size = typeof body === 'string' ? body.length : body.byteLength;
        if (size > limit) throw new Error('The file is too large.');
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(body);
      }, function (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  function fetchUrlBody(url, mode, timeoutMs) {
    var native = getNativeFetch();
    return fetchOne(native, url, mode, timeoutMs).catch(function (error) {
      if (native === window.fetch) throw error;
      /* CDN CORS can still fail on unusual networks; let the existing game
         relay chain have one try. No credential body is ever involved. */
      return fetchOne(window.fetch.bind(window), url, mode, timeoutMs);
    });
  }

  var indexDbPromise = null;

  function openIndexDb() {
    if (indexDbPromise) return indexDbPromise;
    indexDbPromise = new Promise(function (resolve, reject) {
      var request;
      try { request = indexedDB.open(INDEX_DB_NAME, 1); }
      catch (error) { reject(error); return; }
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains('indexes'))
          db.createObjectStore('indexes', { keyPath: 'url' });
      };
      request.onerror = function () { reject(request.error || new Error('IndexedDB is unavailable.')); };
      request.onblocked = function () { reject(new Error('The index cache is blocked by another tab.')); };
      request.onsuccess = function () { resolve(request.result); };
    }).catch(function (error) {
      indexDbPromise = null;
      throw error;
    });
    return indexDbPromise;
  }

  function readIndexCache(url) {
    return openIndexDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('indexes', 'readonly');
        var request = tx.objectStore('indexes').get(url);
        request.onsuccess = function () { resolve(request.result || null); };
        request.onerror = function () { reject(request.error || new Error('Could not read the index cache.')); };
      });
    }).catch(function () { return null; });
  }

  function writeIndexCache(url, text) {
    return openIndexDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('indexes', 'readwrite');
        tx.objectStore('indexes').put({ url: url, fetchedAt: Date.now(), json: text });
        tx.oncomplete = function () { resolve(); };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error('Could not cache the index.')); };
      });
    }).catch(function () {});
  }

  function buildIndexEntries(payload, source, out) {
    var groups = payload && payload.nongs;
    if (!groups || typeof groups !== 'object') return 0;
    var byKey = indexState.byKey;
    var sourceName = payload.name || source.name;
    var count = 0;
    ['hosted', 'youtube'].forEach(function (type) {
      var list = groups[type];
      if (!list || typeof list !== 'object') return;
      Object.keys(list).forEach(function (uniqueID) {
        var item = list[uniqueID];
        if (!item || typeof item !== 'object') return;
        var yt = item.ytID || item.ytId || '';
        var url = item.url ? String(item.url) : '';
        if (!url && !yt) return;
        if (/^http:\/\//i.test(url)) url = url.replace(/^http:/i, 'https:');
        if (url && !/^https?:\/\//i.test(url)) return;
        var entry = {
          key: source.id + ':' + uniqueID,
          uniqueID: uniqueID,
          sourceId: source.id,
          sourceName: sourceName,
          type: url ? 'hosted' : 'youtube',
          name: String(item.name || 'Unknown song').slice(0, 200),
          artist: String(item.artist || '').slice(0, 200),
          url: url,
          yt: String(yt || ''),
          startOffset: Number(item.startOffset) || 0
        };
        byKey[entry.key] = entry;
        var ids = Array.isArray(item.songs) ? item.songs : [];
        ids.forEach(function (value) {
          var id = String(value == null ? '' : value);
          if (!/^\d{1,12}$/.test(id) || Number(id) <= 0) return;
          if (!out[id]) out[id] = [];
          out[id].push(entry);
          count++;
        });
      });
    });
    return count;
  }

  function loadIndexes(force) {
    if (indexFetchPromise) return indexFetchPromise;
    indexState.loading = true;
    indexState.error = '';
    renderNongs();
    var tasks = INDEX_SOURCES.map(function (source) {
      return readIndexCache(source.url).then(function (cached) {
        var fresh = cached && Date.now() - Number(cached.fetchedAt || 0) < INDEX_TTL;
        if (fresh && !force) {
          return {
            source: source,
            text: cached.json,
            fetchedAt: cached.fetchedAt,
            cached: true
          };
        }
        var request = fetchUrlBody(source.url, 'text', 60000).then(function (text) {
          var fetchedAt = Date.now();
          writeIndexCache(source.url, text);
          return { source: source, text: text, fetchedAt: fetchedAt };
        });
        if (cached && cached.json) {
          request = request.catch(function () {
            return {
              source: source,
              text: cached.json,
              fetchedAt: cached.fetchedAt,
              cached: true,
              stale: true
            };
          });
        }
        return request;
      }).catch(function (error) {
        return { source: source, error: error };
      });
    });
    indexFetchPromise = Promise.all(tasks).then(function (results) {
      var entries = Object.create(null);
      indexState.byKey = Object.create(null);
      var used = [];
      var errors = [];
      results.forEach(function (result) {
        if (!result || result.error || !result.text) {
          if (result && result.error)
            errors.push(result.source.name + ': ' + (result.error.message || result.error));
          return;
        }
        try {
          var payload = JSON.parse(result.text);
          var count = buildIndexEntries(payload, result.source, entries);
          used.push({
            id: result.source.id,
            name: payload.name || result.source.name,
            count: count,
            fetchedAt: result.fetchedAt,
            cached: !!result.cached,
            stale: !!result.stale
          });
        } catch (error) {
          errors.push(result.source.name + ': invalid index data.');
        }
      });
      indexState.entries = entries;
      indexState.sources = used;
      indexState.fetchedAt = used.reduce(function (latest, item) {
        return Math.max(latest, Number(item.fetchedAt) || 0);
      }, 0);
      indexState.loaded = true;
      indexState.loading = false;
      indexState.error = used.length ? '' :
        (errors.length ? errors.join(' ') : 'No NONG index could be loaded.');
      renderNongs();
    }).catch(function (error) {
      indexState.loaded = true;
      indexState.loading = false;
      indexState.error = error && error.message ? error.message : String(error);
      renderNongs();
    }).then(function () {
      indexFetchPromise = null;
    });
    return indexFetchPromise;
  }

  function indexEntriesFor(id) {
    var key = songIdValue(id);
    return key && indexState.entries[key] ? indexState.entries[key] : [];
  }

  function findSongForIndexEntry(entry) {
    if (!entry || !entry.key) return null;
    for (var i = 0; i < songs.length; ++i) {
      if (songs[i].indexKey === entry.key) return songs[i];
    }
    return null;
  }

  function activeMappedSong(id) {
    var key = songIdValue(id);
    if (!key) return null;
    var mapped = Object.prototype.hasOwnProperty.call(settings.map, key)
      ? settings.map[key] : null;
    if (mapped && songById[mapped]) return songById[mapped];
    if (settings.global && songById[settings.global]) return songById[settings.global];
    return null;
  }

  function setBrowseId(value) {
    var id = songIdValue(value);
    if (!id) return;
    if (browseId === id) {
      renderNongs();
      return;
    }
    browseId = id;
    nongQuery = '';
    nongLimit = 25;
    var search = document.getElementById('jbNongSearch');
    if (search) search.value = '';
    renderNongs();
    if (!indexState.loaded && !indexState.loading) loadIndexes(false);
  }

  function downloadIndexEntry(entry) {
    if (!entry) return;
    if (entry.type !== 'hosted' || !entry.url) {
      setStatus('This NONG is a YouTube link, which the browser port cannot download.', true);
      return;
    }
    if (indexDownloadKey) {
      setStatus('Another NONG download is already running.', true);
      return;
    }
    var target = songIdValue(browseId);
    if (!target) {
      setStatus('Select a level song ID first.', true);
      return;
    }
    var existing = findSongForIndexEntry(entry);
    if (existing) {
      mapSong(target, existing.id);
      return;
    }
    indexDownloadKey = entry.key;
    renderNongs();
    setStatus('Downloading ' + entry.name + '\u2026');
    fetchUrlBody(entry.url, 'buffer', 120000).then(function (bytes) {
      if (!bytes || !bytes.byteLength) throw new Error('The download was empty.');
      return addSongBytes(bytes, {
        filename: entry.name.replace(/[\\/:*?"<>|]/g, '_') + '.mp3',
        name: entry.name,
        artist: entry.artist,
        indexKey: entry.key,
        sourceUrl: entry.url,
        startOffset: entry.startOffset
      });
    }).then(function (songId) {
      selectSong(songId);
      mapSong(target, songId);
      renderNongs();
      var registered = false;
      try {
        var ids = typeof window.__gdCachedSongIds === 'function' ? window.__gdCachedSongIds() : [];
        registered = ids.indexOf(String(target)) >= 0;
      } catch (e) {}
      setStatus('Downloaded ' + entry.name + ' and set it for song ' + target + '.' +
        (registered ? '' : ' Press the level download button once to register it in the game.'));
    }).catch(function (error) {
      setStatus('Could not download that NONG: ' +
        (error && error.message ? error.message : error), true);
    }).then(function () {
      indexDownloadKey = null;
      renderNongs();
    });
  }

  /* Song info fields are separated by ~|~ and the level response ends its
     embedded copy at ##. Keep NONG names from injecting either sequence. */
  function safeSongInfoField(value) {
    return String(value == null ? '' : value)
      .replace(/~\|~/g, '~ | ~')
      .replace(/##/g, '# #')
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 200);
  }

  /* Rewrite the game's getGJSongInfo response so the level page shows the
     NONG's name and artist, matching the mod's song-info override. */
  function rewriteSongInfo(text) {
    if (!settings.enabled) return null;
    var parts = String(text).split('~|~');
    var id = null;
    for (var i = 0; i + 1 < parts.length; i += 2) {
      if (parts[i] === '1') { id = parts[i + 1]; break; }
    }
    if (!songIdValue(id)) return null;
    var song = activeMappedSong(id);
    if (!song) return null;
    var changed = false;
    for (var j = 0; j + 1 < parts.length; j += 2) {
      if (parts[j] === '2' && song.name) {
        parts[j + 1] = safeSongInfoField(song.name);
        changed = true;
      } else if (parts[j] === '4') {
        parts[j + 1] = safeSongInfoField(song.artist || '');
        changed = true;
      }
    }
    return changed ? parts.join('~|~') : null;
  }

  window.__gdJukeboxRewriteSongInfo = rewriteSongInfo;

  /* ------------------------------------------------------------------ */
  /* Preview player                                                     */
  /* ------------------------------------------------------------------ */

  var preview = { audio: null, url: '', songId: null };

  function stopPreview(silent) {
    if (preview.audio) {
      try { preview.audio.pause(); } catch (e) {}
      try { preview.audio.src = ''; } catch (e) {}
    }
    if (preview.url) {
      try { URL.revokeObjectURL(preview.url); } catch (e) {}
    }
    preview = { audio: null, url: '', songId: null };
    if (!silent) renderLibrary();
  }

  function playPreview(song) {
    if (!song) return;
    if (preview.songId === song.id) {
      stopPreview();
      setStatus('Preview stopped.');
      return;
    }
    stopPreview(true);
    getSongBytes(song.id).then(function (bytes) {
      if (!bytes) throw new Error('The song data is missing.');
      var url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      var audio = new Audio();
      audio.src = url;
      audio.volume = 0.8;
      audio.addEventListener('ended', function () { stopPreview(); });
      preview = { audio: audio, url: url, songId: song.id };
      renderLibrary();
      setStatus('Previewing ' + song.name + '.');
      return audio.play().catch(function (error) {
        setStatus('Could not play the preview: ' + (error && error.message ? error.message : error), true);
      });
    }).catch(function (error) {
      setStatus(error.message || String(error), true);
    });
  }

  /* ------------------------------------------------------------------ */
  /* UI helpers and state                                               */
  /* ------------------------------------------------------------------ */

  var panel = null;
  var toast = null;
  var lastFocus = null;
  var statusTimer = null;
  var toastTimer = null;
  var toastShownAt = 0;
  var toastText = '';
  var downloadBusy = false;

  function setStatus(text, isError) {
    var element = document.getElementById('jbStatus');
    if (!element) return;
    element.textContent = text || '';
    element.classList.toggle('is-error', !!isError);
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = null;
    if (!text || isError) return;
    statusTimer = setTimeout(function () {
      statusTimer = null;
      if (element.textContent === text) {
        element.textContent = '';
        element.classList.remove('is-error');
      }
    }, 8000);
  }

  function ensureToast() {
    if (toast) return toast;
    if (!document.getElementById('gdJukeboxToastStyles')) {
      var toastStyle = document.createElement('style');
      toastStyle.id = 'gdJukeboxToastStyles';
      toastStyle.textContent = [
        '#gdJukeboxToast{position:fixed;left:50%;bottom:18px;z-index:95;transform:translate(-50%,8px);max-width:80vw;padding:6px 10px;border:1px solid #6f9b73;border-radius:5px;background:#131a14ee;color:#dff3e2;font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;opacity:0;pointer-events:none;transition:opacity .15s,transform .15s;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
        '#gdJukeboxToast.is-open{opacity:1;transform:translate(-50%,0)}'
      ].join('\n');
      document.head.appendChild(toastStyle);
    }
    toast = document.createElement('div');
    toast.id = 'gdJukeboxToast';
    toast.setAttribute('data-noscramble', '');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
    return toast;
  }

  function showToast(text) {
    ensureToast();
    if (!toast) return;
    var now = Date.now();
    if (text === toastText && now - toastShownAt < 1800) return;
    toastText = text;
    toastShownAt = now;
    toast.textContent = text;
    toast.classList.add('is-open');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove('is-open');
      toastTimer = null;
    }, 2600);
  }

  function formatSize(bytes) {
    bytes = Number(bytes) || 0;
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
    return bytes + ' B';
  }

  function mapKeysFor(songId) {
    var keys = [];
    for (var id in settings.map) {
      if (Object.prototype.hasOwnProperty.call(settings.map, id) && settings.map[id] === songId)
        keys.push(id);
    }
    keys.sort(function (a, b) { return Number(a) - Number(b); });
    return keys;
  }

  function selectedSong() {
    return selectedSongId ? songById[selectedSongId] : null;
  }

  function songInfoFor(id) {
    var cache = window.__gdSongInfoCache;
    return cache && cache[String(id)] ? cache[String(id)] : null;
  }

  function selectSong(songId) {
    selectedSongId = songId && songById[songId] ? songId : null;
    var input = document.getElementById('jbMapId');
    if (input && !input.value && recentIds.length) input.value = recentIds[0].id;
    renderAll();
  }

  var cacheUpdateSeq = Object.create(null);

  function updateCachedSong(ngId, songId) {
    if (!songId || !songById[songId]) return;
    var seq = (cacheUpdateSeq[ngId] || 0) + 1;
    cacheUpdateSeq[ngId] = seq;
    getSongBytes(songId).then(function (bytes) {
      if (cacheUpdateSeq[ngId] !== seq) return;
      if (!bytes || typeof window.__gdSetCachedSongBytes !== 'function') return;
      return window.__gdSetCachedSongBytes(ngId, bytes);
    }).catch(function () {});
  }

  function removeCachedSong(ngId) {
    cacheUpdateSeq[ngId] = (cacheUpdateSeq[ngId] || 0) + 1;
    if (typeof window.__gdDeleteCachedSong === 'function')
      window.__gdDeleteCachedSong(ngId).catch(function () {});
  }

  function mapSong(ngId, songId) {
    var key = songIdValue(ngId);
    if (!key) {
      setStatus('Enter a numeric song ID.', true);
      return false;
    }
    if (!songId || !songById[songId]) {
      setStatus('Select a song first.', true);
      return false;
    }
    settings.map[key] = songId;
    saveSettings();
    updateCachedSong(key, songId);
    renderRecent();
    renderNongs();
    renderLibrary();
    renderSelected();
    setStatus('Song ' + key + ' now uses ' + songById[songId].name + '.');
    return true;
  }

  function unmapSong(ngId) {
    var key = String(ngId);
    if (Object.prototype.hasOwnProperty.call(settings.map, key)) {
      delete settings.map[key];
      saveSettings();
      removeCachedSong(key);
      renderRecent();
      renderNongs();
      renderLibrary();
      renderSelected();
      setStatus('Stopped replacing song ' + key + '. Re-download its original song if the level still uses the replacement.');
    }
  }

  function setGlobalSong(songId) {
    if (!songId || !songById[songId]) return;
    settings.global = settings.global === songId ? null : songId;
    saveSettings();
    renderRecent();
    renderNongs();
    renderLibrary();
    renderSelected();
    if (settings.global) {
      getSongBytes(songId).then(function (bytes) {
        if (bytes && typeof window.__gdSetAllCachedSongBytes === 'function')
          window.__gdSetAllCachedSongBytes(bytes);
      }).catch(function () {});
      setStatus('Every Newgrounds song will use ' + songById[songId].name + '.');
    } else {
      if (typeof window.__gdDeleteAllCachedSongs === 'function')
        window.__gdDeleteAllCachedSongs();
      setStatus('Stopped replacing every song. Re-download original songs if levels still use replacements.');
    }
  }

  function syncMappedCaches() {
    var keys = Object.keys(settings.map);
    if (!keys.length && !settings.global) return;
    if (typeof window.__gdCachedSongIds !== 'function') return;
    var cached = window.__gdCachedSongIds();
    if (!cached.length) return;
    refreshSongs().then(function () {
      keys.forEach(function (id) {
        if (cached.indexOf(id) >= 0 && songById[settings.map[id]])
          updateCachedSong(id, settings.map[id]);
      });
      if (settings.global && songById[settings.global]) {
        return getSongBytes(settings.global).then(function (bytes) {
          if (bytes && typeof window.__gdSetAllCachedSongBytes === 'function')
            return window.__gdSetAllCachedSongBytes(bytes);
        });
      }
    }).catch(function () {});
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                          */
  /* ------------------------------------------------------------------ */

  function renderSettings() {
    var enabled = document.getElementById('jbEnabled');
    if (enabled) enabled.checked = !!settings.enabled;
    var count = document.getElementById('jbCount');
    if (count) count.textContent = songsLoaded ? songs.length + ' saved' : '';
  }

  function renderRecent() {
    var box = document.getElementById('jbRecent');
    if (!box) return;
    box.textContent = '';
    if (!recentIds.length) {
      var empty = document.createElement('div');
      empty.className = 'jbEmpty';
      empty.textContent = 'No level song IDs yet. They appear when an online level requests its custom song.';
      box.appendChild(empty);
      return;
    }
    recentIds.forEach(function (item) {
      var id = item.id;
      var info = songInfoFor(id);
      var mappedId = Object.prototype.hasOwnProperty.call(settings.map, id)
        ? settings.map[id] : null;
      var mapped = mappedId && songById[mappedId];

      var row = document.createElement('div');
      row.className = 'jbIdRow' + (browseId === id ? ' is-browsing' : '');

      var main = document.createElement('div');
      main.className = 'jbIdMain';
      var tag = document.createElement('span');
      tag.className = 'jbIdTag';
      tag.textContent = id;
      var name = document.createElement('span');
      name.className = 'jbIdName';
      if (info && (info.name || info.artist)) {
        name.textContent = ' ' + (info.name || 'Unknown song') +
          (info.artist ? ' \u00b7 ' + info.artist : '');
      } else {
        name.textContent = ' Level song';
      }
      main.appendChild(tag);
      main.appendChild(name);
      var status = document.createElement('div');
      status.className = 'jbIdStatus';
      status.textContent = mapped
        ? '\u2192 ' + mapped.name
        : (mappedId ? '\u2192 song missing' : 'not replaced');
      main.appendChild(status);
      row.appendChild(main);

      var actions = document.createElement('div');
      actions.className = 'jbIdActions';
      var browse = document.createElement('button');
      browse.type = 'button';
      browse.setAttribute('data-id-action', 'browse');
      browse.setAttribute('data-ng-id', id);
      browse.title = 'Show NONGs for song ' + id;
      browse.textContent = 'NONGs';
      actions.appendChild(browse);

      var download = document.createElement('button');
      download.type = 'button';
      download.setAttribute('data-id-action', 'download');
      download.setAttribute('data-ng-id', id);
      download.textContent = 'Download';
      actions.appendChild(download);

      var use = document.createElement('button');
      use.type = 'button';
      use.setAttribute('data-id-action', 'use');
      use.setAttribute('data-ng-id', id);
      use.textContent = 'Use';
      use.disabled = !selectedSongId;
      actions.appendChild(use);

      if (mappedId) {
        var unmap = document.createElement('button');
        unmap.type = 'button';
        unmap.setAttribute('data-id-action', 'unmap');
        unmap.setAttribute('data-ng-id', id);
        unmap.setAttribute('aria-label', 'Stop replacing song ' + id);
        unmap.textContent = '\u00d7';
        actions.appendChild(unmap);
      }
      row.appendChild(actions);
      box.appendChild(row);
    });
  }

  function renderNongs() {
    var box = document.getElementById('jbNongList');
    if (!box) return;
    var title = document.getElementById('jbNongTitle');
    var count = document.getElementById('jbNongCount');
    var note = document.getElementById('jbNongNote');
    var search = document.getElementById('jbNongSearch');
    if (title) title.textContent = browseId ? 'NONGs for song ' + browseId : 'NONGs';
    if (search) {
      search.disabled = !browseId;
      if (search.value !== nongQuery) search.value = nongQuery;
    }
    box.textContent = '';

    if (!browseId) {
      if (count) count.textContent = '';
      if (note) note.textContent = 'Open an online level or press NONGs on a level song ID to see its list.';
      return;
    }

    if (indexState.loading) {
      if (count) count.textContent = 'loading\u2026';
      if (note) note.textContent = 'Fetching the Song File Hub and Auto Nong lists\u2026';
      box.textContent = 'Loading NONG list\u2026';
      return;
    }

    if (indexState.error) {
      if (count) count.textContent = '';
      if (note) note.textContent = indexState.error;
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.setAttribute('data-jb-action', 'index-refresh');
      retry.textContent = 'Retry';
      box.appendChild(retry);
      return;
    }

    var all = indexEntriesFor(browseId);
    var query = nongQuery.trim().toLowerCase();
    var filtered = all.filter(function (entry) {
      if (!query) return true;
      return entry.name.toLowerCase().indexOf(query) >= 0 ||
        entry.artist.toLowerCase().indexOf(query) >= 0;
    });
    filtered.sort(function (a, b) {
      if (a.type !== b.type) return a.type === 'hosted' ? -1 : 1;
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });

    if (count) {
      count.textContent = filtered.length
        ? filtered.length + ' found' + (query && filtered.length !== all.length ? ' of ' + all.length : '')
        : '0 found';
    }

    var sourceNames = indexState.sources.map(function (item) { return item.name; });
    var bits = [];
    if (settings.global && songById[settings.global])
      bits.push('Every song uses ' + songById[settings.global].name + '.');
    if (sourceNames.length) bits.push('Lists: ' + sourceNames.join(' + ') + '.');
    if (filtered.some(function (entry) { return entry.type === 'youtube'; }))
      bits.push('YouTube entries cannot be downloaded.');
    var stale = indexState.sources.some(function (item) { return item.stale; });
    if (stale) bits.push('Using a saved copy of the list.');
    if (note) note.textContent = bits.join(' ');

    if (!filtered.length) {
      var empty = document.createElement('div');
      empty.className = 'jbEmpty';
      empty.textContent = all.length
        ? 'No NONGs match this search.'
        : 'No downloadable NONGs are listed for this song. Add an MP3 file or URL instead.';
      box.appendChild(empty);
      return;
    }

    var mapped = activeMappedSong(browseId);
    var shown = filtered.slice(0, nongLimit);
    shown.forEach(function (entry) {
      var local = findSongForIndexEntry(entry);
      var row = document.createElement('div');
      row.className = 'jbSong' +
        (mapped && local && mapped.id === local.id ? ' is-selected' : '');

      var main = document.createElement('div');
      main.className = 'jbSongMain';
      var name = document.createElement('div');
      name.className = 'jbSongName';
      name.textContent = entry.name;
      var meta = document.createElement('div');
      meta.className = 'jbSongMeta';
      var metaBits = [];
      if (entry.artist) metaBits.push(entry.artist);
      metaBits.push(entry.sourceName);
      if (entry.type === 'youtube') metaBits.push('YouTube only');
      else if (local) metaBits.push('in library');
      meta.textContent = metaBits.join(' \u00b7 ');
      main.appendChild(name);
      main.appendChild(meta);
      row.appendChild(main);

      var actions = document.createElement('div');
      actions.className = 'jbSongActions';
      if (entry.type !== 'hosted' || !entry.url) {
        var youtube = document.createElement('button');
        youtube.type = 'button';
        youtube.disabled = true;
        youtube.title = 'YouTube downloads are not available in the browser port.';
        youtube.textContent = 'YouTube';
        actions.appendChild(youtube);
      } else if (local) {
        var active = mapped && mapped.id === local.id;
        var use = document.createElement('button');
        use.type = 'button';
        use.setAttribute('data-nong-action', 'use');
        use.setAttribute('data-song-id', local.id);
        use.disabled = active;
        use.textContent = active ? 'Using' : 'Use';
        actions.appendChild(use);
      } else if (indexDownloadKey === entry.key) {
        var busy = document.createElement('button');
        busy.type = 'button';
        busy.disabled = true;
        busy.textContent = 'Downloading\u2026';
        actions.appendChild(busy);
      } else {
        var download = document.createElement('button');
        download.type = 'button';
        download.className = 'jbPrimary';
        download.setAttribute('data-nong-action', 'download');
        download.setAttribute('data-nong-key', entry.key);
        download.disabled = !!indexDownloadKey;
        download.textContent = 'Download & use';
        actions.appendChild(download);
      }
      row.appendChild(actions);
      box.appendChild(row);
    });

    if (filtered.length > shown.length) {
      var more = document.createElement('button');
      more.type = 'button';
      more.setAttribute('data-jb-action', 'nongs-more');
      more.textContent = 'Show ' + (filtered.length - shown.length) + ' more';
      box.appendChild(more);
    }
  }

  function renderLibrary() {
    var list = document.getElementById('jbLibrary');
    if (!list) return;
    var count = document.getElementById('jbLibraryCount');
    if (count) count.textContent = songsLoaded ? songs.length + ' songs' : '';
    list.textContent = '';
    if (!songsLoaded) {
      list.textContent = 'Loading library\u2026';
      return;
    }
    if (libraryError) {
      list.textContent = 'Song library unavailable: ' + libraryError;
      return;
    }
    if (!songs.length) {
      list.textContent = 'No songs yet. Add an MP3, URL, or Newgrounds ID.';
      return;
    }
    songs.forEach(function (song) {
      var card = document.createElement('div');
      card.className = 'jbSong' + (selectedSongId === song.id ? ' is-selected' : '');
      card.setAttribute('data-song-id', song.id);

      var main = document.createElement('div');
      main.className = 'jbSongMain';
      main.setAttribute('data-song-action', 'select');
      var title = document.createElement('div');
      title.className = 'jbSongName';
      title.textContent = song.name;
      var meta = document.createElement('div');
      meta.className = 'jbSongMeta';
      var bits = [];
      if (song.artist) bits.push(song.artist);
      bits.push(formatSize(song.size));
      bits.push(song.filename);
      var mapped = mapKeysFor(song.id);
      if (settings.global === song.id) bits.push('ALL songs');
      if (mapped.length) bits.push('song ' + mapped.join(', '));
      else if (settings.global !== song.id) bits.push('not mapped');
      meta.textContent = bits.join(' \u00b7 ');
      main.appendChild(title);
      main.appendChild(meta);
      main.addEventListener('click', function () { selectSong(song.id); });
      card.appendChild(main);

      var actions = document.createElement('div');
      actions.className = 'jbSongActions';
      var play = document.createElement('button');
      play.type = 'button';
      play.setAttribute('data-song-action', 'play');
      play.setAttribute('data-song-id', song.id);
      play.textContent = preview.songId === song.id ? 'Stop' : 'Play';
      var select = document.createElement('button');
      select.type = 'button';
      select.setAttribute('data-song-action', 'select');
      select.setAttribute('data-song-id', song.id);
      select.textContent = selectedSongId === song.id ? 'Selected' : 'Select';
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'jbDanger';
      remove.setAttribute('data-song-action', 'delete');
      remove.setAttribute('data-song-id', song.id);
      remove.textContent = 'Delete';
      actions.appendChild(play);
      actions.appendChild(select);
      actions.appendChild(remove);
      card.appendChild(actions);
      list.appendChild(card);
    });
  }

  function renderSelected() {
    var section = document.getElementById('jbSelection');
    if (!section) return;
    var song = selectedSong();
    if (!song) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    var name = document.getElementById('jbSelectedName');
    if (name) name.textContent = song.name;
    var meta = document.getElementById('jbSelectedMeta');
    if (meta) {
      meta.textContent = [song.artist, formatSize(song.size), song.filename]
        .filter(Boolean).join(' \u00b7 ');
    }
    var globalButton = document.querySelector('#gdJukebox [data-jb-action="global"]');
    if (globalButton) {
      globalButton.textContent = settings.global === song.id
        ? 'Stop using for every song'
        : 'Use for every song';
      globalButton.setAttribute('aria-pressed', settings.global === song.id ? 'true' : 'false');
    }
    var chips = document.getElementById('jbMapped');
    if (!chips) return;
    chips.textContent = '';
    var mapped = mapKeysFor(song.id);
    if (settings.global === song.id) {
      var all = document.createElement('span');
      all.className = 'jbChip';
      all.textContent = 'ALL songs';
      chips.appendChild(all);
    }
    mapped.forEach(function (id) {
      var chip = document.createElement('span');
      chip.className = 'jbChip';
      var label = document.createElement('span');
      label.textContent = 'ID ' + id;
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.setAttribute('data-map-action', 'unmap');
      remove.setAttribute('data-ng-id', id);
      remove.setAttribute('aria-label', 'Stop replacing song ' + id);
      remove.textContent = '\u00d7';
      chip.appendChild(label);
      chip.appendChild(remove);
      chips.appendChild(chip);
    });
    if (!mapped.length && settings.global !== song.id) {
      var none = document.createElement('span');
      none.className = 'jbEmpty';
      none.textContent = 'No level song IDs mapped yet.';
      chips.appendChild(none);
    }
  }

  function renderAll() {
    renderSettings();
    renderRecent();
    renderNongs();
    renderLibrary();
    renderSelected();
  }

  /* ------------------------------------------------------------------ */
  /* Panel lifecycle                                                    */
  /* ------------------------------------------------------------------ */

  function buildUi() {
    if (document.getElementById('gdJukebox')) {
      panel = document.getElementById('gdJukebox');
      ensureToast();
      return;
    }

    var style = document.createElement('style');
    style.id = 'gdJukeboxStyles';
    style.textContent = [
      '#gdJukebox{position:fixed;inset:0;z-index:88;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;color:#ddd;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
      '#gdJukebox[hidden]{display:none!important}',
      '#gdJukebox *{box-sizing:border-box;font-family:inherit!important}',
      '#gdJukebox .jbBackdrop{position:absolute;inset:0;background:rgba(0,0,0,.72)}',
      '#gdJukebox .jbPanel{position:relative;width:min(620px,calc(100vw - 24px));max-height:min(760px,calc(100vh - 24px));display:flex;flex-direction:column;background:#101014;border:1px solid #3c3c46;border-radius:10px;box-shadow:0 24px 70px #000d;overflow:hidden}',
      '#gdJukebox .jbHead{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:12px 14px;background:#16161b;border-bottom:1px solid #2d2d35}',
      '#gdJukebox h2{margin:0;font-size:15px;color:#fff;letter-spacing:.08em;text-transform:uppercase}',
      '#gdJukebox .jbHead p{margin:3px 0 0;color:#85858f;font-size:10px}',
      '#gdJukebox h3{margin:0;font-size:12px;color:#fff}',
      '#gdJukebox .jbClose{width:26px;height:26px;padding:0;font-size:16px;line-height:1;flex-shrink:0}',
      '#gdJukebox .jbBody{min-height:0;padding:8px 14px 16px;overflow:auto;scrollbar-width:thin;scrollbar-color:#4d4d59 #101014}',
      '#gdJukebox .jbSection{margin-top:14px;padding-top:12px;border-top:1px solid #29292f}',
      '#gdJukebox .jbSectionHead{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:7px}',
      '#gdJukebox .jbMaster{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0 2px;color:#ccc}',
      '#gdJukebox .jbMaster label{display:flex;align-items:center;gap:7px;cursor:pointer}',
      '#gdJukebox input[type=checkbox]{accent-color:#3f9e4a;margin:0}',
      '#gdJukebox #jbCount,#gdJukebox #jbLibraryCount,#gdJukebox #jbNongCount{color:#7d7d89;font-size:10px}',
      '#gdJukebox button{font:11px/1.2 inherit;color:#ddd;background:#1c1c22;border:1px solid #3c3c46;border-radius:5px;padding:6px 9px;cursor:pointer}',
      '#gdJukebox button:hover:not(:disabled){background:#2a2a33;border-color:#6a6a78}',
      '#gdJukebox button:focus-visible,#gdJukebox input:focus-visible,#gdJukebox .jbFile:focus-within{outline:1px solid #9be3a9;outline-offset:1px}',
      '#gdJukebox button:disabled{opacity:.45;cursor:default}',
      '#gdJukebox .jbPrimary{background:#2e6fb0;border-color:#5aa7ea;color:#eaf6ff}',
      '#gdJukebox .jbDanger{color:#ffb7b7;border-color:#5d3939}',
      '#gdJukebox input[type=text],#gdJukebox input[type=url]{flex:1 1 150px;min-width:0;padding:6px 8px;border:1px solid #3c3c46;border-radius:5px;background:#0a0a0e;color:#eee;font:12px inherit}',
      '#gdJukebox .jbRow{display:flex;gap:6px;align-items:center;flex-wrap:wrap}',
      '#gdJukebox .jbFile{display:inline-flex;align-items:center;padding:6px 9px;border:1px solid #3c3c46;border-radius:5px;background:#1c1c22;cursor:pointer;font-size:11px}',
      '#gdJukebox .jbFile:hover{background:#2a2a33;border-color:#6a6a78}',
      '#gdJukebox .jbNote{color:#868692;font-size:10px;margin:6px 0 0;line-height:1.45}',
      '#gdJukebox .jbEmpty{color:#7d7d89;font-size:11px;padding:7px 0}',
      '#gdJukebox .jbList,#gdJukebox .jbIds{display:flex;flex-direction:column;gap:5px;margin-top:7px;overflow:auto;scrollbar-width:thin}',
      '#gdJukebox .jbList{max-height:230px}',
      '#gdJukebox .jbIds{max-height:180px}',
      '#gdJukebox .jbSong{display:flex;align-items:center;gap:8px;padding:7px 8px;background:#17171c;border:1px solid #26262d;border-radius:6px}',
      '#gdJukebox .jbSong.is-selected{border-color:#6f9b73;background:#192019}',
      '#gdJukebox .jbSongMain{flex:1;min-width:0;cursor:pointer}',
      '#gdJukebox .jbSongName{color:#f0f0f3;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '#gdJukebox .jbSongMeta{color:#8d8d99;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '#gdJukebox .jbSongActions{display:flex;gap:4px;flex-shrink:0}',
      '#gdJukebox .jbSongActions button{padding:4px 7px;font-size:10px}',
      '#gdJukebox .jbIdRow{display:flex;align-items:center;gap:8px;padding:6px 8px;background:#15151a;border:1px solid #24242b;border-radius:5px}',
      '#gdJukebox .jbIdRow.is-browsing{border-color:#5f8a63;background:#161e17}',
      '#gdJukebox .jbIdMain{flex:1;min-width:0}',
      '#gdJukebox .jbIdTag{color:#9be3a9;font-weight:bold}',
      '#gdJukebox .jbIdName{color:#c9c9d2;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '#gdJukebox .jbIdStatus{color:#8d8d99;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '#gdJukebox .jbIdActions{display:flex;gap:4px;flex-shrink:0}',
      '#gdJukebox .jbIdActions button{padding:3px 6px;font-size:10px}',
      '#gdJukebox .jbChips{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}',
      '#gdJukebox .jbChip{display:inline-flex;align-items:center;gap:4px;padding:3px 6px;border:1px solid #35473a;border-radius:4px;background:#152018;color:#bfe6c5;font-size:10px}',
      '#gdJukebox .jbChip button{border:0;background:transparent;color:#ff9f9f;padding:0 1px;font-size:12px}',
      '#gdJukebox .jbSelectedName{color:#f2f2f5;font-size:13px}',
      '#gdJukebox #jbStatus{flex-shrink:0;min-height:0;color:#b9d8b9;font-size:11px;background:#0d0d11}',
      '#gdJukebox #jbStatus:not(:empty){padding:7px 14px;border-top:1px solid #2d2d35}',
      '#gdJukebox #jbStatus.is-error{color:#ffb0b0}',
      '@media (max-width:700px){#gdJukebox{padding:6px}#gdJukebox .jbPanel{width:calc(100vw - 12px);max-height:calc(100vh - 12px)}#gdJukebox .jbBody{padding:6px 10px 12px}#gdJukebox .jbList{max-height:180px}#gdJukebox .jbSong{flex-wrap:wrap}#gdJukebox .jbSongActions{width:100%;justify-content:flex-end}}'
    ].join('\n');
    document.head.appendChild(style);

    panel = document.createElement('div');
    panel.id = 'gdJukebox';
    panel.hidden = true;
    panel.setAttribute('data-noscramble', '');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'gdJukeboxTitle');
    panel.innerHTML = [
      '<div class="jbBackdrop" data-jb-close></div>',
      '<section class="jbPanel" role="document">',
        '<header class="jbHead">',
          '<div><h2 id="gdJukeboxTitle">Jukebox</h2><p>Local MP3s and NONG lists for online level songs.</p></div>',
          '<button type="button" class="jbClose" data-jb-close aria-label="Close Jukebox">\u00d7</button>',
        '</header>',
        '<div class="jbBody">',
          '<div class="jbMaster">',
            '<label><input type="checkbox" id="jbEnabled"> Replace song downloads</label>',
            '<span id="jbCount"></span>',
          '</div>',
          '<section class="jbSection">',
            '<div class="jbSectionHead"><h3>Level song IDs</h3></div>',
            '<div id="jbRecent" class="jbIds"></div>',
          '</section>',
          '<section class="jbSection">',
            '<div class="jbSectionHead"><h3 id="jbNongTitle">NONGs</h3><span id="jbNongCount"></span></div>',
            '<div class="jbRow">',
              '<input id="jbNongSearch" type="text" autocomplete="off" placeholder="Search NONGs by name or artist">',
              '<button type="button" data-jb-action="index-refresh" title="Reload the Song File Hub and Auto Nong lists">Refresh</button>',
            '</div>',
            '<div id="jbNongList" class="jbList"></div>',
            '<p id="jbNongNote" class="jbNote"></p>',
          '</section>',
          '<section class="jbSection">',
            '<div class="jbSectionHead"><h3>Download a song</h3></div>',
            '<div class="jbRow">',
              '<input id="jbNgId" type="text" inputmode="numeric" autocomplete="off" placeholder="Newgrounds song ID">',
              '<button type="button" class="jbPrimary" data-jb-action="download-id">Check &amp; download</button>',
            '</div>',
            '<p class="jbNote">Checks the song through the encrypted transport, then saves the original MP3 in your library.</p>',
          '</section>',
          '<section class="jbSection">',
            '<div class="jbSectionHead"><h3>Library</h3><span id="jbLibraryCount"></span></div>',
            '<div id="jbLibrary" class="jbList"></div>',
            '<div class="jbRow" style="margin-top:7px">',
              '<label class="jbFile">Add MP3<input id="jbFile" type="file" accept="audio/mpeg,.mp3" hidden></label>',
              '<input id="jbUrl" type="url" autocomplete="off" placeholder="MP3 URL">',
              '<button type="button" data-jb-action="add-url">Add URL</button>',
            '</div>',
          '</section>',
          '<section id="jbSelection" class="jbSection" hidden>',
            '<div class="jbSectionHead"><h3>Selected song</h3></div>',
            '<div id="jbSelectedName" class="jbSelectedName"></div>',
            '<div id="jbSelectedMeta" class="jbNote"></div>',
            '<div class="jbRow" style="margin-top:7px">',
              '<input id="jbMapId" type="text" inputmode="numeric" autocomplete="off" placeholder="Level song ID">',
              '<button type="button" data-jb-action="map">Use for ID</button>',
              '<button type="button" data-jb-action="global" aria-pressed="false">Use for every song</button>',
            '</div>',
            '<div id="jbMapped" class="jbChips"></div>',
            '<p class="jbNote">The game requests a Newgrounds ID, so the mapped MP3 bytes are served instead. Press Use on a level song ID above for the same mapping.</p>',
          '</section>',
        '</div>',
        '<div id="jbStatus" role="status" aria-live="polite"></div>',
      '</section>'
    ].join('');
    document.body.appendChild(panel);
    ensureToast();

    panel.addEventListener('click', function (event) {
      if (event.target.closest('[data-jb-close]')) {
        close();
        return;
      }
      var action = event.target.closest('[data-jb-action]');
      if (action) {
        var name = action.getAttribute('data-jb-action');
        if (name === 'download-id') downloadSongId(document.getElementById('jbNgId').value);
        else if (name === 'add-url') importUrl(document.getElementById('jbUrl').value);
        else if (name === 'map') {
          setBrowseId(document.getElementById('jbMapId').value);
          mapSong(document.getElementById('jbMapId').value, selectedSongId);
        }
        else if (name === 'global') setGlobalSong(selectedSongId);
        else if (name === 'index-refresh') loadIndexes(true);
        else if (name === 'nongs-more') {
          nongLimit = 100000;
          renderNongs();
        }
        return;
      }
      var nongAction = event.target.closest('[data-nong-action]');
      if (nongAction) {
        var nongKey = nongAction.getAttribute('data-nong-key');
        var nongKind = nongAction.getAttribute('data-nong-action');
        if (nongKind === 'download') downloadIndexEntry(indexState.byKey[nongKey]);
        else if (nongKind === 'use') {
          var localSong = songById[nongAction.getAttribute('data-song-id')];
          if (localSong) mapSong(browseId, localSong.id);
        }
        return;
      }
      var mapAction = event.target.closest('[data-map-action]');
      if (mapAction && mapAction.getAttribute('data-map-action') === 'unmap') {
        unmapSong(mapAction.getAttribute('data-ng-id'));
        return;
      }
      var idAction = event.target.closest('[data-id-action]');
      if (idAction) {
        var id = idAction.getAttribute('data-ng-id');
        var kind = idAction.getAttribute('data-id-action');
        if (kind === 'download') downloadSongId(id);
        else if (kind === 'browse') setBrowseId(id);
        else if (kind === 'use') mapSong(id, selectedSongId);
        else if (kind === 'unmap') unmapSong(id);
        return;
      }
      var songAction = event.target.closest('[data-song-action]');
      if (songAction) {
        var songId = songAction.getAttribute('data-song-id');
        var song = songById[songId];
        var task = songAction.getAttribute('data-song-action');
        if (task === 'play') playPreview(song);
        else if (task === 'select') selectSong(songId);
        else if (task === 'delete' && song) {
          if (confirm('Delete "' + song.name + '" from the Jukebox?')) removeSong(songId);
        }
      }
    });

    document.getElementById('jbEnabled').addEventListener('change', function (event) {
      settings.enabled = event.target.checked;
      saveSettings();
      setStatus(settings.enabled
        ? 'Song replacement is on.'
        : 'Song replacement is off; levels use their original songs.');
    });
    document.getElementById('jbFile').addEventListener('change', function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      importFile(file);
    });
    document.getElementById('jbNgId').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') downloadSongId(event.target.value);
    });
    document.getElementById('jbUrl').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') importUrl(event.target.value);
    });
    document.getElementById('jbMapId').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        setBrowseId(event.target.value);
        mapSong(event.target.value, selectedSongId);
      }
    });
    document.getElementById('jbNongSearch').addEventListener('input', function (event) {
      nongQuery = event.target.value;
      nongLimit = 25;
      renderNongs();
    });
  }

  function open() {
    if (!panel) buildUi();
    if (!panel.hidden) return;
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
    lastFocus = document.activeElement;
    window.__gdJukeboxOpen = true;
    panel.hidden = false;
    syncRecentFromInfo();
    if (!browseId && recentIds.length) browseId = recentIds[0].id;
    renderAll();
    if (browseId && !indexState.loaded && !indexState.loading) loadIndexes(false);
    setStatus('');
    refreshSongs().catch(function () {});
    setTimeout(function () {
      try { panel.querySelector('.jbClose').focus({ preventScroll: true }); }
      catch (e) {}
    }, 0);
    try { document.dispatchEvent(new CustomEvent('gd-jukebox-open')); } catch (e) {}
  }

  function close() {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    window.__gdJukeboxOpen = false;
    stopPreview(true);
    if (lastFocus && lastFocus.isConnected && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    lastFocus = null;
    if (typeof window.__gdReleaseGameKeys === 'function') {
      try { window.__gdReleaseGameKeys(); } catch (e) {}
    }
    try { document.dispatchEvent(new CustomEvent('gd-jukebox-close')); } catch (e) {}
  }

  function moveFocus(backwards) {
    if (!panel) return;
    var nodes = panel.querySelectorAll('button:not(:disabled),input:not(:disabled)');
    var list = [];
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].getClientRects().length) list.push(nodes[i]);
    }
    if (!list.length) return;
    var index = list.indexOf(document.activeElement);
    if (index < 0) index = backwards ? 0 : -1;
    var next = backwards ? (index - 1 + list.length) % list.length : (index + 1) % list.length;
    try { list[next].focus({ preventScroll: true }); }
    catch (e) { list[next].focus(); }
  }

  window.__gdJukeboxKey = function (event) {
    if (!panel || panel.hidden) return false;
    if (event.code === 'Escape' || event.key === 'Escape') {
      close();
      return true;
    }
    if (event.code === 'Tab') {
      moveFocus(event.shiftKey);
      return true;
    }
    return false;
  };

  window.__gdSongSeen = function (info) {
    if (!info || !songIdValue(info.id)) return;
    noteRecent(info.id, true);
    if (panel && !panel.hidden) {
      if (!browseId) {
        browseId = String(info.id);
        if (!indexState.loaded && !indexState.loading) loadIndexes(false);
      }
      renderRecent();
      renderNongs();
    }
  };

  if (Object.keys(settings.map).length || settings.global) {
    var cacheSyncTries = 0;
    var cacheSyncTimer = setInterval(function () {
      if (!window.Module || !window.Module.FS) {
        if (++cacheSyncTries > 180) clearInterval(cacheSyncTimer);
        return;
      }
      clearInterval(cacheSyncTimer);
      setTimeout(syncMappedCaches, 500);
    }, 1000);
  }

  window.addEventListener('storage', function (event) {
    if (!event.key) return;
    if (event.key === SETTINGS_KEY) {
      settings = readSettings();
      renderAll();
      syncMappedCaches();
    } else if (event.key === RECENT_KEY) {
      recentIds = readRecent();
      if (panel && !panel.hidden) renderRecent();
    }
  });

  refreshSongs().catch(function () {});

  window.GDJukebox = window.__gdJukebox = {
    version: VERSION,
    open: open,
    close: close,
    refresh: function () { return refreshSongs(); },
    list: function () { return songs.slice(); },
    nongs: function (id) { return indexEntriesFor(id).slice(); },
    selected: function () { return selectedSongId; },
    addBytes: function (bytes, meta) { return addSongBytes(bytes, meta); },
    map: function (ngId, songId) { return mapSong(ngId, songId); },
    unmap: function (ngId) { return unmapSong(ngId); },
    setGlobal: function (songId) { return setGlobalSong(songId); },
    settings: function () { return JSON.parse(JSON.stringify(settings)); },
    download: function (id) { return downloadSongId(id); }
  };
})();
