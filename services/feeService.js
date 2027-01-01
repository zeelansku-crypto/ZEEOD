/**
 * Authoritative OD Fee Calculation Engine (Data Source: od_fee_structure_new)
 *  - Retrieves fee directly from od_fee_structure_new by (Mode_of_study, Course_group, Passed_year).
 *  - Course_group maps directly from course_master.course_code (UG, PG, BED, MPHIL, PHD, BTECH).
 *  - Missing fee: returns exact University warning message, never 0, never falls back to another course/year.
 */
const { pool } = require('../config/db');

const VALID_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const MISSING_FEE_MESSAGE =
  'OD fee structure is not configured for the selected Mode of Study, Course and Year of Passing. Please contact the University Administration.';

/**
 * Return active Modes of Study and their supported Courses from MySQL `course_master`.
 */
async function getModesAndCourses() {
  const [modes] = await pool.query(
    `SELECT id, mode_name FROM modes_of_study WHERE is_active = 1 ORDER BY id ASC`
  );

  const [courseMaster] = await pool.query(
    `SELECT id, slno, course_code, course_name, Degree, Degree_name, group_combination
     FROM course_master
     WHERE is_active = 1
     ORDER BY slno ASC, id ASC`
  );

  const [distinctMasterCourses] = await pool.query(
    `SELECT TRIM(course_code) AS course_code
     FROM course_master
     WHERE is_active = 1
       AND course_code IS NOT NULL
       AND TRIM(course_code) <> ''
     GROUP BY TRIM(course_code)
     ORDER BY MIN(slno) ASC, MIN(id) ASC`
  );

  // Determine which course_master codes have active Distance fee configurations in od_fee_structure_new
  const [distanceFeeGroups] = await pool.query(
    `SELECT DISTINCT UPPER(TRIM(Course_group)) AS course_group
     FROM od_fee_structure_new
     WHERE TRIM(LOWER(Mode_of_study)) = 'distance' AND is_active = 1`
  );
  const distanceGroupSet = new Set(distanceFeeGroups.map((r) => r.course_group));

  // Build mode-wise course list exclusively from course_master.course_code
  const courses = [];
  for (const mode of modes) {
    const isRegular = String(mode.mode_name || '').trim().toLowerCase() === 'regular';
    for (const c of distinctMasterCourses) {
      const upperCode = String(c.course_code || '').trim().toUpperCase();
      if (!isRegular && distanceGroupSet.size > 0 && !distanceGroupSet.has(upperCode)) {
        continue;
      }
      courses.push({
        mode_id: mode.id,
        mode_name: mode.mode_name,
        course_code: c.course_code,
        course_label: c.course_code,
        fee_schedule_group: upperCode
      });
    }
  }

  // Fetch college_master (Regular & Distance) and passing_detail_options
  let colleges = [];
  let passingOptions = { classes: [], months: [], years: [], grades: [] };
  try {
    const [colRows] = await pool.query(
      `SELECT SLNO, MODE_OF_STUDY, COLLEGE_CODE, COLLEGE_NAME
       FROM college_master
       WHERE is_active = 1
       ORDER BY MODE_OF_STUDY ASC, SLNO ASC, id ASC`
    );
    colleges = colRows;
  } catch (_err) {
    colleges = [];
  }

  try {
    const [passRows] = await pool.query(
      `SELECT option_type, option_value
       FROM passing_detail_options
       WHERE is_active = 1
       ORDER BY option_type ASC, sort_order ASC, id ASC`
    );
    for (const row of passRows) {
      if (row.option_type === 'CLASS') passingOptions.classes.push(row.option_value);
      else if (row.option_type === 'PASS_MONTH') passingOptions.months.push(row.option_value);
      else if (row.option_type === 'PASS_YEAR') passingOptions.years.push(row.option_value);
      else if (row.option_type === 'GRADE') passingOptions.grades.push(row.option_value);
    }
  } catch (_err) {
    passingOptions = { classes: [], months: [], years: [], grades: [] };
  }

  // Also fetch configurable year bounds from university_settings
  const [settingsRows] = await pool.query(
    `SELECT setting_key, setting_value FROM university_settings
     WHERE setting_key IN ('allowed_passing_year_min', 'allowed_passing_year_max', 'require_aadhaar', 'require_signature', 'portal_accepting_applications')`
  );
  const settings = {};
  for (const row of settingsRows) {
    settings[row.setting_key] = row.setting_value;
  }

  return {
    modes,
    courses,
    regularCourses: distinctMasterCourses,
    courseMaster,
    colleges,
    passingOptions,
    months: VALID_MONTHS,
    yearMin: Number(settings.allowed_passing_year_min || 1980),
    yearMax: Number(settings.allowed_passing_year_max || 2026),
    requireAadhaar: settings.require_aadhaar === 'true',
    requireSignature: settings.require_signature === 'true',
    portalAcceptingApplications: settings.portal_accepting_applications !== 'false'
  };
}

/**
 * Calculate authoritative OD Fee from MySQL.
 * @param {{ modeOfStudy: string, course: string, monthPass?: string, yearPass: number|string }} params
 * @param {import('mysql2/promise').PoolConnection} [conn]
 */
async function calculateOdFee({ modeOfStudy, course, monthPass, yearPass }, conn = null) {
  const db = conn || pool;

  const cleanMode = String(modeOfStudy || '').trim();
  const cleanCourse = String(course || '').trim().toUpperCase();
  const numericYear = Number(yearPass);

  if (!cleanMode || !cleanCourse || !Number.isInteger(numericYear)) {
    return {
      found: false,
      statusCode: 400,
      message: 'Please select valid Mode of Study, Course, and Year of Passing.'
    };
  }

  if (monthPass) {
    const cleanMonth = String(monthPass).trim();
    const matchedMonth = VALID_MONTHS.find((m) => m.toLowerCase() === cleanMonth.toLowerCase());
    if (!matchedMonth) {
      return {
        found: false,
        statusCode: 400,
        message: 'Invalid Month of Passing. Please select a month from January to December.'
      };
    }
  }

  // 1. Validate Mode of Study against modes_of_study and Course against course_master
  const [modeRows] = await db.query(
    `SELECT id, mode_name
     FROM modes_of_study
     WHERE TRIM(LOWER(mode_name)) = LOWER(?)
       AND is_active = 1
     LIMIT 1`,
    [cleanMode]
  );

  if (modeRows.length === 0) {
    return {
      found: false,
      statusCode: 400,
      message: `Unsupported Mode of Study: ${cleanMode}. Please select a valid Mode of Study.`
    };
  }

  let [courseRows] = await db.query(
    `SELECT TRIM(course_code) AS course_code, MIN(TRIM(course_name)) AS course_label
     FROM course_master
     WHERE TRIM(UPPER(course_code)) = UPPER(?)
       AND is_active = 1
     GROUP BY TRIM(course_code)
     LIMIT 1`,
    [cleanCourse]
  );

  // Support BTECH if passed directly as Course_group when present in od_fee_structure_new
  if (courseRows.length === 0 && cleanCourse === 'BTECH') {
    const [btechCheck] = await db.query(
      `SELECT DISTINCT TRIM(Course_group) AS course_code
       FROM od_fee_structure_new
       WHERE TRIM(UPPER(Course_group)) = 'BTECH' AND is_active = 1
       LIMIT 1`
    );
    if (btechCheck.length > 0) {
      courseRows = [{ course_code: 'BTECH', course_label: 'BTECH' }];
    }
  }

  if (courseRows.length === 0) {
    return {
      found: false,
      statusCode: 400,
      message: `Unsupported combination: ${cleanMode} - ${cleanCourse}. Please select a valid Mode of Study and Course.`
    };
  }

  const courseMeta = {
    mode_name: modeRows[0].mode_name,
    course_code: courseRows[0].course_code,
    course_label: courseRows[0].course_label
  };
  const effectiveCourseGroup = String(courseMeta.course_code || '').trim().toUpperCase();

  // 2. Lookup exact active fee record in od_fee_structure_new by (Mode_of_study, Course_group, Passed_year)
  const [feeRows] = await db.query(
    `SELECT id, Mode_of_study, Course_group, Passed_year, OD_FEE
     FROM od_fee_structure_new
     WHERE TRIM(LOWER(Mode_of_study)) = LOWER(?)
       AND TRIM(UPPER(Course_group)) = UPPER(?)
       AND Passed_year = ?
       AND is_active = 1
     LIMIT 1`,
    [String(courseMeta.mode_name || '').trim(), effectiveCourseGroup, numericYear]
  );

  if (feeRows.length === 0) {
    return {
      found: false,
      statusCode: 404,
      message: MISSING_FEE_MESSAGE
    };
  }

  const feeRow = feeRows[0];
  const amount = Number(feeRow.OD_FEE);

  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      found: false,
      statusCode: 404,
      message: MISSING_FEE_MESSAGE
    };
  }

  return {
    found: true,
    feeStructureId: feeRow.id,
    modeOfStudy: courseMeta.mode_name,
    course: courseMeta.course_code,
    courseLabel: courseMeta.course_label,
    feeScheduleGroup: feeRow.Course_group,
    yearPass: numericYear,
    odFee: amount
  };
}

module.exports = {
  VALID_MONTHS,
  MISSING_FEE_MESSAGE,
  getModesAndCourses,
  calculateOdFee
};
