-- ============================================================================
-- Migration 002: Add Attendanc_Mode column to student_applications
-- Stores 'In-Person' or 'In-Absentia' per University Convocation eligibility
-- ============================================================================

SET @col_exists = (
  SELECT COUNT(*)
  FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'student_applications'
    AND COLUMN_NAME = 'Attendanc_Mode'
);

SET @ddl = IF(
  @col_exists = 0,
  'ALTER TABLE student_applications ADD COLUMN Attendanc_Mode VARCHAR(30) NULL AFTER COURSE',
  'SELECT 1'
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
