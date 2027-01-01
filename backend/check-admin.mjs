import { query, pool } from './src/config/db.js';

try {
  const { rows } = await query(`
    SELECT id, full_name, email, role, is_active,
           CASE WHEN password_hash IS NOT NULL
                THEN 'HASH_EXISTS'
                ELSE 'NO_HASH'
           END AS password_status
    FROM admins
  `);

  console.table(rows);
} catch (error) {
  console.error(error.message);
} finally {
  await pool.end();
}