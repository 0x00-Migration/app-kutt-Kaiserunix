const useragent = require("express-useragent").default;
const URL = require("node:url");

const { removeWww, getUseragentBrowser, getUseragentOS } = require("../utils");
const query = require("../queries");

module.exports = function ({ data }) {
  const tasks = [];

  tasks.push(query.link.incrementVisit({ id: data.link.id }));

  const userAgent = data.userAgent || data.headers?.["user-agent"] || "";
  const agent = useragent.parse(userAgent);
  const browser = getUseragentBrowser(agent);
  const os = getUseragentOS(agent);
  const referrer = data.referrer && removeWww(URL.parse(data.referrer).hostname);
  const country =
    (data.country && String(data.country).trim().slice(0, 2).toUpperCase()) ||
    "Local";

  tasks.push(
    query.visit.add({
      browser,
      country,
      os,
      link_id: data.link.id,
      user_id: data.link.user_id,
      referrer: (referrer && referrer.replace(/\./gi, "[dot]")) || "Direct",
    })
  );

  return Promise.all(tasks);
};
