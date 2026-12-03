async function up(knex) {
  const columns = ["cooldowns", "cooldown", "malicious_attempts"];
  for (const col of columns) {
    const exists = await knex.schema.hasColumn("users", col);
    if (!exists) continue;
    if (knex.isSQLite) {
      // Use native SQLite 3.35+ ALTER TABLE DROP COLUMN so Knex never rebuilds
      // the users table (which would trigger ON DELETE CASCADE on links & visits).
      await knex.raw(`ALTER TABLE \`users\` DROP COLUMN \`${col}\`;`);
    } else {
      await knex.schema.alterTable("users", (table) => {
        table.dropColumn(col);
      });
    }
  }
}

async function down() {}

module.exports = {
  up,
  down,
};
