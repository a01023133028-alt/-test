/* 앱 시작점: 데이터 로드, 화면 전환, 각 화면 그리기 */
(() => {
  const { esc } = UI;
  /* 병해는 "배추 탄저병"처럼 기주를 붙인 이름 (같은 병명 보기끼리 구분할 때만 씀) */
  const fullName = (w) => (w.host ? `${w.host} ${w.name}` : w.name);
  /* 보기에 같은 병명이 있으면 기주를 붙여 구분하고, 사진 위 기주 표시는 감춘다(정답이 보이므로) */
  const sameNameChoices = (q) => !!q.choices && new Set(q.choices.map((c) => c.name)).size < q.choices.length;

  /* 지금 실행 중인 버전 = index.html이 붙인 ?v= 값 */
  const APP_VERSION = (document.currentScript && new URL(document.currentScript.src).searchParams.get('v')) || '';

  /* 배포된 최신 버전(version.json)과 다르면, 휴대폰이 예전 index.html을 캐시한 것 → 주소를 바꿔 새로 불러옴 */
  async function checkForUpdate() {
    try {
      const res = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return;
      const latest = (await res.json()).v;
      if (!latest || latest === APP_VERSION) return;
      const key = 'weedquiz:reloadedFor';
      if (sessionStorage.getItem(key) === latest) return; // 한 번만 시도 (무한 새로고침 방지)
      sessionStorage.setItem(key, latest);
      const url = new URL(location.href);
      url.searchParams.set('u', latest);
      location.replace(url.toString());
    } catch (e) {
      /* 오프라인 등은 무시 */
    }
  }

  const DEFAULT_OPTS = {
    mode: 'write',
    wrongType: 'write',
    count: '10',
    filters: Object.fromEntries(Subject.facets.map((f) => [f.key, f.values.slice()])),
    cycle: false,
    skipMastered: true,
    favOnly: false,
  };

  const state = {
    weeds: [],
    byId: new Map(),
    source: null,
    warnings: [],
    route: 'loading',
    opts: loadOpts(),
    session: null,
    lastSession: null,
    dexGroup: Subject.dexGroups[0].key,
    dexQuery: '',
    pairs: [],
    pairKind: '전체',
    checkFilter: '전체',
    dexFavOnly: false,
    checkHide: false,
    checkRevealed: new Set(),
  };

  function loadOpts() {
    const saved = Storage.get('opts', {});
    const o = { ...DEFAULT_OPTS, ...saved };
    // 예전 형식(morphs/lifes)도 읽어 들임
    const old = { morph: saved.morphs, life: saved.lifes };
    o.filters = {};
    Subject.facets.forEach((f) => {
      const v = (saved.filters && saved.filters[f.key]) || old[f.key] || f.values;
      o.filters[f.key] = v.filter((x) => f.values.includes(x));
    });
    delete o.morphs;
    delete o.lifes;
    // 예전 이름(병원 고르기 = 'pathogen')도 이어서 씀
    if (o.mode === 'pathogen') o.mode = 'classify';
    if (o.wrongType === 'pathogen') o.wrongType = 'classify';
    if (!Quiz.MODES[o.mode]) o.mode = 'write';
    if (!Quiz.TYPES.includes(o.wrongType)) o.wrongType = 'write';
    if (!['10', '20', 'all'].includes(o.count)) o.count = '10';
    return o;
  }

  function saveOpts() {
    Storage.set('opts', state.opts);
  }

  const $ = (sel, root = document) => root.querySelector(sel);
  const screen = (name) => document.getElementById('screen-' + name);

  /* ================= 라우팅 ================= */
  const SCREENS = ['loading', 'loadfile', 'home', 'quiz', 'result', 'stats', 'dex', 'pairs', 'check'];

  function go(route) {
    if (location.hash === '#' + route) onRoute();
    else location.hash = route;
  }

  function show(name) {
    state.route = name;
    SCREENS.forEach((s) => screen(s).classList.toggle('active', s === name));
    const tabbar = document.getElementById('tabbar');
    tabbar.hidden = ['quiz', 'loading', 'loadfile'].includes(name);
    tabbar.querySelectorAll('a').forEach((a) => {
      const on = a.dataset.tab === name || (a.dataset.tab === 'home' && name === 'result');
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.body.dataset.route = name;
  }

  function onRoute() {
    UI.closeLightbox();
    UI.closeModal();
    if (!state.weeds.length) return; // 데이터 준비 전
    let r = location.hash.replace(/^#\/?/, '') || 'home';
    if (r === 'quiz' && !state.session) r = 'home';
    if (r === 'result' && !state.lastSession) r = 'home';
    if (r === 'pairs' && !Subject.pairsUrl) r = 'home';
    if (!['home', 'quiz', 'result', 'stats', 'dex', 'pairs', 'check'].includes(r)) r = 'home';
    if (('#' + r) !== location.hash) history.replaceState(null, '', '#' + r);

    ({ home: renderHome, quiz: renderQuiz, result: renderResult, stats: renderStats, dex: renderDex, pairs: renderPairs, check: renderCheck })[r]();
    show(r);
    if (r !== 'quiz') window.scrollTo(0, 0);
  }

  /* ================= 데이터 ================= */
  /* 과목에 맞춰 제목·상단 바·탭 정리 */
  function applySubject() {
    document.title = Subject.title;
    document.documentElement.dataset.subject = Subject.id;
    $('.brand').textContent = Subject.brand;
    // 다른 과목으로 가는 링크 (지금 과목 빼고)
    const sw = document.getElementById('subjectSwitch');
    sw.innerHTML = Subject.others.map((o) => `<a class="subject-switch" href="${esc(o.href)}" aria-label="${esc(o.label.replace(/^\S+\s/, ''))} 퀴즈로 이동">${esc(o.label)}</a>`).join('');
    const pairsTab = document.querySelector('#tabbar a[data-tab="pairs"]');
    if (pairsTab) pairsTab.hidden = !Subject.pairsUrl;
  }

  async function init() {
    checkForUpdate();
    applySubject();
    applyTheme(Storage.get('theme', null));
    UI.initOverlays();
    bindGlobal();
    Data.loadCredits().then(UI.setCredits);
    Data.loadPairs().then((p) => {
      state.pairs = p;
      if (state.route === 'pairs') renderPairs();
    });
    try {
      setData(await Data.load());
    } catch (err) {
      console.error(err);
      renderLoadFile(err.message);
    }
  }

  function setData(result) {
    state.weeds = result.weeds;
    state.byId = new Map(result.weeds.map((w) => [w.id, w]));
    state.source = result.source;
    state.warnings = result.warnings;
    if (result.warnings.length) console.warn(`${Subject.dataUrl} 경고:`, result.warnings);
    if (!result.weeds.length) {
      renderLoadFile(`${Subject.dataUrl}에 ${Subject.noun}이(가) 하나도 없습니다.`);
      return;
    }
    onRoute();
  }

  function renderLoadFile(message) {
    const isFile = location.protocol === 'file:';
    screen('loadfile').innerHTML = `
      <div class="card">
        <h1>데이터 불러오기</h1>
        <p class="warn-text">${esc(message || '')}</p>
        ${isFile
          ? `<p>index.html을 파일로 직접 열면 브라우저 보안 때문에 <b>${Subject.dataUrl}</b>을 자동으로 읽을 수 없어요.</p>
             <p>아래 버튼으로 <b>${Subject.dataUrl}</b> 파일을 한 번만 골라 주세요. 브라우저에 저장되어 다음부터는 바로 시작돼요.</p>`
          : `<p>${Subject.dataUrl} 파일이 있는지, JSON 형식이 올바른지 확인해 주세요.</p>`}
        <label class="btn btn-primary btn-block file-btn">
          📂 ${dataFileName()} 파일 선택
          <input type="file" accept=".json,application/json" id="dataFile" hidden>
        </label>
        <p class="muted small">사진은 index.html 옆의 images 폴더에서 불러와요.<br>
        로컬 서버로 열면 이 과정이 필요 없어요 (README 참고).</p>
      </div>`;
    show('loadfile');
  }

  async function pickDataFile(file) {
    try {
      const r = await Data.loadFromFile(file);
      if (!location.hash) history.replaceState(null, '', '#home');
      setData(r);
    } catch (err) {
      alert(err.message);
    }
  }

  /* ================= 홈(출제 옵션) ================= */
  function wrongCount() {
    const ids = new Set(Storage.getWrongIds());
    return state.weeds.filter((w) => ids.has(w.id)).length;
  }

  function renderHome() {
    const o = state.opts;
    const pool = Quiz.pool(state.weeds, o);
    const wc = wrongCount();
    const photoCount = state.weeds.filter((w) => w.images.length).length;
    const imageTotal = state.weeds.reduce((n, w) => n + w.images.length, 0);
    const isWrong = o.mode === 'wrong';
    const limit = o.count === 'all' ? pool.length : Math.min(Number(o.count), pool.length);

    // 하단 고정 토글 2개: 외운 것 빼기 / 한 바퀴
    const skipOn = o.skipMastered !== false;
    const cycleOn = o.cycle && !isWrong;
    const rem = cycleOn && pool.length ? Quiz.cycleRemaining(state.weeds, o) : null;
    const favN = favCount();
    const favOn = !!o.favOnly;
    const toggles = `
      <div class="quick-toggles three">
        <button type="button" class="qt fav ${favOn ? 'on' : ''}" data-toggle="favOnly" aria-pressed="${favOn}">
          <span class="qt-box" aria-hidden="true"></span>
          <span class="qt-text"><b>⭐ 즐겨찾기만</b><small>${favN}${Subject.unit}</small></span>
        </button>
        <button type="button" class="qt ${skipOn ? 'on' : ''}" data-toggle="skipMastered" aria-pressed="${skipOn}">
          <span class="qt-box" aria-hidden="true"></span>
          <span class="qt-text"><b>외운 것 빼기</b><small>${masteredCount()}${Subject.unit} 제외</small></span>
        </button>
        <button type="button" class="qt ${cycleOn ? 'on' : ''}" data-toggle="cycle" aria-pressed="${cycleOn}" ${isWrong ? 'disabled' : ''}>
          <span class="qt-box" aria-hidden="true"></span>
          <span class="qt-text"><b>한 바퀴</b><small>${isWrong ? '오답 모드엔 없음' : cycleOn ? (rem ? `${rem}${Subject.unit} 남음` : '중복 없이') : '중복 없이'}</small></span>
        </button>
      </div>`;

    const resume = state.session
      ? `<div class="card resume">
           <div>진행 중인 퀴즈 <b>${state.session.index + 1} / ${state.session.questions.length}</b></div>
           <a href="#quiz" class="btn btn-primary">이어서 풀기</a>
         </div>`
      : '';

    const notices = [];
    if (state.source !== 'server') {
      notices.push(`브라우저에 저장된 데이터로 실행 중이에요.
        <label class="link-btn">파일 다시 선택<input type="file" accept=".json,application/json" id="dataFile" hidden></label>`);
    }
    if (state.warnings.length) {
      notices.push(`<details><summary>데이터 경고 ${state.warnings.length}건</summary>
        <ul>${state.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>`);
    }

    screen('home').innerHTML = `
      ${resume}
      <div class="hero" data-icon="${Subject.heroIcon}">
        <div class="hero-text">
          <div class="hero-eyebrow">${Subject.eyebrow}</div>
          <h1>${Subject.title}</h1>
          <p>${state.weeds.length}${Subject.unit} · 사진 ${imageTotal}장${photoCount < state.weeds.length ? ` · 사진 없는 ${Subject.noun} ${state.weeds.length - photoCount}${Subject.unit}` : ''}</p>
        </div>
        <div class="hero-stats">
          <div><b>${masteredCount()}</b><span>외움</span></div>
          <div><b>${heroRate()}</b><span>정답률</span></div>
        </div>
      </div>

      <section class="opt-section">
        <h2>문제 유형</h2>
        <div class="mode-list" role="radiogroup">
          ${Object.entries(Quiz.MODES).map(([key, m], i) => {
            const disabled = key === 'wrong' && wc === 0;
            return `<button type="button" role="radio" class="mode-card ${o.mode === key ? 'selected' : ''}"
              data-mode="${key}" aria-checked="${o.mode === key}" ${disabled ? 'disabled' : ''}>
              <span class="mode-num" aria-hidden="true">${MODE_ICONS[key] || i + 1}</span>
              <span class="mode-text"><b>${m.label}</b><small>${m.desc}${key === 'wrong' ? ` · ${wc}${Subject.unit}` : ''}</small></span>
            </button>`;
          }).join('')}
        </div>
        ${isWrong ? `
          <h3>오답 문제를 어떤 유형으로 풀까요?</h3>
          <div class="seg seg-grid">
            ${Quiz.TYPES.map((t) => `<button type="button" class="seg-btn ${o.wrongType === t ? 'selected' : ''}" data-wrongtype="${t}">${Quiz.MODES[t].label}</button>`).join('')}
          </div>` : ''}
      </section>

      <section class="opt-section">
        <h2>문제 수</h2>
        <div class="seg">
          ${[['10', '10문제'], ['20', '20문제'], ['all', '전체']].map(([v, l]) =>
            `<button type="button" class="seg-btn ${o.count === v ? 'selected' : ''}" data-count="${v}">${l}</button>`).join('')}
        </div>
      </section>

      <section class="opt-section">
        <h2>범위</h2>
        ${Subject.facets.map((f) => `
          <h3>${f.label}</h3>
          <div class="chips">
            ${f.values.map((v) => chip(f.key, v, o.filters[f.key].includes(v), f.cls[v])).join('')}
          </div>`).join('')}
      </section>

      <p class="muted small opt-help">✅ <b>외운 것 빼기</b>: 암기 탭에서 체크한 ${Subject.noun}는 안 나와요 · 🔁 <b>한 바퀴</b>: 범위 안의 ${Subject.noun}가 다 나올 때까지 중복 없이 (나눠 풀어도 이어짐)${rem ? ` · <button type="button" class="link-btn" data-action="reset-cycle">한 바퀴 처음부터</button>` : ''}</p>

      <p class="muted small source-note">📚 자료 출처: ${esc(Subject.source)} 공개 자료 사진은 크게 보면 촬영자와 원본 링크가 나와요.</p>
      <p class="made-by">Made by 최우성 · 2026</p>
      ${notices.length ? `<section class="notice">${notices.map((n) => `<div>${n}</div>`).join('')}</section>` : ''}

      <div class="action-bar">
        ${toggles}
        <div class="pool-info">${pool.length
          ? `출제 가능 ${pool.length}${Subject.unit} · 이번에 <b>${o.cycle && !isWrong ? Math.min(limit, Quiz.cycleRemaining(state.weeds, o) || pool.length) : limit}문제</b>`
          : `<span class="warn-text">${o.favOnly && !favN ? `즐겨찾기한 ${Subject.noun}가 없어요 · 도감에서 ☆를 눌러 추가하세요` : `조건에 맞는 ${Subject.noun}가 없어요${o.favOnly ? ' (즐겨찾기만 출제 중)' : ''}${o.skipMastered !== false && masteredCount() ? ' (외운 것 제외 중)' : ''}`}</span>`}</div>
        <button type="button" class="btn btn-primary btn-block btn-lg" data-action="start" ${pool.length ? '' : 'disabled'}>퀴즈 시작</button>
      </div>`;
  }

  const MODE_ICONS = { write: '✍️', choice: '🔢', class: '🏷️', classify: Subject.classify ? Subject.classify.icon : '🏷️', real: '🎯', wrong: '🔁' };

  /* 홈 카드의 누적 정답률 (기록 없으면 -) */
  function heroRate() {
    let t = 0;
    let c = 0;
    const stats = Storage.getStats();
    state.weeds.forEach((w) => {
      const r = stats[w.id];
      if (r) {
        t += r.tries;
        c += r.correct;
      }
    });
    return t ? `${UI.pct(c, t)}%` : '-';
  }

  function chip(key, value, on, cls) {
    return `<label class="chip ${cls || ''} ${on ? 'on' : ''}">
      <input type="checkbox" data-facet="${esc(key)}" data-value="${esc(value)}" ${on ? 'checked' : ''}>${esc(value)}</label>`;
  }

  function onHomeClick(e) {
    const o = state.opts;
    const t = e.target.closest('button, a');
    if (!t) return;
    if (t.dataset.mode) {
      o.mode = t.dataset.mode;
    } else if (t.dataset.wrongtype) {
      o.wrongType = t.dataset.wrongtype;
    } else if (t.dataset.count) {
      o.count = t.dataset.count;
    } else if (t.dataset.toggle === 'skipMastered') {
      o.skipMastered = o.skipMastered === false;
    } else if (t.dataset.toggle === 'favOnly') {
      o.favOnly = !o.favOnly;
    } else if (t.dataset.toggle === 'cycle') {
      o.cycle = !o.cycle;
    } else if (t.dataset.action === 'reset-cycle') {
      if (!confirm('이번 바퀴 진행을 지우고 처음부터 다시 시작할까요?')) return;
      Storage.setCycle(Quiz.cycleKey(o), null);
    } else if (t.dataset.action === 'start') {
      startQuiz();
      return;
    } else return;
    saveOpts();
    renderHome();
  }

  function onHomeChange(e) {
    const t = e.target;
    const o = state.opts;
    if (t.id === 'dataFile' && t.files[0]) return pickDataFile(t.files[0]);
    if (t.dataset.facet) {
      const f = Subject.facets.find((x) => x.key === t.dataset.facet);
      if (!f) return;
      toggleIn(o.filters[f.key], t.dataset.value, t.checked, f.values);
    } else return;
    saveOpts();
    renderHome();
  }

  function toggleIn(arr, v, on, order) {
    const set = new Set(arr);
    if (on) set.add(v);
    else set.delete(v);
    arr.splice(0, arr.length, ...order.filter((x) => set.has(x)));
  }

  function startQuiz(onlyIds) {
    const opts = { ...state.opts };
    const session = Quiz.createSession(state.weeds, opts, onlyIds);
    if (!session) {
      alert(`조건에 맞는 ${Subject.noun}가 없어요.`);
      return;
    }
    state.session = session;
    go('quiz');
  }

  /* ================= 퀴즈 ================= */
  const finePointer = window.matchMedia('(pointer: fine)').matches;

  function current() {
    const s = state.session;
    return s ? s.questions[s.index] : null;
  }

  /* 곧 볼 사진을 미리 받아 둠: ① 지금 문제의 '다른 사진 보기' 다음 사진 ② 다음 두 문제 사진
     ③ 지금 문제의 나머지 사진. '다른 사진 보기'나 '다음 문제'를 누르면 바로 뜨게 */
  function preloadAhead(s) {
    const q = current();
    const imgs = q.weed.images;
    const others = imgs.map((_, k) => imgs[(q.imageIndex + 1 + k) % imgs.length]).slice(0, -1);
    const next = s.questions.slice(s.index + 1, s.index + 3).map((x) => x.weed.images[x.imageIndex]);
    UI.preload([...others.slice(0, 1), ...next, ...others.slice(1)]);
  }

  function renderQuiz() {
    const s = state.session;
    const q = current();
    const w = q.weed;
    const total = s.questions.length;
    const done = s.index + (q.answered ? 1 : 0);
    const photo = Quiz.MODES[q.type].photo;
    // 병원 고르기처럼 이름을 묻지 않는 문제는 이름 카드를 보여주고, 사진이 있으면 그 아래에
    const showName = !photo || Quiz.MODES[q.type].showName;
    const typeLabel = s.pair ? `헷갈리는 쌍 · ${pairTitle(s.pair)}` : Quiz.MODES[q.type].label + (s.opts.mode === 'wrong' ? ' · 오답' : '');

    screen('quiz').innerHTML = `
      <div class="quiz-head">
        <button type="button" class="icon-btn" data-action="quit" aria-label="그만하기">✕</button>
        <div class="quiz-progress"><b>${s.index + 1}</b> / ${total}</div>
        <div class="quiz-score">점수 <b>${s.score}</b></div>
      </div>
      <div class="progress-bar"><div style="width:${(done / total) * 100}%"></div></div>
      <div class="quiz-type">${typeLabel}</div>

      ${showName ? `
        <div class="name-card ${photo ? 'compact' : ''}">
          <div class="name-card-label">${Quiz.MODES[q.type].ask || ''}</div>
          <div class="name-card-name">${esc(w.name)}</div>
          ${w.host && !photo ? `<div class="name-card-host">기주: ${esc(w.host)}</div>` : ''}
        </div>` : ''}
      ${photo ? `
        <div class="photo-box ${showName ? 'short' : ''}">
          ${w.host && !sameNameChoices(q) ? `<div class="host-label">기주: <b>${esc(w.host)}</b></div>` : ''}
          <button type="button" class="photo-btn" data-action="zoom" aria-label="사진 크게 보기">
            ${UI.img(w.images[q.imageIndex], 'quiz-photo', '문제 사진', 'loading="eager" fetchpriority="high"')}
            <span class="zoom-hint">🔍 탭하면 확대</span>
          </button>
          <div class="photo-tools">
            ${w.images.length > 1 && !q.answered
              ? `<button type="button" class="btn btn-ghost btn-sm" data-action="hint">🔄 다른 사진 보기 <small>(힌트 · ${q.imageIndex + 1}/${w.images.length})</small></button>`
              : '<span></span>'}
            ${q.hintUsed ? '<span class="badge-hint">💡 힌트 사용</span>' : ''}
          </div>
        </div>` : ''}

      <div class="answer-area">${answerArea(q)}</div>
      ${q.answered ? feedback(q) : ''}

      <div class="action-bar">
        ${q.answered
          ? `<button type="button" class="btn btn-primary btn-block btn-lg" data-action="next">${s.index + 1 < total ? '다음 문제 →' : '결과 보기'}</button>`
          : q.type === 'choice'
            ? (q.revealed
              ? `<div class="muted small center">보기를 누르세요${finePointer ? ` (숫자키 1~${q.choices.length})` : ''}</div>`
              : `<button type="button" class="btn btn-primary btn-block btn-lg" data-action="reveal">👀 보기 열기${finePointer ? ' <small>(Enter)</small>' : ''}</button>`)
            : `<button type="button" class="btn btn-primary btn-block btn-lg" data-action="submit" ${canSubmit(q) ? '' : 'disabled'}>확인</button>`}
      </div>`;

    // 지금 사진을 먼저 받고, 다 받은 뒤에 다음 문제 사진을 미리 받음 (서로 대역폭을 나눠 쓰지 않게)
    const photoEl = $('.quiz-photo', screen('quiz'));
    if (photoEl && !photoEl.complete) {
      photoEl.addEventListener('load', () => preloadAhead(s), { once: true });
      photoEl.addEventListener('error', () => preloadAhead(s), { once: true });
    } else preloadAhead(s);

    const input = $('#nameInput');
    if (input && !q.answered && finePointer) input.focus();
  }

  function answerArea(q) {
    const w = q.weed;
    const ua = q.userAnswer || {};
    const parts = [];

    if (q.type === 'write' || q.type === 'real') {
      const cls = q.answered ? (q.parts.name ? 'is-correct' : 'is-wrong') : '';
      parts.push(`
        <label class="field-label" for="nameInput">${Subject.nameLabel}</label>
        <input id="nameInput" class="name-input ${cls}" type="text" value="${esc(q.draft.text)}"
          placeholder="${esc(Subject.placeholder)}" autocomplete="off" autocorrect="off" autocapitalize="off"
          spellcheck="false" enterkeyhint="done" ${q.answered ? 'disabled' : ''}>`);
    }

    if (q.type === 'choice' && !q.answered && !q.revealed) {
      parts.push(`<button type="button" class="choice-cover" data-action="reveal">
        <span class="choice-cover-icon" aria-hidden="true">🤔</span>
        <b>먼저 이름을 떠올려 보세요</b>
        <small>떠올렸으면 눌러서 보기 ${q.choices.length}개 열기</small>
      </button>`);
    } else if (q.type === 'choice') {
      parts.push(`<div class="choices">${q.choices.map((c, i) => {
        let cls = '';
        if (q.answered) {
          if (c.id === w.id) cls = 'is-correct';
          else if (c.id === ua.choiceId) cls = 'is-wrong';
          else cls = 'is-dim';
        }
        return `<button type="button" class="choice ${cls}" data-choice="${c.id}" ${q.answered ? 'disabled' : ''}>
          <span class="choice-num">${i + 1}</span>${esc(sameNameChoices(q) ? fullName(c) : c.name)}</button>`;
      }).join('')}</div>`);
    }

    if (q.type === 'class' || q.type === 'real') {
      parts.push(optionGroup('형태적 분류', 'morph', Data.MORPHS, Data.MORPH_CLASS, q, w.morph));
      parts.push(optionGroup('생활형', 'life', Data.LIFES, Data.LIFE_CLASS, q, w.life));
    }
    if (q.type === 'classify') {
      const C = Subject.classify;
      const values = Subject.groupOrder[C.key];
      parts.push(optionGroup(C.label, 'cls', values, Object.fromEntries(values.map((v) => [v, UI.classClass(v)])), q, Quiz.classAnswers(w)));
    }
    return parts.join('');
  }

  /* correct: 정답 값 하나 또는 정답으로 인정하는 값 목록 */
  function optionGroup(title, kind, values, classMap, q, correct) {
    const picked = q.answered ? q.userAnswer[kind] : q.draft[kind];
    const ok = [].concat(correct);
    return `
      <div class="field-label">${title}</div>
      <div class="opt-grid opt-${kind}">${values.map((v) => {
        let st = '';
        if (q.answered) {
          if (ok.includes(v)) st = 'is-correct';
          else if (v === picked) st = 'is-wrong';
          else st = 'is-dim';
        } else if (v === picked) st = 'selected';
        return `<button type="button" class="opt-btn ${classMap[v]} ${st}" data-${kind}="${esc(v)}" ${q.answered ? 'disabled' : ''}>${esc(v)}</button>`;
      }).join('')}</div>`;
  }

  function feedback(q) {
    const w = q.weed;
    const ua = q.userAnswer;
    const rows = [];
    if (q.type === 'write' || q.type === 'real') {
      rows.push(partRow(Subject.nameLabel, q.parts.name, ua.text.trim() || '(모름)'));
    }
    if (q.type === 'class' || q.type === 'real') {
      rows.push(partRow('분류', q.parts.morph, ua.morph));
      rows.push(partRow('생활형', q.parts.life, ua.life));
    }
    if (q.type === 'classify') rows.push(partRow(Subject.classify.label, q.parts.cls, ua.cls));
    return `
      <section class="feedback ${q.correct ? 'ok' : 'ng'}" id="feedback">
        <div class="verdict">${q.correct ? '⭕ 정답!' : '❌ 오답'}</div>
        ${rows.length > 1 || (rows.length && !q.correct) ? `<ul class="part-rows">${rows.join('')}</ul>` : ''}
        ${answerCard(w)}
      </section>`;
  }

  function partRow(label, ok, mine) {
    return `<li class="${ok ? 'ok' : 'ng'}"><span class="part-mark">${ok ? '⭕' : '❌'}</span>
      <span class="part-label">${label}</span><span class="part-mine">내 답: ${esc(mine)}</span></li>`;
  }

  function answerCard(w) {
    return `
      <div class="answer-card">
        <div class="answer-name">${esc(w.name)} <small class="muted">No.${w.id}</small>${favButton(w.id)}</div>
        ${UI.tags(w)}
        ${infoLines(w)}
        ${UI.thumbs(w)}
        ${masterButton(w)}
      </div>`;
  }

  function canSubmit(q) {
    if (q.type === 'write') return true; // 빈칸 제출 = 모름(오답)
    if (q.type === 'class' || q.type === 'real') return !!(q.draft.morph && q.draft.life);
    if (q.type === 'classify') return !!q.draft.cls;
    return false;
  }

  function updateSubmitButton() {
    const q = current();
    const btn = $('[data-action="submit"]', screen('quiz'));
    if (btn && q) btn.disabled = !canSubmit(q);
  }

  function submitAnswer(extra = {}) {
    const s = state.session;
    const q = current();
    if (!q || q.answered) return;
    const input = $('#nameInput');
    if (input) q.draft.text = input.value;
    if (q.type !== 'choice' && !canSubmit(q)) return;
    Quiz.grade(s, { text: q.draft.text, morph: q.draft.morph, life: q.draft.life, cls: q.draft.cls, ...extra });
    if (document.activeElement) document.activeElement.blur();
    renderQuiz();
    const fb = $('#feedback');
    if (fb) {
      const top = fb.getBoundingClientRect().top;
      if (top > window.innerHeight * 0.6) {
        window.scrollBy({ top: top - window.innerHeight * 0.35, behavior: 'smooth' });
      }
    }
  }

  function nextQuestion() {
    const s = state.session;
    if (!s || !current().answered) return;
    if (s.index + 1 < s.questions.length) {
      s.index += 1;
      renderQuiz();
      window.scrollTo(0, 0);
    } else {
      finishSession(s);
    }
  }

  function finishSession(s) {
    state.lastSession = s;
    state.session = null;
    go('result');
  }

  function quitQuiz() {
    const s = state.session;
    const answered = s.questions.filter((q) => q.answered).length;
    if (!answered) {
      if (!confirm('퀴즈를 그만둘까요?')) return;
      state.session = null;
      go('home');
      return;
    }
    if (!confirm(`퀴즈를 그만두고 지금까지 푼 ${answered}문제의 결과를 볼까요?`)) return;
    s.questions = s.questions.filter((q) => q.answered);
    s.index = s.questions.length - 1;
    s.quit = true;
    finishSession(s);
  }

  function onQuizClick(e) {
    const q = current();
    if (!q) return;
    const t = e.target.closest('button');
    if (!t) return;
    const a = t.dataset.action;
    if (a === 'quit') return quitQuiz();
    if (a === 'zoom') return UI.openLightbox(q.weed.images, q.imageIndex);
    if (a === 'hint') {
      const input = $('#nameInput');
      if (input) q.draft.text = input.value;
      q.imageIndex = (q.imageIndex + 1) % q.weed.images.length;
      q.hintUsed = true;
      renderQuiz();
      return;
    }
    if (a === 'submit') return submitAnswer();
    if (a === 'next') return nextQuestion();
    if (a === 'reveal') return revealChoices();
    if (q.answered) return;
    if (t.dataset.choice) return submitAnswer({ choiceId: Number(t.dataset.choice) });
    if (t.dataset.morph || t.dataset.life || t.dataset.cls) {
      const kind = ['morph', 'life', 'cls'].find((k) => t.dataset[k]);
      q.draft[kind] = t.dataset[kind];
      t.parentElement.querySelectorAll('.opt-btn').forEach((b) => b.classList.toggle('selected', b === t));
      updateSubmitButton();
    }
  }

  /* 엔터 키: 확인 → 다음. 한글 입력 조합 중 엔터도 처리 */
  let pendingEnter = false;
  let lastEnter = 0;

  function handleEnter() {
    const now = Date.now();
    if (now - lastEnter < 350) return;
    lastEnter = now;
    const q = current();
    if (!q) return;
    if (q.answered) nextQuestion();
    else if (q.type !== 'choice') submitAnswer();
    else if (!q.revealed) revealChoices();
  }

  /* 4지선다 보기 열기 (다른 사진 보기를 눌러도 다시 가려지지 않음) */
  function revealChoices() {
    const q = current();
    if (!q || q.answered || q.revealed) return;
    q.revealed = true;
    renderQuiz();
    const c = $('.choices');
    if (c && c.getBoundingClientRect().bottom > window.innerHeight - 90) c.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function onKeydown(e) {
    if (state.route !== 'quiz' || !state.session) return;
    if (UI.isModalOpen() || UI.isLightboxOpen()) return;
    if (e.key === 'Enter' || e.keyCode === 13) {
      if (e.isComposing) {
        pendingEnter = true;
        return;
      }
      e.preventDefault();
      handleEnter();
      return;
    }
    if (e.keyCode === 229) return;
    const q = current();
    if (q && !q.answered && q.type === 'choice' && q.revealed && /^[1-4]$/.test(e.key) && q.choices[e.key - 1]) {
      submitAnswer({ choiceId: q.choices[e.key - 1].id });
    }
  }

  /* ================= 결과 ================= */
  function renderResult() {
    const s = state.lastSession;
    const total = s.questions.length;
    const p = UI.pct(s.score, total);
    const wrongs = s.questions.filter((q) => !q.correct);
    const hints = s.questions.filter((q) => q.hintUsed).length;
    const msg = p === 100 ? '완벽해요! 🎉' : p >= 80 ? '아주 잘했어요! 👏' : p >= 50 ? '조금만 더! 💪' : '도감으로 복습해 봐요 📖';

    screen('result').innerHTML = `
      <div class="card result-card">
        <div class="muted">${s.pair ? `헷갈리는 쌍 · ${pairTitle(s.pair)}` : esc(Quiz.MODES[s.type].label)}${s.opts.mode === 'wrong' && !s.pair ? ' · 오답 풀기' : ''}${s.quit ? ' · 중간 종료' : ''}</div>
        <div class="result-score"><b>${s.score}</b> / ${total}</div>
        <div class="result-pct">${p}점 · ${msg}</div>
        ${hints ? `<div class="muted small">💡 힌트 사용 ${hints}문제</div>` : ''}
        ${s.roundComplete ? `<div class="round-done">🎉 한 바퀴 완주! 범위 안의 ${Subject.noun}를 모두 풀었어요.</div>` : ''}
        ${s.cycleKey && !s.roundComplete ? `<div class="muted small">한 바퀴 남은 ${Subject.noun} ${(Storage.getCycle(s.cycleKey) || []).length}${Subject.unit}</div>` : ''}
      </div>

      <h2>틀린 ${Subject.noun} ${wrongs.length}${Subject.unit}</h2>
      ${wrongs.length ? `<ul class="weed-list">${wrongs.map((q) => weedRow(q.weed, wrongNote(q), q.imageIndex)).join('')}</ul>`
        : '<p class="muted center">틀린 문제가 없어요!</p>'}

      <div class="btn-stack">
        ${s.pair
          ? `<button type="button" class="btn btn-primary btn-block btn-lg" data-action="again">이 쌍 다시 연습</button>
             <a href="#pairs" class="btn btn-block">다른 쌍 보기</a>`
          : `${wrongs.length ? '<button type="button" class="btn btn-primary btn-block btn-lg" data-action="retry-wrong">틀린 문제 다시 풀기</button>' : ''}
             <button type="button" class="btn btn-block" data-action="again">같은 설정으로 새로 풀기</button>`}
        <a href="#home" class="btn btn-ghost btn-block">처음으로</a>
      </div>`;
  }

  function wrongNote(q) {
    const ua = q.userAnswer;
    const bits = [];
    if (q.type === 'write' || q.type === 'real') bits.push(`${Subject.nameLabel}: ${ua.text.trim() || '(모름)'}`);
    if (q.type === 'choice') bits.push(`고른 답: ${state.byId.get(ua.choiceId)?.name || ''}`);
    if ((q.type === 'class' || q.type === 'real') && !q.parts.morph) bits.push(`분류: ${ua.morph}`);
    if ((q.type === 'class' || q.type === 'real') && !q.parts.life) bits.push(`생활형: ${ua.life}`);
    return '내 답 — ' + bits.join(' · ');
  }

  function weedRow(w, note, imageIndex = 0) {
    const src = w.images[imageIndex] || w.images[0];
    return `<li><button type="button" class="weed-row" data-weed-detail="${w.id}">
      <span class="weed-row-img">${UI.img(src, '', w.name)}</span>
      <span class="weed-row-text">
        <b>${esc(w.name)}</b> ${UI.tags(w)}
        ${note ? `<small class="muted">${esc(note)}</small>` : ''}
      </span></button></li>`;
  }

  function onResultClick(e) {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    const s = state.lastSession;
    if (s.pair && t.dataset.action === 'again') {
      if (s.pair.mixed) startMixedPairQuiz();
      else startPairQuiz(state.pairs.indexOf(s.pair));
    } else if (t.dataset.action === 'retry-wrong') {
      const ids = s.questions.filter((q) => !q.correct).map((q) => q.weed.id);
      const session = Quiz.createSession(state.weeds, { ...s.opts, count: 'all', cycle: false }, ids);
      if (session) {
        state.session = session;
        go('quiz');
      }
    } else if (t.dataset.action === 'again') {
      state.opts = { ...s.opts };
      saveOpts();
      startQuiz();
    }
  }

  /* ================= 기록 ================= */
  function renderStats() {
    const stats = Storage.getStats();
    let tries = 0;
    let correct = 0;
    const rows = [];
    state.weeds.forEach((w) => {
      const r = stats[w.id];
      if (!r) return;
      tries += r.tries;
      correct += r.correct;
      rows.push({ w, r, rate: r.correct / r.tries, miss: r.tries - r.correct });
    });
    const top = rows
      .filter((x) => x.miss > 0)
      .sort((a, b) => a.rate - b.rate || b.miss - a.miss || b.r.tries - a.r.tries)
      .slice(0, 10);
    const wc = wrongCount();

    screen('stats').innerHTML = `
      <h1>나의 기록</h1>
      <div class="stat-grid">
        <div class="stat"><b>${tries}</b><span>푼 문제</span></div>
        <div class="stat"><b>${UI.pct(correct, tries)}%</b><span>전체 정답률</span></div>
        <div class="stat"><b>${rows.length}<small>/${state.weeds.length}</small></b><span>공부한 ${Subject.noun}</span></div>
        <div class="stat"><b>${wc}</b><span>오답 목록</span></div>
      </div>
      ${wc ? '<button type="button" class="btn btn-primary btn-block" data-action="go-wrong">오답만 다시 풀기</button>' : ''}

      <h2>자주 틀리는 ${Subject.noun} TOP 10</h2>
      ${top.length ? `<ol class="weed-list ranked">${top.map((x, i) =>
        weedRow(x.w, `${i + 1}위 · 정답률 ${UI.pct(x.r.correct, x.r.tries)}% (${x.r.correct}/${x.r.tries}) · 틀린 횟수 ${x.miss}`)).join('')}</ol>`
        : '<p class="muted center">아직 틀린 기록이 없어요.</p>'}

      ${rows.length ? `
      <details class="all-stats">
        <summary>${Subject.noun}별 정답률 전체 보기 (${rows.length}${Subject.unit})</summary>
        <table>
          <thead><tr><th>No.</th><th>${Subject.nameLabel}</th><th>정답률</th><th>맞힘/시도</th></tr></thead>
          <tbody>${rows.map((x) => `<tr data-weed-detail="${x.w.id}">
            <td>${x.w.id}</td><td>${esc(x.w.host ? `${x.w.host} ${x.w.name}` : x.w.name)}</td>
            <td><span class="rate-bar"><span style="width:${UI.pct(x.r.correct, x.r.tries)}%"></span></span>${UI.pct(x.r.correct, x.r.tries)}%</td>
            <td>${x.r.correct}/${x.r.tries}</td></tr>`).join('')}</tbody>
        </table>
      </details>` : ''}

      <div class="btn-stack">
        <button type="button" class="btn btn-danger btn-block" data-action="reset">기록 초기화</button>
        ${state.source !== 'server' ? `<button type="button" class="btn btn-ghost btn-block" data-action="clear-data">저장된 ${dataFileName()} 지우기</button>` : ''}
      </div>`;
  }

  function onStatsClick(e) {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    if (t.dataset.action === 'reset') {
      if (!confirm('정답률·오답 목록·한 바퀴 진행 기록을 모두 지울까요? 되돌릴 수 없어요.')) return;
      Storage.resetRecords();
      renderStats();
    } else if (t.dataset.action === 'go-wrong') {
      state.opts.mode = 'wrong';
      saveOpts();
      go('home');
    } else if (t.dataset.action === 'clear-data') {
      if (!confirm(`브라우저에 저장된 ${dataFileName()}을 지울까요? 다음에 열 때 파일을 다시 골라야 해요.`)) return;
      Data.clearCache();
      location.reload();
    }
  }

  /* ================= 도감 ================= */
  function renderDex() {
    screen('dex').innerHTML = `
      <h1>${Subject.noun} 도감</h1>
      <div class="dex-tools">
        <input type="search" id="dexSearch" class="search" placeholder="${Subject.showHost ? `${Subject.nameLabel}·기주 검색` : '이름 검색'}" value="${esc(state.dexQuery)}" autocomplete="off">
        <div class="seg">
          ${Subject.dexGroups.map((g) => `<button type="button" class="seg-btn ${state.dexGroup === g.key ? 'selected' : ''}" data-group="${g.key}">${g.label}</button>`).join('')}
        </div>
        <div class="dex-fold-all">
          <button type="button" class="fav-filter ${state.dexFavOnly ? 'on' : ''}" data-dex-fav aria-pressed="${state.dexFavOnly}">⭐ 즐겨찾기만 <b>${favCount()}</b></button>
          <span class="spacer"></span>
          <button type="button" class="link-btn" data-fold-all="open">모두 펴기</button>
          <button type="button" class="link-btn" data-fold-all="close">모두 접기</button>
        </div>
      </div>
      <div id="dexBody"></div>`;
    renderDexBody();
  }

  function renderDexBody() {
    const q = Grading.normalize(state.dexQuery);
    const favs = Storage.getFavorites();
    const list = state.weeds.filter((w) => (!q || Grading.normalize(w.name).includes(q)
      || (w.host && Grading.normalize(w.host).includes(q)) || String(w.id) === q)
      && (!state.dexFavOnly || favs.has(w.id)));
    const group = Subject.dexGroups.find((g) => g.key === state.dexGroup) || Subject.dexGroups[0];
    const outerKey = group.key;
    const innerKey = group.inner;
    const outer = groupValues(outerKey);
    const outerCls = groupClasses(outerKey);
    const innerCls = groupClasses(innerKey);
    const stats = Storage.getStats();

    const known = new Set(outer);
    const others = list.filter((w) => !known.has(w[outerKey]));
    // 검색 중에는 결과가 가려지지 않게 모두 펼쳐서 보여줌
    const searching = !!(q || state.dexFavOnly);
    const folded = searching ? new Set() : dexFolded();
    const foldBtn = (key, open) => `data-fold="${esc(key)}" aria-expanded="${open}"`;
    // innerClosed 묶음은 기본으로 접혀 있고, 저장된 키는 '펼친 것'을 뜻함
    const innerOpen = (key) => searching || (group.innerClosed ? folded.has(key) : !folded.has(key));

    let html = outer.map((o) => {
      const g = list.filter((w) => w[outerKey] === o);
      if (!g.length) return '';
      const oKey = `${outerKey}|${o}`;
      const oOpen = !folded.has(oKey);
      const inner = group.stack ? [] : innerValues(group, g);
      const subs = inner.map((i) => {
        const sg = g.filter((w) => w[innerKey] === i);
        if (!sg.length) return '';
        const iKey = `${oKey}|${i}`;
        const iOpen = innerOpen(iKey);
        // 같은 병명 묶음은 접혀 있어도 어떤 기주가 있는지 보이게
        const hosts = innerKey === 'name' && sg.every((w) => w.host) ? ` · ${sg.map((w) => w.host).join('·')}` : '';
        return `<h3 class="dex-sub"><button type="button" class="fold-btn" ${foldBtn(iKey, iOpen)}>
            <span class="fold-arrow">${iOpen ? '▾' : '▸'}</span>${innerCls[i] ? `<span class="dot ${innerCls[i]}"></span>` : ''}${esc(i)} <small>${sg.length}${Subject.unit}${esc(hosts)}</small></button></h3>
          ${iOpen ? `<div class="dex-grid">${sg.map((w) => dexCard(w, stats[w.id])).join('')}</div>` : ''}`;
      }).join('');
      const rest = g.filter((w) => !inner.includes(w[innerKey]));
      return `<section class="dex-group" data-label="${esc(o)}">
        <h2 class="dex-head ${outerCls[o] || ''}"><button type="button" class="fold-btn" ${foldBtn(oKey, oOpen)}>
          <span class="fold-arrow">${oOpen ? '▾' : '▸'}</span>${esc(o)} <small>${g.length}${Subject.unit}</small></button></h2>
        ${oOpen ? `${subs}
        ${rest.length ? `<div class="dex-grid">${dexEntries(group, rest).map((ws) => (ws.length > 1 ? dexStack(ws, stats) : dexCard(ws[0], stats[ws[0].id]))).join('')}</div>` : ''}` : ''}
      </section>`;
    }).join('');
    if (others.length) {
      html += `<section class="dex-group"><h2 class="dex-head">기타</h2>
        <div class="dex-grid">${others.map((w) => dexCard(w, stats[w.id])).join('')}</div></section>`;
    }
    $('#dexBody').innerHTML = html || '<p class="muted center">검색 결과가 없어요.</p>';
    bindDexStacks();
  }

  /* 카드 목록: stack 기준(병명)이 같은 것끼리 한 묶음, 묶음 자리는 첫 카드 자리 */
  function dexEntries(group, items) {
    if (!group.stack) return items.map((w) => [w]);
    const byKey = new Map();
    const entries = [];
    items.forEach((w) => {
      const k = w[group.stack];
      if (byKey.has(k)) byKey.get(k).push(w);
      else {
        const e = [w];
        byKey.set(k, e);
        entries.push(e);
      }
    });
    return entries;
  }

  /* 같은 병명 카드 겹치기: 옆으로 밀어 넘기고, 뒤에 카드가 더 있는 것처럼 보이게 */
  function dexStack(ws, stats) {
    return `<div class="dex-stack" data-stack>
      <div class="dex-stack-track">${ws.map((w) => dexCard(w, stats[w.id])).join('')}</div>
      <span class="dex-stack-badge" aria-hidden="true"><b data-stack-pos>1</b> / ${ws.length} <small>넘겨 보기</small></span>
      <button type="button" class="dex-stack-nav prev" data-stack-step="-1" aria-label="이전 카드">‹</button>
      <button type="button" class="dex-stack-nav next" data-stack-step="1" aria-label="다음 카드">›</button>
    </div>`;
  }

  function stackIndex(track) {
    return Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
  }

  function bindDexStacks() {
    document.querySelectorAll('#dexBody .dex-stack-track').forEach((t) => {
      const pos = t.parentElement.querySelector('[data-stack-pos]');
      const n = t.children.length;
      const update = () => {
        const i = stackIndex(t);
        pos.textContent = i + 1;
        t.parentElement.classList.toggle('at-start', i <= 0);
        t.parentElement.classList.toggle('at-end', i >= n - 1);
      };
      t.addEventListener('scroll', update, { passive: true });
      update();
    });
  }

  /* 묶음 안의 소분류 값. innerMin이 있으면 그 수 이상 모인 값만 따로 묶고 나머지는 그냥 나열 */
  function innerValues(group, items) {
    if (!group.inner) return [];
    const values = groupValues(group.inner);
    if (!group.innerMin) return values;
    const count = (v) => items.filter((w) => w[group.inner] === v).length;
    return values.filter((v) => count(v) >= group.innerMin);
  }

  /* 도감 묶음 값: 분류 기준이면 정해진 순서, 아니면(기주·병명) 데이터에 나온 값을 가나다순 */
  function groupValues(key) {
    const f = Subject.facets.find((x) => x.key === key);
    if (f) return f.values;
    const present = new Set(state.weeds.map((w) => w[key]).filter(Boolean));
    const order = ((Subject.groupOrder || {})[key] || []).filter((v) => present.has(v));
    const rest = [...present].filter((v) => !order.includes(v)).sort((a, b) => a.localeCompare(b, 'ko'));
    return [...order, ...rest];
  }

  function groupClasses(key) {
    const f = Subject.facets.find((x) => x.key === key);
    if (f) return f.cls;
    if (Subject.classify && key === Subject.classify.key) return Object.fromEntries(groupValues(key).map((v) => [v, UI.classClass(v)]));
    return {};
  }

  function dexCard(w, r) {
    return `<div class="dex-cell">${favButton(w.id)}<button type="button" class="dex-card" data-weed-detail="${w.id}">
      <span class="dex-img">${UI.img(w.images[0], '', w.name)}
        ${w.images.length > 1 ? `<span class="img-count">📷 ${w.images.length}</span>` : ''}</span>
      <span class="dex-info">
        <b>${esc(w.name)}</b>
        <small class="muted">No.${w.id}${r ? ` · 정답률 ${UI.pct(r.correct, r.tries)}%` : ''}</small>
        ${UI.tags(w)}
      </span></button></div>`;
  }

  /* ================= 헷갈리는 쌍 ================= */
  function pairWeeds(p) {
    return p.ids.map((id) => state.byId.get(id));
  }

  function pairTitle(p) {
    if (p.mixed) return '전체 랜덤';
    const ws = pairWeeds(p);
    // 이름이 모두 같은 묶음(탄저병 4개 등)은 'vs'로 늘어놓지 않고 개수로
    if (ws.length > 1 && ws.every((w) => w && w.name === ws[0].name)) return `${esc(ws[0].name)} ${ws.length}종 비교`;
    return ws.map((w) => (w ? esc(w.name) : '?')).join(' vs ');
  }

  /* 헷갈리는 이유별 묶음 (과목 설정, kind가 없는 쌍은 첫 번째 묶음) */
  const PAIR_KINDS = Subject.pairKinds || [];
  const pairKind = (p) => p.kind || (PAIR_KINDS[0] || {}).key;
  const countWord = (n) => ['', '', '둘', '셋', '넷'][n] || n;

  function renderPairs() {
    const kinds = PAIR_KINDS.filter((k) => state.pairs.some((p) => pairKind(p) === k.key));
    const card = (p, i) => {
        const ws = pairWeeds(p);
        if (ws.some((w) => !w)) return '';
        const side = (w, note) => `
          <div class="pair-side">
            <button type="button" class="pair-img" data-weed-detail="${w.id}" aria-label="${esc(w.name)} 자세히 보기">
              ${UI.img(w.images[0], '', w.name)}
              ${w.images.length > 1 ? `<span class="img-count">📷 ${w.images.length}</span>` : ''}
            </button>
            <b class="pair-name">${esc(w.name)}</b>
            ${UI.tags(w)}
            ${note ? `<p class="pair-note">${esc(note)}</p>` : ''}
          </div>`;
        const canPractice = ws.every((w) => w.images.length);
        return `
          <section class="pair-card card">
            <h2 class="pair-title"><span class="pair-num">${i + 1}</span>${pairTitle(p)}</h2>
            <div class="pair-row ${['', '', '', 'three', 'four'][ws.length]}">${ws.map((w, k) => side(w, (p.notes || [p.a, p.b])[k])).join('<span class="pair-vs">vs</span>')}</div>
            ${p.common ? `<p class="pair-common">💡 ${esc(p.common)}</p>` : ''}
            ${canPractice ? `<button type="button" class="btn btn-block btn-sm pair-practice" data-pair="${i}">📝 사진 보고 ${countWord(ws.length)} 중 맞히기 (8문제)</button>` : ''}
          </section>`;
    };
    const shown = kinds.filter((k) => state.pairKind === '전체' || state.pairKind === k.key);
    const body = shown.map((k) => {
      const cards = state.pairs.map((p, i) => (pairKind(p) === k.key ? card(p, i) : '')).join('');
      return `<h2 class="pair-kind">${esc(k.key)} <small>${state.pairs.filter((p) => pairKind(p) === k.key).length}쌍</small></h2>
        <p class="muted small pair-kind-desc">${esc(k.desc)}</p>${cards}`;
    }).join('');
    screen('pairs').innerHTML = `
      <h1>헷갈리는 쌍 <small class="muted">${state.pairs.length}쌍</small></h1>
      <p class="muted small">사진을 누르면 그 ${Subject.noun}의 사진 전부와 특징을 볼 수 있어요.</p>
      ${state.pairs.length ? `
        <button type="button" class="btn btn-primary btn-block" data-action="pair-mixed">🔀 전체 쌍 섞어서 맞히기 (20문제)</button>
        <div class="seg pair-filter">
          ${['전체', ...kinds.map((k) => k.key)].map((k) => `<button type="button" class="seg-btn ${state.pairKind === k ? 'selected' : ''}" data-kind="${esc(k)}">${esc(k)}</button>`).join('')}
        </div>` : ''}
      ${body || '<p class="muted center">불러오는 중…</p>'}`;
  }

  function startMixedPairQuiz() {
    const session = Quiz.createMixedPairSession(state.pairs, state.byId, { ...state.opts, mode: 'choice', cycle: false });
    if (!session) return;
    state.session = session;
    go('quiz');
  }

  function startPairQuiz(i) {
    const p = state.pairs[i];
    if (!p) return;
    const session = Quiz.createPairSession(p, pairWeeds(p), { ...state.opts, mode: 'choice', cycle: false });
    if (!session) return;
    state.session = session;
    go('quiz');
  }

  function onPairsClick(e) {
    if (e.target.closest('[data-action="pair-mixed"]')) return startMixedPairQuiz();
    const k = e.target.closest('[data-kind]');
    if (k) {
      state.pairKind = k.dataset.kind;
      renderPairs();
      return;
    }
    const t = e.target.closest('[data-pair]');
    if (t) startPairQuiz(Number(t.dataset.pair));
  }

  /* 도감 묶음 접기 상태: '기준|값' 또는 '기준|값|소분류' 키 목록 (과목별 저장) */
  function dexFolded() {
    return new Set(Storage.get('dexFolded', []));
  }

  function setDexFolded(set) {
    Storage.set('dexFolded', [...set]);
  }

  function onDexClick(e) {
    const st = e.target.closest('[data-stack-step]');
    if (st) {
      const t = st.closest('.dex-stack').querySelector('.dex-stack-track');
      t.scrollTo({ left: (stackIndex(t) + Number(st.dataset.stackStep)) * t.clientWidth, behavior: 'smooth' });
      return;
    }
    const fb = e.target.closest('[data-fold]');
    if (fb) {
      const set = dexFolded();
      const k = fb.dataset.fold;
      if (set.has(k)) set.delete(k);
      else set.add(k);
      setDexFolded(set);
      renderDexBody();
      return;
    }
    const fa = e.target.closest('[data-fold-all]');
    if (fa) {
      const group = Subject.dexGroups.find((g) => g.key === state.dexGroup) || Subject.dexGroups[0];
      const prefix = `${group.key}|`;
      const set = new Set([...dexFolded()].filter((k) => !k.startsWith(prefix)));
      if (fa.dataset.foldAll === 'close') groupValues(group.key).forEach((v) => set.add(prefix + v));
      // 기본으로 접혀 있는 소분류는 '모두 펴기' 때 펼친 키를 넣어 줌
      if (fa.dataset.foldAll === 'open' && group.innerClosed) {
        groupValues(group.key).forEach((v) => {
          const items = state.weeds.filter((w) => w[group.key] === v);
          innerValues(group, items).forEach((i) => set.add(`${prefix}${v}|${i}`));
        });
      }
      setDexFolded(set);
      renderDexBody();
      return;
    }
    const t = e.target.closest('[data-group]');
    if (!t) return;
    state.dexGroup = t.dataset.group;
    renderDex();
  }

  /* 정답 카드·상세에 보이는 추가 정보 (병원 분류는 태그, 병원균 속명은 따로 한 줄) */
  function infoLines(w) {
    return (w.genus ? `<p class="genus">병원균 <i>${esc(w.genus)}</i></p>` : '')
      + (w.features ? `<p class="features">${esc(w.features)}</p>` : '');
  }

  function dataFileName() {
    return Subject.dataUrl.split('/').pop();
  }

  /* ================= 암기 체크 ================= */
  function masteredCount() {
    const done = Storage.getMastered();
    return state.weeds.filter((w) => done.has(w.id)).length;
  }

  /* 즐겨찾기 */
  function favCount() {
    const fav = Storage.getFavorites();
    return state.weeds.filter((w) => fav.has(w.id)).length;
  }

  function favButton(id, on = Storage.getFavorites().has(id)) {
    return `<button type="button" class="fav-btn ${on ? 'on' : ''}" data-fav="${id}" aria-pressed="${on}" aria-label="${on ? '즐겨찾기 해제' : '즐겨찾기에 추가'}">${on ? '★' : '☆'}</button>`;
  }

  function masterButton(w, done = Storage.getMastered().has(w.id)) {
    return `<button type="button" class="btn btn-block master-btn ${done ? 'is-on' : ''}" data-master="${w.id}" aria-pressed="${done}">
      ${done ? '✅ 외웠어요 (문제에서 빠짐)' : '⬜ 외웠으면 체크'}</button>`;
  }

  function renderCheck() {
    const done = Storage.getMastered();
    const total = state.weeds.length;
    const n = state.weeds.filter((w) => done.has(w.id)).length;
    const f = state.checkFilter;
    const favs = Storage.getFavorites();
    const list = state.weeds.filter((w) => f === '전체' || (f === '⭐' ? favs.has(w.id) : (f === '외운 것') === done.has(w.id)));
    const hide = state.checkHide;
    screen('check').innerHTML = `
      <h1>암기 체크</h1>
      <p class="muted small">확실히 외운 ${Subject.noun}는 체크하세요. 체크한 것은 퀴즈에 나오지 않아요 (홈에서 끌 수 있어요).</p>
      <div class="check-progress">
        <div><b>${n}</b> / ${total}${Subject.unit} 외움 · ${UI.pct(n, total)}%</div>
        <div class="progress-bar"><div style="width:${UI.pct(n, total)}%"></div></div>
      </div>
      <div class="seg check-filter">
        ${['전체', '안 외운 것', '외운 것', '⭐'].map((k) => `<button type="button" class="seg-btn ${f === k ? 'selected' : ''}" data-check-filter="${k}">${k}</button>`).join('')}
      </div>
      <label class="switch-row check-hide">
        <span><b>이름 가리기</b><small>사진만 보고 떠올린 뒤, 이름 칸을 눌러 확인하세요</small></span>
        <input type="checkbox" id="checkHideToggle" ${hide ? 'checked' : ''}>
        <span class="switch" aria-hidden="true"></span>
      </label>
      <div class="check-grid">
        ${list.map((w) => {
          const on = done.has(w.id);
          const shown = !hide || state.checkRevealed.has(w.id);
          return `<div class="check-card ${on ? 'is-on' : ''}">
            ${favButton(w.id, favs.has(w.id))}
            <button type="button" class="check-img" data-zoom-weed="${w.id}" data-zoom-index="0" aria-label="사진 ${w.images.length}장 크게 보기">
              ${UI.img(w.images[0], '', shown ? w.name : `${Subject.noun} 사진`)}
              ${w.images.length > 1 ? `<span class="img-count">📷 ${w.images.length}</span>` : ''}
            </button>
            ${shown
              ? `<button type="button" class="check-name" data-weed-detail="${w.id}"><b>${esc(w.name)}</b>${w.host ? `<small class="muted">${esc(w.host)}</small>` : ''}</button>`
              : `<button type="button" class="check-name is-hidden" data-reveal="${w.id}">${w.host ? `<small class="muted">기주 ${esc(w.host)}</small>` : ''}<b>❓ 눌러서 확인</b></button>`}
            <button type="button" class="check-toggle" data-master="${w.id}" aria-pressed="${on}">${on ? '✅ 외웠음' : '⬜ 체크'}</button>
          </div>`;
        }).join('') || `<p class="muted center">${f === '외운 것' ? '아직 체크한 게 없어요.' : f === '⭐' ? '즐겨찾기가 없어요. 카드의 ☆를 눌러 추가하세요.' : '전부 외웠어요! 🎉'}</p>`}
      </div>
      ${n ? '<button type="button" class="btn btn-ghost btn-block check-reset" data-action="clear-mastered">체크 모두 해제</button>' : ''}`;
  }

  function toggleMastered(id) {
    const on = !Storage.getMastered().has(id);
    Storage.setMastered(id, on);
    return on;
  }

  function onCheckClick(e) {
    const fb = e.target.closest('[data-check-filter]');
    if (fb) {
      state.checkFilter = fb.dataset.checkFilter;
      return renderCheck();
    }
    const rv = e.target.closest('[data-reveal]');
    if (rv) {
      state.checkRevealed.add(Number(rv.dataset.reveal));
      return renderCheck();
    }
    if (e.target.closest('[data-action="clear-mastered"]')) {
      if (!confirm(`체크한 ${Subject.noun}(${masteredCount()}${Subject.unit})를 모두 해제할까요? 다시 문제에 나오게 돼요.`)) return;
      Storage.clearMastered();
      renderCheck();
    }
  }

  /* ================= 상세 모달 ================= */
  function openWeedDetail(id, dir = 0) {
    const w = state.byId.get(id);
    if (!w) return;
    const r = Storage.getStats()[w.id];
    const seq = state.detailSeq && state.detailSeq.includes(id) ? state.detailSeq : null;
    const at = seq ? seq.indexOf(id) : -1;
    const nav = seq && seq.length > 1 ? `
      <div class="detail-nav">
        <button type="button" class="detail-step" data-detail-step="-1" ${at <= 0 ? 'disabled' : ''} aria-label="이전 카드">‹</button>
        <span class="detail-pos"><b>${at + 1}</b> / ${seq.length}${state.detailSeqLabel ? ` · ${esc(state.detailSeqLabel)}` : ''}</span>
        <button type="button" class="detail-step" data-detail-step="1" ${at >= seq.length - 1 ? 'disabled' : ''} aria-label="다음 카드">›</button>
      </div>` : '';
    UI.openModal(`${nav}
      <div class="detail-card ${dir > 0 ? 'from-right' : dir < 0 ? 'from-left' : ''}" data-weed-detail-id="${w.id}">
      <h2 class="detail-name">${esc(w.name)} <small class="muted">No.${w.id}</small>${favButton(w.id)}</h2>
      ${UI.tags(w)}
      ${infoLines(w)}
      ${masterButton(w)}
      <p class="muted small">${r ? `내 기록: 정답률 ${UI.pct(r.correct, r.tries)}% (${r.correct}/${r.tries})` : '아직 푼 기록이 없어요.'}</p>
      <div class="detail-photos">${w.images.length
        ? w.images.map((src, i) => `<button type="button" class="detail-photo" data-zoom-weed="${w.id}" data-zoom-index="${i}">${UI.img(src, '', `${w.name} 사진 ${i + 1}`)}</button>`).join('')
        : '<p class="muted">등록된 사진이 없습니다.</p>'}</div>
      </div>`);
  }

  /* 상세 카드 넘기기 (도감에서 연 경우) */
  function stepDetail(d) {
    const seq = state.detailSeq;
    if (!seq || !UI.isModalOpen()) return;
    const cur = Number((document.querySelector('#modal [data-weed-detail-id]') || {}).dataset?.weedDetailId);
    const i = seq.indexOf(cur) + d;
    if (i < 0 || i >= seq.length) return;
    openWeedDetail(seq[i], d);
  }

  /* ================= 테마 ================= */
  function applyTheme(theme) {
    const root = document.documentElement;
    if (theme === 'dark' || theme === 'light') root.dataset.theme = theme;
    else delete root.dataset.theme;
    const dark = effectiveTheme() === 'dark';
    const btn = document.getElementById('themeToggle');
    btn.textContent = dark ? '☀️' : '🌙';
    btn.setAttribute('aria-label', dark ? '라이트 모드로 전환' : '다크 모드로 전환');
  }

  function effectiveTheme() {
    const t = document.documentElement.dataset.theme;
    if (t) return t;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  /* ================= 이벤트 연결 ================= */
  function bindGlobal() {
    window.addEventListener('hashchange', onRoute);

    document.getElementById('themeToggle').addEventListener('click', () => {
      const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
      Storage.set('theme', next);
      applyTheme(next);
    });
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      applyTheme(Storage.get('theme', null));
    });

    screen('home').addEventListener('click', onHomeClick);
    screen('home').addEventListener('change', onHomeChange);
    screen('loadfile').addEventListener('change', (e) => {
      if (e.target.id === 'dataFile' && e.target.files[0]) pickDataFile(e.target.files[0]);
    });
    screen('quiz').addEventListener('click', onQuizClick);
    screen('quiz').addEventListener('input', (e) => {
      if (e.target.id === 'nameInput') {
        const q = current();
        if (q) q.draft.text = e.target.value;
      }
    });
    screen('result').addEventListener('click', onResultClick);
    screen('stats').addEventListener('click', onStatsClick);
    screen('dex').addEventListener('click', onDexClick);
    screen('pairs').addEventListener('click', onPairsClick);
    screen('check').addEventListener('click', onCheckClick);
    screen('check').addEventListener('change', (e) => {
      if (e.target.id === 'checkHideToggle') {
        state.checkHide = e.target.checked;
        state.checkRevealed = new Set();
        renderCheck();
      }
    });
    screen('dex').addEventListener('input', (e) => {
      if (e.target.id === 'dexSearch') {
        state.dexQuery = e.target.value;
        renderDexBody();
      }
    });

    // 썸네일 확대, 잡초 상세 (모든 화면·모달 공통)
    document.addEventListener('click', (e) => {
      // 즐겨찾기 별 (도감·암기·정답 카드·상세 모달 공통)
      const fb = e.target.closest('[data-fav]');
      if (fb) {
        const id = Number(fb.dataset.fav);
        const on = Storage.toggleFavorite(id);
        document.querySelectorAll(`.fav-btn[data-fav="${id}"]`).forEach((b) => {
          b.outerHTML = favButton(id, on);
        });
        const n = favCount();
        document.querySelectorAll('[data-dex-fav] b').forEach((b) => (b.textContent = n));
        if (state.route === 'home') renderHome();
        if (state.route === 'dex' && state.dexFavOnly && !UI.isModalOpen()) renderDexBody();
        if (state.route === 'check' && state.checkFilter === '⭐' && !UI.isModalOpen()) renderCheck();
        return;
      }
      if (e.target.closest('[data-dex-fav]')) {
        state.dexFavOnly = !state.dexFavOnly;
        renderDex();
        return;
      }
      // 외웠어요 체크 (암기 탭·정답 카드·상세 모달 공통)
      const mb = e.target.closest('[data-master]');
      if (mb) {
        const id = Number(mb.dataset.master);
        const on = toggleMastered(id);
        if (state.route === 'check') renderCheck();
        document.querySelectorAll(`.master-btn[data-master="${id}"]`).forEach((b) => {
          b.outerHTML = masterButton(state.byId.get(id), on);
        });
        return;
      }
      const z = e.target.closest('[data-zoom-weed]');
      if (z) {
        const w = state.byId.get(Number(z.dataset.zoomWeed));
        if (w) UI.openLightbox(w.images, Number(z.dataset.zoomIndex) || 0);
        return;
      }
      const ds = e.target.closest('[data-detail-step]');
      if (ds) return stepDetail(Number(ds.dataset.detailStep));
      const d = e.target.closest('[data-weed-detail]');
      if (d && !d.closest('#modal')) {
        // 도감에서 열면 같은 묶음 카드들을 순서대로 넘겨 볼 수 있게
        const sec = d.closest('#dexBody .dex-group');
        state.detailSeq = sec ? [...sec.querySelectorAll('[data-weed-detail]')].map((x) => Number(x.dataset.weedDetail)) : null;
        state.detailSeqLabel = sec ? sec.dataset.label || '' : '';
        openWeedDetail(Number(d.dataset.weedDetail));
      }
    });

    document.addEventListener('keydown', onKeydown);

    // 상세 카드: 좌우로 밀거나 ←/→ 키로 같은 묶음의 다음 카드
    const sheet = document.querySelector('#modal .modal-sheet');
    let sx = null;
    let sy = null;
    sheet.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      sx = e.touches.length === 1 ? t.clientX : null;
      sy = t.clientY;
    }, { passive: true });
    sheet.addEventListener('touchend', (e) => {
      if (sx == null) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      sx = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) stepDetail(dx < 0 ? 1 : -1);
    });
    document.addEventListener('keydown', (e) => {
      if (!UI.isModalOpen() || !state.detailSeq) return;
      if (e.key === 'ArrowRight') stepDetail(1);
      else if (e.key === 'ArrowLeft') stepDetail(-1);
    });
    document.addEventListener('compositionend', () => {
      if (!pendingEnter) return;
      pendingEnter = false;
      setTimeout(handleEnter, 0);
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
