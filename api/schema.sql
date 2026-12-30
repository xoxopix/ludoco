-- LUDOCO — MySQL Schema (InfinityFree / XAMPP InnoDB)
-- Optional manual import in phpMyAdmin (api/db.php also creates these automatically).

CREATE TABLE IF NOT EXISTS `rooms` (
  `code` VARCHAR(12) NOT NULL,
  `host_token` VARCHAR(48) NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'waiting',
  `player_count` TINYINT UNSIGNED NOT NULL DEFAULT 4,
  `power_mode` TINYINT(1) NOT NULL DEFAULT 0,
  `version` INT UNSIGNED NOT NULL DEFAULT 1,
  `last_seq` INT UNSIGNED NOT NULL DEFAULT 0,
  `state_json` MEDIUMTEXT NOT NULL,
  `updated_at` INT UNSIGNED NOT NULL,
  `created_at` INT UNSIGNED NOT NULL,
  PRIMARY KEY (`code`),
  KEY `idx_rooms_updated` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `room_events` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `room_code` VARCHAR(12) NOT NULL,
  `seq` INT UNSIGNED NOT NULL,
  `event_type` VARCHAR(28) NOT NULL,
  `payload_json` MEDIUMTEXT NOT NULL,
  `created_at` INT UNSIGNED NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_room_seq` (`room_code`, `seq`),
  KEY `idx_room_created` (`room_code`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
