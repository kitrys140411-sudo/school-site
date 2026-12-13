/* seed.js — пример урока «Теорема Пифагора» (доска + тест) для быстрого старта и демонстрации */
window.Seed = (function () {
  'use strict';
  const A = '#5B4FD6', INK = '#1F1D2B', GRAY = '#6B6B7B';

  const practice = [
    'Практика · Теорема Пифагора', '',
    '1. Катеты прямоугольного треугольника равны 6 и 8. Найдите гипотенузу.',
    '2. Гипотенуза равна 13, один из катетов — 5. Найдите второй катет.',
    '3. Найдите диагональ прямоугольника со сторонами 9 и 12.',
    '4. Лестница длиной 5 м приставлена к стене, её нижний конец отстоит от стены на 3 м. На какой высоте верхний конец?',
    '5. Является ли треугольник со сторонами 7, 24, 25 прямоугольным? Объясните.',
    '6. Найдите сторону квадрата, диагональ которого равна 10.',
  ].join('\n');

  function elements(uid) {
    let t = DB.now();
    const list = [
      { type: 'text', x: 40, y: 10, text: '— УРОК 04 · ГЕОМЕТРИЯ', size: 13, bold: true, color: A },
      { type: 'text', x: 40, y: 36, text: 'Теорема Пифагора', size: 40, bold: true, color: INK },
      { type: 'text', x: 40, y: 98, text: 'Разберём, как связаны стороны прямоугольного треугольника.', size: 17, color: GRAY },
      { type: 'shape', kind: 'rtriangle', x1: 90, y1: 200, x2: 380, y2: 390, color: A, w: 2.5, fill: true },
      { type: 'text', x: 70, y: 172, text: 'A', size: 16, color: INK },
      { type: 'text', x: 70, y: 396, text: 'C', size: 16, color: INK },
      { type: 'text', x: 388, y: 396, text: 'B', size: 16, color: INK },
      { type: 'text', x: 56, y: 282, text: '3', size: 20, color: INK },
      { type: 'text', x: 228, y: 404, text: '4', size: 20, color: INK },
      { type: 'text', x: 250, y: 262, text: 'c = ?', size: 20, color: A },
      { type: 'note', x: 560, y: 170, w: 320, h: 190, color: '#FFF6D9', text: '## Запомнить\n# a² + b² = c²\nКвадрат гипотенузы равен сумме квадратов катетов.\n\n> Только для прямоугольного треугольника.' },
      { type: 'text', x: 84, y: 456, text: '3² + 4² = c² → c = 5', size: 28, color: INK },
      { type: 'text', x: 86, y: 498, text: 'Два катета известны — найдём гипотенузу.', size: 14, color: GRAY },
      { type: 'file', x: 560, y: 420, w: 320, h: 72, name: 'Практика · Теорема Пифагора.txt', size: new Blob([practice]).size, mime: 'text/plain', data: 'data:text/plain;charset=utf-8,' + encodeURIComponent(practice) },
    ];
    const map = {};
    list.forEach(el => {
      const id = DB.key();
      map[id] = Object.assign(el, { by: uid, ts: t++, v: DB.key() });
    });
    return map;
  }

  function quiz() {
    const q = (type, text, options, correct, answers) => ({ id: 'q' + DB.key(), type, text, options: options || [], correct: correct || [], answers: answers || [] });
    return {
      id: DB.key(), title: 'Теорема Пифагора', timeLimit: 300, showResults: true, status: 'draft', createdAt: DB.now(),
      questions: [
        q('single', 'Катеты прямоугольного треугольника равны 6 и 8. Чему равна гипотенуза?', ['10', '14', '12', '48'], [0]),
        q('multi', 'Какие тройки чисел могут быть сторонами прямоугольного треугольника?', ['3, 4, 5', '5, 12, 13', '2, 3, 4', '6, 8, 10'], [0, 1, 3]),
        q('text', 'Гипотенуза равна 13, один катет равен 5. Найдите второй катет.', [], [], ['12']),
        q('single', 'Теорема Пифагора верна для…', ['любого треугольника', 'только прямоугольного треугольника', 'только равностороннего треугольника'], [1]),
        q('text', 'Как называется сторона, лежащая напротив прямого угла?', [], [], ['гипотенуза']),
      ],
    };
  }

  async function apply(code, boardId, uid) {
    await DB.set(`sessions/${code}/elements/${boardId}`, elements(uid));
    const qz = quiz();
    await DB.set(`sessions/${code}/quizzes/${qz.id}`, qz);
  }

  return { apply, quiz, elements };
})();
