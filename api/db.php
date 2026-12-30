<?php
/**
 * LUDOCO — Lean PDO Database Layer (MySQL InnoDB for InfinityFree + SQLite local fallback)
 */

declare(strict_types=1);

final class LudocoDB
{
    private static ?PDO $pdo = null;
    private static string $driver = 'mysql';

    public static function connect(): array
    {
        if (self::$pdo !== null) {
            return [self::$pdo, self::$driver];
        }

        $cfg = require __DIR__ . '/config.php';
        $mode = $cfg['driver'] ?? 'auto';
        $opts = [
            PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES   => false,
        ];

        if ($mode === 'mysql' || $mode === 'auto') {
            $tryMysql = ($mode === 'mysql');
            if ($mode === 'auto') {
                // Cache failed localhost MySQL probe for 30s so single-threaded PHP dev server responds in <3ms
                $flagFile = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'ludoco_mysql_down.flag';
                $recentlyDown = is_file($flagFile) && (time() - (int)@filemtime($flagFile)) < 30;
                if (!$recentlyDown) {
                    $sock = @fsockopen((string)$cfg['host'], (int)$cfg['port'], $errno, $errstr, 0.12);
                    if ($sock !== false) {
                        fclose($sock);
                        $tryMysql = true;
                        @unlink($flagFile);
                    } else {
                        @file_put_contents($flagFile, (string)time());
                    }
                }
            }
            if ($tryMysql) {
                try {
                    $dsn = sprintf(
                        'mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4',
                        $cfg['host'],
                        $cfg['port'],
                        $cfg['name']
                    );
                    self::$pdo = new PDO($dsn, $cfg['user'], $cfg['pass'], $opts + [PDO::ATTR_TIMEOUT => 2]);
                    self::$driver = 'mysql';
                    self::ensureSchema(self::$pdo, 'mysql');
                    return [self::$pdo, self::$driver];
                } catch (Throwable $e) {
                    if ($mode === 'mysql') {
                        // On local dev with mysql mode, try auto-creating the DB if unknown database (1049)
                        if (str_contains($e->getMessage(), '1049')) {
                            $baseDsn = sprintf('mysql:host=%s;port=%d;charset=utf8mb4', $cfg['host'], $cfg['port']);
                            $tmp = new PDO($baseDsn, $cfg['user'], $cfg['pass'], $opts + [PDO::ATTR_TIMEOUT => 2]);
                            $safeDb = preg_replace('/[^a-zA-Z0-9_]/', '', (string)$cfg['name']);
                            $tmp->exec("CREATE DATABASE IF NOT EXISTS `{$safeDb}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
                            $tmp = null;
                            $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $cfg['host'], $cfg['port'], $safeDb);
                            self::$pdo = new PDO($dsn, $cfg['user'], $cfg['pass'], $opts);
                            self::$driver = 'mysql';
                            self::ensureSchema(self::$pdo, 'mysql');
                            return [self::$pdo, self::$driver];
                        }
                        throw $e;
                    }
                    // 'auto' falls through to local SQLite when MySQL isn't reachable
                }
            }
        }

        $sqlitePath = $cfg['sqlite_path'] ?? (__DIR__ . '/data/ludoco.sqlite');
        $dir = dirname($sqlitePath);
        if (!is_dir($dir)) {
            mkdir($dir, 0775, true);
        }

        self::$pdo = new PDO('sqlite:' . $sqlitePath, null, null, $opts);
        self::$pdo->exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 4000; PRAGMA foreign_keys = ON;');
        self::$driver = 'sqlite';
        self::ensureSchema(self::$pdo, 'sqlite');
        return [self::$pdo, self::$driver];
    }

    private static function ensureSchema(PDO $pdo, string $driver): void
    {
        if ($driver === 'mysql') {
            $pdo->exec("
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
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
            $pdo->exec("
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
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
        } else {
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS rooms (
                  code TEXT PRIMARY KEY,
                  host_token TEXT NOT NULL,
                  status TEXT NOT NULL DEFAULT 'waiting',
                  player_count INTEGER NOT NULL DEFAULT 4,
                  power_mode INTEGER NOT NULL DEFAULT 0,
                  version INTEGER NOT NULL DEFAULT 1,
                  last_seq INTEGER NOT NULL DEFAULT 0,
                  state_json TEXT NOT NULL,
                  updated_at INTEGER NOT NULL,
                  created_at INTEGER NOT NULL
                )
            ");
            $pdo->exec("
                CREATE TABLE IF NOT EXISTS room_events (
                  id INTEGER PRIMARY KEY AUTOINCREMENT,
                  room_code TEXT NOT NULL,
                  seq INTEGER NOT NULL,
                  event_type TEXT NOT NULL,
                  payload_json TEXT NOT NULL,
                  created_at INTEGER NOT NULL,
                  UNIQUE(room_code, seq)
                )
            ");
            $pdo->exec('CREATE INDEX IF NOT EXISTS idx_room_seq ON room_events (room_code, seq)');
        }
    }

    /**
     * Execute $fn($pdo, $row) inside an atomic row-locked transaction.
     * Prevents race conditions when two players roll/move/join simultaneously.
     */
    public static function withRoomLock(string $code, callable $fn)
    {
        [$pdo, $driver] = self::connect();

        if ($driver === 'sqlite') {
            $pdo->exec('BEGIN IMMEDIATE');
        } else {
            $pdo->beginTransaction();
        }

        try {
            $sql = $driver === 'mysql'
                ? 'SELECT * FROM rooms WHERE code = ? FOR UPDATE'
                : 'SELECT * FROM rooms WHERE code = ?';
            $stmt = $pdo->prepare($sql);
            $stmt->execute([$code]);
            $row = $stmt->fetch() ?: null;

            $result = $fn($pdo, $row, $driver);

            if ($driver === 'sqlite') {
                $pdo->exec('COMMIT');
            } else {
                $pdo->commit();
            }
            return $result;
        } catch (Throwable $e) {
            if ($driver === 'sqlite') {
                @$pdo->exec('ROLLBACK');
            } elseif ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    public static function pruneExpired(PDO $pdo, int $ttlSeconds = 7200): void
    {
        $cutoff = time() - $ttlSeconds;
        $stmt = $pdo->prepare('SELECT code FROM rooms WHERE updated_at < ? LIMIT 25');
        $stmt->execute([$cutoff]);
        $codes = $stmt->fetchAll(PDO::FETCH_COLUMN);
        if (!$codes) {
            return;
        }
        $in = implode(',', array_fill(0, count($codes), '?'));
        $pdo->prepare("DELETE FROM room_events WHERE room_code IN ($in)")->execute($codes);
        $pdo->prepare("DELETE FROM rooms WHERE code IN ($in)")->execute($codes);
    }
}
