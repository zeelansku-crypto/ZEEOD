/**
 * Import COURSE_MASTER.xlsx (Worksheet 'COURSE') into course_master table.
 * - Creates a JSON backup of the existing `courses` table before importing.
 * - Runs inside a single MySQL transaction.
 * - Skips header row and exact duplicate rows; preserves original values & special characters.
 */
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
require('dotenv').config();
const { pool, withTransaction } = require('../../config/db');

function cellToString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object' && val.richText) {
    return val.richText.map((r) => r.text).join('');
  }
  if (typeof val === 'object' && val.result !== undefined) {
    return String(val.result);
  }
  return String(val);
}

async function importCourseMaster(excelPath = path.join(__dirname, '../../COURSE_MASTER.xlsx')) {
  if (!fs.existsSync(excelPath)) {
    throw new Error(`Excel file not found at: ${excelPath}`);
  }

  // 1. Backup existing `courses` table to database/backups/
  const [existingCourses] = await pool.query('SELECT * FROM courses ORDER BY id ASC');
  const backupDir = path.join(__dirname, '../backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupDir, `courses_backup_${ts}.json`);
  fs.writeFileSync(backupFile, JSON.stringify({ backedUpAt: new Date().toISOString(), count: existingCourses.length, rows: existingCourses }, null, 2));

  // 2. Read COURSE_MASTER.xlsx -> worksheet 'COURSE' (case-insensitive match)
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(excelPath);
  const ws = wb.worksheets.find((s) => s.name.trim().toLowerCase() === 'course');
  if (!ws) {
    throw new Error('Worksheet "course" / "COURSE" not found in COURSE_MASTER.xlsx');
  }

  const parsedRows = [];
  const skipped = [];
  const seenKeys = new Set();
  let totalExcelDataRows = 0;

  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return; // Skip header row

    const rawSlno = cellToString(row.getCell(1).value).trim();
    const courseCode = cellToString(row.getCell(2).value).trim();
    const courseName = cellToString(row.getCell(3).value).trim();
    const degree = cellToString(row.getCell(4).value).trim();
    const degreeName = cellToString(row.getCell(5).value).trim();
    const groupCombination = cellToString(row.getCell(6).value).trim();

    if (!courseCode && !courseName && !degree && !degreeName && !groupCombination) {
      return; // Blank trailing row
    }

    totalExcelDataRows++;

    if (!courseCode || !courseName) {
      skipped.push({ rowNumber, slno: rawSlno, reason: 'Missing COURSE_CODE or COURSE name' });
      return;
    }

    const dedupKey = [courseCode, courseName, degree, degreeName, groupCombination].join('||');
    if (seenKeys.has(dedupKey)) {
      skipped.push({
        rowNumber,
        slno: rawSlno,
        courseCode,
        degree,
        degreeName,
        groupCombination,
        reason: 'Exact duplicate row in Excel'
      });
      return;
    }
    seenKeys.add(dedupKey);

    parsedRows.push({
      slno: /^\d+$/.test(rawSlno) ? Number(rawSlno) : null,
      course_code: courseCode,
      course_name: courseName,
      Degree: degree || null,
      Degree_name: degreeName || null,
      group_combination: groupCombination || null
    });
  });

  // 3. Transactional replace of course_master
  await withTransaction(async (conn) => {
    await conn.query('DELETE FROM course_master');
    for (const r of parsedRows) {
      await conn.query(
        `INSERT INTO course_master (slno, course_code, course_name, Degree, Degree_name, group_combination, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [r.slno, r.course_code, r.course_name, r.Degree, r.Degree_name, r.group_combination]
      );
    }
  });

  const [[cmCount]] = await pool.query('SELECT COUNT(*) AS cnt FROM course_master');
  const [[coursesAfter]] = await pool.query('SELECT COUNT(*) AS cnt FROM courses');
  const [[appsAfter]] = await pool.query('SELECT COUNT(*) AS cnt FROM student_applications');

  return {
    backupFile,
    originalCoursesCount: existingCourses.length,
    coursesCountAfter: coursesAfter.cnt,
    studentApplicationsCount: appsAfter.cnt,
    totalExcelDataRows,
    importedCount: cmCount.cnt,
    skipped
  };
}

if (require.main === module) {
  importCourseMaster()
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Import Course Master] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { importCourseMaster };
