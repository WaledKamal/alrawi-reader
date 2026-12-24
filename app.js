/* ==========================================================================
   الراوي — Real-Time Synced Arabic Audiobook Engine
   60fps Phrase-Anchored Word-by-Word Karaoke + Waveform Scrubber + Quote Cards
   ========================================================================== */

(function () {
  'use strict';

  const DATA = window.BOOK_DATA;
  if (!DATA) {
    console.error('BOOK_DATA not found.');
    return;
  }

  // Arabic Tashkeel regex (for optional diacritics toggle & phonetic weight calculation)
  const TASHKEEL_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
  const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  const SPEEDS = [0.75, 0.9, 1, 1.15, 1.25, 1.5];
  const STORAGE_KEY = 'alrawi_reader_prefs_v1';

  // DOM References
  const audio = document.getElementById('audioPlayer');
  const lyricsViewport = document.getElementById('lyricsViewport');
  const lyricsTrack = document.getElementById('lyricsTrack');
  const playPauseBtn = document.getElementById('playPauseBtn');
  const coverPlayBtn = document.getElementById('coverPlayBtn');
  const prevLineBtn = document.getElementById('prevLineBtn');
  const nextLineBtn = document.getElementById('nextLineBtn');
  const skipBackBtn = document.getElementById('skipBackBtn');
  const skipFwdBtn = document.getElementById('skipFwdBtn');
  const repeatBtn = document.getElementById('repeatBtn');
  const speedBtn = document.getElementById('speedBtn');
  const scrubber = document.getElementById('scrubber');
  const waveformBarsEl = document.getElementById('waveformBars');
  const scrubberFill = document.getElementById('scrubberFill');
  const scrubberThumb = document.getElementById('scrubberThumb');
  const scrubberTooltip = document.getElementById('scrubberTooltip');
  const tooltipTime = document.getElementById('tooltipTime');
  const tooltipText = document.getElementById('tooltipText');
  const currentTimeLabel = document.getElementById('currentTimeLabel');
  const durationLabel = document.getElementById('durationLabel');
  const stageCounter = document.getElementById('stageCounter');
  const stageStatusText = document.getElementById('stageStatusText');
  const lineProgressStat = document.getElementById('lineProgressStat');
  const chapterProgressFill = document.getElementById('chapterProgressFill');
  const resyncBtn = document.getElementById('resyncBtn');
  const focusModeBtn = document.getElementById('focusModeBtn');
  const exitFocusBtn = document.getElementById('exitFocusBtn');
  const muteBtn = document.getElementById('muteBtn');
  const volumeSlider = document.getElementById('volumeSlider');
  const volumeControl = muteBtn.closest('.volume-control');
  const likeBtn = document.getElementById('likeBtn');
  const dockLikeBtn = document.getElementById('dockLikeBtn');
  const copyAllBtn = document.getElementById('copyAllBtn');
  const quoteCardBtn = document.getElementById('quoteCardBtn');
  const dockQuoteBtn = document.getElementById('dockQuoteBtn');
  const mobileQuoteBtn = document.getElementById('mobileQuoteBtn');
  const quoteModal = document.getElementById('quoteModal');
  const closeQuoteModal = document.getElementById('closeQuoteModal');
  const quoteCardText = document.getElementById('quoteCardText');
  const copyQuoteBtn = document.getElementById('copyQuoteBtn');
  const downloadQuoteBtn = document.getElementById('downloadQuoteBtn');
  const karaokeToggle = document.getElementById('karaokeToggle');
  const tashkeelToggle = document.getElementById('tashkeelToggle');
  const fontIncreaseBtn = document.getElementById('fontIncreaseBtn');
  const fontDecreaseBtn = document.getElementById('fontDecreaseBtn');
  const workspace = document.getElementById('workspace');
  const toastEl = document.getElementById('toast');

  // Application State
  const state = {
    activeLineIndex: -1,
    activeWordIndex: -1,
    isPlaying: false,
    isRepeating: false,
    isSeeking: false,
    autoScroll: true,
    scrollTarget: null,
    scrollCurrent: 0,
    scrollVelocity: 0,
    scrollRafId: null,
    lastScrollTs: 0,
    speedIndex: 2, // 1x
    scale: 1.08,
    karaoke: true,
    showTashkeel: true,
    liked: false,
    theme: 'spotify',
    font: 'plex',
    volume: 0.9,
    muted: false,
    currentQuoteText: '',
    rafId: null,
    toastTimer: null,
    duration: DATA.duration || 94.354
  };

  // Compiled Sync Data Structures
  let compiledLines = [];
  let waveBarEls = [];
  let lineEls = [];

  /* ========================================================================
     Utilities
     ======================================================================== */
  function toArabicDigits(str) {
    return String(str).replace(/\d/g, (d) => ARABIC_DIGITS[Number(d)]);
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  }

  function stripTashkeel(str) {
    return str.replace(TASHKEEL_RE, '');
  }

  // Phonetic weight estimator for Arabic words inside a short (0.6s–2.8s) acoustic phrase
  function getArabicPhoneticWeight(word) {
    let weight = 0;
    for (const ch of word) {
      if (ch === '\u0651') {
        // Shadda doubles consonant duration
        weight += 0.65;
      } else if ('\u064B\u064C\u064D'.includes(ch)) {
        // Tanween adds audible nasal syllable
        weight += 0.55;
      } else if (TASHKEEL_RE.test(ch)) {
        TASHKEEL_RE.lastIndex = 0;
        weight += 0.08;
      } else if ('اويىآة'.includes(ch)) {
        // Long vowels / open endings
        weight += 1.28;
      } else if (/[\u0621-\u064A]/.test(ch)) {
        weight += 1.0;
      } else if ('،؟!'.includes(ch)) {
        weight += 0.45;
      } else if (ch === '.') {
        weight += 0.12;
      }
    }
    return Math.max(weight, 1.2);
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toastEl.classList.remove('is-visible');
    }, 2400);
  }

  /* ========================================================================
     Preferences Persistence
     ======================================================================== */
  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.theme) state.theme = saved.theme;
      if (saved.font) state.font = saved.font;
      if (typeof saved.scale === 'number') state.scale = Math.min(1.3, Math.max(0.8, saved.scale));
      if (typeof saved.karaoke === 'boolean') state.karaoke = saved.karaoke;
      if (typeof saved.showTashkeel === 'boolean') state.showTashkeel = saved.showTashkeel;
      if (typeof saved.liked === 'boolean') state.liked = saved.liked;
      if (typeof saved.volume === 'number') state.volume = Math.min(1, Math.max(0, saved.volume));
    } catch (_) {
      // Ignore storage errors in private browsing / file:// restrictions
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          theme: state.theme,
          font: state.font,
          scale: state.scale,
          karaoke: state.karaoke,
          showTashkeel: state.showTashkeel,
          liked: state.liked,
          volume: state.volume
        })
      );
    } catch (_) {
      // Ignore storage errors
    }
  }

  /* ========================================================================
     Compile Millisecond Phrase Anchors -> Word Timings
     ======================================================================== */
  function compileSyncData() {
    compiledLines = DATA.lines.map((line, lineIdx) => {
      const words = [];
      line.phrases.forEach((phrase) => {
        const tokens = phrase.text.trim().split(/\s+/);
        const weights = tokens.map(getArabicPhoneticWeight);
        const totalWeight = weights.reduce((a, b) => a + b, 0);
        const phraseDur = Math.max(0.12, phrase.end - phrase.start);
        let cursor = phrase.start;

        tokens.forEach((token, idx) => {
          const slice = (weights[idx] / totalWeight) * phraseDur;
          words.push({
            text: token,
            plain: stripTashkeel(token),
            start: cursor,
            end: cursor + slice
          });
          cursor += slice;
        });
      });

      const fullText = line.phrases.map((p) => p.text).join(' ');
      return {
        id: lineIdx,
        kind: line.kind,
        start: line.start,
        end: line.end,
        fullText,
        plainText: stripTashkeel(fullText),
        words
      };
    });
  }

  /* ========================================================================
     Render UI Components
     ======================================================================== */
  function renderMetadata() {
    document.getElementById('bookTitle').textContent = DATA.title;
    document.getElementById('bookAuthor').textContent = DATA.author;
    document.getElementById('bookChapter').textContent = DATA.chapter;
    document.getElementById('bookAbout').textContent = DATA.about;
    document.getElementById('bookCategory').textContent = `${DATA.category} • ${DATA.year}`;
    durationLabel.textContent = formatTime(state.duration);
    stageCounter.textContent = `${toArabicDigits(formatTime(0))} / ${toArabicDigits(formatTime(state.duration))}`;
    lineProgressStat.textContent = `${toArabicDigits(1)} / ${toArabicDigits(compiledLines.length)}`;
  }

  function renderWaveform() {
    const wave = DATA.audioProfile && DATA.audioProfile.wave ? DATA.audioProfile.wave : [];
    const frag = document.createDocumentFragment();
    waveBarEls = [];

    wave.forEach((val) => {
      const bar = document.createElement('span');
      bar.className = 'wave-bar';
      const heightPct = Math.max(16, Math.min(100, val));
      bar.style.height = `${heightPct}%`;
      frag.appendChild(bar);
      waveBarEls.push(bar);
    });

    waveformBarsEl.innerHTML = '';
    waveformBarsEl.appendChild(frag);
  }

  function renderLyrics() {
    const frag = document.createDocumentFragment();
    lineEls = [];

    compiledLines.forEach((line, lineIdx) => {
      const row = document.createElement('div');
      row.className = 'lyric-line';
      row.setAttribute('role', 'listitem');
      row.setAttribute('tabindex', '0');
      row.dataset.lineIndex = String(lineIdx);
      row.dataset.kind = line.kind;

      const textEl = document.createElement('p');
      textEl.className = 'lyric-text';

      const wordEls = [];
      line.words.forEach((word, wordIdx) => {
        const span = document.createElement('span');
        span.className = 'lyric-word';
        span.textContent = state.showTashkeel ? word.text : word.plain;
        span.dataset.wordStart = String(word.start);
        span.addEventListener('click', (e) => {
          e.stopPropagation();
          seekTo(word.start, true);
        });
        textEl.appendChild(span);
        if (wordIdx < line.words.length - 1) {
          textEl.appendChild(document.createTextNode(' '));
        }
        wordEls.push(span);
      });

      const quoteBtn = document.createElement('button');
      quoteBtn.className = 'line-quote-btn';
      quoteBtn.title = 'مشاركة هذا السطر كبطاقة اقتباس';
      quoteBtn.setAttribute('aria-label', 'مشاركة هذا السطر');
      quoteBtn.innerHTML = `
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>
          <polyline points="16 6 12 2 8 6"/>
          <line x1="12" y1="2" x2="12" y2="15"/>
        </svg>
      `;
      quoteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openQuoteModal(state.showTashkeel ? line.fullText : line.plainText);
      });

      row.appendChild(textEl);
      row.appendChild(quoteBtn);

      row.addEventListener('click', () => {
        seekTo(line.start, true);
      });

      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          seekTo(line.start, true);
        }
      });

      frag.appendChild(row);
      lineEls.push({ row, wordEls, line });
    });

    lyricsTrack.innerHTML = '';
    lyricsTrack.appendChild(frag);
  }

  function updateTashkeelText() {
    lineEls.forEach(({ wordEls, line }) => {
      line.words.forEach((word, i) => {
        wordEls[i].textContent = state.showTashkeel ? word.text : word.plain;
      });
    });
  }

  /* ========================================================================
     Theme, Font & Visual Settings Application
     ======================================================================== */
  function applyPrefsToUI() {
    document.documentElement.dataset.theme = state.theme;
    document.documentElement.dataset.font = state.font;
    document.documentElement.style.setProperty('--lyric-scale', String(state.scale));

    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.themeChoice === state.theme);
    });

    document.querySelectorAll('[data-font-choice]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.fontChoice === state.font);
    });

    karaokeToggle.checked = state.karaoke;
    document.body.classList.toggle('no-karaoke', !state.karaoke);

    tashkeelToggle.checked = state.showTashkeel;

    likeBtn.classList.toggle('is-liked', state.liked);
    likeBtn.setAttribute('aria-pressed', String(state.liked));
    dockLikeBtn.classList.toggle('is-liked', state.liked);
    dockLikeBtn.setAttribute('aria-pressed', String(state.liked));

    audio.volume = state.volume;
    volumeSlider.value = String(state.volume);
    updateVolumeSliderTrack();
  }

  function updateVolumeSliderTrack() {
    const effective = state.muted ? 0 : state.volume;
    volumeSlider.style.setProperty('--vol-pct', `${Math.round(effective * 100)}%`);
    volumeControl.classList.toggle('is-muted', state.muted || state.volume === 0);
  }

  /* ========================================================================
     Playback & Synchronization Engine (60fps)
     ======================================================================== */
  function findLineIndexAt(time) {
    // Anticipate smoothly inside the natural breath pause between lines
    let chosen = -1;
    for (let i = 0; i < compiledLines.length; i++) {
      const line = compiledLines[i];
      let triggerAt = line.start - 0.10;
      if (i > 0) {
        const prevEnd = compiledLines[i - 1].end;
        const gap = line.start - prevEnd;
        if (gap > 0.12) {
          // Glide softly during the narrator's breath pause so focus arrives right on beat
          triggerAt = Math.max(prevEnd + 0.04, line.start - Math.min(0.24, gap * 0.55));
        }
      }
      if (time >= triggerAt) {
        chosen = i;
      } else {
        break;
      }
    }
    return chosen;
  }

  function getVoiceEnergyAt(time) {
    const prof = DATA.audioProfile;
    if (!prof || !prof.env || !prof.env.length) return 0;
    const idx = Math.min(prof.env.length - 1, Math.max(0, Math.floor(time * prof.fps)));
    return prof.env[idx] / 100;
  }

  function stopSmoothScroll() {
    if (state.scrollRafId) {
      cancelAnimationFrame(state.scrollRafId);
      state.scrollRafId = null;
    }
    state.scrollVelocity = 0;
  }

  function stepSmoothScroll(now) {
    if (!state.autoScroll || state.scrollTarget === null) {
      state.scrollRafId = null;
      return;
    }

    const dt = Math.min(0.05, Math.max(0.004, (now - state.lastScrollTs) / 1000));
    state.lastScrollTs = now;

    // Analytical critically-damped spring (velvety ~850ms glide, zero overshoot, 60/120Hz consistent)
    const omega = 5.4;
    const displacement = state.scrollCurrent - state.scrollTarget;
    const exp = Math.exp(-omega * dt);
    const nextDisp = (displacement + (state.scrollVelocity + omega * displacement) * dt) * exp;
    const nextVel = (state.scrollVelocity - (state.scrollVelocity + omega * displacement) * omega * dt) * exp;

    state.scrollCurrent = state.scrollTarget + nextDisp;
    state.scrollVelocity = nextVel;
    lyricsViewport.scrollTop = state.scrollCurrent;

    if (Math.abs(nextDisp) < 0.25 && Math.abs(nextVel) < 1.2) {
      lyricsViewport.scrollTop = state.scrollTarget;
      state.scrollCurrent = state.scrollTarget;
      state.scrollVelocity = 0;
      state.scrollRafId = null;
      return;
    }

    state.scrollRafId = requestAnimationFrame(stepSmoothScroll);
  }

  function scrollLineToCenter(index, instant = false) {
    if (index < 0 || index >= lineEls.length) return;
    const target = lineEls[index].row;
    const vpHeight = lyricsViewport.clientHeight;
    const maxScroll = Math.max(0, lyricsViewport.scrollHeight - vpHeight);
    const rawTop = target.offsetTop - vpHeight * 0.37 + target.offsetHeight * 0.5;
    const clampedTop = Math.min(maxScroll, Math.max(0, rawTop));

    if (instant) {
      stopSmoothScroll();
      state.scrollTarget = clampedTop;
      state.scrollCurrent = clampedTop;
      lyricsViewport.scrollTop = clampedTop;
      return;
    }

    state.scrollTarget = clampedTop;
    if (!state.scrollRafId) {
      state.scrollCurrent = lyricsViewport.scrollTop;
      state.lastScrollTs = performance.now();
      state.scrollRafId = requestAnimationFrame(stepSmoothScroll);
    }
  }

  function updateSyncUI(time) {
    const dur = state.duration || 94.354;
    const pct = Math.min(1, Math.max(0, time / dur));

    // Update timeline & waveform bars
    if (!state.isSeeking) {
      currentTimeLabel.textContent = formatTime(time);
      scrubberFill.style.width = `${pct * 100}%`;
      scrubberThumb.style.left = `${pct * 100}%`;
      scrubber.setAttribute('aria-valuenow', String(Math.round(pct * 100)));
      stageCounter.textContent = `${toArabicDigits(formatTime(time))} / ${toArabicDigits(formatTime(dur))}`;
      chapterProgressFill.style.width = `${pct * 100}%`;

      const passedCount = Math.floor(pct * waveBarEls.length);
      for (let i = 0; i < waveBarEls.length; i++) {
        waveBarEls[i].classList.toggle('is-passed', i <= passedCount && time > 0.05);
      }
    }

    // Audio-reactive ambient halo & equalizer driven by real extracted vocal energy
    const energy = state.isPlaying ? getVoiceEnergyAt(time) : 0;
    document.documentElement.style.setProperty('--voice-energy', energy.toFixed(3));
    document.documentElement.style.setProperty('--voice-scale', (1 + energy * 0.14).toFixed(3));

    // Determine active line
    const lineIdx = findLineIndexAt(time);
    if (lineIdx !== state.activeLineIndex) {
      state.activeLineIndex = lineIdx;
      state.activeWordIndex = -1;

      const refIdx = Math.max(0, lineIdx);
      lineEls.forEach(({ row, wordEls }, idx) => {
        const dist = Math.abs(idx - refIdx);
        row.dataset.dist = dist === 0 ? '0' : dist === 1 ? '1' : dist === 2 ? '2' : 'far';
        row.classList.toggle('is-past', idx < lineIdx);
        row.classList.toggle('is-active', idx === lineIdx);
        if (idx !== lineIdx) {
          wordEls.forEach((w) => {
            w.classList.remove('is-spoken', 'is-current');
          });
        }
      });

      const displayLineNum = Math.max(1, lineIdx + 1);
      lineProgressStat.textContent = `${toArabicDigits(displayLineNum)} / ${toArabicDigits(compiledLines.length)}`;

      if (lineIdx >= 0 && state.autoScroll) {
        scrollLineToCenter(lineIdx, false);
      }
    }

    // Word-by-word karaoke highlight inside active line
    if (lineIdx >= 0 && state.karaoke) {
      const { wordEls, line } = lineEls[lineIdx];
      // Before playback starts at t=0, show opening title line fully luminous
      if (!state.isPlaying && time < 0.02) {
        state.activeWordIndex = -2;
        for (let w = 0; w < wordEls.length; w++) {
          wordEls[w].classList.add('is-spoken');
          wordEls[w].classList.remove('is-current');
        }
      } else {
        let currentWordIdx = -1;

        for (let w = 0; w < line.words.length; w++) {
          const word = line.words[w];
          if (time >= word.start - 0.04) {
            currentWordIdx = w;
          }
        }

        if (currentWordIdx !== state.activeWordIndex) {
          state.activeWordIndex = currentWordIdx;
          for (let w = 0; w < wordEls.length; w++) {
            wordEls[w].classList.toggle('is-spoken', w < currentWordIdx);
            wordEls[w].classList.toggle('is-current', w === currentWordIdx);
          }
        }
      }
    }
  }

  function tick() {
    updateSyncUI(audio.currentTime);
    if (state.isPlaying) {
      state.rafId = requestAnimationFrame(tick);
    } else {
      state.rafId = null;
    }
  }

  function startLoop() {
    if (!state.rafId) {
      state.rafId = requestAnimationFrame(tick);
    }
  }

  function togglePlay() {
    if (audio.paused) {
      if (audio.ended || audio.currentTime >= state.duration - 0.05) {
        audio.currentTime = 0;
      }
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          showToast('تعذّر تشغيل الصوت تلقائياً — اضغط مرة أخرى');
        });
      }
    } else {
      audio.pause();
    }
  }

  function seekTo(seconds, autoPlay = false) {
    const clamped = Math.min(state.duration - 0.05, Math.max(0, seconds));
    audio.currentTime = clamped;
    state.autoScroll = true;
    resyncBtn.classList.remove('is-visible');
    updateSyncUI(clamped);
    if (state.activeLineIndex >= 0) {
      scrollLineToCenter(state.activeLineIndex, false);
    }
    if (autoPlay && audio.paused) {
      audio.play().catch(() => {});
    }
  }

  function jumpLine(delta) {
    const current = state.activeLineIndex < 0 ? 0 : state.activeLineIndex;
    const nextIdx = Math.min(compiledLines.length - 1, Math.max(0, current + delta));
    seekTo(compiledLines[nextIdx].start, false);
  }

  /* ========================================================================
     Scrubber Interaction (Mouse, Touch & Keyboard + Hover Preview)
     ======================================================================== */
  function getScrubTimeFromClientX(clientX) {
    const rect = scrubber.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return { ratio, time: ratio * state.duration };
  }

  function updateScrubberTooltip(clientX) {
    const { ratio, time } = getScrubTimeFromClientX(clientX);
    tooltipTime.textContent = formatTime(time);
    const idx = Math.max(0, findLineIndexAt(time));
    const line = compiledLines[idx];
    tooltipText.textContent = line ? (state.showTashkeel ? line.fullText : line.plainText) : '';
    scrubberTooltip.style.left = `${Math.min(92, Math.max(8, ratio * 100))}%`;
    scrubberTooltip.classList.add('is-visible');
  }

  function bindScrubberEvents() {
    scrubber.addEventListener('pointerdown', (e) => {
      state.isSeeking = true;
      scrubber.classList.add('is-dragging');
      scrubber.setPointerCapture(e.pointerId);
      const { ratio, time } = getScrubTimeFromClientX(e.clientX);
      scrubberFill.style.width = `${ratio * 100}%`;
      scrubberThumb.style.left = `${ratio * 100}%`;
      currentTimeLabel.textContent = formatTime(time);
      updateScrubberTooltip(e.clientX);
    });

    scrubber.addEventListener('pointermove', (e) => {
      updateScrubberTooltip(e.clientX);
      if (!state.isSeeking) return;
      const { ratio, time } = getScrubTimeFromClientX(e.clientX);
      scrubberFill.style.width = `${ratio * 100}%`;
      scrubberThumb.style.left = `${ratio * 100}%`;
      currentTimeLabel.textContent = formatTime(time);

      const passedCount = Math.floor(ratio * waveBarEls.length);
      for (let i = 0; i < waveBarEls.length; i++) {
        waveBarEls[i].classList.toggle('is-passed', i <= passedCount);
      }
    });

    const endSeek = (e) => {
      if (!state.isSeeking) return;
      state.isSeeking = false;
      scrubber.classList.remove('is-dragging');
      const { time } = getScrubTimeFromClientX(e.clientX);
      seekTo(time, false);
    };

    scrubber.addEventListener('pointerup', endSeek);
    scrubber.addEventListener('pointercancel', endSeek);
    scrubber.addEventListener('pointerleave', () => {
      if (!state.isSeeking) {
        scrubberTooltip.classList.remove('is-visible');
      }
    });

    scrubber.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekTo(audio.currentTime + 5, false);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekTo(audio.currentTime - 5, false);
      }
    });
  }

  /* ========================================================================
     Quote Card Modal & Canvas Image Exporter
     ======================================================================== */
  function openQuoteModal(customText) {
    let text = customText;
    if (!text) {
      const idx = state.activeLineIndex >= 3 ? state.activeLineIndex : 9; // Default to iconic "بل هو روح غريبة..."
      const line = compiledLines[idx] || compiledLines[0];
      text = state.showTashkeel ? line.fullText : line.plainText;
    }
    state.currentQuoteText = text;
    quoteCardText.textContent = `«${text}»`;
    quoteModal.hidden = false;
  }

  function closeModal() {
    quoteModal.hidden = true;
  }

  async function copyTextToClipboard(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(successMsg);
    }
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const words = text.split(' ');
    const lines = [];
    let current = '';
    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  function downloadQuoteImage() {
    const canvas = document.createElement('canvas');
    const w = 1080;
    const h = 1080;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    const palettes = {
      spotify: {
        bg: ['#1b4436', '#10221c', '#0b0b0b'],
        orb: 'rgba(30, 215, 96, 0.24)',
        border: 'rgba(30, 215, 96, 0.36)',
        accent: '#1ed760',
        title: '#4ef088',
        text: '#ffffff',
        muted: 'rgba(255, 255, 255, 0.68)'
      },
      gold: {
        bg: ['#142f3c', '#0b141d', '#231c11'],
        orb: 'rgba(232, 192, 112, 0.24)',
        border: 'rgba(232, 192, 112, 0.34)',
        accent: '#e8c070',
        title: '#f8de9d',
        text: '#ffffff',
        muted: 'rgba(251, 246, 235, 0.70)'
      },
      paper: {
        bg: ['#faf4e8', '#f2e9d8', '#e8dcc6'],
        orb: 'rgba(154, 105, 34, 0.16)',
        border: 'rgba(154, 105, 34, 0.32)',
        accent: '#9a6922',
        title: '#9a6922',
        text: '#1d1914',
        muted: 'rgba(29, 25, 20, 0.65)'
      }
    };
    const pal = palettes[state.theme] || palettes.spotify;
    const quoteFont = state.font === 'plex'
      ? '600 54px "IBM Plex Sans Arabic", sans-serif'
      : state.font === 'scheherazade'
        ? '700 64px "Scheherazade New", Amiri, serif'
        : '700 62px Amiri, Georgia, serif';

    // Theme-matched Background
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, pal.bg[0]);
    grad.addColorStop(0.55, pal.bg[1]);
    grad.addColorStop(1, pal.bg[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle Accent Glow Orb
    const orb = ctx.createRadialGradient(240, 220, 20, 240, 220, 460);
    orb.addColorStop(0, pal.orb);
    orb.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = orb;
    ctx.fillRect(0, 0, w, h);

    // Border Frame
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 3;
    ctx.strokeRect(48, 48, w - 96, h - 96);

    // RTL Typography
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';

    // Book Header
    ctx.fillStyle = pal.title;
    ctx.font = '700 40px Amiri, Georgia, serif';
    ctx.fillText(DATA.title, w - 104, 152);

    ctx.fillStyle = pal.muted;
    ctx.font = '400 28px "IBM Plex Sans Arabic", sans-serif';
    ctx.fillText(`${DATA.author}  •  ${DATA.chapter}`, w - 104, 204);

    // Decorative Accent Divider
    const divGrad = ctx.createLinearGradient(w - 104, 0, w - 340, 0);
    divGrad.addColorStop(0, pal.accent);
    divGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = divGrad;
    ctx.fillRect(w - 340, 242, 236, 3);

    // Main Quote
    ctx.fillStyle = pal.text;
    ctx.font = quoteFont;
    const quoteLines = wrapCanvasText(ctx, `«${state.currentQuoteText}»`, w - 210);
    const lineHeight = 110;
    const totalH = quoteLines.length * lineHeight;
    let y = Math.max(380, (h - totalH) / 2 + 54);
    quoteLines.forEach((ln) => {
      ctx.fillText(ln, w - 104, y);
      y += lineHeight;
    });

    // Footer Signature
    ctx.fillStyle = pal.accent;
    ctx.font = '700 32px Amiri, Georgia, serif';
    ctx.fillText('الراوي', w - 104, h - 96);

    ctx.textAlign = 'left';
    ctx.fillStyle = pal.muted;
    ctx.font = '400 24px "IBM Plex Sans Arabic", sans-serif';
    ctx.fillText('تجربة كتاب صوتي متزامن', 104, h - 96);

    try {
      const link = document.createElement('a');
      link.download = 'quote-mustafa-mahmoud.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
      showToast('تم حفظ بطاقة الاقتباس بنجاح');
    } catch (_) {
      showToast('تم تجهيز الاقتباس — استخدم زر النسخ للمشاركة');
    }
  }

  /* ========================================================================
     OS Media Session API (Lockscreen & Hardware Media Keys)
     ======================================================================== */
  function setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: DATA.titlePlain,
        artist: DATA.authorPlain,
        album: `${DATA.chapterPlain} • بصوت ${DATA.narrator}`,
        artwork: [{ src: DATA.coverSrc, sizes: '1024x1024', type: 'image/jpeg' }]
      });
      navigator.mediaSession.setActionHandler('play', () => audio.play());
      navigator.mediaSession.setActionHandler('pause', () => audio.pause());
      navigator.mediaSession.setActionHandler('seekbackward', () => seekTo(audio.currentTime - 5, false));
      navigator.mediaSession.setActionHandler('seekforward', () => seekTo(audio.currentTime + 5, false));
      navigator.mediaSession.setActionHandler('previoustrack', () => jumpLine(-1));
      navigator.mediaSession.setActionHandler('nexttrack', () => jumpLine(1));
    } catch (_) {
      // Optional enhancement
    }
  }

  /* ========================================================================
     Event Wiring
     ======================================================================== */
  function bindEvents() {
    // Audio Lifecycle
    audio.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        state.duration = audio.duration;
        durationLabel.textContent = formatTime(state.duration);
      }
    });

    audio.addEventListener('play', () => {
      state.isPlaying = true;
      document.body.classList.add('is-playing');
      playPauseBtn.setAttribute('aria-label', 'إيقاف مؤقت');
      stageStatusText.textContent = 'يُقرأ الآن بصوت أحمد أمين';
      startLoop();
    });

    audio.addEventListener('pause', () => {
      state.isPlaying = false;
      document.body.classList.remove('is-playing');
      playPauseBtn.setAttribute('aria-label', 'تشغيل');
      stageStatusText.textContent = 'متوقف مؤقتاً — اضغط المسافة للاستئناف';
      updateSyncUI(audio.currentTime);
    });

    audio.addEventListener('ended', () => {
      if (state.isRepeating) {
        audio.currentTime = 0;
        audio.play().catch(() => {});
      } else {
        state.isPlaying = false;
        document.body.classList.remove('is-playing');
        stageStatusText.textContent = 'انتهى الجزء الأول — اضغط للتشغيل مجدداً';
        updateSyncUI(state.duration);
      }
    });

    audio.addEventListener('error', () => {
      stageStatusText.textContent = 'تعذّر تحميل الملف الصوتي — تأكد من وجود ملف MP3 بجانب الصفحة';
      showToast('تأكد من وجود الملف الصوتي في نفس المجلد');
    });

    // Transport Controls
    playPauseBtn.addEventListener('click', togglePlay);
    coverPlayBtn.addEventListener('click', togglePlay);
    prevLineBtn.addEventListener('click', () => jumpLine(-1));
    nextLineBtn.addEventListener('click', () => jumpLine(1));
    skipBackBtn.addEventListener('click', () => seekTo(audio.currentTime - 5, false));
    skipFwdBtn.addEventListener('click', () => seekTo(audio.currentTime + 5, false));

    repeatBtn.addEventListener('click', () => {
      state.isRepeating = !state.isRepeating;
      repeatBtn.classList.toggle('is-active', state.isRepeating);
      repeatBtn.setAttribute('aria-pressed', String(state.isRepeating));
      showToast(state.isRepeating ? 'تم تفعيل التكرار التلقائي' : 'تم إيقاف التكرار');
    });

    speedBtn.addEventListener('click', () => {
      state.speedIndex = (state.speedIndex + 1) % SPEEDS.length;
      const rate = SPEEDS[state.speedIndex];
      audio.playbackRate = rate;
      speedBtn.textContent = `${rate}x`;
      speedBtn.classList.toggle('is-custom', rate !== 1);
      showToast(`سرعة القراءة: ${rate}x`);
    });

    // Volume
    volumeSlider.addEventListener('input', () => {
      state.volume = Number(volumeSlider.value);
      state.muted = state.volume === 0;
      audio.muted = state.muted;
      audio.volume = state.volume;
      updateVolumeSliderTrack();
      savePrefs();
    });

    muteBtn.addEventListener('click', () => {
      state.muted = !state.muted;
      audio.muted = state.muted;
      updateVolumeSliderTrack();
    });

    // Manual Scroll Detection -> Immediately hand off control & reveal "Return" Pill
    const onUserManualScroll = () => {
      if (state.autoScroll && (state.isPlaying || state.scrollRafId)) {
        state.autoScroll = false;
        stopSmoothScroll();
        if (state.activeLineIndex >= 0) {
          resyncBtn.classList.add('is-visible');
        }
      }
    };

    lyricsViewport.addEventListener('wheel', onUserManualScroll, { passive: true });
    lyricsViewport.addEventListener('touchstart', onUserManualScroll, { passive: true });
    lyricsViewport.addEventListener('pointerdown', (e) => {
      // Only treat pointerdown on the scrollbar track (outside lyric lines) as manual scroll
      if (e.target === lyricsViewport) onUserManualScroll();
    });

    // Re-center gracefully on viewport resize
    window.addEventListener('resize', () => {
      if (state.autoScroll && state.activeLineIndex >= 0) {
        scrollLineToCenter(state.activeLineIndex, false);
      }
    });

    resyncBtn.addEventListener('click', () => {
      state.autoScroll = true;
      resyncBtn.classList.remove('is-visible');
      scrollLineToCenter(Math.max(0, state.activeLineIndex), false);
    });

    // Customization Controls
    document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.theme = btn.dataset.themeChoice;
        applyPrefsToUI();
        savePrefs();
      });
    });

    document.querySelectorAll('[data-font-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.font = btn.dataset.fontChoice;
        applyPrefsToUI();
        savePrefs();
      });
    });

    fontIncreaseBtn.addEventListener('click', () => {
      state.scale = Math.min(1.3, +(state.scale + 0.08).toFixed(2));
      applyPrefsToUI();
      savePrefs();
    });

    fontDecreaseBtn.addEventListener('click', () => {
      state.scale = Math.max(0.8, +(state.scale - 0.08).toFixed(2));
      applyPrefsToUI();
      savePrefs();
    });

    karaokeToggle.addEventListener('change', () => {
      state.karaoke = karaokeToggle.checked;
      document.body.classList.toggle('no-karaoke', !state.karaoke);
      savePrefs();
    });

    tashkeelToggle.addEventListener('change', () => {
      state.showTashkeel = tashkeelToggle.checked;
      updateTashkeelText();
      savePrefs();
    });

    // Focus / Cinema Mode
    const toggleFocusMode = () => {
      document.body.classList.toggle('focus-mode');
      if (state.activeLineIndex >= 0) {
        setTimeout(() => scrollLineToCenter(state.activeLineIndex, false), 320);
      }
    };
    focusModeBtn.addEventListener('click', toggleFocusMode);
    exitFocusBtn.addEventListener('click', toggleFocusMode);

    // Like / Favorite
    const toggleLike = () => {
      state.liked = !state.liked;
      applyPrefsToUI();
      savePrefs();
      showToast(state.liked ? 'أُضيف إلى مفضلتك' : 'أُزيل من المفضلة');
    };
    likeBtn.addEventListener('click', toggleLike);
    dockLikeBtn.addEventListener('click', toggleLike);

    // Copy Full Text
    copyAllBtn.addEventListener('click', () => {
      const full = compiledLines.map((l) => (state.showTashkeel ? l.fullText : l.plainText)).join('\n\n');
      copyTextToClipboard(full, 'تم نسخ النص الكامل');
    });

    // Quote Card Modal
    quoteCardBtn.addEventListener('click', () => openQuoteModal());
    dockQuoteBtn.addEventListener('click', () => openQuoteModal());
    mobileQuoteBtn.addEventListener('click', () => openQuoteModal());
    closeQuoteModal.addEventListener('click', closeModal);
    quoteModal.addEventListener('click', (e) => {
      if (e.target === quoteModal) closeModal();
    });

    copyQuoteBtn.addEventListener('click', () => {
      const formatted = `«${state.currentQuoteText}»\n— ${DATA.authorPlain}، ${DATA.titlePlain}`;
      copyTextToClipboard(formatted, 'تم نسخ الاقتباس');
    });
    downloadQuoteBtn.addEventListener('click', downloadQuoteImage);

    // Mobile Tabs
    document.querySelectorAll('[data-mobile-view]').forEach((tab) => {
      if (tab.tagName !== 'BUTTON') return;
      tab.addEventListener('click', () => {
        const view = tab.dataset.mobileView;
        workspace.dataset.mobileView = view;
        document.querySelectorAll('.mobile-tab').forEach((t) => {
          const active = t.dataset.mobileView === view;
          t.classList.toggle('is-active', active);
          t.setAttribute('aria-selected', String(active));
        });
      });
    });

    // Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      if (e.key === 'Escape' && !quoteModal.hidden) {
        closeModal();
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekTo(audio.currentTime + 5, false);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekTo(audio.currentTime - 5, false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        jumpLine(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        jumpLine(-1);
      } else if (e.key === 'm' || e.key === 'M' || e.key === 'ة') {
        muteBtn.click();
      } else if (e.key === 'f' || e.key === 'F' || e.key === 'ب') {
        toggleFocusMode();
      }
    });

    bindScrubberEvents();
  }

  /* ========================================================================
     Bootstrap
     ======================================================================== */
  function init() {
    loadPrefs();
    compileSyncData();
    renderMetadata();
    renderWaveform();
    renderLyrics();
    applyPrefsToUI();

    audio.src = DATA.audioSrc;
    audio.load();

    bindEvents();
    setupMediaSession();

    // Highlight opening line gently at t=0 ready state
    updateSyncUI(0);
    setTimeout(() => scrollLineToCenter(0, true), 60);
  }

  init();
})();
