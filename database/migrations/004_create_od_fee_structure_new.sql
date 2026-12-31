-- ============================================================================
-- Migration 004: Create od_fee_structure_new table
-- Preserves existing od_fee_structure table untouched.
-- ============================================================================

CREATE TABLE IF NOT EXISTS od_fee_structure_new (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    slno INT UNSIGNED NULL,
    mode_id INT UNSIGNED NOT NULL,
    Mode_of_study VARCHAR(50) NOT NULL,
    Course_group VARCHAR(50) NOT NULL,
    Passed_year SMALLINT UNSIGNED NOT NULL,
    OD_FEE DECIMAL(10, 2) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    source_tag VARCHAR(40) NOT NULL DEFAULT 'CONVOCATION_FEE_IMPORT',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_fee_new_mode_course_year (Mode_of_study, Course_group, Passed_year),
    KEY idx_fee_new_lookup (Mode_of_study, Course_group, Passed_year, is_active),
    KEY idx_fee_new_year (Passed_year),
    CONSTRAINT fk_fee_new_mode
        FOREIGN KEY (mode_id) REFERENCES modes_of_study(id)
        ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
