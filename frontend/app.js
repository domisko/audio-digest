// Fetches and renders today's digest. No build step, no framework — kept
// deliberately simple since this page's only job is a read-only showcase view.
// Waveform/playback is powered by wavesurfer.js (loaded via CDN in index.html).

const API_BASE = document.querySelector('meta[name="api-base"]').content;
const PLAYBACK_RATES = [1, 1.25, 1.5, 1.75, 2];

const el = {
  loading: document.getElementById("state-loading"),
  empty: document.getElementById("state-empty"),
  error: document.getElementById("state-error"),
  digest: document.getElementById("digest"),
  date: document.getElementById("date"),
  segments: document.getElementById("segments"),
  tagFilter: document.getElementById("tag-filter"),
  digestMeta: document.getElementById("digest-meta"),
};

let currentSegments = [];
let allTags = [];
let activeTags = new Set();

function showState(name) {
  for (const key of ["loading", "empty", "error", "digest"]) {
    el[key].hidden = key !== name;
  }
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

// --- Segment rendering ---

function renderSegment(segment, index) {
  const wrapper = document.createElement("div");
  wrapper.className = "segment";
  wrapper.dataset.index = String(index);

  if (segment.tags && segment.tags.length) {
    const tagRow = document.createElement("div");
    tagRow.className = "segment-tags";
    for (const tag of segment.tags) {
      const pill = document.createElement("span");
      pill.className = "segment-tag";
      pill.textContent = tag;
      tagRow.appendChild(pill);
    }
    wrapper.appendChild(tagRow);
  }

  const heading = document.createElement("h3");
  heading.textContent = segment.headline;
  wrapper.appendChild(heading);

  const text = document.createElement("p");
  text.textContent = segment.summary_short;
  wrapper.appendChild(text);

  if (segment.tone_axis && segment.tone_score !== null && segment.tone_score !== undefined) {
    wrapper.appendChild(renderToneScale(segment.tone_axis, segment.tone_score));
  }

  if (segment.fact_check) {
    wrapper.appendChild(renderFactCheck(segment.fact_check));
  }

  wrapper.appendChild(renderActions(segment));

  return wrapper;
}

const FACT_CHECK_LABELS = {
  belegt: "✓ Belegt",
  teilweise_belegt: "~ Teilweise belegt",
  unklar: "? Unklar",
  unbelegt: "! Unbelegt",
};

function renderFactCheck(fc) {
  const details = document.createElement("details");
  details.className = "fact-check";

  const summary = document.createElement("summary");
  const badge = document.createElement("span");
  badge.className = `fact-badge verdict-${fc.verdict}`;
  badge.textContent = FACT_CHECK_LABELS[fc.verdict] || fc.verdict;
  summary.appendChild(badge);

  const meta = document.createElement("span");
  meta.textContent = `Quellenabgleich · ${Math.max(0, Math.min(100, fc.confidence))}% Sicherheit`;
  summary.appendChild(meta);
  details.appendChild(summary);

  const body = document.createElement("div");
  body.className = "fact-check-body";

  const summaryText = document.createElement("p");
  summaryText.textContent = fc.summary;
  body.appendChild(summaryText);

  if (fc.checked_claims && fc.checked_claims.length) {
    const label = document.createElement("div");
    label.className = "fact-check-label";
    label.textContent = "Geprüfte Aussagen";
    body.appendChild(label);
    const list = document.createElement("ul");
    for (const claim of fc.checked_claims) {
      const li = document.createElement("li");
      li.textContent = claim;
      list.appendChild(li);
    }
    body.appendChild(list);
  }

  if (fc.caveats && fc.caveats.length) {
    const label = document.createElement("div");
    label.className = "fact-check-label";
    label.textContent = "Hinweise";
    body.appendChild(label);
    const list = document.createElement("ul");
    for (const caveat of fc.caveats) {
      const li = document.createElement("li");
      li.textContent = caveat;
      list.appendChild(li);
    }
    body.appendChild(list);
  }

  details.appendChild(body);
  return details;
}

function renderActions(segment) {
  const actions = document.createElement("div");
  actions.className = "segment-actions";

  if (segment.audio_start_seconds !== null && segment.audio_start_seconds !== undefined) {
    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "timestamp-btn";
    jumpBtn.textContent = `▶ ${formatTime(segment.audio_start_seconds)}`;
    jumpBtn.addEventListener("click", () => player.playFrom(segment.audio_start_seconds));
    actions.appendChild(jumpBtn);
  }

  // Older digests only have source_name/source_article_url; newer ones list
  // every outlet that covered the story in `sources`.
  const sources =
    segment.sources && segment.sources.length
      ? segment.sources
      : segment.source_name
        ? [{ name: segment.source_name, url: segment.source_article_url }]
        : segment.source_article_url
          ? [{ name: hostnameLabel(segment.source_article_url), url: segment.source_article_url }]
          : [];

  if (sources.length) {
    const stack = document.createElement("div");
    stack.className = "source-stack";
    stack.setAttribute("aria-label", "Quellen");
    for (const source of sources) {
      stack.appendChild(renderSourceAvatar(source));
    }
    actions.appendChild(stack);
  }

  return actions;
}

function hostnameLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "Quelle";
  }
}

function renderSourceAvatar(source) {
  const item = document.createElement("span");
  item.className = "source-stack-item";

  const initial = (source.name || hostnameLabel(source.url)).trim().charAt(0).toUpperCase() || "?";

  const avatar = document.createElement("a");
  avatar.className = "source-avatar";
  avatar.href = source.url;
  avatar.target = "_blank";
  avatar.rel = "noopener noreferrer";
  avatar.setAttribute("aria-label", `${source.name} öffnen`);

  const favicon = document.createElement("img");
  favicon.alt = "";
  favicon.width = 32;
  favicon.height = 32;
  favicon.addEventListener("error", () => {
    favicon.remove();
    avatar.textContent = initial;
  });
  try {
    const hostname = new URL(source.url).hostname;
    favicon.src = `https://www.google.com/s2/favicons?domain=${hostname}&sz=64`;
    avatar.appendChild(favicon);
  } catch {
    avatar.textContent = initial;
  }
  item.appendChild(avatar);

  const tooltip = document.createElement("a");
  tooltip.className = "source-tooltip";
  tooltip.href = source.url;
  tooltip.target = "_blank";
  tooltip.rel = "noopener noreferrer";
  const nameSpan = document.createElement("span");
  nameSpan.textContent = source.name || hostnameLabel(source.url);
  tooltip.appendChild(nameSpan);
  const cta = document.createElement("span");
  cta.className = "source-tooltip-cta";
  cta.textContent = "↗";
  tooltip.appendChild(cta);
  item.appendChild(tooltip);

  return item;
}

function renderToneScale(axis, score) {
  const [left, right] = axis.split(/vs\.?|↔/i).map((s) => s.trim());

  const tone = document.createElement("div");
  tone.className = "tone";

  const label = document.createElement("div");
  label.className = "tone-label";
  label.innerHTML = `<span>${left || axis}</span><span>${right || ""}</span>`;
  tone.appendChild(label);

  const track = document.createElement("div");
  track.className = "tone-track";
  const fill = document.createElement("div");
  fill.className = "tone-fill";
  fill.style.left = `calc(${Math.max(0, Math.min(100, score))}% - 3px)`;
  track.appendChild(fill);
  tone.appendChild(track);

  return tone;
}

// --- Tag filter bar (multi-select, no "Alle" pill) ---

function renderTagFilter(segments) {
  allTags = [...new Set(segments.flatMap((s) => s.tags || []))];
  el.tagFilter.innerHTML = "";

  if (allTags.length === 0) {
    el.tagFilter.hidden = true;
    return;
  }
  el.tagFilter.hidden = false;

  for (const tag of allTags) {
    const chip = document.createElement("button");
    chip.type = "button";
    const isActive = activeTags.has(tag);
    chip.className = "tag-chip" + (isActive ? " active" : "");
    chip.setAttribute("aria-pressed", String(isActive));
    chip.textContent = tag;
    chip.addEventListener("click", () => toggleTag(tag));
    el.tagFilter.appendChild(chip);
  }
}

function toggleTag(tag) {
  // When all tags are active, clicking one narrows directly to that tag.
  // Subsequent clicks add/remove tags; clearing the last one restores all.
  if (activeTags.size === allTags.length && allTags.length > 1) {
    activeTags = new Set([tag]);
  } else if (activeTags.has(tag)) {
    activeTags.delete(tag);
    if (activeTags.size === 0) {
      activeTags = new Set(allTags);
    }
  } else {
    activeTags.add(tag);
  }
  renderTagFilter(currentSegments);
  renderSegmentList();
}

function renderSegmentList() {
  el.segments.innerHTML = "";
  const filterActive = allTags.length > 0 && activeTags.size < allTags.length;
  currentSegments.forEach((segment, index) => {
    if (filterActive && !(segment.tags || []).some((t) => activeTags.has(t))) return;
    el.segments.appendChild(renderSegment(segment, index));
  });
}

function formatNumber(n) {
  return typeof n === "number" ? n.toLocaleString("de-DE") : "–";
}

function renderGenerationMeta(stats) {
  el.digestMeta.innerHTML = "";
  if (!stats) {
    el.digestMeta.hidden = true;
    return;
  }

  const title = document.createElement("p");
  title.className = "digest-meta-title";
  title.textContent = "Auswertung";
  el.digestMeta.appendChild(title);

  const grid = document.createElement("div");
  grid.className = "digest-meta-grid";

  const addItem = (label, value) => {
    const item = document.createElement("div");
    item.className = "digest-meta-item";
    const lbl = document.createElement("span");
    lbl.className = "digest-meta-label";
    lbl.textContent = label;
    const val = document.createElement("span");
    val.className = "digest-meta-value";
    val.textContent = value;
    item.appendChild(lbl);
    item.appendChild(val);
    grid.appendChild(item);
  };

  addItem("Modell", stats.model || stats.provider || "–");
  if (stats.total_tokens !== null && stats.total_tokens !== undefined) {
    const breakdown =
      stats.prompt_tokens != null && stats.completion_tokens != null
        ? ` (${formatNumber(stats.prompt_tokens)} in / ${formatNumber(stats.completion_tokens)} out)`
        : "";
    addItem("Tokens (Digest)", `${formatNumber(stats.total_tokens)}${breakdown}`);
  }
  if (stats.fact_check_model) {
    addItem("Faktencheck-Modell", stats.fact_check_model);
  }
  if (stats.fact_check_tokens !== null && stats.fact_check_tokens !== undefined) {
    addItem("Tokens (Faktencheck)", formatNumber(stats.fact_check_tokens));
  }

  el.digestMeta.appendChild(grid);
  el.digestMeta.hidden = false;
}

// --- Player: wavesurfer.js waveform + our own controls around it ---

function initPlayer() {
  const playerEl = document.getElementById("player");
  const toggle = document.getElementById("play-toggle");
  const iconPlay = document.getElementById("icon-play");
  const iconPause = document.getElementById("icon-pause");
  const timeCurrent = document.getElementById("time-current");
  const timeDuration = document.getElementById("time-duration");
  const muteToggle = document.getElementById("mute-toggle");
  const iconVolume = document.getElementById("icon-volume");
  const iconMuted = document.getElementById("icon-muted");
  const volumeSlider = document.getElementById("volume-slider");
  const speedToggle = document.getElementById("speed-toggle");
  const ccToggle = document.getElementById("cc-toggle");
  const captionBox = document.getElementById("caption-box");
  const captionText = document.getElementById("caption-text");

  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  const border = getComputedStyle(document.documentElement).getPropertyValue("--border").trim();

  const ws = WaveSurfer.create({
    container: "#waveform",
    height: 40,
    waveColor: border,
    progressColor: accent,
    cursorColor: "#ffffff",
    cursorWidth: 2,
    barWidth: 2,
    barGap: 1,
    barRadius: 2,
    normalize: true,
  });

  let rateIndex = 0;
  let lastVolume = 1;
  let captionsOn = false;
  let lastActiveIndex = -1;
  let captionWords = [];

  // Setting inline `style.display` directly rather than the `hidden`
  // attribute — a previous version relied on `[hidden]{display:none}` from
  // the stylesheet, which is fragile against stale caches of an old CSS
  // file. Inline styles always win regardless of what CSS happens to be
  // loaded, so this can't silently regress again.
  function updatePlayIcon(playing) {
    playerEl.classList.toggle("playing", playing);
    iconPlay.style.display = playing ? "none" : "";
    iconPause.style.display = playing ? "" : "none";
    toggle.setAttribute("aria-label", playing ? "Pausieren" : "Abspielen");
  }

  function updateVolumeIcon() {
    const isMuted = ws.getVolume() === 0;
    iconVolume.style.display = isMuted ? "none" : "";
    iconMuted.style.display = isMuted ? "" : "none";
    muteToggle.setAttribute("aria-label", isMuted ? "Ton einschalten" : "Stummschalten");
  }

  updatePlayIcon(false);
  updateVolumeIcon();

  toggle.addEventListener("click", () => ws.playPause());
  ws.on("play", () => updatePlayIcon(true));
  ws.on("pause", () => updatePlayIcon(false));
  ws.on("finish", () => updatePlayIcon(false));

  ws.on("ready", (duration) => {
    timeDuration.textContent = formatTime(duration);
  });

  ws.on("timeupdate", (currentTime) => {
    timeCurrent.textContent = formatTime(currentTime);
    updateActiveSegment(currentTime);
    updateActiveWord(currentTime);
  });

  ccToggle.addEventListener("click", () => {
    captionsOn = !captionsOn;
    ccToggle.setAttribute("aria-pressed", String(captionsOn));
    captionBox.hidden = !captionsOn;
    if (captionsOn) renderCaptionSegment(lastActiveIndex);
  });

  volumeSlider.addEventListener("input", () => {
    const value = Number(volumeSlider.value);
    ws.setVolume(value);
    updateVolumeIcon();
  });

  muteToggle.addEventListener("click", () => {
    if (ws.getVolume() === 0) {
      ws.setVolume(lastVolume || 1);
      volumeSlider.value = String(ws.getVolume());
    } else {
      lastVolume = ws.getVolume();
      ws.setVolume(0);
      volumeSlider.value = "0";
    }
    updateVolumeIcon();
  });

  speedToggle.addEventListener("click", () => {
    rateIndex = (rateIndex + 1) % PLAYBACK_RATES.length;
    const rate = PLAYBACK_RATES[rateIndex];
    ws.setPlaybackRate(rate, true);
    speedToggle.textContent = `${rate}×`;
  });

  function activeSegmentIndexAt(currentTime) {
    for (let index = 0; index < currentSegments.length; index++) {
      const segment = currentSegments[index];
      if (segment.audio_start_seconds === null || segment.audio_start_seconds === undefined) {
        continue;
      }
      const next = currentSegments[index + 1];
      const nextStart =
        next && next.audio_start_seconds !== null && next.audio_start_seconds !== undefined
          ? next.audio_start_seconds
          : Infinity;
      if (currentTime >= segment.audio_start_seconds && currentTime < nextStart) return index;
    }
    return -1;
  }

  // Renders the segment's narration as one <span> per word (from the TTS
  // backend's word-boundary timing) so updateActiveWord() can highlight
  // exactly the word being spoken right now. Falls back to plain text if a
  // TTS backend didn't provide word timing (only EdgeTTS currently does).
  function renderCaptionSegment(index) {
    const segment = currentSegments[index];
    captionText.innerHTML = "";
    captionWords = [];
    if (!segment) return;

    if (segment.words && segment.words.length) {
      for (const word of segment.words) {
        const span = document.createElement("span");
        span.className = "cap-word";
        span.textContent = word.text + " ";
        captionText.appendChild(span);
        captionWords.push({
          el: span,
          start: word.start_seconds,
          end: word.start_seconds + word.duration_seconds,
        });
      }
    } else {
      captionText.textContent = segment.narration;
    }
  }

  function updateActiveWord(currentTime) {
    if (!captionsOn || captionWords.length === 0) return;
    let activeEl = null;
    for (const word of captionWords) {
      const isActive = currentTime >= word.start && currentTime < word.end;
      word.el.classList.toggle("active", isActive);
      if (isActive) activeEl = word.el;
    }
    if (activeEl) activeEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  function updateActiveSegment(currentTime) {
    const index = activeSegmentIndexAt(currentTime);
    if (index === lastActiveIndex) return;
    lastActiveIndex = index;

    document.querySelectorAll(".segment").forEach((segEl) => {
      segEl.classList.toggle("active", Number(segEl.dataset.index) === index);
    });

    if (captionsOn) renderCaptionSegment(index);
  }

  return {
    setSrc: (src) => ws.load(src),
    playFrom: (seconds) => {
      const duration = ws.getDuration();
      if (duration) ws.seekTo(Math.max(0, Math.min(1, seconds / duration)));
      ws.play();
    },
  };
}

const player = initPlayer();
let isStaticDemo = false;

async function loadDigest() {
  showState("loading");
  try {
    let response = await fetch(`${API_BASE}/api/digest/today`);
    if (!response.ok) {
      const fallback = await fetch("./latest.json");
      if (fallback.ok) {
        isStaticDemo = true;
        response = fallback;
      }
    }
    if (response.status === 404) {
      showState("empty");
      return;
    }
    if (!response.ok) {
      showState("error");
      return;
    }
    const result = await response.json();
    render(result);
    showState("digest");
  } catch (err) {
    console.error("Failed to load digest", err);
    showState("error");
  }
}

function render(result) {
  el.date.textContent = new Date(result.digest_date).toLocaleDateString("de-DE", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  player.setSrc(isStaticDemo ? "./latest.mp3" : `${API_BASE}/api/digest/today/audio`);

  currentSegments = result.script.segments;
  allTags = [...new Set(currentSegments.flatMap((s) => s.tags || []))];
  activeTags = new Set(allTags);
  renderTagFilter(currentSegments);
  renderSegmentList();
  renderGenerationMeta(result.generation_stats);

  el.digest.querySelectorAll(".tone-caveat").forEach((node) => node.remove());
  const hasTone = currentSegments.some((s) => s.tone_axis);
  const hasFactCheck = currentSegments.some((s) => s.fact_check);
  if (hasTone || hasFactCheck) {
    const caveat = document.createElement("p");
    caveat.className = "tone-caveat";
    const parts = [];
    if (hasTone) {
      parts.push("Die Tonalitäts-Skalen sind eine subjektive, KI-generierte stilistische Einschätzung.");
    }
    if (hasFactCheck) {
      parts.push(
        "Der Faktencheck ist ein automatischer Quellenabgleich gegen die abgerufenen Originalartikel — kein unabhängiger redaktioneller Faktencheck."
      );
    }
    caveat.textContent = parts.join(" ");
    el.digest.appendChild(caveat);
  }
}

loadDigest();
