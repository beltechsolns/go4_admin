import { pool } from './src/config/db.js';

try {
  const result = await pool.query(`
    SELECT
      current_database() AS database_name,
      current_schema() AS schema_name,
      to_regclass('public.admins') AS admins_table
  `);

  console.table(result.rows);
} catch (error) {
  console.error('Database check failed:', error.message);
} finally {
  await pool.end();
}
