// ─── Constants ────────────────────────────────────────────────────────────────
const TOTAL_PAGES = 604;
const TOTAL_SURAS = 114;
const TOTAL_JUZ = 30;
const MAX_FAILED_AYAHS = 3; // give up after this many unplayable ayahs in a row
const SURAH_NO_BASMALA = 9; // Surah At-Tawbah has no Basmala
const WARSH_MODAL_KEY = 'warshModalSeen';
const WARSH_TIMER_MS = 5000;

/**
 * Riwaya configuration.
 *
 * textPagesDir  : directory that holds 001.json … 604.json page chunks
 *                 + index.json (built by split_quran_text.py)
 * audioLazyDir  : directory that holds per-reciter/per-surah audio chunks
 *                 (built by split_reciters.py)
 * audioDir      : subfolder inside assets/audio_local/ for offline files
 * font          : CSS font-family name to apply when this riwaya is active
 * reciters      : map of reciter value → Arabic display name
 */
const RIWAYA_CONFIG = {
  warsh: {
    textPagesDir: 'assets/text/pages/warsh',
    audioLazyDir: 'assets/audio_cloud/warsh/lazy',
    audioDir: 'warsh',
    font: 'UthmanicWarsh',
    reciters: {
      'mahmoud_khalil_al-hussary': 'محمود خليل الحصري',
      abdelbasset_abdessamad: 'عبد الباسط عبد الصمد',
      yassen_al_jazairi: 'ياسين الجزائري',
    },
  },
  hafs: {
    textPagesDir: 'assets/text/pages/hafs',
    audioLazyDir: 'assets/audio_cloud/hafs/lazy',
    audioDir: 'hafs',
    font: 'UthmanicHafs',
    reciters: {
      'muhammad_siddiq_al-minshawi': 'محمد صديق المنشاوي',
      abdelbasset_abdessamad: 'عبد الباسط عبد الصمد',
    },
  },
};

// ─── State ────────────────────────────────────────────────────────────────────
const state = {
  /** Index of the active riwaya: page/juz maps and per-sura info */
  quranIndex: null,
  /** "riwaya/reciter/sura" → whether offline audio files exist */
  localAudioCache: {},

  currentRiwaya: 'warsh',
  currentPage: 1,
  currentSura: 1,
  currentJuz: 1,
  currentAyah: null,
  /** "riwaya/page" currently in the DOM */
  renderedPage: null,

  audioPlayer: null,
  /** [{sura_no, aya_no}] — page chunks are only fetched as playback gets there */
  playQueue: [],
  currentPlayIndex: 0,
  currentRepeatCount: 0,
  currentPlayModeRepeatCount: 0,
  /** Candidate URLs for the current ayah, tried in order */
  audioSources: [],
  audioSourceIndex: 0,
  failedAyahsInARow: 0,
  /** True from the moment playback is requested, including while loading */
  isPlaying: false,
  isLoadingAudio: false,
};

/** Incremented whenever playback starts or stops, so stale async work can bail out */
let _playToken = 0;

/** Navigation in progress: {sura_no, aya_no, play}. The latest one wins. */
let _nav = null;

// ─── Utilities ────────────────────────────────────────────────────────────────

function getEl(id) {
  return document.getElementById(id);
}

// localStorage throws when the browser blocks site data; settings then simply
// don't persist.
function saveSetting(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* not persisted */
  }
}
function readSetting(key, fallback = null) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function applyFontSize(size) {
  getEl('quran-text').style.fontSize = size + 'px';
}

function pad3(n) {
  return String(n).padStart(3, '0');
}

function shuffle(items) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function showToast(message) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.style.cssText =
      'position:fixed;top:24px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none;';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.textContent = message;
  toast.style.cssText =
    'background:#5d4037;color:#fff;padding:12px 24px;border-radius:8px;font-family:var(--font-ui);font-size:16px;box-shadow:0 4px 12px rgba(0,0,0,0.25);opacity:0;transition:opacity 0.3s;';
  container.appendChild(toast);

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      toast.style.opacity = '1';
    });
  });

  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 350);
  }, 3000);
}

// ─── Data Loading ─────────────────────────────────────────────────────────────

/** URL → Promise<data>. Failures are evicted so that they can be retried. */
const _jsonCache = new Map();

function fetchJSON(url, transform = (data) => data) {
  if (!_jsonCache.has(url)) {
    const promise = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
        return r.json();
      })
      .then(transform);
    promise.catch(() => _jsonCache.delete(url));
    _jsonCache.set(url, promise);
  }
  return _jsonCache.get(url);
}

function loadQuranIndex(riwaya = state.currentRiwaya) {
  return fetchJSON(`${RIWAYA_CONFIG[riwaya].textPagesDir}/index.json`);
}

/** Ayahs of one page. `page` is re-injected because the file name carries it. */
function loadPageChunk(pageNum, riwaya = state.currentRiwaya) {
  const url = `${RIWAYA_CONFIG[riwaya].textPagesDir}/${pad3(pageNum)}.json`;
  return fetchJSON(url, (ayahs) =>
    ayahs.map((ayah) => ({ ...ayah, page: pageNum })),
  );
}

function loadAudioChunk(reciter, suraNo) {
  const { audioLazyDir } = RIWAYA_CONFIG[state.currentRiwaya];
  return fetchJSON(`${audioLazyDir}/${reciter}/${pad3(suraNo)}.json`);
}

function prefetchAdjacentPages(pageNum) {
  [pageNum - 1, pageNum + 1].forEach((p) => {
    if (p >= 1 && p <= TOTAL_PAGES) loadPageChunk(p).catch(() => {});
  });
}

// ─── Index lookups ────────────────────────────────────────────────────────────

function getAyahCount(suraNo, index = state.quranIndex) {
  return index?.sura_info?.[suraNo]?.ayah_count || 0;
}

/** Position (1-based) of the last entry of `starts` at or before the ayah. */
function findSection(starts, { sura_no, aya_no }) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const [s, a] = starts[mid];
    if (s < sura_no || (s === sura_no && a <= aya_no)) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function getPageOfAyah(ref, index = state.quranIndex) {
  return findSection(index.page_start, ref);
}

/** First ayah of a page or juz, given `page_start` / `juz_start` */
function firstAyahOf(starts, number) {
  const [sura_no, aya_no] = starts[number - 1];
  return { sura_no, aya_no };
}

function nextAyahRef({ sura_no, aya_no }) {
  if (aya_no < getAyahCount(sura_no)) return { sura_no, aya_no: aya_no + 1 };
  return sura_no < TOTAL_SURAS ? { sura_no: sura_no + 1, aya_no: 1 } : null;
}

function prevAyahRef({ sura_no, aya_no }) {
  if (aya_no > 1) return { sura_no, aya_no: aya_no - 1 };
  return sura_no > 1
    ? { sura_no: sura_no - 1, aya_no: getAyahCount(sura_no - 1) }
    : null;
}

function isSameAyah(a, b) {
  return !!a && !!b && a.sura_no === b.sura_no && a.aya_no === b.aya_no;
}

// ─── Initialisation ───────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  const savedRiwaya = readSetting('riwaya');
  if (Object.keys(RIWAYA_CONFIG).includes(savedRiwaya))
    state.currentRiwaya = savedRiwaya;
  getEl('riwaya-select').value = state.currentRiwaya;

  // Wire everything up first so the app stays usable if loading fails
  initializeAudioPlayer();
  loadSettings();
  applyRiwayaFont();
  populateReciterOptions();
  initializeEventListeners();
  initializeMediaSession();
  syncBottomSpeedLabel();
  updateNavButtonStates();

  await openSavedPosition();
});

async function openSavedPosition() {
  const nav = (_nav = { sura_no: 1, aya_no: 1, play: false });
  try {
    const index = await loadQuranIndex();
    if (_nav !== nav) return;
    state.quranIndex = index;
    initializeSelectors();

    const sura = parseInt(readSetting('currentSura'));
    const sura_no = sura >= 1 && sura <= TOTAL_SURAS ? sura : 1;
    const aya = parseInt(readSetting('currentAyah'));
    const aya_no = aya >= 1 && aya <= getAyahCount(sura_no) ? aya : 1;

    const pageData = await loadPageChunk(getPageOfAyah({ sura_no, aya_no }));
    if (_nav !== nav) return;
    _nav = null;
    showAyah(findAyah(pageData, { sura_no, aya_no }), pageData);
  } catch (err) {
    if (_nav !== nav) return;
    _nav = null;
    console.error('Failed to load the Quran text:', err);
    showLoadError();
  }
}

function showLoadError() {
  const box = document.createElement('div');
  box.className = 'load-error';
  box.textContent = 'تعذّر تحميل المصحف. تحقّق من اتصالك بالإنترنت.';
  const retry = document.createElement('button');
  retry.className = 'btn-custom';
  retry.textContent = 'إعادة المحاولة';
  retry.addEventListener('click', openSavedPosition);
  box.appendChild(retry);
  getEl('quran-text').replaceChildren(box);
  state.renderedPage = null;
}

// ─── Riwaya ──────────────────────────────────────────────────────────────────

function cycleRiwaya() {
  const riwayas = Object.keys(RIWAYA_CONFIG);
  switchRiwaya(
    riwayas[(riwayas.indexOf(state.currentRiwaya) + 1) % riwayas.length],
  );
}

function applyRiwayaFont() {
  const cfg = RIWAYA_CONFIG[state.currentRiwaya];
  getEl('quran-text').style.fontFamily = `'${cfg.font}', serif`;
  getEl('riwaya-badge').textContent =
    state.currentRiwaya === 'hafs' ? 'حفص' : 'ورش';
}

function populateReciterOptions() {
  const reciterSelect = getEl('reciter-select');
  const { reciters } = RIWAYA_CONFIG[state.currentRiwaya];
  reciterSelect.replaceChildren(
    new Option('اختر القارئ', ''),
    ...Object.entries(reciters).map(([value, label]) => new Option(label, value)),
  );

  const saved = readSetting('reciter', '');
  reciterSelect.value = reciters[saved] ? saved : Object.keys(reciters)[0];
}

/**
 * Everything is loaded before any state changes, so a failed or superseded
 * switch leaves the current riwaya fully intact.
 */
async function switchRiwaya(newRiwaya) {
  if (newRiwaya === state.currentRiwaya && state.quranIndex) return;

  stopAudio();
  const target = {
    sura_no: (_nav || state.currentAyah)?.sura_no || 1,
    aya_no: 1,
  };
  const nav = (_nav = { ...target, play: false });
  showToast('تحويل الرواية...');

  try {
    const index = await loadQuranIndex(newRiwaya);
    const pageData = await loadPageChunk(
      getPageOfAyah(target, index),
      newRiwaya,
    );
    if (_nav !== nav) return;
    _nav = null;

    state.currentRiwaya = newRiwaya;
    state.quranIndex = index;
    saveSetting('riwaya', newRiwaya);
    applyRiwayaFont();
    populateReciterOptions();
    initializeSelectors();
    showAyah(findAyah(pageData, target), pageData);
    if (newRiwaya === 'warsh') showWarshModal();
  } catch (err) {
    if (_nav !== nav) return;
    _nav = null;
    console.error('Failed to switch riwaya:', err);
    showToast('تعذّر تحميل الرواية. تحقّق من اتصالك بالإنترنت.');
    getEl('riwaya-select').value = state.currentRiwaya;
  }
}

// ─── Selectors ────────────────────────────────────────────────────────────────

function initializeSelectors() {
  getEl('surah-select').replaceChildren(
    ...Object.entries(state.quranIndex.sura_info).map(
      ([no, info]) => new Option(`${no}. ${info.name_ar}`, no),
    ),
  );
  fillNumberedOptions(getEl('juz-select'), TOTAL_JUZ, 'الجزء');
  fillNumberedOptions(getEl('page-select'), TOTAL_PAGES, 'صفحة');
  populateAyahSelector(state.currentSura);
}

function fillNumberedOptions(select, count, label) {
  select.replaceChildren(
    ...Array.from({ length: count }, (_, i) => new Option(`${label} ${i + 1}`, i + 1)),
  );
}

function populateAyahSelector(suraNo) {
  const select = getEl('ayah-select');
  fillNumberedOptions(select, getAyahCount(suraNo), 'آية');
  select.prepend(new Option('اختر الآية', ''));
  select.dataset.sura = suraNo;
}

/** Make every selector reflect the state (also reverts a failed selection). */
function syncSelectors() {
  const ayah = state.currentAyah;
  getEl('riwaya-select').value = state.currentRiwaya;
  if (!ayah) return;

  if (getEl('ayah-select').dataset.sura !== String(ayah.sura_no))
    populateAyahSelector(ayah.sura_no);
  getEl('surah-select').value = ayah.sura_no;
  getEl('ayah-select').value = ayah.aya_no;
  getEl('juz-select').value = state.currentJuz;
  getEl('page-select').value = state.currentPage;
}

// ─── Page Display ─────────────────────────────────────────────────────────────

function renderPage(pageNum, pageData) {
  const fragment = document.createDocumentFragment();
  let previousSuraNo = null;

  pageData.forEach((ayah) => {
    if (ayah.sura_no !== previousSuraNo) {
      previousSuraNo = ayah.sura_no;

      const header = document.createElement('div');
      header.className = 'sura-header';
      header.textContent = ayah.sura_name_ar;
      fragment.appendChild(header);

      // In Hafs the basmala is itself ayah 1 of Al-Fatiha
      if (
        ayah.aya_no === 1 &&
        ayah.sura_no !== SURAH_NO_BASMALA &&
        !(state.currentRiwaya === 'hafs' && ayah.sura_no === 1)
      ) {
        const basmala = document.createElement('div');
        basmala.className = 'basmala';
        basmala.textContent = 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ';
        fragment.appendChild(basmala);
      }
    }

    const span = document.createElement('span');
    span.className = 'ayah';
    span.dataset.sura = ayah.sura_no;
    span.dataset.ayah = ayah.aya_no;
    span.textContent = `${ayah.aya_text} ${ayah.aya_no_marker || ''}`;
    // The space between ayahs is what allows a line break there
    fragment.append(span, ' ');
  });

  getEl('quran-text').replaceChildren(fragment);
  state.currentPage = pageNum;
  state.renderedPage = `${state.currentRiwaya}/${pageNum}`;
  prefetchAdjacentPages(pageNum);
}

function updatePageInfo(ayah) {
  getEl('sura-title').textContent = ayah.sura_name_ar;
  getEl('page-info').textContent = `الجزء ${ayah.jozz} - صفحة ${ayah.page}`;
}

function highlightActiveAyah() {
  document
    .querySelectorAll('.ayah.active')
    .forEach((el) => el.classList.remove('active'));
  if (!state.currentAyah) return;

  const { sura_no, aya_no } = state.currentAyah;
  const el = document.querySelector(
    `.ayah[data-sura="${sura_no}"][data-ayah="${aya_no}"]`,
  );
  if (el) {
    el.classList.add('active');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

// ─── Navigation ───────────────────────────────────────────────────────────────

function findAyah(pageData, ref) {
  const ayah = pageData.find((a) => isSameAyah(a, ref));
  if (!ayah) throw new Error(`Ayah ${ref.sura_no}:${ref.aya_no} not found`);
  return ayah;
}

/** Make an already-loaded ayah the current one and update the whole UI. */
function showAyah(ayah, pageData) {
  state.currentAyah = ayah;
  state.currentSura = ayah.sura_no;
  state.currentJuz = ayah.jozz;
  if (state.renderedPage !== `${state.currentRiwaya}/${ayah.page}`)
    renderPage(ayah.page, pageData);

  saveSetting('currentSura', ayah.sura_no);
  saveSetting('currentAyah', ayah.aya_no);

  syncSelectors();
  updatePageInfo(ayah);
  highlightActiveAyah();
  updateNavButtonStates();
}

/**
 * Go to any ayah. If audio was playing it carries on from there, unless `play`
 * says otherwise.
 */
async function goToAyah(ref, { play = state.isPlaying || !!_nav?.play } = {}) {
  if (!ref || !state.quranIndex) return;
  stopAudio();
  const nav = (_nav = { ...ref, play });

  try {
    const pageData = await loadPageChunk(getPageOfAyah(ref));
    if (_nav !== nav) return; // superseded by a newer navigation
    _nav = null;
    showAyah(findAyah(pageData, ref), pageData);
    if (nav.play) playAudio();
  } catch (err) {
    if (_nav !== nav) return;
    _nav = null;
    console.error('Navigation failed:', err);
    showToast('تعذّر تحميل الصفحة. تحقّق من اتصالك بالإنترنت.');
    syncSelectors();
  }
}

/** Where relative navigation starts: the pending target, else the current ayah */
function navigationOrigin() {
  return _nav || state.currentAyah || { sura_no: 1, aya_no: 1 };
}

function goToPage(pageNum) {
  if (!state.quranIndex || pageNum < 1 || pageNum > TOTAL_PAGES) return;
  goToAyah(firstAyahOf(state.quranIndex.page_start, pageNum));
}

function stepPage(delta) {
  if (state.quranIndex) goToPage(getPageOfAyah(navigationOrigin()) + delta);
}

function stepSurah(delta) {
  const sura_no = navigationOrigin().sura_no + delta;
  if (sura_no >= 1 && sura_no <= TOTAL_SURAS) goToAyah({ sura_no, aya_no: 1 });
}

function bottomNavNext() {
  goToAyah(nextAyahRef(navigationOrigin()));
}
function bottomNavPrev() {
  goToAyah(prevAyahRef(navigationOrigin()));
}
function bottomNavNextSurah() {
  stepSurah(1);
}
function bottomNavPrevSurah() {
  stepSurah(-1);
}

function handleAyahClick(e) {
  const el = e.target.closest('.ayah');
  if (!el) return;
  const ref = { sura_no: +el.dataset.sura, aya_no: +el.dataset.ayah };
  if (!_nav && isSameAyah(ref, state.currentAyah)) togglePauseResume();
  else goToAyah(ref, { play: true });
}

function updateNavButtonStates() {
  const ayah = state.currentAyah;
  const setDisabled = (id, disabled) => (getEl(id).disabled = disabled);
  setDisabled('nav-prev-surah', !ayah || ayah.sura_no === 1);
  setDisabled('nav-next-surah', !ayah || ayah.sura_no === TOTAL_SURAS);
  setDisabled('nav-prev-ayah', !ayah || !prevAyahRef(ayah));
  setDisabled('nav-next-ayah', !ayah || !nextAyahRef(ayah));
  setDisabled('prev-page', !ayah || state.currentPage === 1);
  setDisabled('next-page', !ayah || state.currentPage === TOTAL_PAGES);
}

// ─── Audio sources ────────────────────────────────────────────────────────────

function buildLocalAudioPath(reciter, suraNo, ayahNo) {
  const { audioDir } = RIWAYA_CONFIG[state.currentRiwaya];
  return `assets/audio_local/${audioDir}/${reciter}/${pad3(suraNo)}/${pad3(ayahNo)}.mp3`;
}

async function checkLocalAudioAvailable(reciter, suraNo) {
  const key = `${state.currentRiwaya}/${reciter}/${suraNo}`;
  if (!(key in state.localAudioCache)) {
    try {
      const res = await fetch(buildLocalAudioPath(reciter, suraNo, 1), {
        method: 'HEAD',
      });
      const type = res.headers.get('Content-Type') || '';
      state.localAudioCache[key] = res.ok && type.includes('audio');
    } catch {
      return false; // network problem: ask again next time
    }
  }
  return state.localAudioCache[key];
}

/** All online URLs of an ayah, in random order to spread load over accounts. */
async function getCloudAudioUrls(reciter, suraNo, ayahNo) {
  const chunk = await loadAudioChunk(reciter, suraNo);
  const ayahKey = pad3(ayahNo);
  const entries = [chunk.ayahs?.[ayahKey] ?? []].flat();

  return shuffle(entries).map((entry) => {
    // split_reciters.py stores plain URLs when they share no common structure
    if (typeof entry === 'string') return entry;
    const [acc, tok] = entry;
    return chunk.pre_v
      ? `${chunk.base}${acc}/${chunk.pre_v}/${tok}/${chunk.path}${ayahKey}.mp3` // Cloudinary
      : `${chunk.base}${acc}/${chunk.path}${tok}`; // ImageKit
  });
}

/** Offline file first when there is one, then every online copy. */
async function getAudioSources(reciter, suraNo, ayahNo) {
  const [hasLocal, cloudUrls] = await Promise.all([
    checkLocalAudioAvailable(reciter, suraNo),
    getCloudAudioUrls(reciter, suraNo, ayahNo).catch((err) => {
      console.warn('Audio chunk unavailable:', err);
      return [];
    }),
  ]);
  return hasLocal
    ? [buildLocalAudioPath(reciter, suraNo, ayahNo), ...cloudUrls]
    : cloudUrls;
}

// ─── Playback ─────────────────────────────────────────────────────────────────

function initializeAudioPlayer() {
  const player = (state.audioPlayer = getEl('audio-player'));

  player.addEventListener('play', () => {
    state.isPlaying = true;
    syncPlaybackUI();
    highlightActiveAyah();
    clearProgressHideTimeout();
    setAudioProgressActive(true);
    startProgressRAF();
  });

  player.addEventListener('playing', () => {
    state.failedAyahsInARow = 0;
  });

  player.addEventListener('pause', () => {
    stopProgressRAF();
    // Also fires when an ayah ends or is being replaced; neither is a pause
    if (!player.paused || player.ended || state.isLoadingAudio) return;
    state.isPlaying = false;
    syncPlaybackUI();
    setAudioProgressActive(false);
  });

  player.addEventListener('ended', () => {
    stopProgressRAF();
    setAudioProgress(1);
    _progressHideTimeoutId = setTimeout(() => {
      setAudioProgressActive(false);
      setAudioProgress(0);
    }, 300);
    handleAyahEnded();
  });

  player.addEventListener('emptied', resetProgress);

  player.addEventListener('error', () => {
    if (player.error && hasActiveAudioSrc()) tryNextAudioSource();
  });
}

/**
 * Every ayah is played N times, then the whole queue N times. In ayah mode the
 * queue is that one ayah, so repeating it as well would play it N² times.
 */
function handleAyahEnded() {
  const setting = getEl('repeat-control').value;
  const repeats = setting === 'infinite' ? Infinity : parseInt(setting);

  state.currentRepeatCount++;
  if (state.currentRepeatCount < repeats) {
    startPlayer();
    return;
  }

  const finished = state.playQueue[state.currentPlayIndex];
  state.currentRepeatCount = 0;
  state.currentPlayIndex++;
  if (state.currentPlayIndex < state.playQueue.length) {
    playCurrentInQueue();
    return;
  }

  state.currentPlayModeRepeatCount++;
  if (
    getEl('play-mode').value !== 'aya' &&
    state.currentPlayModeRepeatCount < repeats
  ) {
    state.playQueue = buildPlayQueue(finished, { whole: true });
    state.currentPlayIndex = 0;
    playCurrentInQueue();
  } else {
    stopAudio();
  }
}

/** Ayahs to play for the selected mode, from `ref` on (or the `whole` section) */
function buildPlayQueue(ref, { whole = false } = {}) {
  const { page_start, juz_start } = state.quranIndex;
  let first;
  let end = null; // exclusive; null = up to the end of the mushaf

  const useSection = (starts) => {
    const number = findSection(starts, ref);
    first = firstAyahOf(starts, number);
    if (number < starts.length) end = firstAyahOf(starts, number + 1);
  };

  switch (getEl('play-mode').value) {
    case 'page':
      useSection(page_start);
      break;
    case 'juz':
      useSection(juz_start);
      break;
    case 'sura':
      first = { sura_no: ref.sura_no, aya_no: 1 };
      end = { sura_no: ref.sura_no + 1, aya_no: 1 };
      break;
    default:
      return [{ sura_no: ref.sura_no, aya_no: ref.aya_no }];
  }

  const queue = [];
  let next = whole ? first : { sura_no: ref.sura_no, aya_no: ref.aya_no };
  while (next && !isSameAyah(next, end)) {
    queue.push(next);
    next = nextAyahRef(next);
  }
  return queue;
}

function playAudio() {
  if (!getEl('reciter-select').value) {
    showToast('الرجاء اختيار القارئ');
    return;
  }
  if (!state.currentAyah) {
    showToast('الرجاء اختيار آية');
    return;
  }

  state.playQueue = buildPlayQueue(state.currentAyah);
  state.currentPlayIndex = 0;
  state.currentRepeatCount = 0;
  state.currentPlayModeRepeatCount = 0;
  state.failedAyahsInARow = 0;
  playCurrentInQueue();
}

async function playCurrentInQueue() {
  const token = ++_playToken;
  const ref = state.playQueue[state.currentPlayIndex];
  const reciter = getEl('reciter-select').value;
  if (!ref || !reciter) {
    stopAudio();
    return;
  }

  state.isPlaying = true;
  state.isLoadingAudio = true;
  syncPlaybackUI();

  let pageData;
  let sources;
  try {
    [pageData, sources] = await Promise.all([
      loadPageChunk(getPageOfAyah(ref)),
      getAudioSources(reciter, ref.sura_no, ref.aya_no),
    ]);
  } catch (err) {
    if (token !== _playToken) return;
    console.error('Playback failed:', err);
    stopAudio();
    showToast('تعذّر تحميل الصفحة. تحقّق من اتصالك بالإنترنت.');
    return;
  }
  if (token !== _playToken) return; // stopped or replaced meanwhile

  state.isLoadingAudio = false;
  state.audioSources = sources;
  state.audioSourceIndex = -1;
  showAyah(findAyah(pageData, ref), pageData);
  updateMediaMetadata();
  tryNextAudioSource();

  if (ref.sura_no < TOTAL_SURAS)
    loadAudioChunk(reciter, ref.sura_no + 1).catch(() => {});
}

/** Play the next candidate URL of the current ayah; skip the ayah if none work */
function tryNextAudioSource() {
  state.audioSourceIndex++;
  const src = state.audioSources[state.audioSourceIndex];
  if (src) {
    state.audioPlayer.src = src;
    state.audioPlayer.playbackRate = parseFloat(getEl('speed-control').value);
    startPlayer();
    return;
  }

  state.failedAyahsInARow++;
  state.currentRepeatCount = 0;
  state.currentPlayIndex++;
  if (
    state.failedAyahsInARow < MAX_FAILED_AYAHS &&
    state.currentPlayIndex < state.playQueue.length
  ) {
    playCurrentInQueue();
  } else {
    stopAudio();
    showToast('تعذّر تشغيل الصوت. تحقّق من اتصالك بالإنترنت.');
  }
}

/** Media failures arrive through the 'error' event, so only the rest matters. */
function startPlayer() {
  state.audioPlayer.play().catch((err) => {
    if (err.name !== 'NotAllowedError') return;
    // Autoplay was blocked: wait for the user to press play
    state.isPlaying = false;
    syncPlaybackUI();
  });
}

function hasActiveAudioSrc() {
  return state.audioPlayer.hasAttribute('src');
}

function stopAudio() {
  _playToken++;
  if (_nav) _nav.play = false;

  state.audioPlayer.pause();
  if (hasActiveAudioSrc()) {
    state.audioPlayer.removeAttribute('src');
    state.audioPlayer.load();
  }
  state.isPlaying = false;
  state.isLoadingAudio = false;
  state.playQueue = [];
  state.currentPlayIndex = 0;
  state.currentRepeatCount = 0;
  state.currentPlayModeRepeatCount = 0;

  syncPlaybackUI();
  resetProgress();
}

function togglePauseResume() {
  if (state.isLoadingAudio) stopAudio();
  else if (!hasActiveAudioSrc()) playAudio();
  else if (state.audioPlayer.paused) startPlayer();
  else state.audioPlayer.pause();
}

/** Bring the play/pause buttons in line with the state */
function syncPlaybackUI() {
  getEl('pause-btn').innerHTML = state.isPlaying
    ? '<i class="bi bi-pause-fill"></i> إيقاف مؤقت'
    : '<i class="bi bi-play-fill"></i> استئناف';
  getEl('bottom-play-icon').className = state.isPlaying
    ? 'bi bi-pause-fill'
    : 'bi bi-play-fill';
  if ('mediaSession' in navigator)
    navigator.mediaSession.playbackState = state.isPlaying
      ? 'playing'
      : hasActiveAudioSrc()
        ? 'paused'
        : 'none';
}

/** Restart the current ayah with the new reciter, keeping the queue position */
function changeReciterDuringPlayback() {
  if (state.isPlaying) playCurrentInQueue();
  else if (hasActiveAudioSrc()) stopAudio(); // resuming loads the new reciter
}

function changePlayModeDuringPlayback() {
  const ref = state.playQueue[state.currentPlayIndex];
  if (!ref) return;
  state.playQueue = buildPlayQueue(ref);
  state.currentPlayIndex = 0;
  state.currentPlayModeRepeatCount = 0;
}

function changeSpeed(direction) {
  const speedSelect = getEl('speed-control');
  const options = Array.from(speedSelect.options).map((o) =>
    parseFloat(o.value),
  );
  const currentIndex = options.indexOf(parseFloat(speedSelect.value));
  const newIndex = Math.max(
    0,
    Math.min(options.length - 1, currentIndex + direction),
  );
  if (newIndex === currentIndex) return;

  const newSpeed = options[newIndex];
  speedSelect.value = String(newSpeed);
  if (state.audioPlayer) state.audioPlayer.playbackRate = newSpeed;
  saveSetting('speed', String(newSpeed));

  speedSelect.style.transition = 'background-color 0.2s';
  speedSelect.style.backgroundColor = '#c8a96e44';
  setTimeout(() => (speedSelect.style.backgroundColor = ''), 400);

  syncBottomSpeedLabel();
}

// ─── Media Session (lock screen / headset controls) ───────────────────────────

function initializeMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const handlers = {
    play: togglePauseResume,
    pause: togglePauseResume,
    stop: stopAudio,
    nexttrack: bottomNavNext,
    previoustrack: bottomNavPrev,
  };
  Object.entries(handlers).forEach(([action, handler]) => {
    try {
      navigator.mediaSession.setActionHandler(action, () => handler());
    } catch {
      /* action not supported by this browser */
    }
  });
}

function updateMediaMetadata() {
  if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
  const { sura_name_ar, aya_no } = state.currentAyah;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: `سورة ${sura_name_ar.trim()} - آية ${aya_no}`,
    artist: getEl('reciter-select').selectedOptions[0]?.textContent || '',
    album: getEl('riwaya-select').selectedOptions[0]?.textContent || '',
    artwork: [{ src: 'assets/imgs/app_icon.png' }],
  });
}

// ─── Event Listeners ──────────────────────────────────────────────────────────

function initializeEventListeners() {
  const onChange = (id, handler) =>
    getEl(id).addEventListener('change', (e) => handler(e.target.value));

  // Navigation
  onChange('riwaya-select', switchRiwaya);
  onChange('surah-select', (v) => goToAyah({ sura_no: +v, aya_no: 1 }));
  onChange('juz-select', (v) =>
    goToAyah(firstAyahOf(state.quranIndex.juz_start, +v)),
  );
  onChange('page-select', (v) => goToPage(+v));
  onChange('ayah-select', (v) => {
    if (v) goToAyah({ sura_no: +getEl('ayah-select').dataset.sura, aya_no: +v });
  });
  getEl('prev-page').addEventListener('click', () => stepPage(-1));
  getEl('next-page').addEventListener('click', () => stepPage(1));
  getEl('quran-text').addEventListener('click', handleAyahClick);

  // Settings
  onChange('reciter-select', (v) => {
    saveSetting('reciter', v);
    changeReciterDuringPlayback();
  });
  onChange('speed-control', (v) => {
    state.audioPlayer.playbackRate = parseFloat(v);
    saveSetting('speed', v);
    syncBottomSpeedLabel();
  });
  onChange('repeat-control', (v) => saveSetting('repeat', v));
  onChange('play-mode', (v) => {
    saveSetting('playMode', v);
    changePlayModeDuringPlayback();
  });
  onChange('font-size-control', (v) => {
    applyFontSize(v);
    saveSetting('fontSize', v);
  });

  // Playback buttons
  getEl('play-btn').addEventListener('click', playAudio);
  getEl('pause-btn').addEventListener('click', togglePauseResume);
  getEl('stop-btn').addEventListener('click', stopAudio);

  document.addEventListener('keydown', handleShortcut);
}

function handleShortcut(e) {
  // Leave browser shortcuts (Ctrl +/-, Alt+Left, …), form fields, the native
  // player and open dialogs alone
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, audio')) return;
  if (document.querySelector('.modal.show')) return;

  const digit = e.code.match(/^(?:Digit|Numpad)([0-9])$/);
  if (digit) {
    const { duration } = state.audioPlayer;
    if (!hasActiveAudioSrc() || !Number.isFinite(duration)) return;
    e.preventDefault();
    state.audioPlayer.currentTime = duration * (digit[1] / 10);
    return;
  }

  const actions = {
    Space: togglePauseResume,
    ArrowLeft: bottomNavNext,
    ArrowRight: bottomNavPrev,
    Equal: () => changeSpeed(1),
    NumpadAdd: () => changeSpeed(1),
    Minus: () => changeSpeed(-1),
    NumpadSubtract: () => changeSpeed(-1),
  };
  const action = actions[e.code];
  if (!action) return;
  // Space must still activate a button reached with the keyboard
  if (e.code === 'Space' && e.target.matches?.('button:focus-visible')) return;
  e.preventDefault();
  action();
}

// ── Speed-dial FAB ──
const fabDial = document.getElementById('fab-speed-dial');
const fabTrigger = document.getElementById('fab-trigger');
function toggleFab() {
  const isOpen = fabDial.classList.toggle('open');
  fabTrigger.setAttribute('aria-expanded', isOpen);
}
function closeFab() {
  fabDial.classList.remove('open');
  fabTrigger.setAttribute('aria-expanded', 'false');
}
document
  .getElementById('fab-sidebar-btn')
  .addEventListener('click', function () {
    closeFab();
    bootstrap.Offcanvas.getOrCreateInstance(
      document.getElementById('offcanvasSidebar'),
    ).show();
  });
document.getElementById('fab-about-btn').addEventListener('click', function () {
  closeFab();
  bootstrap.Modal.getOrCreateInstance(
    document.getElementById('aboutModal'),
  ).show();
});
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') closeFab();
});

// ── Theme Toggle ──
function toggleTheme() {
  const isLight = document.body.classList.toggle('light-mode');
  saveSetting('theme', isLight ? 'light' : 'dark');
  updateThemeUI(isLight);
}

function updateThemeUI(isLight) {
  const icon = document.getElementById('theme-icon');
  const text = document.getElementById('theme-text');
  const fabIcon = document.getElementById('fab-theme-icon');
  if (icon)
    icon.className = isLight ? 'bi bi-sun-fill' : 'bi bi-moon-stars-fill';
  if (text) text.textContent = isLight ? 'الوضع النهاري' : 'الوضع الليلي';
  if (fabIcon)
    fabIcon.className = isLight ? 'bi bi-sun-fill' : 'bi bi-moon-stars-fill';
}

(function () {
  const isLight = readSetting('theme', 'light') === 'light';
  if (isLight) document.body.classList.add('light-mode');
  updateThemeUI(isLight);
})();

// ─── Settings ─────────────────────────────────────────────────────────────────

/** Restore a <select>, ignoring saved values it no longer offers. */
function restoreSelect(id, key, fallback) {
  const select = getEl(id);
  select.value = readSetting(key, fallback);
  if (!select.value) select.value = fallback;
  return select.value;
}

function loadSettings() {
  restoreSelect('speed-control', 'speed', '1');
  restoreSelect('repeat-control', 'repeat', '1');
  restoreSelect('play-mode', 'playMode', 'sura');
  applyFontSize(restoreSelect('font-size-control', 'fontSize', '28'));

  setTimeout(showWarshModal, 2000);
}

// ─── Bottom Controls Bar ──────────────────────────────────────────────────────

function syncBottomSpeedLabel() {
  getEl('bottom-speed-label').textContent =
    parseFloat(getEl('speed-control').value) + 'x';
}

function bottomPlayPause() {
  togglePauseResume();
}

// ─── Audio progress RAF helpers ───────────────────────────────────────────────

let _progressRAFId = null;
let _progressHideTimeoutId = null;

function clearProgressHideTimeout() {
  if (_progressHideTimeoutId !== null) {
    clearTimeout(_progressHideTimeoutId);
    _progressHideTimeoutId = null;
  }
}

function startProgressRAF() {
  stopProgressRAF();
  const player = getEl('audio-player');
  if (!player) return;
  function frame() {
    if (player.duration > 0)
      setAudioProgress(player.currentTime / player.duration);
    _progressRAFId = requestAnimationFrame(frame);
  }
  _progressRAFId = requestAnimationFrame(frame);
}

function stopProgressRAF() {
  if (_progressRAFId !== null) {
    cancelAnimationFrame(_progressRAFId);
    _progressRAFId = null;
  }
}

function setAudioProgressActive(active) {
  const strip = getEl('audio-progress-strip');
  if (strip) strip.classList.toggle('is-playing', active);
}

function setAudioProgress(ratio) {
  const fill = getEl('audio-progress-fill');
  if (fill) fill.style.width = (Math.min(ratio, 1) * 100).toFixed(3) + '%';
}

function resetProgress() {
  clearProgressHideTimeout();
  stopProgressRAF();
  setAudioProgressActive(false);
  setAudioProgress(0);
}

// ─── Fullscreen & Warsh notice ────────────────────────────────────────────────

function toggleFullscreen() {
  document.body.classList.toggle('fullscreen-mode');
}

function startWarshModalTimer() {
  const bar = document.getElementById('warshProgressBar');
  const countdown = document.getElementById('warshCountdown');
  const closeBtn = document.getElementById('warshCloseBtn');
  const label = document.getElementById('warshTimerLabel');
  if (!bar || !closeBtn) return;

  let remaining = WARSH_TIMER_MS / 1000;
  requestAnimationFrame(() => {
    bar.style.width = '100%';
    requestAnimationFrame(() => {
      bar.style.transition = `width ${WARSH_TIMER_MS}ms linear`;
      bar.style.width = '0%';
    });
  });

  const tick = setInterval(() => {
    remaining--;
    if (countdown) countdown.textContent = Math.max(remaining, 0);
    if (remaining <= 0) {
      clearInterval(tick);
      closeBtn.classList.remove('disabled');
      closeBtn.removeAttribute('disabled');
      if (label) label.textContent = '';
    }
  }, 1000);
}

let _warshModalRequested = false;

function showWarshModal() {
  if (_warshModalRequested || readSetting(WARSH_MODAL_KEY) === '1') return;
  if (state.currentRiwaya !== 'warsh') return;

  // Never stack on top of another open dialog
  if (document.querySelector('.modal.show')) {
    setTimeout(showWarshModal, 2000);
    return;
  }

  const modalEl = getEl('warshInfoModal');
  _warshModalRequested = true;
  modalEl.addEventListener('shown.bs.modal', startWarshModalTimer, {
    once: true,
  });
  modalEl.addEventListener(
    'hidden.bs.modal',
    () => saveSetting(WARSH_MODAL_KEY, '1'),
    { once: true },
  );
  bootstrap.Modal.getOrCreateInstance(modalEl).show();
}
