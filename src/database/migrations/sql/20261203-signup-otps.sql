-- Signup OTP on WhatsApp (2026-12-03). signupOtp.service.js also runs this on first use,
-- so production needs no manual step; kept here as the table's definition.
CREATE TABLE IF NOT EXISTS signup_otps (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    vendor_id INT UNSIGNED NOT NULL,
    dial_code VARCHAR(8) NOT NULL,
    mobile VARCHAR(20) NOT NULL,
    otp_hash VARCHAR(100) NULL,
    otp_expires_at DATETIME NULL,
    otp_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    last_sent_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uniq_signup_otp (vendor_id, dial_code, mobile)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
