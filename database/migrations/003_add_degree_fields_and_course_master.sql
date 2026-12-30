-- ============================================================================
-- Migration 003:
--  1. Add Degree, Degree_name, group_combination to student_applications
--  2. Create course_master table (preserving existing courses table for OD fees)
-- ============================================================================

-- 1a. Add Degree column if missing
SET @col_degree = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'student_applications' AND COLUMN_NAME = 'Degree'
);
SET @ddl_degree = IF(
  @col_degree = 0,
  'ALTER TABLE student_applications ADD COLUMN Degree VARCHAR(100) NULL AFTER Attendanc_Mode',
  'SELECT 1'
);
PREPARE stmt_degree FROM @ddl_degree;
EXECUTE stmt_degree;
DEALLOCATE PREPARE stmt_degree;

-- 1b. Add Degree_name column if missing
SET @col_degree_name = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'student_applications' AND COLUMN_NAME = 'Degree_name'
);
SET @ddl_degree_name = IF(
  @col_degree_name = 0,
  'ALTER TABLE student_applications ADD COLUMN Degree_name VARCHAR(255) NULL AFTER Degree',
  'SELECT 1'
);
PREPARE stmt_degree_name FROM @ddl_degree_name;
EXECUTE stmt_degree_name;
DEALLOCATE PREPARE stmt_degree_name;

-- 1c. Add group_combination column if missing
SET @col_group_comb = (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'student_applications' AND COLUMN_NAME = 'group_combination'
);
SET @ddl_group_comb = IF(
  @col_group_comb = 0,
  'ALTER TABLE student_applications ADD COLUMN group_combination VARCHAR(255) NULL AFTER Degree_name',
  'SELECT 1'
);
PREPARE stmt_group_comb FROM @ddl_group_comb;
EXECUTE stmt_group_comb;
DEALLOCATE PREPARE stmt_group_comb;

-- 2. Create course_master table for Degree, Degree_name & group_combination catalog
CREATE TABLE IF NOT EXISTS course_master (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    slno INT UNSIGNED NULL,
    course_code VARCHAR(50) NOT NULL,
    course_name VARCHAR(150) NOT NULL,
    Degree VARCHAR(100) NULL,
    Degree_name VARCHAR(255) NULL,
    group_combination VARCHAR(255) NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_cm_course_code (course_code),
    KEY idx_cm_degree (course_code, Degree)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
