/**
 * Student OD Application Service
 * - Generates unique Application ID (SKUOD2026XXXXXXXX)
 * - Validates all 40 Student_Details fields with conditional academic rules
 * - Calculates & snapshots OD_AMOUNT from MySQL (never trusts client fee)
 * - Enforces payment_locked = 1 immutability for student edits
 */
const crypto = require('crypto');
const validator = require('validator');
const { pool, withTransaction } = require('../config/db');
const { calculateOdFee, VALID_MONTHS } = require('./feeService');
const { encryptAadhaar, maskAadhaar } = require('../utils/crypto');
const { recordStatusHistory } = require('./auditService');

const ALLOWED_GENDERS = new Set(['Male', 'Female', 'Other']);
const ALLOWED_CATEGORIES = new Set(['OC', 'BC-A', 'BC-B', 'BC-C', 'BC-D', 'BC-E', 'SC', 'ST', 'EWS', 'Other']);
const ALLOWED_ATTENDANCE_MODES = new Set(['In-Person', 'In-Absentia']);
const IN_PERSON_ELIGIBLE_COURSES = new Set(['PG', 'MPHIL', 'PHD']);

function isInPersonEligible(modeOfStudy, course) {
  const mode = String(modeOfStudy || '').trim().toUpperCase();
  const crs = String(course || '').trim().toUpperCase();
  return mode === 'REGULAR' && IN_PERSON_ELIGIBLE_COURSES.has(crs);
}

function cleanStr(val, maxLen = 255) {
  if (val === null || val === undefined) return '';
  return String(val).trim().slice(0, maxLen);
}

async function getUniversityPolicy(connOrPool = pool) {
  const [rows] = await connOrPool.query(
    `SELECT setting_key, setting_value FROM university_settings`
  );
  const map = {};
  for (const r of rows) map[r.setting_key] = r.setting_value;
  return {
    requireAadhaar: map.require_aadhaar === 'true',
    requireSignature: map.require_signature === 'true',
    portalOpen: map.portal_accepting_applications !== 'false',
    yearPrefix: map.convocation_year_prefix || '2026'
  };
}

async function generateUniqueApplicationId(conn, yearPrefix = '2026') {
  for (let attempt = 0; attempt < 15; attempt++) {
    const rand8 = String(crypto.randomInt(10000000, 99999999));
    const candidate = `SKUOD${yearPrefix}${rand8}`;
    const [rows] = await conn.query(
      'SELECT id FROM student_applications WHERE application_id = ? LIMIT 1',
      [candidate]
    );
    if (rows.length === 0) return candidate;
  }
  throw new Error('Failed to generate a unique Application ID. Please retry.');
}

function validateApplicationPayload(body, policy, isDraft = false) {
  const errors = [];

  const MODE_OF_STUDY = cleanStr(body.MODE_OF_STUDY, 50);
  const COURSE = cleanStr(body.COURSE, 50).toUpperCase();
  const RAW_ATTENDANCE_MODE = cleanStr(body.Attendanc_Mode, 30);
  const Degree = cleanStr(body.Degree, 100);
  const Degree_name = cleanStr(body.Degree_name, 255);
  const group_combination = cleanStr(body.group_combination, 255);
  const MONTH_PASS = cleanStr(body.MONTH_PASS, 20);
  const YEAR_PASS = Number(body.YEAR_PASS);

  const student_htno = cleanStr(body.student_htno, 50).toUpperCase();
  const NAME = cleanStr(body.NAME, 150);
  const GENDER = cleanStr(body.GENDER, 20);
  const DOB = cleanStr(body.DOB, 20);
  const FATHER_NAME = cleanStr(body.FATHER_NAME, 150);
  const STUDENT_AADHAR_RAW = cleanStr(body.STUDENT_AADHAR, 20).replace(/\s+/g, '');
  const APAAR_ID_Number = cleanStr(body.APAAR_ID_Number, 50);
  const CATEGORY = cleanStr(body.CATEGORY, 50);
  const MOBILE = cleanStr(body.MOBILE, 15);
  const MAILID = cleanStr(body.MAILID, 150).toLowerCase();
  const POSTAL_ADDRESS = cleanStr(body.POSTAL_ADDRESS, 1000);
  const COLLEGE_CODE = cleanStr(body.COLLEGE_CODE, 30);
  const COLLEGE = cleanStr(body.COLLEGE, 200);
  const GROUPNAME = cleanStr(body.GROUPNAME, 150);
  const SECOND_LANGUAGE = cleanStr(body.SECOND_LANGUAGE, 100);
  const MEDIUM = cleanStr(body.MEDIUM, 50);

  const PART1_SUBJECTS = cleanStr(body.PART1_SUBJECTS, 255);
  const PART1_CLASS = cleanStr(body.PART1_CLASS, 50);
  const PART1_MONTH = cleanStr(body.PART1_MONTH, 20);
  const PART1_YEAR = cleanStr(body.PART1_YEAR, 10);
  const PART1_GRADE = cleanStr(body.PART1_GRADE, 30);

  const PART2_SUBJECTS = cleanStr(body.PART2_SUBJECTS, 255);
  const PART2_CLASS = cleanStr(body.PART2_CLASS, 50);
  const PART2_MONTH = cleanStr(body.PART2_MONTH, 20);
  const PART2_YEAR = cleanStr(body.PART2_YEAR, 10);
  const PART2_GRADE = cleanStr(body.PART2_GRADE, 30);

  const PART3_SUBJECTS = cleanStr(body.PART3_SUBJECTS, 255);
  const PART3_CLASS = cleanStr(body.PART3_CLASS, 50);
  const PART3_MONTH = cleanStr(body.PART3_MONTH, 20);
  const PART3_YEAR = cleanStr(body.PART3_YEAR, 10);
  const PART3_GRADE = cleanStr(body.PART3_GRADE, 30);

  const PART4_SUBJECTS = cleanStr(body.PART4_SUBJECTS, 255);
  const PART4_CLASS = cleanStr(body.PART4_CLASS, 50);
  const PART4_MONTH = cleanStr(body.PART4_MONTH, 20);
  const PART4_YEAR = cleanStr(body.PART4_YEAR, 10);
  const PART4_GRADE = cleanStr(body.PART4_GRADE, 30);

  const Remarks = cleanStr(body.Remarks, 500);

  // First 4 mandatory fields always validated
  if (!MODE_OF_STUDY) errors.push('Mode of Study is required.');
  if (!COURSE) errors.push('Course is required.');

  // Attendance Mode eligibility enforcement (Regular + PG/MPHIL/PHD => In-Person or In-Absentia; all others => In-Absentia)
  let Attendanc_Mode = 'In-Absentia';
  if (isInPersonEligible(MODE_OF_STUDY, COURSE)) {
    if (ALLOWED_ATTENDANCE_MODES.has(RAW_ATTENDANCE_MODE)) {
      Attendanc_Mode = RAW_ATTENDANCE_MODE;
    } else if (RAW_ATTENDANCE_MODE) {
      errors.push('Invalid Attendance Mode. Please select In-Person or In-Absentia.');
    } else if (!isDraft) {
      errors.push('Please select Attendance Mode (In-Person or In-Absentia).');
    }
  } else {
    Attendanc_Mode = 'In-Absentia';
  }

  const matchedMonth = VALID_MONTHS.find((m) => m.toLowerCase() === MONTH_PASS.toLowerCase());
  if (!matchedMonth) errors.push('Month of Passing must be January to December.');
  if (!Number.isInteger(YEAR_PASS) || YEAR_PASS < 1950 || YEAR_PASS > 2100) {
    errors.push('Valid Year of Passing is required.');
  }

  // Personal & academic fields
  if (!student_htno) errors.push('Student Hall Ticket Number is required.');
  if (!NAME || NAME.length < 2) errors.push('Student Name is required.');
  if (!ALLOWED_GENDERS.has(GENDER)) errors.push('Please select a valid Gender.');
  if (!DOB || !validator.isDate(DOB, { format: 'YYYY-MM-DD', strictMode: true })) {
    errors.push('Valid Date of Birth (YYYY-MM-DD) is required.');
  }
  if (!FATHER_NAME || FATHER_NAME.length < 2) errors.push("Father's Name is required.");

  if (STUDENT_AADHAR_RAW) {
    if (!/^\d{12}$/.test(STUDENT_AADHAR_RAW)) {
      errors.push('Aadhaar Number must be exactly 12 digits.');
    }
  } else if (policy.requireAadhaar && !isDraft) {
    errors.push('Aadhaar Number is required as per University policy.');
  }

  if (!ALLOWED_CATEGORIES.has(CATEGORY)) errors.push('Please select a valid Category.');
  if (!/^[6-9]\d{9}$/.test(MOBILE)) errors.push('Valid 10-digit Mobile Number is required.');
  if (!validator.isEmail(MAILID)) errors.push('Valid Email Address is required.');
  if (!POSTAL_ADDRESS || POSTAL_ADDRESS.length < 10) {
    errors.push('Complete Postal Address (at least 10 characters) is required.');
  }
  // College Studied and APAAR ID Number are optional.

  // Conditional academic validation:
  // Part 1 is required for all courses when submitting;
  // Part 2 & Part 3 are required for UG courses when submitting, optional for PG/BTECH/BED/MPHIL/PHD.
  if (!isDraft) {
    if (!PART1_CLASS || !PART1_MONTH || !PART1_YEAR) {
      errors.push('Part 1 Class, Month, and Year are required.');
    }
    if (COURSE === 'UG') {
      if (!PART2_CLASS || !PART2_MONTH || !PART2_YEAR) {
        errors.push('Part 2 Class, Month, and Year are required for UG courses.');
      }
      if (!PART3_CLASS || !PART3_MONTH || !PART3_YEAR) {
        errors.push('Part 3 Class, Month, and Year are required for UG courses.');
      }
    }
  }

  return {
    errors,
    data: {
      MODE_OF_STUDY,
      COURSE,
      Attendanc_Mode,
      Degree: Degree || null,
      Degree_name: Degree_name || null,
      group_combination: group_combination || null,
      student_htno,
      MONTH_PASS: matchedMonth || MONTH_PASS,
      YEAR_PASS,
      NAME,
      GENDER,
      DOB,
      FATHER_NAME,
      STUDENT_AADHAR_RAW,
      APAAR_ID_Number: APAAR_ID_Number || null,
      CATEGORY,
      MOBILE,
      MAILID,
      POSTAL_ADDRESS,
      COLLEGE_CODE: COLLEGE_CODE || null,
      COLLEGE: COLLEGE || null,
      GROUPNAME: GROUPNAME || null,
      SECOND_LANGUAGE: SECOND_LANGUAGE || null,
      MEDIUM: MEDIUM || null,
      PART1_SUBJECTS: PART1_SUBJECTS || null,
      PART1_CLASS: PART1_CLASS || null,
      PART1_MONTH: PART1_MONTH || null,
      PART1_YEAR: PART1_YEAR || null,
      PART1_GRADE: PART1_GRADE || null,
      PART2_SUBJECTS: PART2_SUBJECTS || null,
      PART2_CLASS: PART2_CLASS || null,
      PART2_MONTH: PART2_MONTH || null,
      PART2_YEAR: PART2_YEAR || null,
      PART2_GRADE: PART2_GRADE || null,
      PART3_SUBJECTS: PART3_SUBJECTS || null,
      PART3_CLASS: PART3_CLASS || null,
      PART3_MONTH: PART3_MONTH || null,
      PART3_YEAR: PART3_YEAR || null,
      PART3_GRADE: PART3_GRADE || null,
      PART4_SUBJECTS: PART4_SUBJECTS || null,
      PART4_CLASS: PART4_CLASS || null,
      PART4_MONTH: PART4_MONTH || null,
      PART4_YEAR: PART4_YEAR || null,
      PART4_GRADE: PART4_GRADE || null,
      Remarks: Remarks || null
    }
  };
}

/**
 * Validate Degree, Degree_name, and group_combination against course_master table.
 * Prevents submitting invalid combinations that do not exist in the database.
 */
async function validateCourseMasterSelection(conn, courseCode, degree, degreeName, groupCombination, isDraft = false) {
  const code = String(courseCode || '').trim().toUpperCase();
  if (!code) {
    return { valid: true, Degree: null, Degree_name: null, group_combination: null };
  }

  let [rows] = await conn.query(
    `SELECT Degree, Degree_name, group_combination
     FROM course_master
     WHERE is_active = 1 AND UPPER(TRIM(course_code)) = ?`,
    [code]
  );

  if (rows.length === 0) {
    [rows] = await conn.query(
      `SELECT Degree, Degree_name, group_combination
       FROM course_master
       WHERE is_active = 1 AND UPPER(TRIM(Degree)) = ?`,
      [code]
    );
  }

  if (rows.length === 0) {
    return {
      valid: true,
      Degree: degree || null,
      Degree_name: degreeName || null,
      group_combination: groupCombination || null
    };
  }

  const cleanDeg = String(degree || '').trim();
  const cleanDegName = String(degreeName || '').trim();
  const cleanGrp = String(groupCombination || '').trim();

  const validDegrees = new Set(rows.map((r) => String(r.Degree || '').trim()).filter(Boolean));
  if (validDegrees.size > 0) {
    if (!cleanDeg) {
      if (!isDraft) return { valid: false, message: 'Please select a valid Degree for the chosen Course.' };
      return { valid: true, Degree: null, Degree_name: null, group_combination: null };
    }
    if (!validDegrees.has(cleanDeg)) {
      return { valid: false, message: `Selected Degree "${cleanDeg}" is not valid for Course ${code}.` };
    }
  }

  const degRows = rows.filter((r) => String(r.Degree || '').trim() === cleanDeg);
  const validDegNames = new Set(degRows.map((r) => String(r.Degree_name || '').trim()).filter(Boolean));

  let finalDegName = null;
  if (validDegNames.size > 0) {
    if (!cleanDegName) {
      if (!isDraft) return { valid: false, message: 'Please select a valid Degree_Name for the chosen Degree.' };
      return { valid: true, Degree: cleanDeg, Degree_name: null, group_combination: null };
    }
    if (!validDegNames.has(cleanDegName)) {
      return { valid: false, message: `Selected Degree_Name "${cleanDegName}" is not valid for Degree ${cleanDeg}.` };
    }
    finalDegName = cleanDegName;
  }

  const grpRows = finalDegName
    ? degRows.filter((r) => String(r.Degree_name || '').trim() === finalDegName)
    : degRows;
  const validGroups = new Set(grpRows.map((r) => String(r.group_combination || '').trim()).filter(Boolean));

  let finalGrp = null;
  if (validGroups.size > 0) {
    if (!cleanGrp) {
      if (!isDraft) return { valid: false, message: 'Please select a valid Group_Combination for the chosen Degree_Name.' };
      return { valid: true, Degree: cleanDeg, Degree_name: finalDegName, group_combination: null };
    }
    if (!validGroups.has(cleanGrp)) {
      return { valid: false, message: `Selected Group_Combination "${cleanGrp}" is not valid for the chosen Degree.` };
    }
    finalGrp = cleanGrp;
  }

  return {
    valid: true,
    Degree: cleanDeg || null,
    Degree_name: finalDegName,
    group_combination: finalGrp
  };
}

/**
 * Resolve optional COLLEGE_CODE against college_master for the selected MODE_OF_STUDY.
 * Returns { valid, COLLEGE_CODE, COLLEGE }.
 */
async function resolveCollegeSelection(conn, modeOfStudy, collegeCode, fallbackCollegeName) {
  const cleanCode = String(collegeCode || '').trim();
  const cleanMode = String(modeOfStudy || '').trim().toUpperCase();
  if (!cleanCode) {
    return { valid: true, COLLEGE_CODE: null, COLLEGE: fallbackCollegeName || null };
  }
  const [rows] = await conn.query(
    `SELECT COLLEGE_CODE, COLLEGE_NAME
     FROM college_master
     WHERE is_active = 1
       AND UPPER(TRIM(MODE_OF_STUDY)) = ?
       AND TRIM(COLLEGE_CODE) = ?
     LIMIT 1`,
    [cleanMode, cleanCode]
  );
  if (rows.length === 0) {
    return {
      valid: false,
      message: `Selected College (${cleanCode}) is not valid for Mode of Study ${modeOfStudy}.`
    };
  }
  return {
    valid: true,
    COLLEGE_CODE: rows[0].COLLEGE_CODE,
    COLLEGE: rows[0].COLLEGE_NAME
  };
}

/**
 * Strip encrypted Aadhaar ciphertext and present safe masked Aadhaar to clients.
 */
function sanitizeApplicationForClient(row, includeFullAadhaar = false) {
  if (!row) return null;
  const copy = { ...row };
  const masked = maskAadhaar(copy.aadhaar_last4);
  if (!includeFullAadhaar) {
    copy.STUDENT_AADHAR = masked;
  }
  copy.aadhaar_masked = masked;
  return copy;
}

async function createStudentApplication(studentUserId, body) {
  const isDraft = body.saveAs === 'DRAFT';

  return withTransaction(async (conn) => {
    const policy = await getUniversityPolicy(conn);
    if (!policy.portalOpen) {
      const err = new Error('The University portal is currently not accepting new OD applications.');
      err.statusCode = 403;
      throw err;
    }

    const { errors, data } = validateApplicationPayload(body, policy, isDraft);
    if (errors.length > 0) {
      const err = new Error(errors.join(' '));
      err.statusCode = 400;
      throw err;
    }

    // Authoritative backend OD fee calculation
    const feeResult = await calculateOdFee(
      {
        modeOfStudy: data.MODE_OF_STUDY,
        course: data.COURSE,
        monthPass: data.MONTH_PASS,
        yearPass: data.YEAR_PASS
      },
      conn
    );

    if (!feeResult.found) {
      const err = new Error(feeResult.message);
      err.statusCode = feeResult.statusCode || 422;
      throw err;
    }

    // Validate Degree, Degree_name, and group_combination against course_master
    const cmCheck = await validateCourseMasterSelection(
      conn,
      feeResult.course,
      data.Degree,
      data.Degree_name,
      data.group_combination,
      isDraft
    );
    if (!cmCheck.valid) {
      const err = new Error(cmCheck.message);
      err.statusCode = 400;
      throw err;
    }
    data.Degree = cmCheck.Degree;
    data.Degree_name = cmCheck.Degree_name;
    data.group_combination = cmCheck.group_combination;

    // Resolve optional College Studied against college_master
    const colCheck = await resolveCollegeSelection(conn, feeResult.modeOfStudy, data.COLLEGE_CODE, data.COLLEGE);
    if (!colCheck.valid) {
      const err = new Error(colCheck.message);
      err.statusCode = 400;
      throw err;
    }
    data.COLLEGE_CODE = colCheck.COLLEGE_CODE;
    data.COLLEGE = colCheck.COLLEGE;

    const applicationId = await generateUniqueApplicationId(conn, policy.yearPrefix);
    const { encrypted: encAadhaar, last4 } = encryptAadhaar(data.STUDENT_AADHAR_RAW);
    const initialStatus = isDraft ? 'DRAFT' : 'SUBMITTED';

    const [insertRes] = await conn.query(
      `INSERT INTO student_applications (
        student_user_id, application_id, MODE_OF_STUDY, COURSE, Attendanc_Mode,
        Degree, Degree_name, group_combination, student_htno,
        MONTH_PASS, YEAR_PASS, OD_AMOUNT, NAME, GENDER, DOB, FATHER_NAME,
        STUDENT_AADHAR, APAAR_ID_Number, aadhaar_last4, CATEGORY, MOBILE, MAILID, POSTAL_ADDRESS,
        COLLEGE_CODE, COLLEGE, GROUPNAME, SECOND_LANGUAGE, MEDIUM,
        PART1_SUBJECTS, PART1_CLASS, PART1_MONTH, PART1_YEAR, PART1_GRADE,
        PART2_SUBJECTS, PART2_CLASS, PART2_MONTH, PART2_YEAR, PART2_GRADE,
        PART3_SUBJECTS, PART3_CLASS, PART3_MONTH, PART3_YEAR, PART3_GRADE,
        PART4_SUBJECTS, PART4_CLASS, PART4_MONTH, PART4_YEAR, PART4_GRADE,
        payment_status, Remarks, application_status, payment_locked, fee_snapshot_at, submitted_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        'PENDING', ?, ?, 0, NOW(), ?
      )`,
      [
        studentUserId,
        applicationId,
        feeResult.modeOfStudy,
        feeResult.course,
        data.Attendanc_Mode,
        data.Degree,
        data.Degree_name,
        data.group_combination,
        data.student_htno,
        data.MONTH_PASS,
        feeResult.yearPass,
        feeResult.odFee,
        data.NAME,
        data.GENDER,
        data.DOB,
        data.FATHER_NAME,
        encAadhaar,
        data.APAAR_ID_Number,
        last4,
        data.CATEGORY,
        data.MOBILE,
        data.MAILID,
        data.POSTAL_ADDRESS,
        data.COLLEGE_CODE,
        data.COLLEGE,
        data.GROUPNAME,
        data.SECOND_LANGUAGE,
        data.MEDIUM,
        data.PART1_SUBJECTS,
        data.PART1_CLASS,
        data.PART1_MONTH,
        data.PART1_YEAR,
        data.PART1_GRADE,
        data.PART2_SUBJECTS,
        data.PART2_CLASS,
        data.PART2_MONTH,
        data.PART2_YEAR,
        data.PART2_GRADE,
        data.PART3_SUBJECTS,
        data.PART3_CLASS,
        data.PART3_MONTH,
        data.PART3_YEAR,
        data.PART3_GRADE,
        data.PART4_SUBJECTS,
        data.PART4_CLASS,
        data.PART4_MONTH,
        data.PART4_YEAR,
        data.PART4_GRADE,
        data.Remarks,
        initialStatus,
        isDraft ? null : new Date()
      ]
    );

    const dbId = insertRes.insertId;
    await recordStatusHistory(conn, {
      applicationDbId: dbId,
      oldStatus: null,
      newStatus: initialStatus,
      changedByRole: 'STUDENT',
      changedById: studentUserId,
      remarks: isDraft ? 'Application draft saved' : 'Application submitted by student'
    });

    const [rows] = await conn.query('SELECT * FROM student_applications WHERE id = ?', [dbId]);
    return sanitizeApplicationForClient(rows[0], false);
  });
}

async function updateStudentApplication(studentUserId, applicationId, body) {
  const isDraft = body.saveAs === 'DRAFT';

  return withTransaction(async (conn) => {
    const [existingRows] = await conn.query(
      'SELECT * FROM student_applications WHERE application_id = ? AND student_user_id = ? FOR UPDATE',
      [applicationId, studentUserId]
    );

    if (existingRows.length === 0) {
      const err = new Error('Application not found.');
      err.statusCode = 404;
      throw err;
    }

    const existing = existingRows[0];
    if (existing.payment_locked === 1 || existing.payment_status === 'PAYMENT_SUCCESSFUL') {
      const err = new Error(
        'This application is locked after successful payment and cannot be edited. Please contact University Administration for authorized corrections.'
      );
      err.statusCode = 403;
      throw err;
    }

    const policy = await getUniversityPolicy(conn);
    const { errors, data } = validateApplicationPayload(body, policy, isDraft);
    if (errors.length > 0) {
      const err = new Error(errors.join(' '));
      err.statusCode = 400;
      throw err;
    }

    // Re-calculate authoritative OD fee from MySQL
    const feeResult = await calculateOdFee(
      {
        modeOfStudy: data.MODE_OF_STUDY,
        course: data.COURSE,
        monthPass: data.MONTH_PASS,
        yearPass: data.YEAR_PASS
      },
      conn
    );

    if (!feeResult.found) {
      const err = new Error(feeResult.message);
      err.statusCode = feeResult.statusCode || 422;
      throw err;
    }

    // Validate Degree, Degree_name, and group_combination against course_master
    const cmCheck = await validateCourseMasterSelection(
      conn,
      feeResult.course,
      data.Degree,
      data.Degree_name,
      data.group_combination,
      isDraft
    );
    if (!cmCheck.valid) {
      const err = new Error(cmCheck.message);
      err.statusCode = 400;
      throw err;
    }
    data.Degree = cmCheck.Degree;
    data.Degree_name = cmCheck.Degree_name;
    data.group_combination = cmCheck.group_combination;

    // Resolve optional College Studied against college_master
    const colCheck = await resolveCollegeSelection(conn, feeResult.modeOfStudy, data.COLLEGE_CODE, data.COLLEGE);
    if (!colCheck.valid) {
      const err = new Error(colCheck.message);
      err.statusCode = 400;
      throw err;
    }
    data.COLLEGE_CODE = colCheck.COLLEGE_CODE;
    data.COLLEGE = colCheck.COLLEGE;

    // Preserve existing encrypted Aadhaar if student did not re-enter a new 12-digit value
    let encAadhaar = existing.STUDENT_AADHAR;
    let last4 = existing.aadhaar_last4;
    if (data.STUDENT_AADHAR_RAW) {
      const enc = encryptAadhaar(data.STUDENT_AADHAR_RAW);
      encAadhaar = enc.encrypted;
      last4 = enc.last4;
    }

    const newStatus = isDraft ? 'DRAFT' : 'SUBMITTED';

    await conn.query(
      `UPDATE student_applications SET
        MODE_OF_STUDY = ?, COURSE = ?, Attendanc_Mode = ?,
        Degree = ?, Degree_name = ?, group_combination = ?,
        student_htno = ?, MONTH_PASS = ?, YEAR_PASS = ?,
        OD_AMOUNT = ?, fee_snapshot_at = NOW(),
        NAME = ?, GENDER = ?, DOB = ?, FATHER_NAME = ?,
        STUDENT_AADHAR = ?, APAAR_ID_Number = ?, aadhaar_last4 = ?, CATEGORY = ?, MOBILE = ?, MAILID = ?,
        POSTAL_ADDRESS = ?, COLLEGE_CODE = ?, COLLEGE = ?, GROUPNAME = ?, SECOND_LANGUAGE = ?, MEDIUM = ?,
        PART1_SUBJECTS = ?, PART1_CLASS = ?, PART1_MONTH = ?, PART1_YEAR = ?, PART1_GRADE = ?,
        PART2_SUBJECTS = ?, PART2_CLASS = ?, PART2_MONTH = ?, PART2_YEAR = ?, PART2_GRADE = ?,
        PART3_SUBJECTS = ?, PART3_CLASS = ?, PART3_MONTH = ?, PART3_YEAR = ?, PART3_GRADE = ?,
        PART4_SUBJECTS = ?, PART4_CLASS = ?, PART4_MONTH = ?, PART4_YEAR = ?, PART4_GRADE = ?,
        Remarks = ?, application_status = ?,
        submitted_at = COALESCE(submitted_at, ?)
       WHERE id = ?`,
      [
        feeResult.modeOfStudy,
        feeResult.course,
        data.Attendanc_Mode,
        data.Degree,
        data.Degree_name,
        data.group_combination,
        data.student_htno,
        data.MONTH_PASS,
        feeResult.yearPass,
        feeResult.odFee,
        data.NAME,
        data.GENDER,
        data.DOB,
        data.FATHER_NAME,
        encAadhaar,
        data.APAAR_ID_Number,
        last4,
        data.CATEGORY,
        data.MOBILE,
        data.MAILID,
        data.POSTAL_ADDRESS,
        data.COLLEGE_CODE,
        data.COLLEGE,
        data.GROUPNAME,
        data.SECOND_LANGUAGE,
        data.MEDIUM,
        data.PART1_SUBJECTS,
        data.PART1_CLASS,
        data.PART1_MONTH,
        data.PART1_YEAR,
        data.PART1_GRADE,
        data.PART2_SUBJECTS,
        data.PART2_CLASS,
        data.PART2_MONTH,
        data.PART2_YEAR,
        data.PART2_GRADE,
        data.PART3_SUBJECTS,
        data.PART3_CLASS,
        data.PART3_MONTH,
        data.PART3_YEAR,
        data.PART3_GRADE,
        data.PART4_SUBJECTS,
        data.PART4_CLASS,
        data.PART4_MONTH,
        data.PART4_YEAR,
        data.PART4_GRADE,
        data.Remarks,
        newStatus,
        isDraft ? null : new Date(),
        existing.id
      ]
    );

    if (existing.application_status !== newStatus) {
      await recordStatusHistory(conn, {
        applicationDbId: existing.id,
        oldStatus: existing.application_status,
        newStatus,
        changedByRole: 'STUDENT',
        changedById: studentUserId,
        remarks: isDraft ? 'Application draft updated' : 'Application updated and submitted for payment'
      });
    }

    const [updatedRows] = await conn.query('SELECT * FROM student_applications WHERE id = ?', [existing.id]);
    return sanitizeApplicationForClient(updatedRows[0], false);
  });
}

module.exports = {
  getUniversityPolicy,
  isInPersonEligible,
  validateApplicationPayload,
  validateCourseMasterSelection,
  sanitizeApplicationForClient,
  createStudentApplication,
  updateStudentApplication
};
