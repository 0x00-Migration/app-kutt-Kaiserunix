const m01 = require("../server/migrations/20200211220920_constraints");
const m02 = require("../server/migrations/20200510140704_domains");
const m03 = require("../server/migrations/20200718124944_description");
const m04 = require("../server/migrations/20200730203154_expire_in");
const m05 = require("../server/migrations/20200810195255_change_email");
const m06 = require("../server/migrations/20241103083933_user-roles");
const m07 = require("../server/migrations/20241223062111_indexes");
const m08 = require("../server/migrations/20241223103044_visits_user_id");
const m09 = require("../server/migrations/20241223155527_visits_user_id_index");
const m10 = require("../server/migrations/20250106070444_remove_cooldown");

const m11Studio = {
  async up(knex) {
    const hasBatches = await knex.schema.hasTable("link_rewrite_batches");
    if (!hasBatches) {
      await knex.schema.createTable("link_rewrite_batches", (table) => {
        table.increments("id").primary();
        table.string("batch_uuid", 64).notNullable().unique();
        table
          .integer("user_id")
          .unsigned()
          .notNullable()
          .references("id")
          .inTable("users")
          .onDelete("CASCADE");
        table.string("match_mode", 16).notNullable().defaultTo("prefix");
        table.string("find_prefix", 512).notNullable();
        table.string("replace_prefix", 512).notNullable();
        table.integer("affected_count").notNullable().defaultTo(0);
        table.text("snapshot_json").notNullable();
        table.dateTime("undone_at");
        table.dateTime("created_at").notNullable().defaultTo(knex.fn.now());
      });
      await knex.raw(
        "CREATE INDEX IF NOT EXISTS link_rewrite_batches_user_id_index ON link_rewrite_batches (user_id);"
      );
    }

    const hasHealth = await knex.schema.hasTable("link_health_checks");
    if (!hasHealth) {
      await knex.schema.createTable("link_health_checks", (table) => {
        table.increments("id").primary();
        table
          .integer("link_id")
          .unsigned()
          .notNullable()
          .unique()
          .references("id")
          .inTable("links")
          .onDelete("CASCADE");
        table
          .integer("user_id")
          .unsigned()
          .notNullable()
          .references("id")
          .inTable("users")
          .onDelete("CASCADE");
        table.string("status", 24).notNullable().defaultTo("unchecked");
        table.integer("http_status");
        table.integer("latency_ms");
        table.integer("redirect_hops").notNullable().defaultTo(0);
        table.string("final_url", 2040);
        table.string("error_message", 512);
        table.dateTime("checked_at").notNullable().defaultTo(knex.fn.now());
      });
      await knex.raw(
        "CREATE INDEX IF NOT EXISTS link_health_checks_user_id_index ON link_health_checks (user_id);"
      );
    }

    // Enforce unique short link slugs per domain (including NULL default domain)
    await knex.raw(
      "CREATE UNIQUE INDEX IF NOT EXISTS links_default_domain_address_unique ON links (address) WHERE domain_id IS NULL;"
    );
    await knex.raw(
      "CREATE UNIQUE INDEX IF NOT EXISTS links_custom_domain_address_unique ON links (domain_id, address) WHERE domain_id IS NOT NULL;"
    );
  },
  async down(knex) {
    await knex.schema.dropTableIfExists("link_health_checks");
    await knex.schema.dropTableIfExists("link_rewrite_batches");
  },
};

const MIGRATIONS = {
  "20200211220920_constraints.js": m01,
  "20200510140704_domains.js": m02,
  "20200718124944_description.js": m03,
  "20200730203154_expire_in.js": m04,
  "20200810195255_change_email.js": m05,
  "20241103083933_user-roles.js": m06,
  "20241223062111_indexes.js": m07,
  "20241223103044_visits_user_id.js": m08,
  "20241223155527_visits_user_id_index.js": m09,
  "20250106070444_remove_cooldown.js": m10,
  "20261203000001_kutt_studio.js": m11Studio,
};

const migrationSource = {
  async getMigrations() {
    return Object.keys(MIGRATIONS).sort();
  },
  getMigrationName(migration) {
    return migration;
  },
  async getMigration(migration) {
    return MIGRATIONS[migration];
  },
};

async function runMigrations(knex) {
  await knex.migrate.latest({ migrationSource });
}

module.exports = {
  migrationSource,
  runMigrations,
};
