/*
 * Настройки приложения «Классно».
 *
 * Режим работы выбирается автоматически:
 *   1. serverUrl задан            → сайт (например, на GitHub Pages) подключается к серверу «Классно» по этому адресу;
 *   2. заполнен блок firebase     → Firebase Realtime Database;
 *   3. сайт открыт с server.js    → сервер «Классно» (start.cmd / node server.js) — ничего настраивать не нужно;
 *   4. иначе                      → демо-режим: синхронизация только между вкладками одного браузера.
 *
 * Подробно — в README.md.
 */
window.KLASSNO_CONFIG = {
  // Адрес запущенного server.js, если сайт открывается с другого хостинга (например, GitHub Pages).
  // Пример: "https://klassno.example.ru/"
  serverUrl: "",

  firebase: {
    apiKey: "",
    authDomain: "",
    databaseURL: "",
    projectId: "",
    appId: ""
  },
  // Максимальный размер прикрепляемого к доске файла (не изображения), МБ
  maxFileMB: 2
};
