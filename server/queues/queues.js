const visitProcessor = require("./visit");

// Run visit tracking in-process and return a promise so callers can await
// deterministic SQLite persistence before sending redirect responses.
const visit = {
  add(data) {
    return visitProcessor({ data }).catch(function (error) {
      console.error("Add visit error:", error);
    });
  },
};

module.exports = {
  visit,
};
