const fs = require("node:fs");
const path = require("node:path");
const defaults = require("lodash/defaults");
const map = require("lodash/map");

const Client = require("knex/lib/client");
const Raw = require("knex/lib/raw");
const Formatter = require("knex/lib/formatter");
const Transaction = require("knex/lib/dialects/sqlite3/execution/sqlite-transaction");
const SqliteQueryCompiler = require("knex/lib/dialects/sqlite3/query/sqlite-querycompiler");
const SchemaCompiler = require("knex/lib/dialects/sqlite3/schema/sqlite-compiler");
const ColumnCompiler = require("knex/lib/dialects/sqlite3/schema/sqlite-columncompiler");
const TableCompiler = require("knex/lib/dialects/sqlite3/schema/sqlite-tablecompiler");
const ViewCompiler = require("knex/lib/dialects/sqlite3/schema/sqlite-viewcompiler");
const SQLite3_DDL = require("knex/lib/dialects/sqlite3/schema/ddl");
const QueryBuilder = require("knex/lib/dialects/sqlite3/query/sqlite-querybuilder");

class Client_BunSQLite3 extends Client {
  constructor(config) {
    super(config);
  }

  _driver() {
    return require("bun:sqlite");
  }

  schemaCompiler() {
    return new SchemaCompiler(this, ...arguments);
  }

  transaction() {
    return new Transaction(this, ...arguments);
  }

  queryCompiler(builder, formatter) {
    return new SqliteQueryCompiler(this, builder, formatter);
  }

  queryBuilder() {
    return new QueryBuilder(this);
  }

  viewCompiler(builder, formatter) {
    return new ViewCompiler(this, builder, formatter);
  }

  columnCompiler() {
    return new ColumnCompiler(this, ...arguments);
  }

  tableCompiler() {
    return new TableCompiler(this, ...arguments);
  }

  ddl(compiler, pragma, connection) {
    return new SQLite3_DDL(this, compiler, pragma, connection);
  }

  wrapIdentifierImpl(value) {
    return value !== "*" ? `\`${value.replace(/`/g, "``")}\`` : "*";
  }

  async acquireRawConnection() {
    const filename = this.connectionSettings.filename || ":memory:";
    if (filename !== ":memory:") {
      fs.mkdirSync(path.dirname(filename), { recursive: true });
    }
    const { Database } = this.driver;
    const options = this.connectionSettings.options || {};
    const db = new Database(filename, {
      create: !options.readonly,
      readwrite: !options.readonly,
      readonly: !!options.readonly,
    });
    if (!options.readonly) {
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA synchronous = NORMAL;");
    }
    db.exec("PRAGMA busy_timeout = 5000;");
    db.exec("PRAGMA foreign_keys = ON;");
    return db;
  }

  async destroyRawConnection(connection) {
    if (!connection) return;
    try {
      connection.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Ignore checkpoint errors on read-only or in-memory databases
    }
    connection.close();
  }

  _formatBindings(bindings) {
    if (!bindings || bindings.length === 0) {
      return [];
    }
    return bindings.map((binding) => {
      if (binding === undefined || binding === null) {
        return null;
      }
      if (binding instanceof Date) {
        return binding.valueOf();
      }
      if (typeof binding === "boolean") {
        return binding ? 1 : 0;
      }
      if (typeof binding === "bigint") {
        return Number(binding);
      }
      if (Buffer.isBuffer(binding) || binding instanceof Uint8Array) {
        return binding;
      }
      if (typeof binding === "object") {
        return JSON.stringify(binding);
      }
      return binding;
    });
  }

  async _query(connection, obj) {
    if (!obj.sql) throw new Error("The query is empty");
    if (!connection) throw new Error("No connection provided");

    const statement = connection.prepare(obj.sql);
    const bindings = this._formatBindings(obj.bindings);
    try {
      const returnsRows =
        Array.isArray(statement.columnNames) && statement.columnNames.length > 0;

      if (returnsRows) {
        const rows = bindings.length > 0 ? statement.all(...bindings) : statement.all();
        obj.response = rows;
        obj.context = { lastID: 0, changes: rows.length };
        return obj;
      }

      const result = bindings.length > 0 ? statement.run(...bindings) : statement.run();
      const lastID =
        typeof result?.lastInsertRowid === "bigint"
          ? Number(result.lastInsertRowid)
          : Number(result?.lastInsertRowid ?? 0);
      const changes = Number(result?.changes ?? 0);

      obj.response = { lastInsertRowid: lastID, changes };
      obj.context = { lastID, changes };
      return obj;
    } finally {
      try {
        statement.finalize();
      } catch {
        // Statement may already be finalized
      }
    }
  }

  _stream(connection, obj, stream) {
    if (!obj.sql) throw new Error("The query is empty");

    const client = this;
    return new Promise(function (resolver, rejecter) {
      stream.on("error", rejecter);
      stream.on("end", resolver);

      return client
        ._query(connection, obj)
        .then((resObj) => resObj.response)
        .then((rows) => {
          if (Array.isArray(rows)) {
            rows.forEach((row) => stream.write(row));
          }
        })
        .catch(function (err) {
          stream.emit("error", err);
        })
        .then(function () {
          stream.end();
        });
    });
  }

  processResponse(obj, runner) {
    const ctx = obj.context;
    const { response, returning } = obj;
    if (obj.output) return obj.output.call(runner, response);
    switch (obj.method) {
      case "select":
        return response;
      case "first":
        return response[0];
      case "pluck":
        return map(response, obj.pluck);
      case "insert": {
        if (returning && response) {
          return response;
        }
        return [ctx.lastID];
      }
      case "update": {
        if (returning && response) {
          return response;
        }
        return ctx.changes;
      }
      case "del":
      case "counter":
        return ctx.changes;
      default:
        return response;
    }
  }

  poolDefaults() {
    return defaults({ min: 1, max: 1 }, super.poolDefaults());
  }

  formatter(builder) {
    return new Formatter(this, builder);
  }

  values(values, builder, formatter) {
    if (Array.isArray(values)) {
      if (Array.isArray(values[0])) {
        return `( values ${values
          .map(
            (value) =>
              `(${this.parameterize(value, undefined, builder, formatter)})`
          )
          .join(", ")})`;
      }
      return `(${this.parameterize(values, undefined, builder, formatter)})`;
    }

    if (values instanceof Raw) {
      return `(${this.parameter(values, builder, formatter)})`;
    }

    return this.parameter(values, builder, formatter);
  }
}

Object.assign(Client_BunSQLite3.prototype, {
  dialect: "sqlite3",
  driverName: "better-sqlite3",
});

module.exports = Client_BunSQLite3;
