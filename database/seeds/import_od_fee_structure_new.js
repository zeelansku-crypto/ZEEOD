/**
 * Populate od_fee_structure_new from the approved Convocation Fee Structure (1983–2026)
 * for Regular mode (UG, PG, BED, MPHIL, PHD, BTECH) and copy active Distance mode
 * records from od_fee_structure without modifying od_fee_structure.
 */
require('dotenv').config();
const { pool, withTransaction } = require('../../config/db');

// Exact 44 records from Convocation Fee Structure worksheet (1983–2026)
const REGULAR_CONVOCATION_FEES = [
  [1, 1983, 11000], [2, 1984, 10800], [3, 1985, 10600], [4, 1986, 10400],
  [5, 1987, 10200], [6, 1988, 10000], [7, 1989, 9800], [8, 1990, 9600],
  [9, 1991, 9400], [10, 1992, 9200], [11, 1993, 9000], [12, 1994, 8800],
  [13, 1995, 8600], [14, 1996, 8400], [15, 1997, 8200], [16, 1998, 8000],
  [17, 1999, 7800], [18, 2000, 7600], [19, 2001, 7400], [20, 2002, 7200],
  [21, 2003, 7000], [22, 2004, 6800], [23, 2005, 6600], [24, 2006, 6400],
  [25, 2007, 6200], [26, 2008, 6000], [27, 2009, 5800], [28, 2010, 5600],
  [29, 2011, 5400], [30, 2012, 5200], [31, 2013, 5000], [32, 2014, 4800],
  [33, 2015, 4600], [34, 2016, 4400], [35, 2017, 4200], [36, 2018, 4000],
  [37, 2019, 3800], [38, 2020, 3600], [39, 2021, 3400], [40, 2022, 3200],
  [41, 2023, 3000], [42, 2024, 2000], [43, 2025, 2000], [44, 2026, 2000]
];

const REGULAR_COURSE_GROUPS = ['UG', 'PG', 'BED', 'MPHIL', 'PHD', 'BTECH'];

async function seedOdFeeStructureNew() {
  return withTransaction(async (conn) => {
    const [modes] = await conn.query('SELECT id, mode_name FROM modes_of_study');
    const modeMap = {};
    for (const m of modes) {
      modeMap[String(m.mode_name || '').trim().toLowerCase()] = m;
    }

    const regularMode = modeMap.regular;
    const distanceMode = modeMap.distance;
    if (!regularMode || !distanceMode) {
      throw new Error('Regular and/or Distance modes not found in modes_of_study.');
    }

    // 1. Insert/upsert Regular mode fees for all 6 course groups (1983–2026)
    let regularCount = 0;
    for (const courseGroup of REGULAR_COURSE_GROUPS) {
      for (const [slno, year, fee] of REGULAR_CONVOCATION_FEES) {
        await conn.query(
          `INSERT INTO od_fee_structure_new
            (slno, mode_id, Mode_of_study, Course_group, Passed_year, OD_FEE, is_active, source_tag)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'CONVOCATION_FEE_IMPORT')
           ON DUPLICATE KEY UPDATE
            OD_FEE = VALUES(OD_FEE),
            is_active = 1`,
          [slno, regularMode.id, regularMode.mode_name, courseGroup, year, fee]
        );
        regularCount++;
      }
    }

    // 2. Copy existing Distance mode fee records from od_fee_structure (read-only)
    const [distanceRows] = await conn.query(
      `SELECT slno, mode_id, mode_of_study, course_group, passed_year, od_fee, is_active
       FROM od_fee_structure
       WHERE TRIM(LOWER(mode_of_study)) = 'distance' AND is_active = 1
       ORDER BY id ASC`
    );

    let distanceCount = 0;
    for (const r of distanceRows) {
      await conn.query(
        `INSERT INTO od_fee_structure_new
          (slno, mode_id, Mode_of_study, Course_group, Passed_year, OD_FEE, is_active, source_tag)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'COPIED_FROM_OLD_FEE')
         ON DUPLICATE KEY UPDATE
          OD_FEE = VALUES(OD_FEE),
          is_active = VALUES(is_active)`,
        [
          r.slno,
          distanceMode.id,
          distanceMode.mode_name,
          String(r.course_group || '').trim().toUpperCase(),
          Number(r.passed_year),
          Number(r.od_fee),
          r.is_active ? 1 : 0
        ]
      );
      distanceCount++;
    }

    const [[totalRow]] = await conn.query('SELECT COUNT(*) AS cnt FROM od_fee_structure_new');
    const [[oldRow]] = await conn.query('SELECT COUNT(*) AS cnt FROM od_fee_structure');
    return {
      regularInserted: regularCount,
      distanceCopied: distanceCount,
      totalNewRows: totalRow.cnt,
      oldTableRowsPreserved: oldRow.cnt
    };
  });
}

if (require.main === module) {
  seedOdFeeStructureNew()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Seed od_fee_structure_new] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { seedOdFeeStructureNew };
