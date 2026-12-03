// Dopame OS local desktop build runs with SQLite directly (REDIS_ENABLED=false).
// Keep exported key/remove helpers as safe no-ops for upstream query compatibility.
const key = {
  link: (address, domain_id) => `l:${address}:${domain_id || ""}`,
  domain: (address) => `d:${address}`,
  stats: (link_id) => `s:${link_id}`,
  host: (address) => `h:${address}`,
  user: (idOrKey) => `u:${idOrKey}`,
};

const remove = {
  domain: () => Promise.resolve(),
  host: () => Promise.resolve(),
  link: () => Promise.resolve(),
  user: () => Promise.resolve(),
};

module.exports = {
  client: null,
  key,
  remove,
};
