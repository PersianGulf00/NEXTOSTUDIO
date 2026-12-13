/* ============ Romantic Homicide — Lyric Experience (app.js) ============ */

(() => {
  "use strict";

  // ---------- عناصر ----------
  const $ = (id) => document.getElementById(id);
  const audio       = $("audio");
  const playBtn     = $("playBtn");
  const iconPlay    = $("iconPlay");
  const iconPause   = $("iconPause");
  const prevBtn     = $("prevBtn");
  const nextBtn     = $("nextBtn");
  const seek        = $("seek");
  const seekTicks   = $("seekTicks");
  const curTime     = $("curTime");
  const totTime     = $("totTime");
  const volume      = $("volume");
  const rateBtn     = $("rateBtn");
  const lyricsList  = $("lyricsList");
  const lyricsView  = $("lyricsViewport");
  const disc        = $("disc");
  const nowState    = $("nowState");
  const eqBars      = document.querySelector(".eq");
  const vizCanvas   = $("vizCanvas");
  const starsCanvas = $("starsCanvas");
  const startOverlay = $("startOverlay");
  const startBtn    = $("startBtn");
  const editorPanel = $("editorPanel");
  const editEn      = $("editEn");
  const editFa      = $("editFa");

  // ---------- وضعیت ----------
  const STORE_KEY = "rh-lyrics-v1";
  let lyrics = [];            // [{start, end, en, fa}]
  let activeIdx = -1;
  let seeking = false;
  let audioCtx = null, analyser = null, freqData = null;

  // =====================================================
  //  داده‌ی زیرنویس (با ذخیره‌سازی محلی)
  // =====================================================
  function defaultLyrics() {
    return window.LYRICS.map(([start, end, en, fa]) => ({ start, end, en, fa }));
  }

  function loadLyrics() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY));
      if (Array.isArray(saved) && saved.length && saved[0].start !== undefined) return saved;
    } catch (_) { /* ignore */ }
    return defaultLyrics();
  }

  function saveLyrics() {
    localStorage.setItem(STORE_KEY, JSON.stringify(lyrics));
  }

  // =====================================================
  //  رندر زیرنویس
  // =====================================================
  function renderLyrics() {
    lyricsList.innerHTML = "";
    lyrics.forEach((l, i) => {
      const div = document.createElement("div");
      div.className = "lyric-line";
      div.dataset.idx = i;
      div.innerHTML = `
        <div class="lyric-en" dir="ltr"></div>
        <div class="lyric-fa" dir="rtl"></div>`;
      div.querySelector(".lyric-en").textContent = l.en;
      div.querySelector(".lyric-fa").textContent = l.fa;
      // کلیک روی خط = جابه‌جایی به همان لحظه (+ تنظیم زمان شروع در حالت ویرایشگر)
      div.addEventListener("click", () => {
        if (editorPanel.classList.contains("open")) {
          l.start = audio.currentTime;
          l.end = Math.max(l.start + 1, l.end);
          if (i + 1 < lyrics.length) lyrics[i + 1].start = Math.max(lyrics[i + 1].start, l.end);
          saveLyrics();
          renderTicks();
          toast(`زمان شروع خط ${i + 1} تنظیم شد`);
        } else {
          audio.currentTime = l.start + 0.02;
          if (audio.paused) play();
        }
      });
      lyricsList.appendChild(div);
    });
    renderTicks();
  }

  function renderTicks() {
    const dur = audio.duration || 132.7;
    seekTicks.innerHTML = "";
    lyrics.forEach((l) => {
      const t = document.createElement("div");
      t.className = "seek-tick";
      t.style.right = `${(l.start / dur) * 100}%`;
      seekTicks.appendChild(t);
    });
  }

  function centerLine(idx) {
    const el = lyricsList.children[idx];
    if (!el) return;
    const offset = el.offsetTop + el.offsetHeight / 2;
    lyricsList.style.transform = `translateY(${-offset}px)`;
  }

  function updateActive(t) {
    let idx = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if (t >= lyrics[i].start) idx = i; else break;
    }
    if (idx !== activeIdx) {
      const prev = lyricsList.children[activeIdx];
      if (prev) { prev.classList.remove("active"); prev.classList.add("past"); prev.style.removeProperty("--p"); }
      const cur = lyricsList.children[idx];
      if (cur) {
        cur.classList.remove("past");
        cur.classList.add("active");
        centerLine(idx);
      }
      activeIdx = idx;
    }
    // پیشرفت داخل خط جاری (افکت کارائوکه)
    if (activeIdx >= 0) {
      const l = lyrics[activeIdx];
      const el = lyricsList.children[activeIdx];
      const span = Math.max(0.35, l.end - l.start);
      const p = Math.min(1, Math.max(0, (t - l.start) / span));
      if (el) el.style.setProperty("--p", `${(p * 100).toFixed(1)}%`);
    }
  }

  // =====================================================
  //  پخش
  // =====================================================
  function play() {
    audio.play().then(() => {
      iconPlay.style.display = "none";
      iconPause.style.display = "";
      disc.classList.add("spinning");
      eqBars.classList.add("on");
      nowState.textContent = "در حال پخش";
    }).catch(() => {});
  }

  function pause() {
    audio.pause();
    iconPlay.style.display = "";
    iconPause.style.display = "none";
    disc.classList.remove("spinning");
    eqBars.classList.remove("on");
    nowState.textContent = "متوقف";
  }

  function togglePlay() { audio.paused ? play() : pause(); }

  // =====================================================
  //  Web Audio — ویژوالایزر
  // =====================================================
  function initAudioGraph() {
    if (audioCtx) return;
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const src = audioCtx.createMediaElementSource(audio);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.82;
      freqData = new Uint8Array(analyser.frequencyBinCount);
      src.connect(analyser);
      analyser.connect(audioCtx.destination);
    } catch (_) { /* ویژوالایزر اختیاری است */ }
  }

  const vctx = vizCanvas.getContext("2d");
  let vizAngle = 0;

  function drawViz() {
    const dpr = window.devicePixelRatio || 1;
    const w = vizCanvas.clientWidth, h = vizCanvas.clientHeight;
    if (vizCanvas.width !== w * dpr) {
      vizCanvas.width = w * dpr; vizCanvas.height = h * dpr;
    }
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vctx.clearRect(0, 0, w, h);

    const cx = w / 2, cy = h / 2;
    const baseR = Math.min(w, h) * 0.295;
    const bars = 128;

    if (analyser) analyser.getByteFrequencyData(freqData);

    vizAngle += 0.0016;
    for (let i = 0; i < bars; i++) {
      const v = analyser ? freqData[Math.floor(i * freqData.length / bars / 1.7)] / 255 : 0.06 + 0.04 * Math.sin(vizAngle * 3 + i * 0.35);
      const len = 6 + v * Math.min(w, h) * 0.17;
      const a1 = (i / bars) * Math.PI * 2 + vizAngle;
      const a2 = ((i + 0.62) / bars) * Math.PI * 2 + vizAngle;
      const r1 = baseR, r2 = baseR + len;

      const g = vctx.createLinearGradient(
        cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1,
        cx + Math.cos(a1) * r2, cy + Math.sin(a1) * r2);
      const hue = 265 + (i / bars) * 70;
      g.addColorStop(0, `hsla(${hue}, 85%, 66%, ${0.25 + v * 0.7})`);
      g.addColorStop(1, `hsla(${hue + 22}, 95%, 72%, ${0.06 + v * 0.22})`);

      vctx.beginPath();
      vctx.arc(cx, cy, r1, a1, a2);
      vctx.arc(cx, cy, r2, a2, a1, true);
      vctx.closePath();
      vctx.fillStyle = g;
      vctx.fill();
    }

    // حلقه‌ی درخشان
    vctx.beginPath();
    vctx.arc(cx, cy, baseR - 5, 0, Math.PI * 2);
    vctx.strokeStyle = "rgba(183, 140, 255, .22)";
    vctx.lineWidth = 1.2;
    vctx.stroke();

    // پالس باس روی گوی
    if (analyser) {
      const bass = (freqData[1] + freqData[2] + freqData[3]) / 3 / 255;
      disc.style.transform = `scale(${1 + bass * 0.045})`;
    }
    requestAnimationFrame(drawViz);
  }

  // =====================================================
  //  ستاره‌های پس‌زمینه
  // =====================================================
  const sctx = starsCanvas.getContext("2d");
  let stars = [];

  function initStars() {
    const dpr = window.devicePixelRatio || 1;
    starsCanvas.width = innerWidth * dpr;
    starsCanvas.height = innerHeight * dpr;
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = Array.from({ length: 110 }, () => ({
      x: Math.random() * innerWidth,
      y: Math.random() * innerHeight,
      r: Math.random() * 1.5 + 0.3,
      s: Math.random() * 0.22 + 0.03,
      tw: Math.random() * Math.PI * 2
    }));
  }

  function drawStars() {
    sctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const st of stars) {
      st.tw += 0.015;
      st.y += st.s;
      if (st.y > innerHeight + 4) { st.y = -4; st.x = Math.random() * innerWidth; }
      const a = 0.22 + 0.42 * (0.5 + 0.5 * Math.sin(st.tw));
      sctx.beginPath();
      sctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      sctx.fillStyle = `rgba(210, 190, 255, ${a})`;
      sctx.fill();
    }
    requestAnimationFrame(drawStars);
  }

  // =====================================================
  //  خط زمانی
  // =====================================================
  function fmt(t) {
    if (!isFinite(t)) return "0:00";
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function tick() {
    const t = audio.currentTime;
    const dur = audio.duration || 132.7;
    if (!seeking) {
      seek.value = (t / dur) * 1000;
      seek.style.setProperty("--fill", `${(t / dur) * 100}%`);
      curTime.textContent = fmt(t);
    }
    updateActive(t);
    requestAnimationFrame(tick);
  }

  // =====================================================
  //  رویدادها
  // =====================================================
  playBtn.addEventListener("click", togglePlay);

  prevBtn.addEventListener("click", () => {
    const t = audio.currentTime;
    const prev = [...lyrics].reverse().find((l) => l.start < t - 1.2);
    audio.currentTime = prev ? prev.start : 0;
  });

  nextBtn.addEventListener("click", () => {
    const nxt = lyrics.find((l) => l.start > audio.currentTime + 0.15);
    if (nxt) audio.currentTime = nxt.start;
  });

  seek.addEventListener("input", () => {
    seeking = true;
    const dur = audio.duration || 132.7;
    const t = (seek.value / 1000) * dur;
    seek.style.setProperty("--fill", `${(seek.value / 10)}%`);
    curTime.textContent = fmt(t);
  });
  seek.addEventListener("change", () => {
    const dur = audio.duration || 132.7;
    audio.currentTime = (seek.value / 1000) * dur;
    seeking = false;
  });

  volume.addEventListener("input", () => {
    audio.volume = volume.value / 100;
    volume.style.setProperty("--vfill", `${volume.value}%`);
  });
  audio.volume = 0.85;

  const RATES = [0.75, 1, 1.25, 1.5];
  let rateIdx = 1;
  rateBtn.addEventListener("click", () => {
    rateIdx = (rateIdx + 1) % RATES.length;
    audio.playbackRate = RATES[rateIdx];
    rateBtn.textContent = `${RATES[rateIdx]}×`;
  });

  audio.addEventListener("loadedmetadata", () => {
    totTime.textContent = fmt(audio.duration);
    renderTicks();
  });
  audio.addEventListener("error", () => {
    nowState.textContent = "فایل صوتی پیدا نشد — audio/romantic-homicide.m4a را اضافه کن (به README نگاه کن)";
  });

  audio.addEventListener("ended", () => {
    pause();
    nowState.textContent = "پایان";
    audio.currentTime = 0;
    activeIdx = -1;
  });

  // کیبورد
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;
    switch (e.code) {
      case "Space":     e.preventDefault(); togglePlay(); break;
      case "ArrowRight": audio.currentTime = Math.min(audio.duration || 132, audio.currentTime + 5); break;
      case "ArrowLeft":  audio.currentTime = Math.max(0, audio.currentTime - 5); break;
      case "ArrowUp":
        e.preventDefault();
        audio.volume = Math.min(1, audio.volume + 0.05);
        volume.value = audio.volume * 100;
        volume.style.setProperty("--vfill", `${volume.value}%`);
        break;
      case "ArrowDown":
        e.preventDefault();
        audio.volume = Math.max(0, audio.volume - 0.05);
        volume.value = audio.volume * 100;
        volume.style.setProperty("--vfill", `${volume.value}%`);
        break;
    }
  });

  // =====================================================
  //  صفحه‌ی شروع
  // =====================================================
  startBtn.addEventListener("click", () => {
    initAudioGraph();
    if (audioCtx?.state === "suspended") audioCtx.resume();
    startOverlay.classList.add("hidden");
    play();
  });

  // =====================================================
  //  ویرایشگر زیرنویس
  // =====================================================
  function fillEditor() {
    editEn.value = lyrics.map((l) => l.en).join("\n");
    editFa.value = lyrics.map((l) => l.fa).join("\n");
  }

  function toast(msg) {
    nowState.textContent = msg;
  }

  $("editorToggle").addEventListener("click", () => {
    fillEditor();
    editorPanel.classList.toggle("open");
  });
  $("editorClose").addEventListener("click", () => editorPanel.classList.remove("open"));

  $("editApply").addEventListener("click", () => {
    const en = editEn.value.split("\n");
    const fa = editFa.value.split("\n");
    for (let i = 0; i < lyrics.length; i++) {
      if (en[i] !== undefined && en[i].trim()) lyrics[i].en = en[i].trim();
      if (fa[i] !== undefined && fa[i].trim()) lyrics[i].fa = fa[i].trim();
    }
    saveLyrics();
    const wasActive = activeIdx;
    activeIdx = -1;
    renderLyrics();
    updateActive(audio.currentTime);
    if (wasActive >= 0) centerLine(Math.min(wasActive, lyrics.length - 1));
    toast("زیرنویس‌ها ذخیره شد ✓");
  });

  $("editReset").addEventListener("click", () => {
    lyrics = defaultLyrics();
    saveLyrics();
    fillEditor();
    activeIdx = -1;
    renderLyrics();
    updateActive(audio.currentTime);
    toast("به متن نمونه برگشت ✓");
  });

  // =====================================================
  //  راه‌اندازی
  // =====================================================
  lyrics = loadLyrics();
  renderLyrics();
  initStars();
  drawStars();
  drawViz();
  tick();
  updateActive(0);
  centerLine(0);

  window.addEventListener("resize", () => {
    initStars();
    if (activeIdx >= 0) centerLine(activeIdx);
  });
})();
