const makeKnex = require("knex/lib/knex-builder/make-knex");

const Client_BunSQLite3 = require("../acde-backend/knex-bun-sqlite");
const env = require("./env");

const db = makeKnex(
  new Client_BunSQLite3({
    client: Client_BunSQLite3,
    connection: {
      filename: env.DB_FILENAME,
    },
    pool: {
      min: 1,
      max: 1,
    },
    useNullAsDefault: true,
  })
);

db.isPostgres = false;
db.isSQLite = true;
db.isMySQL = false;
db.compatibleILIKE = "andWhereLike";

module.exports = db;
