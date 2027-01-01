/**
 * Backup student_applications and import:
 *  1. COLLEGE_LIST_REGULAR_DISTANCE.xlsx (Worksheet: 'REGULAR_DISTANCE COLLEGE LIST') -> college_master
 *  2. PASSING_DETAILS.xlsx (Worksheet: 'Sheet1') -> passing_detail_options
 */
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
require('dotenv').config();
const { pool, withTransaction } = require('../../config/db');

function cellToString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    if (val.error) return String(val.error);
    if (val.richText) return val.richText.map((r) => r.text).join('');
    if (val.result !== undefined) return String(val.result);
  }
  return String(val);
}

async function importCollegesAndPassingOptions() {
  // 1. Backup existing student_applications before any changes
  const [existingApps] = await pool.query('SELECT * FROM student_applications ORDER BY id ASC');
  const backupDir = path.join(__dirname, '../backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupDir, `student_applications_backup_${ts}.json`);
  fs.writeFileSync(
    backupFile,
    JSON.stringify({ backedUpAt: new Date().toISOString(), count: existingApps.length, rows: existingApps }, null, 2)
  );

  // 2. Parse COLLEGE_LIST_REGULAR_DISTANCE.xlsx
  const collegeExcel = path.join(__dirname, '../../COLLEGE_LIST_REGULAR_DISTANCE.xlsx');
  if (!fs.existsSync(collegeExcel)) throw new Error(`Missing Excel file: ${collegeExcel}`);

  const wbCol = new ExcelJS.Workbook();
  await wbCol.xlsx.readFile(collegeExcel);
  const wsCol = wbCol.worksheets.find(
    (s) => s.name.trim().toLowerCase() === 'regular_distance college list'
  );
  if (!wsCol) throw new Error('Worksheet "REGULAR_DISTANCE COLLEGE LIST" not found.');

  const colleges = [];
  const skippedColleges = [];
  const seenColKeys = new Set();
  let totalCollegeExcelRows = 0;

  wsCol.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const rawSlno = cellToString(row.getCell(1).value).trim();
    const rawMode = cellToString(row.getCell(2).value).trim().toUpperCase();
    const code = cellToString(row.getCell(3).value).trim();
    const name = cellToString(row.getCell(4).value).trim();

    if (!rawMode && !code && !name) return;
    totalCollegeExcelRows++;

    if (!['REGULAR', 'DISTANCE'].includes(rawMode)) {
      skippedColleges.push({ rowNumber, slno: rawSlno, code, name, reason: `Invalid MODE_OF_STUDY: "${rawMode}"` });
      return;
    }
    if (!code || !name || /^#(N\/A|REF!|VALUE!|NAME\?|DIV\/0!)$/i.test(name)) {
      skippedColleges.push({ rowNumber, slno: rawSlno, mode: rawMode, code, name, reason: 'Missing or invalid (#N/A) college code/name' });
      return;
    }

    const key = `${rawMode}||${code}`;
    if (seenColKeys.has(key)) {
      skippedColleges.push({ rowNumber, slno: rawSlno, mode: rawMode, code, name, reason: 'Duplicate (MODE_OF_STUDY, COLLEGE_CODE)' });
      return;
    }
    seenColKeys.add(key);

    colleges.push({
      SLNO: /^\d+$/.test(rawSlno) ? Number(rawSlno) : null,
      MODE_OF_STUDY: rawMode,
      COLLEGE_CODE: code,
      COLLEGE_NAME: name
    });
  });

  // 3. Parse PASSING_DETAILS.xlsx
  const passingExcel = path.join(__dirname, '../../PASSING_DETAILS.xlsx');
  if (!fs.existsSync(passingExcel)) throw new Error(`Missing Excel file: ${passingExcel}`);

  const wbPass = new ExcelJS.Workbook();
  await wbPass.xlsx.readFile(passingExcel);
  const wsPass = wbPass.worksheets[0];

  const passingOptions = { CLASS: [], PASS_MONTH: [], PASS_YEAR: [], GRADE: [] };
  const seenPass = { CLASS: new Set(), PASS_MONTH: new Set(), PASS_YEAR: new Set(), GRADE: new Set() };

  wsPass.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const cols = [
      ['CLASS', cellToString(row.getCell(1).value).trim()],
      ['PASS_MONTH', cellToString(row.getCell(2).value).trim()],
      ['PASS_YEAR', cellToString(row.getCell(3).value).trim()],
      ['GRADE', cellToString(row.getCell(4).value).trim()]
    ];
    for (const [type, val] of cols) {
      if (val && !seenPass[type].has(val)) {
        seenPass[type].add(val);
        passingOptions[type].push(val);
      }
    }
  });

  // 4. Transactional import into college_master and passing_detail_options
  await withTransaction(async (conn) => {
    for (const c of colleges) {
      await conn.query(
        `INSERT INTO college_master (SLNO, MODE_OF_STUDY, COLLEGE_CODE, COLLEGE_NAME, is_active)
         VALUES (?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           SLNO = VALUES(SLNO),
           COLLEGE_NAME = VALUES(COLLEGE_NAME),
           is_active = 1`,
        [c.SLNO, c.MODE_OF_STUDY, c.COLLEGE_CODE, c.COLLEGE_NAME]
      );
    }

    for (const [type, values] of Object.entries(passingOptions)) {
      let sortOrder = 1;
      for (const val of values) {
        await conn.query(
          `INSERT INTO passing_detail_options (option_type, option_value, sort_order, is_active)
           VALUES (?, ?, ?, 1)
           ON DUPLICATE KEY UPDATE
             sort_order = VALUES(sort_order),
             is_active = 1`,
          [type, val, sortOrder++]
        );
      }
    }
  });

  const [[regCnt]] = await pool.query("SELECT COUNT(*) AS cnt FROM college_master WHERE MODE_OF_STUDY = 'REGULAR'");
  const [[distCnt]] = await pool.query("SELECT COUNT(*) AS cnt FROM college_master WHERE MODE_OF_STUDY = 'DISTANCE'");
  const [passSummary] = await pool.query(
    'SELECT option_type, COUNT(*) AS cnt FROM passing_detail_options WHERE is_active = 1 GROUP BY option_type ORDER BY option_type'
  );

  return {
    backupFile,
    existingApplicationsPreserved: existingApps.length,
    totalCollegeExcelRows,
    collegesImported: regCnt.cnt + distCnt.cnt,
    regularColleges: regCnt.cnt,
    distanceColleges: distCnt.cnt,
    skippedColleges,
    passingOptions: passSummary
  };
}

if (require.main === module) {
  importCollegesAndPassingOptions()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Import Colleges & Passing Options] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { importCollegesAndPassingOptions };
