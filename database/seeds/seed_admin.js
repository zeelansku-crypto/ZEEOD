/**
 * Seed the Single Authorized University Administrator Account
 * No public admin registration is allowed in the portal.
 */
const bcrypt = require('bcryptjs');
require('dotenv').config();
const { pool } = require('../../config/db');

async function seedAdmin() {
  const username = (process.env.ADMIN_USERNAME || 'sku_admin').trim();
  const email = (process.env.ADMIN_EMAIL || 'odadmin@skuniversity.ac.in').trim().toLowerCase();
  const fullName = (process.env.ADMIN_FULL_NAME || 'Controller of Examinations, SKU').trim();
  const password = (process.env.ADMIN_INITIAL_PASSWORD || 'SkuAdmin@2026').trim();

  const passwordHash = await bcrypt.hash(password, 12);

  const [existing] = await pool.query('SELECT id, username, email FROM admin_users LIMIT 1');
  if (existing.length > 0) {
    await pool.query(
      `UPDATE admin_users
       SET username = ?, email = ?, full_name = ?, password_hash = ?, is_active = 1
       WHERE id = ?`,
      [username, email, fullName, passwordHash, existing[0].id]
    );
    console.log(`[Seed Admin] Synced Authorized University Administrator credentials: ${username} (${email})`);
    return;
  }

  await pool.query(
    `INSERT INTO admin_users (username, email, full_name, password_hash, role, is_active)
     VALUES (?, ?, ?, ?, 'UNIVERSITY_ADMIN', 1)`,
    [username, email, fullName, passwordHash]
  );

  console.log(`[Seed Admin] Created University Administrator: ${username} (${email})`);
}

if (require.main === module) {
  seedAdmin()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Seed Admin] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { seedAdmin };
