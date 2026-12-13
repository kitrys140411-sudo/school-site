/*
 * quiz.js — онлайн-тесты: конструктор для учителя, прохождение с таймером для ученика,
 * статистика в реальном времени.
 *
 * Данные: sessions/{code}/quizzes/{quizId}            — тест
 *         sessions/{code}/responses/{quizId}/{uid}    — ответы ученика
 */
window.Quiz = (function () {
  'use strict';
  const { h, svg, icon, toast, modal, confirmDialog, fmtTime, plural } = UI;

  const TYPES = { single: 'Один ответ', multi: 'Несколько ответов', text: 'Ввод ответа' };
  const TIMES = [[0, 'Без ограничения'], [60, '1 мин'], [120, '2 мин'], [180, '3 мин'], [300, '5 мин'], [420, '7 мин'], [600, '10 мин'], [900, '15 мин'], [1200, '20 мин'], [1800, '30 мин'], [2700, '45 мин']];

  // ---------------- проверка ответов ----------------
  function norm(s) {
    return String(s == null ? '' : s).trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').replace(/,/g, '.').replace(/\.$/, '');
  }
  function isCorrect(q, a) {
    if (a == null || a === '') return false;
    if (q.type === 'single') return Number(a) === Number((q.correct || [])[0]);
    if (q.type === 'multi') {
      const A = (Array.isArray(a) ? a : []).map(Number).sort((x, y) => x - y);
      const C = (q.correct || []).map(Number).sort((x, y) => x - y);
      return A.length === C.length && A.every((v, i) => v === C[i]);
    }
    if (q.type === 'text') {
      const n = norm(a);
      return (q.answers || []).some(x => {
        const m = norm(x);
        if (m === n) return true;
        return /^-?\d+(\.\d+)?$/.test(n) && /^-?\d+(\.\d+)?$/.test(m) && Math.abs(parseFloat(n) - parseFloat(m)) < 1e-9;
      });
    }
    return false;
  }
  function hasAnswer(q, a) { return q.type === 'multi' ? Array.isArray(a) && a.length > 0 : a != null && String(a).trim() !== ''; }
  function grade(quiz, answers) {
    const qs = quiz.questions || [];
    let score = 0; const per = {};
    qs.forEach(q => { const ok = isCorrect(q, (answers || {})[q.id]); per[q.id] = ok; if (ok) score++; });
    return { score, total: qs.length, per };
  }
  function countAnswered(quiz, answers) { return (quiz.questions || []).filter(q => hasAnswer(q, (answers || {})[q.id])).length; }
  function correctText(q) {
    if (q.type === 'text') return (q.answers || []).join(' / ');
    return (q.correct || []).map(i => (q.options || [])[i]).filter(Boolean).join(' | ');
  }
  function answerText(q, a) {
    if (!hasAnswer(q, a)) return '—';
    if (q.type === 'text') return String(a);
    const arr = q.type === 'multi' ? a : [a];
    return arr.map(i => (q.options || [])[i]).filter(Boolean).join(' | ');
  }
  function sortedQuizzes(S) { return Object.values(S.quizzes || {}).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)); }
  const qPath = (S, id) => `sessions/${S.code}/quizzes/${id}`;
  const rPath = (S, id, uid) => `sessions/${S.code}/responses/${id}` + (uid ? '/' + uid : '');
  function timeLabel(sec) { return sec ? (sec % 60 ? fmtTime(sec) : sec / 60 + ' мин') : 'без ограничения'; }

  // ---------------- конструктор ----------------
  function newQuestion(type = 'single') {
    return { id: 'q' + DB.key(), type, text: '', options: type === 'text' ? [] : ['', ''], correct: type === 'text' ? [] : [0], answers: [] };
  }
  function openBuilder(S, quiz) {
    const isNew = !quiz;
    const q = quiz ? JSON.parse(JSON.stringify(quiz)) : { id: DB.key(), title: '', timeLimit: 300, showResults: true, status: 'draft', createdAt: DB.now(), questions: [newQuestion()] };
    q.questions = (q.questions || []).map(x => Object.assign({ options: [], correct: [], answers: [] }, x));
    const body = h('div', { class: 'builder' });

    function render() {
      body.replaceChildren(
        h('div', { class: 'builder-meta' },
          h('label', { class: 'field grow' }, h('span', null, 'Название теста'),
            h('input', { value: q.title, placeholder: 'Например: Теорема Пифагора', maxlength: 120, oninput: e => { q.title = e.target.value; } })),
          h('label', { class: 'field' }, h('span', null, 'Время на тест'),
            h('select', { onchange: e => { q.timeLimit = Number(e.target.value); } },
              TIMES.concat(TIMES.some(t => t[0] === q.timeLimit) ? [] : [[q.timeLimit, timeLabel(q.timeLimit)]])
                .map(([v, l]) => h('option', { value: v, selected: v === q.timeLimit }, l)))),
        ),
        h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: q.showResults !== false, onchange: e => { q.showResults = e.target.checked; } }),
          h('span', null, 'Показать ученику результат и правильные ответы после сдачи')),
        h('div', { class: 'q-list' }, q.questions.map((qq, i) => questionCard(qq, i))),
        h('div', { class: 'q-add' },
          h('span', { class: 'muted' }, 'Добавить вопрос:'),
          Object.entries(TYPES).map(([t, l]) => h('button', { class: 'btn sm', type: 'button', onclick: () => { q.questions.push(newQuestion(t)); render(); scrollEnd(); } }, icon('plus', 16), l))),
      );
    }
    function scrollEnd() { requestAnimationFrame(() => { const b = m.body; b.scrollTop = b.scrollHeight; const last = b.querySelector('.q-card:last-child textarea'); if (last) last.focus(); }); }

    function questionCard(qq, i) {
      const head = h('div', { class: 'q-head' },
        h('span', { class: 'q-num' }, i + 1),
        h('select', {
          class: 'q-type', 'aria-label': 'Тип вопроса', onchange: e => {
            const t = e.target.value; qq.type = t;
            if (t === 'text') { qq.answers = (qq.answers || []).map(s => String(s).trim()).filter(Boolean); }
            else { if (qq.options.length < 2) qq.options = ['', '']; qq.correct = t === 'single' ? [qq.correct[0] || 0] : qq.correct; }
            render();
          }
        }, Object.entries(TYPES).map(([t, l]) => h('option', { value: t, selected: t === qq.type }, l))),
        h('div', { class: 'spacer' }),
        i > 0 ? h('button', { class: 'icon-btn sm', type: 'button', title: 'Выше', html: svg('chevronD', 18), style: { transform: 'rotate(180deg)' }, onclick: () => { q.questions.splice(i - 1, 0, q.questions.splice(i, 1)[0]); render(); } }) : null,
        i < q.questions.length - 1 ? h('button', { class: 'icon-btn sm', type: 'button', title: 'Ниже', html: svg('chevronD', 18), onclick: () => { q.questions.splice(i + 1, 0, q.questions.splice(i, 1)[0]); render(); } }) : null,
        h('button', { class: 'icon-btn sm', type: 'button', title: 'Удалить вопрос', html: svg('trash', 18), onclick: () => { q.questions.splice(i, 1); render(); } }),
      );
      const text = h('textarea', { class: 'q-text', rows: 2, placeholder: 'Текст вопроса', value: qq.text, oninput: e => { qq.text = e.target.value; } });
      let answers;
      if (qq.type === 'text') {
        answers = h('label', { class: 'field' },
          h('span', null, 'Правильные ответы (несколько вариантов — через точку с запятой)'),
          h('input', { value: (qq.answers || []).join('; '), placeholder: 'например: 12; двенадцать', oninput: e => { qq.answers = e.target.value.split(';').map(s => s.trim()).filter(Boolean); } }),
          h('small', { class: 'muted' }, 'Регистр, лишние пробелы и «ё/е» не учитываются; 2,5 и 2.5 считаются одинаковыми.'));
      } else {
        const name = 'c_' + qq.id;
        answers = h('div', { class: 'opt-list' },
          h('small', { class: 'muted' }, qq.type === 'single' ? 'Отметьте правильный вариант' : 'Отметьте все правильные варианты'),
          qq.options.map((o, oi) => h('div', { class: 'opt-row' },
            h('input', {
              type: qq.type === 'single' ? 'radio' : 'checkbox', name, checked: qq.correct.includes(oi), 'aria-label': 'Правильный ответ',
              onchange: e => {
                if (qq.type === 'single') qq.correct = [oi];
                else qq.correct = e.target.checked ? Array.from(new Set(qq.correct.concat(oi))) : qq.correct.filter(c => c !== oi);
              }
            }),
            h('input', { class: 'opt-input', value: o, placeholder: 'Вариант ' + (oi + 1), oninput: e => { qq.options[oi] = e.target.value; } }),
            qq.options.length > 2 ? h('button', {
              class: 'icon-btn sm', type: 'button', title: 'Удалить вариант', html: svg('x', 16), onclick: () => {
                qq.options.splice(oi, 1);
                qq.correct = qq.correct.filter(c => c !== oi).map(c => c > oi ? c - 1 : c);
                if (qq.type === 'single' && !qq.correct.length) qq.correct = [0];
                render();
              }
            }) : null)),
          qq.options.length < 8 ? h('button', { class: 'link-btn', type: 'button', onclick: () => { qq.options.push(''); render(); } }, '+ Добавить вариант') : null);
      }
      return h('div', { class: 'q-card' }, head, text, answers);
    }

    function validate() {
      if (!q.title.trim()) q.title = 'Тест';
      if (!q.questions.length) return 'Добавьте хотя бы один вопрос';
      for (let i = 0; i < q.questions.length; i++) {
        const x = q.questions[i], n = `Вопрос ${i + 1}: `;
        if (!x.text.trim()) return n + 'введите текст вопроса';
        if (x.type === 'text') {
          x.answers = (x.answers || []).map(s => String(s).trim()).filter(Boolean);
          if (!x.answers.length) return n + 'укажите правильный ответ';
          x.options = []; x.correct = [];
        }
        else {
          const filled = x.options.map(o => o.trim());
          if (filled.filter(Boolean).length < 2) return n + 'нужно минимум 2 варианта';
          if (filled.some(o => !o)) return n + 'заполните или удалите пустые варианты';
          if (!x.correct.length) return n + 'отметьте правильный ответ';
          x.options = filled; x.answers = [];
        }
      }
      return null;
    }

    const m = modal({
      title: isNew ? 'Новый тест' : 'Редактирование теста', body, wide: true, className: 'builder-modal',
      actions: [
        { label: 'Отмена', onClick: c => c() },
        {
          label: 'Сохранить тест', kind: 'primary', onClick: async c => {
            const err = validate();
            if (err) { toast(err, 'error'); return; }
            q.questions.forEach(x => { x.text = x.text.trim(); });
            try {
              await DB.set(qPath(S, q.id), q);
              toast(isNew ? 'Тест создан' : 'Тест сохранён', 'success');
              c();
            } catch (e) {
              toast('Не удалось сохранить тест', 'error');
            }
          }
        },
      ],
    });
    render();
  }

  // ---------------- управление тестами (учитель) ----------------
  async function launch(S, quiz) {
    const others = sortedQuizzes(S).filter(x => x.status === 'live' && x.id !== quiz.id);
    const prev = await DB.get(rPath(S, quiz.id));
    if (prev && Object.keys(prev).length) {
      const ok = await confirmDialog(`У теста «${quiz.title}» уже есть результаты (${Object.keys(prev).length}). При повторном запуске они будут удалены. Продолжить?`, { ok: 'Перезапустить', danger: true });
      if (!ok) return false;
      await DB.remove(rPath(S, quiz.id));
    }
    for (const o of others) await DB.update(qPath(S, o.id), { status: 'closed', endedAt: DB.now() });
    await DB.update(qPath(S, quiz.id), { status: 'live', startedAt: DB.now(), endedAt: null });
    toast('Тест запущен — ученики видят его на своих устройствах', 'success');
    return true;
  }
  async function stop(S, quiz, silent) {
    await DB.update(qPath(S, quiz.id), { status: 'closed', endedAt: DB.now() });
    if (!silent) toast('Тест остановлен');
  }
  // Учитель автоматически закрывает тест, когда истекло время (+5 с на отправку)
  function tick(S) {
    if (S.role !== 'teacher') return;
    for (const q of Object.values(S.quizzes || {})) {
      if (q.status === 'live' && q.timeLimit && DB.now() > q.startedAt + q.timeLimit * 1000 + 5000) stop(S, q, true);
    }
  }

  function renderTeacherTests(el, S, openStats) {
    const list = sortedQuizzes(S);
    const statusChip = q => q.status === 'live' ? h('span', { class: 'chip live' }, h('i', { class: 'dot' }), 'Идёт')
      : q.status === 'closed' ? h('span', { class: 'chip' }, 'Завершён') : h('span', { class: 'chip muted' }, 'Черновик');
    UI.fill(el,
      h('div', { class: 'panel-actions' },
        h('button', { class: 'btn primary', onclick: () => openBuilder(S) }, icon('plus', 18), 'Создать тест'),
        h('button', {
          class: 'btn', onclick: async () => {
            try {
              const qz = Seed.quiz();
              await DB.set(qPath(S, qz.id), qz);
              toast('Пример теста добавлен', 'success');
            } catch (e) { toast('Не удалось добавить тест', 'error'); }
          }
        }, 'Пример теста')),
      list.length ? null : h('div', { class: 'empty' }, icon('quiz', 32), h('p', null, 'Тестов пока нет'), h('small', null, 'Создайте тест: вопросы с одним или несколькими вариантами ответа и с вводом текста.')),
      list.slice().reverse().map(q => {
        const n = (q.questions || []).length;
        return h('div', { class: 'quiz-card' + (q.status === 'live' ? ' is-live' : '') },
          h('div', { class: 'quiz-card-top' },
            h('div', null,
              h('div', { class: 'quiz-title' }, q.title),
              h('div', { class: 'muted small' }, `${n} ${plural(n, 'вопрос', 'вопроса', 'вопросов')} · ${timeLabel(q.timeLimit)}`)),
            statusChip(q)),
          h('div', { class: 'quiz-card-actions' },
            q.status === 'live'
              ? h('button', { class: 'btn sm danger-soft', onclick: () => stop(S, q) }, icon('stop', 16), 'Остановить')
              : h('button', { class: 'btn sm primary', onclick: async () => { if (await launch(S, q)) openStats(q.id); } }, icon('play', 16), q.status === 'closed' ? 'Перезапустить' : 'Запустить'),
            h('button', { class: 'btn sm', onclick: () => openStats(q.id) }, icon('chart', 16), 'Результаты'),
            h('button', { class: 'icon-btn sm', title: 'Изменить', disabled: q.status === 'live', html: svg('edit', 18), onclick: () => openBuilder(S, q) }),
            h('button', {
              class: 'icon-btn sm', title: 'Удалить', html: svg('trash', 18), onclick: async () => {
                if (await confirmDialog(`Удалить тест «${q.title}» вместе с результатами?`, { ok: 'Удалить', danger: true })) {
                  await DB.remove(rPath(S, q.id)); await DB.remove(qPath(S, q.id));
                  toast('Тест удалён');
                }
              }
            })));
      }));
  }

  // ---------------- статистика (учитель) ----------------
  let stats = { qid: null, off: null, resp: {}, timer: 0 };
  const openRows = new Set();
  function stopStats() { if (stats.off) stats.off(); clearInterval(stats.timer); stats = { qid: stats.qid, off: null, resp: {}, timer: 0 }; }
  function setStatsQuiz(id) { if (stats.qid !== id) { stopStats(); stats.qid = id; } }

  function renderStats(el, S, rerender) {
    const list = sortedQuizzes(S);
    if (!list.length) {
      el.replaceChildren(h('div', { class: 'empty' }, icon('chart', 32), h('p', null, 'Статистики пока нет'), h('small', null, 'Создайте и запустите тест на вкладке «Тесты».')));
      return;
    }
    if (!stats.qid || !S.quizzes[stats.qid]) setStatsQuiz((list.find(q => q.status === 'live') || list[list.length - 1]).id);
    const quiz = S.quizzes[stats.qid];
    if (!stats.off) {
      const qid = quiz.id;
      stats.off = DB.on(rPath(S, qid), v => { if (stats.qid === qid) { stats.resp = v || {}; rerender(); } });
      stats.timer = setInterval(() => { const t = el.querySelector('[data-timer]'); if (t) t.textContent = remainingLabel(S.quizzes[qid]); }, 1000);
    }
    const qs = quiz.questions || [];
    const resp = stats.resp || {};
    const students = {};
    for (const [uid, p] of Object.entries(S.participants || {})) if (p.role !== 'teacher' && !p.kicked) students[uid] = { uid, p, r: resp[uid] || null };
    for (const [uid, r] of Object.entries(resp)) if (!students[uid]) students[uid] = { uid, p: { name: r.name, surname: r.surname, cls: r.cls }, r };
    const rows = Object.values(students).map(s => {
      const g = s.r ? grade(quiz, s.r.answers) : null;
      const answered = s.r ? countAnswered(quiz, s.r.answers) : 0;
      return Object.assign(s, { g, answered, status: !s.r ? 'none' : s.r.submitted ? 'done' : 'active' });
    }).sort((a, b) => ({ done: 0, active: 1, none: 2 }[a.status] - { done: 0, active: 1, none: 2 }[b.status]) || ((b.g ? b.g.score : 0) - (a.g ? a.g.score : 0)) || String(a.p.surname || a.p.name).localeCompare(String(b.p.surname || b.p.name), 'ru'));

    const done = rows.filter(r => r.status === 'done');
    const active = rows.filter(r => r.status === 'active');
    const avg = done.length && qs.length ? Math.round(done.reduce((s, r) => s + r.g.score / qs.length, 0) / done.length * 100) : null;

    const perQ = qs.map(q => {
      let ans = 0, ok = 0;
      rows.forEach(r => { if (r.r && hasAnswer(q, (r.r.answers || {})[q.id])) { ans++; if (r.g.per[q.id]) ok++; } });
      return { q, ans, ok, pct: ans ? Math.round(ok / ans * 100) : 0 };
    });
    const pctClass = p => p >= 80 ? 'good' : p >= 50 ? 'mid' : 'bad';

    UI.fill(el,
      h('div', { class: 'stats-head' },
        h('select', { class: 'stats-select', 'aria-label': 'Тест', onchange: e => { setStatsQuiz(e.target.value); rerender(); } },
          list.slice().reverse().map(q => h('option', { value: q.id, selected: q.id === quiz.id }, q.title + (q.status === 'live' ? ' • идёт' : '')))),
        quiz.status === 'live'
          ? h('button', { class: 'btn sm danger-soft', onclick: () => stop(S, quiz) }, icon('stop', 16), 'Стоп')
          : h('button', { class: 'btn sm primary', onclick: async () => { await launch(S, quiz); } }, icon('play', 16), 'Запуск')),
      quiz.status === 'live' ? h('div', { class: 'live-line' }, h('i', { class: 'dot pulse' }), 'Тест идёт', quiz.timeLimit ? h('span', { class: 'timer-chip', 'data-timer': '' }, remainingLabel(quiz)) : null) : null,
      h('div', { class: 'kpis' },
        kpi('Сдали', `${done.length}`, `из ${rows.length}`),
        kpi('Отвечают', `${active.length}`, 'сейчас'),
        kpi('Средний результат', avg == null ? '—' : avg + '%', avg == null ? 'нет данных' : 'по сдавшим', avg == null ? '' : pctClass(avg))),
      h('div', { class: 'section-title' }, 'Ученики'),
      rows.length ? h('div', { class: 'st-list' }, rows.map(r => studentRow(r))) : h('p', { class: 'muted small' }, 'Учеников пока нет. Пригласите их кнопкой «Добавить участников».'),
      h('div', { class: 'section-title' }, 'По вопросам'),
      h('div', { class: 'q-stats' }, perQ.map((x, i) => h('div', { class: 'q-stat' },
        h('div', { class: 'q-stat-top' }, h('span', { class: 'q-stat-text', title: x.q.text }, `${i + 1}. ${x.q.text}`), h('b', { class: x.ans ? pctClass(x.pct) : 'muted' }, x.ans ? x.pct + '%' : '—')),
        h('div', { class: 'bar' }, h('i', { class: x.ans ? pctClass(x.pct) : '', style: { width: (x.ans ? x.pct : 0) + '%' } })),
        h('div', { class: 'muted small' }, `верно ${x.ok} из ${x.ans} ответивших · ответ: ${correctText(x.q)}`)))),
      h('div', { class: 'panel-actions' }, h('button', { class: 'btn', onclick: () => exportCSV(S, quiz, rows) }, icon('download', 18), 'Скачать CSV')),
    );

    function studentRow(r) {
      const n = qs.length || 1;
      const name = [r.p.surname, r.p.name].filter(Boolean).join(' ') || 'Ученик';
      const status = r.status === 'done' ? h('b', { class: 'score ' + pctClass(r.g.score / n * 100) }, `${r.g.score}/${qs.length}`)
        : r.status === 'active' ? h('span', { class: 'chip live sm' }, 'отвечает') : h('span', { class: 'chip muted sm' }, 'не начал');
      return h('details', { class: 'st-row', open: openRows.has(r.uid), ontoggle: e => { e.currentTarget.open ? openRows.add(r.uid) : openRows.delete(r.uid); } },
        h('summary', null,
          h('div', { class: 'st-name' }, h('span', null, name), r.p.cls ? h('small', { class: 'muted' }, r.p.cls) : null),
          h('div', { class: 'st-cells' }, qs.map(q => {
            const a = r.r ? (r.r.answers || {})[q.id] : null;
            const cls = !hasAnswer(q, a) ? '' : r.g.per[q.id] ? 'good' : 'bad';
            return h('i', { class: 'cell ' + cls, title: q.text });
          })),
          status),
        h('div', { class: 'st-detail' },
          h('div', { class: 'bar thin' }, h('i', { style: { width: (r.answered / n * 100) + '%' } })),
          h('div', { class: 'muted small' }, `Ответов: ${r.answered} из ${qs.length}`),
          qs.map((q, i) => {
            const a = r.r ? (r.r.answers || {})[q.id] : null;
            return h('div', { class: 'ans-line' }, h('span', { class: 'ans-mark ' + (!hasAnswer(q, a) ? '' : r.g.per[q.id] ? 'good' : 'bad') }, hasAnswer(q, a) ? (r.g.per[q.id] ? '✓' : '✗') : '·'), `${i + 1}. ${answerText(q, a)}`);
          })));
    }
  }
  function kpi(label, value, sub, cls = '') {
    return h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, label), h('div', { class: 'kpi-value ' + cls }, value), h('div', { class: 'kpi-sub' }, sub));
  }
  function remainingLabel(q) {
    if (!q || q.status !== 'live' || !q.timeLimit) return '';
    return fmtTime((q.startedAt + q.timeLimit * 1000 - DB.now()) / 1000);
  }
  function exportCSV(S, quiz, rows) {
    const qs = quiz.questions || [];
    const esc = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const head = ['Фамилия', 'Имя', 'Класс', ...qs.map((q, i) => `В${i + 1}`), 'Баллы', 'Всего', '%', 'Статус'];
    const lines = [head.map(esc).join(';')];
    rows.forEach(r => {
      const cells = qs.map(q => { const a = r.r ? (r.r.answers || {})[q.id] : null; return hasAnswer(q, a) ? (r.g.per[q.id] ? '+' : '-') : ''; });
      const sc = r.g ? r.g.score : 0;
      lines.push([r.p.surname || '', r.p.name || '', r.p.cls || '', ...cells, sc, qs.length, qs.length ? Math.round(sc / qs.length * 100) : 0,
        { done: 'сдал', active: 'в процессе', none: 'не начал' }[r.status]].map(esc).join(';'));
    });
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    UI.download(blob, `${quiz.title.replace(/[\\/:*?"<>|]+/g, '_')}_${S.code}.csv`);
  }

  // ---------------- прохождение (ученик) ----------------
  let run = null;
  let pill = null;

  function onQuizzes(S) {
    if (S.role !== 'student') return;
    const liveQ = sortedQuizzes(S).find(q => q.status === 'live');
    if (run) {
      const cur = (S.quizzes || {})[run.quiz.id];
      if (!cur) closeRun();                                                  // тест удалён
      else if (cur.startedAt !== run.quiz.startedAt) closeRun();             // перезапущен — начнём заново
      else if (liveQ && liveQ.id !== run.quiz.id) closeRun();                // запущен другой тест
      else {
        run.quiz = cur;
        if (cur.status !== 'live' && !run.submitted && !run.late) submit('Учитель завершил тест — ваши ответы отправлены');
      }
    }
    if (liveQ && !run) startRun(S, liveQ);
    updatePill();
  }

  async function startRun(S, quiz) {
    closeRun();
    const me = S.me;
    const path = rPath(S, quiz.id, me.uid);
    run = { S, quiz, path, idx: 0, answers: {}, submitted: false, result: null, timer: 0, overlay: null, minimized: false, saveT: 0, saveFn: null };
    const myRun = run;
    const existing = await DB.get(path);
    if (run !== myRun) return;
    if (existing && existing.submitted) {
      run.answers = existing.answers || {}; run.submitted = true; run.result = grade(quiz, run.answers);
      run.minimized = true; updatePill();
      return;
    }
    if (!existing && quiz.timeLimit && DB.now() > quiz.startedAt + quiz.timeLimit * 1000) {
      run.late = true;   // подключился, когда время теста уже вышло, — не создаём пустой результат
      toast('Тест уже закончился — дождитесь следующего', 'info', 4000);
      updatePill();
      return;
    }
    if (existing) { run.answers = existing.answers || {}; run.idx = Math.min(existing.cur || 0, (quiz.questions || []).length - 1); }
    else await DB.set(path, { name: me.name, surname: me.surname || '', cls: me.cls || '', startedAt: DB.now(), answers: {}, submitted: false });
    buildOverlay();
    run.timer = setInterval(onTimer, 250);
    onTimer();
  }
  function deadline() { const q = run.quiz; return q.timeLimit ? q.startedAt + q.timeLimit * 1000 : 0; }
  function onTimer() {
    if (!run || run.submitted) return;
    const dl = deadline();
    if (!dl) return;
    const left = (dl - DB.now()) / 1000;
    document.querySelectorAll('[data-qtimer]').forEach(t => { t.textContent = fmtTime(left); t.classList.toggle('warn', left <= 30); });
    if (left <= 0) submit('Время вышло — ответы отправлены автоматически');
  }
  function closeRun() {
    if (!run) return;
    clearInterval(run.timer); clearTimeout(run.saveT);
    run.saveFn = null;
    if (run.overlay) run.overlay.remove();
    run = null;
    updatePill();
  }

  function flushSave() {
    if (!run || !run.saveFn) return;
    clearTimeout(run.saveT);
    const fn = run.saveFn;
    run.saveFn = null;
    fn();
  }
  function saveAnswer(q, val, debounce) {
    flushSave();
    run.answers[q.id] = val;
    const r = run;
    const doSave = () => {
      if (r.saveFn === doSave) r.saveFn = null;
      DB.update(r.path, { ['answers/' + q.id]: hasAnswer(q, val) ? val : null, answered: countAnswered(r.quiz, r.answers), cur: r.idx, t: DB.now() });
    };
    if (debounce) { r.saveFn = doSave; r.saveT = setTimeout(doSave, 400); } else doSave();
  }

  function buildOverlay() {
    const ov = h('div', { class: 'quiz-overlay' });
    run.overlay = ov;
    document.body.append(ov);
    renderRun();
  }
  function renderRun() {
    if (!run || !run.overlay) return;
    const ov = run.overlay;
    ov.classList.toggle('hidden', run.minimized);
    const quiz = run.quiz, qs = quiz.questions || [];
    if (run.result || run.submitted) { ov.replaceChildren(resultCard()); return; }
    const q = qs[run.idx];
    if (!q) { ov.replaceChildren(); return; }
    const a = run.answers[q.id];
    let answerUI;
    if (q.type === 'text') {
      answerUI = h('input', {
        class: 'quiz-text-input', value: a || '', placeholder: 'Введите ответ', autocomplete: 'off',
        oninput: e => {
          saveAnswer(q, e.target.value, true);
          const dot = ov.querySelector('.qdot.cur');
          if (dot) dot.classList.toggle('done', hasAnswer(q, e.target.value));
          const cnt = ov.querySelector('[data-qanswered]');
          if (cnt) cnt.textContent = `Отвечено ${countAnswered(quiz, run.answers)} из ${qs.length}`;
        },
        onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); next(); } },
      });
    } else {
      const multi = q.type === 'multi';
      const sel = multi ? (Array.isArray(a) ? a : []) : a;
      answerUI = h('div', { class: 'quiz-options' }, (q.options || []).map((o, i) => {
        const on = multi ? sel.includes(i) : sel === i;
        return h('button', {
          class: 'quiz-option' + (on ? ' on' : '') + (multi ? ' multi' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false',
          onclick: () => {
            if (multi) { const s = new Set(sel); s.has(i) ? s.delete(i) : s.add(i); saveAnswer(q, Array.from(s).sort((x, y) => x - y)); }
            else saveAnswer(q, i);
            renderRun();
          }
        }, h('span', { class: 'quiz-mark' }, String.fromCharCode(1040 + i)), h('span', null, o));
      }));
    }
    const answeredN = countAnswered(quiz, run.answers);
    ov.replaceChildren(h('div', { class: 'quiz-card' },
      h('div', { class: 'quiz-top' },
        h('div', null, h('div', { class: 'eyebrow' }, 'Тест'), h('div', { class: 'quiz-name' }, quiz.title)),
        h('div', { class: 'spacer' }),
        quiz.timeLimit ? h('span', { class: 'timer-chip big', 'data-qtimer': '' }, fmtTime((deadline() - DB.now()) / 1000)) : null,
        h('button', { class: 'icon-btn', title: 'Свернуть и посмотреть доску', 'aria-label': 'Свернуть', html: svg('minimize', 20), onclick: () => { run.minimized = true; renderRun(); updatePill(); } })),
      h('div', { class: 'quiz-dots' }, qs.map((qq, i) => h('button', {
        class: 'qdot' + (i === run.idx ? ' cur' : '') + (hasAnswer(qq, run.answers[qq.id]) ? ' done' : ''), 'aria-label': 'Вопрос ' + (i + 1),
        onclick: () => { flushSave(); run.idx = i; renderRun(); }
      }, i + 1))),
      h('div', { class: 'quiz-q' },
        h('div', { class: 'muted small' }, `Вопрос ${run.idx + 1} из ${qs.length} · ${TYPES[q.type]}`),
        h('div', { class: 'quiz-question' }, q.text),
        answerUI),
      h('div', { class: 'quiz-foot' },
        h('button', { class: 'btn', disabled: run.idx === 0, onclick: () => { flushSave(); run.idx--; renderRun(); } }, icon('chevronL', 18), 'Назад'),
        h('span', { class: 'muted small', 'data-qanswered': '' }, `Отвечено ${answeredN} из ${qs.length}`),
        run.idx < qs.length - 1
          ? h('button', { class: 'btn primary', onclick: next }, 'Далее', icon('chevronR', 18))
          : h('button', { class: 'btn primary', onclick: confirmSubmit }, icon('check', 18), 'Завершить тест'))));
    if (q.type === 'text') { const inp = ov.querySelector('.quiz-text-input'); if (inp && !('ontouchstart' in window)) inp.focus(); }
    onTimer();
  }
  function next() { flushSave(); if (run.idx < (run.quiz.questions || []).length - 1) { run.idx++; renderRun(); } else confirmSubmit(); }
  async function confirmSubmit() {
    flushSave();
    const qs = run.quiz.questions || [];
    const left = qs.length - countAnswered(run.quiz, run.answers);
    if (left > 0 && !(await confirmDialog(`Без ответа ${left} ${plural(left, 'вопрос', 'вопроса', 'вопросов')}. Завершить тест?`, { ok: 'Завершить' }))) return;
    submit();
  }
  function submit(reason) {
    if (!run || run.submitted) return;
    clearTimeout(run.saveT);
    run.saveFn = null;
    run.submitted = true;
    const g = grade(run.quiz, run.answers);
    run.result = g;
    const clean = {};
    (run.quiz.questions || []).forEach(q => { if (hasAnswer(q, run.answers[q.id])) clean[q.id] = run.answers[q.id]; });
    DB.update(run.path, { answers: Object.keys(clean).length ? clean : null, answered: Object.keys(clean).length, submitted: true, submittedAt: DB.now(), score: g.score, total: g.total });
    if (reason) toast(reason, 'info', 4500);
    run.minimized = false;
    if (!run.overlay) buildOverlay(); else renderRun();
    updatePill();
  }
  function resultCard() {
    const quiz = run.quiz, g = run.result || grade(quiz, run.answers), qs = quiz.questions || [];
    const show = quiz.showResults !== false;
    const pct = qs.length ? Math.round(g.score / qs.length * 100) : 0;
    return h('div', { class: 'quiz-card result' },
      h('div', { class: 'result-icon' }, icon(show ? 'award' : 'check', 36)),
      h('h2', null, show ? 'Тест завершён!' : 'Ответы отправлены'),
      show ? h('div', { class: 'result-score' }, h('b', null, g.score), ` из ${qs.length}`, h('span', { class: 'muted' }, ` · ${pct}%`))
        : h('p', { class: 'muted' }, 'Учитель увидит результаты и обсудит их на уроке.'),
      show ? h('div', { class: 'result-list' }, qs.map((q, i) => h('div', { class: 'result-row' },
        h('span', { class: 'ans-mark ' + (g.per[q.id] ? 'good' : 'bad') }, g.per[q.id] ? '✓' : '✗'),
        h('div', null, h('div', null, `${i + 1}. ${q.text}`),
          h('small', { class: 'muted' }, 'Ваш ответ: ', answerText(q, run.answers[q.id])),
          !g.per[q.id] ? h('small', { class: 'right-ans' }, 'Правильно: ', correctText(q)) : null)))) : null,
      h('button', { class: 'btn primary', onclick: () => { run.minimized = true; renderRun(); updatePill(); } }, 'Вернуться к доске'));
  }
  function updatePill() {
    if (!pill) {
      pill = h('button', { class: 'quiz-pill hidden', onclick: () => { if (!run) return; run.minimized = false; if (!run.overlay) buildOverlay(); else renderRun(); updatePill(); } });
      document.body.append(pill);
    }
    const show = !!(run && run.minimized && !run.late);
    pill.classList.toggle('hidden', !show);
    document.body.classList.toggle('has-quiz-pill', show);
    if (!show) return;
    if (run.submitted) pill.replaceChildren(icon('award', 18), h('span', null, run.quiz.showResults !== false && run.result ? `Результат: ${run.result.score}/${run.result.total}` : 'Ответы отправлены'));
    else UI.fill(pill, icon('quiz', 18), h('span', null, 'Тест идёт'), run.quiz.timeLimit ? h('b', { 'data-qtimer': '' }, fmtTime((deadline() - DB.now()) / 1000)) : null, h('span', { class: 'pill-open' }, 'Открыть'));
  }
  function reset() { closeRun(); stopStats(); stats.qid = null; if (pill) { pill.remove(); pill = null; } document.body.classList.remove('has-quiz-pill'); }

  return { openBuilder, renderTeacherTests, renderStats, stopStats, setStatsQuiz, onQuizzes, tick, reset, grade, isCorrect };
})();
