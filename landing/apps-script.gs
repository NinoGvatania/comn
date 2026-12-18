// Приёмник заявок с лендинга Comn Course.
// Вставьте этот код в таблицу: Расширения → Apps Script, затем
// Развернуть → Новое развертывание → Веб-приложение,
// «Выполнять от имени»: Я, «У кого есть доступ»: Все.
// Полученный URL (…/exec) вставьте в ENDPOINT в index.html.

const SHEETS = {
  client:   ["ts", "vuz", "subject", "need", "when", "budget", "details", "contact", "utm_source", "utm_medium", "utm_campaign", "utm_content", "ref", "page"],
  executor: ["ts", "vuz", "course", "subjects", "help", "pay", "contact", "utm_source", "utm_medium", "utm_campaign", "utm_content", "ref", "page"],
};
const NAMES = { client: "Заказчики", executor: "Исполнители" };

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const data = JSON.parse(e.postData.contents);
    const kind = data.kind === "executor" ? "executor" : "client";
    const cols = SHEETS[kind];
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName(NAMES[kind]);
    if (!sh) {
      sh = ss.insertSheet(NAMES[kind]);
      sh.appendRow(cols);
      sh.setFrozenRows(1);
    }
    // Обрезаем длину полей, чтобы спам не раздувал таблицу
    sh.appendRow(cols.map(c => String(data[c] || "").slice(0, 1000)));
    return ContentService.createTextOutput("ok");
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return ContentService.createTextOutput("Comn Course lead endpoint: ok");
}
