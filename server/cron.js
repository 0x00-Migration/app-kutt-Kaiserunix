const query = require("./queries");
const utils = require("./utils");

let timer = null;

function startCron() {
  if (timer) return timer;
  timer = setInterval(function () {
    query.link
      .batchRemove({ expire_in: ["<", utils.dateToUTC(new Date())] })
      .catch((err) => {
        console.error("Expired link cleanup error:", err?.message || err);
      });
  }, 30_000);
  if (typeof timer.unref === "function") {
    timer.unref();
  }
  return timer;
}

function stopCron() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  startCron,
  stopCron,
};
