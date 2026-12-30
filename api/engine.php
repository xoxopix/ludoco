<?php
/**
 * LUDOCO — Authoritative Server-Side Ludo & Power Mode Engine (PHP 8+)
 * Mirrors js/config.js and js/game-adapter.js rules 1:1 with server-side RNG.
 */

declare(strict_types=1);

final class LudocoEngine
{
    public const TRACK_LEN = 52;
    public const MAX_PROGRESS = 56;
    public const TURN_TIMEOUT_MS = 15000;
    public const BOT_PACE_MS = 1150;

    public const START_INDICES = [0, 13, 26, 39];
    public const SAFE_INDICES  = [0, 8, 13, 21, 26, 34, 39, 47];
    public const POWER_POOL    = ['extra', 'double', 'shield', 'control'];
    public const TEAM_NAMES    = ['Coral', 'Cobalto', 'Menta', 'Ámbar'];
    public const BOT_NAMES     = ['Nova', 'Kai', 'Mira', 'Rex'];

    public static function nowMs(): int
    {
        return (int)round(microtime(true) * 1000);
    }

    public static function generateCode(): string
    {
        $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        $max = strlen($chars) - 1;
        $out = 'LDC-';
        for ($i = 0; $i < 4; $i++) {
            $out .= $chars[random_int(0, $max)];
        }
        return $out;
    }

    public static function generateToken(): string
    {
        return bin2hex(random_bytes(16));
    }

    public static function cutUtf8(string $str, int $maxLen): string
    {
        return function_exists('mb_substr') ? mb_substr($str, 0, $maxLen, 'UTF-8') : substr($str, 0, $maxLen);
    }

    public static function sanitizeName(string $raw, string $fallback = 'Player 01'): string
    {
        $clean = preg_replace('/[\x00-\x1F\x7F]+/u', '', trim($raw)) ?? '';
        $clean = self::cutUtf8($clean, 12);
        return $clean !== '' ? $clean : $fallback;
    }

    public static function sanitizeChat(string $raw): string
    {
        $clean = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', trim($raw)) ?? '';
        $clean = preg_replace('/\s+/u', ' ', $clean) ?? '';
        return self::cutUtf8($clean, 60);
    }

    public static function sanitizeAvatar($raw): ?string
    {
        if (!is_string($raw) || $raw === '' || strlen($raw) > 22000) {
            return null;
        }
        if (!preg_match('/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+\/=]+$/', $raw)) {
            return null;
        }
        return $raw;
    }

    public static function activeTeamsFor(int $playerCount, int $hostTeam): array
    {
        $hostTeam = max(0, min(3, $hostTeam));
        if ($playerCount === 2) {
            return [$hostTeam, ($hostTeam + 2) % 4];
        }
        if ($playerCount === 3) {
            return [$hostTeam, ($hostTeam + 1) % 4, ($hostTeam + 2) % 4];
        }
        return [0, 1, 2, 3];
    }

    public static function progressToTrackIndex(int $teamId, int $progress): ?int
    {
        if ($progress < 0 || $progress > 50) {
            return null;
        }
        return (self::START_INDICES[$teamId] + $progress) % self::TRACK_LEN;
    }

    public static function isSafeTrack(int $trackIdx): bool
    {
        return in_array($trackIdx, self::SAFE_INDICES, true);
    }

    /**
     * Strip internal secrets & private server bookkeeping before returning to clients.
     */
    public static function publicState(array $state, ?int $viewerTeam = null): array
    {
        $out = $state;
        unset($out['_secrets'], $out['_nextTickAt'], $out['_lastSocialAt'], $out['_diceBags']);
        if ($viewerTeam !== null) {
            $out['playerTeam'] = $viewerTeam;
        }
        return $out;
    }

    public static function createRoomState(
        string $code,
        string $hostToken,
        string $hostName,
        int $playerCount,
        int $hostTeam,
        bool $powerMode,
        bool $fillBots = true,
        ?string $hostAvatar = null
    ): array {
        $playerCount = in_array($playerCount, [2, 3, 4], true) ? $playerCount : 4;
        $hostTeam = max(0, min(3, $hostTeam));
        $activeTeams = self::activeTeamsFor($playerCount, $hostTeam);

        $players = [];
        for ($tid = 0; $tid < 4; $tid++) {
            $enabled = in_array($tid, $activeTeams, true);
            $isHost = ($tid === $hostTeam);
            $players[] = [
                'teamId'       => $tid,
                'name'         => $isHost ? $hostName : self::BOT_NAMES[$tid],
                'avatar'       => $isHost ? $hostAvatar : null,
                'enabled'      => $enabled,
                'isBot'        => false, // filled on match start for unoccupied seats
                'joined'       => $isHost,
                'isHost'       => $isHost,
                'left'         => false,
                'autoPlay'     => false,
                'tokens'       => [-1, -1, -1, -1],
                'powers'       => ['double' => 0, 'shield' => 0, 'control' => 0],
                'shieldActive' => false,
                'captures'     => 0,
                'sixes'        => 0,
                'drySixTurns'  => 0,
                'noMoveStreak' => 0,
                'wasCaptured'  => false,
            ];
        }

        return [
            'mode'           => 'online',
            'roomCode'       => $code,
            'status'         => 'waiting',
            'powerMode'      => $powerMode,
            'fillBots'       => $fillBots,
            'powerTiles'     => new stdClass(),
            'armedDouble'    => false,
            'playerCount'    => $playerCount,
            'hostTeam'       => $hostTeam,
            'playerTeam'     => $hostTeam,
            'activeTeams'    => $activeTeams,
            'players'        => $players,
            'rankings'       => [],
            'abandoned'      => [],
            'rematchReady'   => [],
            'currentTeam'    => $hostTeam,
            'phase'          => 'waiting_room',
            'diceFace'       => null,
            'diceValue'      => null,
            'isDoubleRoll'   => false,
            'isTripleSix'    => false,
            'validTokens'    => [],
            'sixStreak'      => 0,
            'turnNumber'     => 0,
            'turnDeadlineMs' => null,
            'winner'         => null,
            '_nextTickAt'    => 0,
            '_secrets'       => [(string)$hostTeam => $hostToken],
        ];
    }

    public static function resolveTeamByToken(array $state, string $token): ?int
    {
        if ($token === '') {
            return null;
        }
        $secrets = $state['_secrets'] ?? [];
        foreach ($secrets as $tidStr => $secret) {
            if (hash_equals((string)$secret, $token)) {
                return (int)$tidStr;
            }
        }
        return null;
    }

    /**
     * If the current host left the room, promote the first remaining joined human to host
     * so waiting rooms and rematch rooms never deadlock.
     */
    public static function transferHostIfNeeded(array &$state): ?string
    {
        $secrets = $state['_secrets'] ?? [];
        $curHostKey = (string)($state['hostTeam'] ?? 0);
        if (isset($secrets[$curHostKey])) {
            return (string)$secrets[$curHostKey];
        }
        foreach ($state['players'] as &$pl) {
            $pl['isHost'] = false;
        }
        unset($pl);
        foreach ($secrets as $tidStr => $secret) {
            $newHost = (int)$tidStr;
            if (isset($state['players'][$newHost]) && !empty($state['players'][$newHost]['joined'])) {
                $state['hostTeam'] = $newHost;
                $state['players'][$newHost]['isHost'] = true;
                return (string)$secret;
            }
        }
        return null;
    }

    public static function generatePowerTiles(): array
    {
        $tiles = [];
        for ($q = 0; $q < 4; $q++) {
            $start = $q * 13;
            $candidates = [];
            for ($i = $start; $i < $start + 13; $i++) {
                if (!self::isSafeTrack($i)) {
                    $candidates[] = $i;
                }
            }
            shuffle($candidates);
            $chosen = [];
            foreach ($candidates as $idx) {
                if (count($chosen) >= count(self::POWER_POOL)) {
                    break;
                }
                $ok = true;
                foreach ($chosen as $c) {
                    if (abs($c - $idx) <= 1) {
                        $ok = false;
                        break;
                    }
                }
                if ($ok) {
                    $chosen[] = $idx;
                }
            }
            foreach ($candidates as $idx) {
                if (count($chosen) >= count(self::POWER_POOL)) {
                    break;
                }
                if (!in_array($idx, $chosen, true)) {
                    $chosen[] = $idx;
                }
            }
            $types = self::POWER_POOL;
            shuffle($types);
            foreach ($chosen as $k => $trackIdx) {
                $tiles[(string)$trackIdx] = $types[$k];
            }
        }
        return $tiles;
    }

    private static function respawnPowerInQuadrant(array &$state, int $quadrant, string $powerType, int $excludeTrackIdx): void
    {
        if (empty($state['powerMode'])) {
            return;
        }
        $occupied = [];
        foreach ($state['players'] as $p) {
            if (empty($p['enabled'])) {
                continue;
            }
            foreach ($p['tokens'] as $prog) {
                $ti = self::progressToTrackIndex((int)$p['teamId'], (int)$prog);
                if ($ti !== null) {
                    $occupied[$ti] = true;
                }
            }
        }

        $tiles = is_array($state['powerTiles']) ? $state['powerTiles'] : [];
        $start = $quadrant * 13;
        $candidates = [];
        for ($i = $start; $i < $start + 13; $i++) {
            if ($i === $excludeTrackIdx) continue;
            if (self::isSafeTrack($i)) continue;
            if (isset($tiles[(string)$i])) continue;
            if (isset($occupied[$i])) continue;
            $candidates[] = $i;
        }
        if ($candidates) {
            $nextIdx = $candidates[random_int(0, count($candidates) - 1)];
            $tiles[(string)$nextIdx] = $powerType;
        }
        $state['powerTiles'] = $tiles;
    }

    public static function startMatch(array &$state, array &$events): void
    {
        $now = self::nowMs();
        $fillBots = array_key_exists('fillBots', $state) ? (bool)$state['fillBots'] : true;

        if (!$fillBots) {
            $joinedTeams = [];
            foreach ($state['activeTeams'] as $tid) {
                if (!empty($state['players'][$tid]['joined'])) {
                    $joinedTeams[] = (int)$tid;
                }
            }
            $state['activeTeams'] = $joinedTeams;
            $state['playerCount'] = count($joinedTeams);
        }

        foreach ($state['players'] as &$p) {
            $enabled = in_array($p['teamId'], $state['activeTeams'], true);
            $p['enabled'] = $enabled;
            $p['isBot'] = $fillBots && $enabled && empty($p['joined']);
            if ($p['isBot']) {
                $p['name'] = self::BOT_NAMES[$p['teamId']];
                $p['avatar'] = null;
            }
            $p['left'] = false;
            $p['autoPlay'] = false;
            $p['tokens'] = [-1, -1, -1, -1];
            $p['powers'] = ['double' => 0, 'shield' => 0, 'control' => 0];
            $p['shieldActive'] = false;
            $p['captures'] = 0;
            $p['sixes'] = 0;
            $p['drySixTurns'] = 0;
            $p['noMoveStreak'] = 0;
            $p['wasCaptured'] = false;
        }
        unset($p);

        $state['status'] = 'playing';
        $state['powerTiles'] = !empty($state['powerMode']) ? self::generatePowerTiles() : [];
        $state['armedDouble'] = false;
        $state['rankings'] = [];
        $state['abandoned'] = [];
        $state['rematchReady'] = [];
        $state['currentTeam'] = (int)$state['hostTeam'];
        $state['phase'] = 'waiting_roll';
        $state['diceFace'] = null;
        $state['diceValue'] = null;
        $state['isDoubleRoll'] = false;
        $state['isTripleSix'] = false;
        $state['validTokens'] = [];
        $state['sixStreak'] = 0;
        $state['turnNumber'] = 1;
        $state['winner'] = null;
        $state['turnDeadlineMs'] = $now + self::TURN_TIMEOUT_MS + 1500;
        $state['_nextTickAt'] = $now + 1200;
        $state['_diceBags'] = [];

        $events[] = ['type' => 'match:start', 'payload' => self::publicState($state)];
        $events[] = [
            'type' => 'turn:change',
            'payload' => [
                'teamId'  => $state['currentTeam'],
                'isBonus' => false,
                'state'   => self::publicState($state),
            ],
        ];
    }

    public static function getValidTokens(array $state, int $teamId, int $steps, int $face, bool $isDouble = false): array
    {
        $player = $state['players'][$teamId] ?? null;
        if (!$player || empty($player['enabled']) || in_array($teamId, $state['rankings'], true)) {
            return [];
        }
        $valid = [];
        foreach ($player['tokens'] as $idx => $prog) {
            if ($prog === -1 && $face === 6 && !$isDouble) {
                $valid[] = (int)$idx;
            } elseif ($prog >= 0 && $prog + $steps <= self::MAX_PROGRESS) {
                $valid[] = (int)$idx;
            }
        }
        return $valid;
    }

    public static function toggleDouble(array &$state, int $teamId, bool $isAutomated, array &$events): bool
    {
        if (empty($state['powerMode']) || $state['phase'] !== 'waiting_roll' || $state['currentTeam'] !== $teamId) {
            return false;
        }
        $p = &$state['players'][$teamId];
        if (($p['powers']['double'] ?? 0) <= 0) {
            return false;
        }
        $arming = empty($state['armedDouble']);
        if ($arming) {
            $hasOnBoard = false;
            foreach ($p['tokens'] as $tp) {
                if ((int)$tp >= 0 && (int)$tp < self::MAX_PROGRESS) {
                    $hasOnBoard = true;
                    break;
                }
            }
            if (!$hasOnBoard) {
                return false;
            }
        }
        if (!$isAutomated && !empty($p['autoPlay'])) {
            self::setAutoPlay($state, $teamId, false, $events);
        }
        $state['armedDouble'] = $arming;
        $events[] = [
            'type' => 'power:activated',
            'payload' => [
                'teamId' => $teamId,
                'power'  => 'double',
                'armed'  => $state['armedDouble'],
                'state'  => self::publicState($state),
            ],
        ];
        return true;
    }

    public static function activateShield(array &$state, int $teamId, bool $isAutomated, array &$events): bool
    {
        if (empty($state['powerMode']) || $state['phase'] !== 'waiting_roll' || $state['currentTeam'] !== $teamId) {
            return false;
        }
        $p = &$state['players'][$teamId];
        if (($p['powers']['shield'] ?? 0) <= 0 || !empty($p['shieldActive'])) {
            return false;
        }
        if (!$isAutomated && !empty($p['autoPlay'])) {
            self::setAutoPlay($state, $teamId, false, $events);
        }
        $p['powers']['shield'] -= 1;
        $p['shieldActive'] = true;
        $events[] = [
            'type' => 'power:activated',
            'payload' => [
                'teamId' => $teamId,
                'power'  => 'shield',
                'armed'  => true,
                'state'  => self::publicState($state),
            ],
        ];
        return true;
    }

    public static function useControl(array &$state, int $teamId, int $face, bool $isAutomated, array &$events): bool
    {
        if (empty($state['powerMode']) || $state['phase'] !== 'waiting_roll' || $state['currentTeam'] !== $teamId) {
            return false;
        }
        if ($face < 1 || $face > 6) {
            return false;
        }
        $p = &$state['players'][$teamId];
        if (($p['powers']['control'] ?? 0) <= 0) {
            return false;
        }
        $isDouble = !empty($state['armedDouble']) && ($p['powers']['double'] ?? 0) > 0;
        $steps = $isDouble ? ($face * 2) : $face;
        if (count(self::getValidTokens($state, $teamId, $steps, $face, $isDouble)) === 0) {
            return false;
        }
        if (!$isAutomated && !empty($p['autoPlay'])) {
            self::setAutoPlay($state, $teamId, false, $events);
        }
        $p['powers']['control'] -= 1;
        $events[] = [
            'type' => 'power:activated',
            'payload' => [
                'teamId' => $teamId,
                'power'  => 'control',
                'face'   => $face,
                'state'  => self::publicState($state),
            ],
        ];
        return self::performRoll($state, $teamId, $isAutomated, $events, $face);
    }

    public static function setAutoPlay(array &$state, int $teamId, bool $active, array &$events): bool
    {
        $p = &$state['players'][$teamId];
        if (!$p || !empty($p['isBot']) || $p['autoPlay'] === $active) {
            return false;
        }
        $p['autoPlay'] = $active;
        if (!$active && $state['currentTeam'] === $teamId) {
            $state['turnDeadlineMs'] = self::nowMs() + self::TURN_TIMEOUT_MS;
        }
        $events[] = [
            'type' => 'autoplay:change',
            'payload' => [
                'teamId' => $teamId,
                'active' => $active,
                'state'  => self::publicState($state),
            ],
        ];
        return true;
    }

    /**
     * Symmetric balanced shuffle-bag + anti-frustration die — identical for all players (humans, host, bots).
     * Each player draws from a hidden 12-face bag (2x [1..6]) that refills at <=3 faces left so nobody can
     * card-count, preventing lopsided 1–3 droughts while keeping quick-start, home-lane & anti-6-spam rules.
     */
    public static function rollFairFace(array &$state, int $teamId, bool $isDouble = false): int
    {
        $p = $state['players'][$teamId] ?? null;
        if (!$p) {
            return random_int(1, 6);
        }

        $bagKey = (string)$teamId;
        if (!isset($state['_diceBags']) || !is_array($state['_diceBags'])) {
            $state['_diceBags'] = [];
        }
        $bag = $state['_diceBags'][$bagKey] ?? [];
        if (!is_array($bag) || count($bag) <= 3) {
            $bag = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6];
        }

        $weights = [1 => 0, 2 => 0, 3 => 0, 4 => 0, 5 => 0, 6 => 0];
        foreach ($bag as $bf) {
            $bf = (int)$bf;
            if ($bf >= 1 && $bf <= 6) {
                $weights[$bf] += 75;
            }
        }

        $inBase = 0;
        $onBoard = 0;
        $onTrack = 0;
        $inHomeLane = 0;

        foreach ($p['tokens'] as $prog) {
            $prog = (int)$prog;
            if ($prog === -1) {
                $inBase++;
            } elseif ($prog < self::MAX_PROGRESS) {
                $onBoard++;
                if ($prog <= 50) $onTrack++;
                else $inHomeLane++;
            }
        }

        $sixStreak = (int)($state['sixStreak'] ?? 0);
        $drySix = (int)($p['drySixTurns'] ?? 0);
        $noMoves = (int)($p['noMoveStreak'] ?? 0);
        $mult = $isDouble ? 2 : 1;

        $chosen = null;

        // 1. Damp consecutive 6 chains so nobody spams 6s back-to-back
        if ($sixStreak >= 1) {
            $weights[6] = (int)round($weights[6] * ($sixStreak >= 2 ? 0.45 : 0.55));
        } elseif ($inBase > 0) {
            // 2. Quick start (0 out) with hard 4th-turn pity cap, & recovery ONLY after being captured
            if ($onBoard === 0) {
                if ($drySix >= 3) {
                    $chosen = 6;
                } else {
                    $weights[6] += 95 + $drySix * 55;
                }
            } elseif ($onBoard === 1 && !empty($p['wasCaptured'])) {
                $weights[6] += 48 + min($drySix, 4) * 28;
            } elseif ($drySix >= 5) {
                $weights[6] += min(($drySix - 4) * 20, 60);
            }
        }

        if ($chosen === null) {
            // 3. Home-lane exact finish nudge (only when no active pawns remain on the main track)
            if ($onTrack === 0 && $inHomeLane > 0) {
                for ($f = 1; $f <= 5; $f++) {
                    $steps = $f * $mult;
                    foreach ($p['tokens'] as $prog) {
                        $prog = (int)$prog;
                        if ($prog >= 51 && $prog < self::MAX_PROGRESS && ($prog + $steps) === self::MAX_PROGRESS) {
                            $weights[$f] += 48 + min($noMoves, 3) * 24;
                            break;
                        }
                    }
                }
            }

            // 4. Anti-repeated-forfeit nudge: favor playable faces after consecutive no-move turns
            if ($noMoves >= 1) {
                $bump = min($noMoves, 3) * 25;
                for ($f = 1; $f <= 6; $f++) {
                    if ($f === 6 && $sixStreak >= 1) continue;
                    if (count(self::getValidTokens($state, $teamId, $f * $mult, $f, $isDouble)) > 0) {
                        $weights[$f] += $bump;
                    }
                }
            }

            $total = array_sum($weights);
            if ($total <= 0) {
                $chosen = random_int(1, 6);
            } else {
                $pick = random_int(1, $total);
                $acc = 0;
                $chosen = 6;
                foreach ($weights as $face => $w) {
                    $acc += $w;
                    if ($pick <= $acc) {
                        $chosen = (int)$face;
                        break;
                    }
                }
            }
        }

        // Consume one copy of the drawn face from this player's bag & refill when <=3 remain
        $pos = array_search($chosen, $bag, true);
        if ($pos !== false) {
            array_splice($bag, $pos, 1);
        }
        if (count($bag) <= 3) {
            $bag = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6];
        }
        $state['_diceBags'][$bagKey] = $bag;

        return $chosen;
    }

    public static function performRoll(
        array &$state,
        int $teamId,
        bool $isAutomated,
        array &$events,
        ?int $forcedFace = null
    ): bool {
        if ($state['status'] !== 'playing' || $state['phase'] !== 'waiting_roll' || $state['currentTeam'] !== $teamId) {
            return false;
        }

        $p = &$state['players'][$teamId];
        if (!$isAutomated && !empty($p['autoPlay'])) {
            self::setAutoPlay($state, $teamId, false, $events);
        }

        $isDouble = !empty($state['powerMode']) && !empty($state['armedDouble']) && ($p['powers']['double'] ?? 0) > 0;
        if ($isDouble) {
            $p['powers']['double'] -= 1;
            $state['armedDouble'] = false;
        }

        $face = $forcedFace !== null ? max(1, min(6, $forcedFace)) : self::rollFairFace($state, $teamId, $isDouble);

        $steps = $isDouble ? $face * 2 : $face;
        $state['diceFace'] = $face;
        $state['diceValue'] = $steps;
        $state['isDoubleRoll'] = $isDouble;

        if ($face === 6) {
            $p['sixes'] += 1;
            $state['sixStreak'] = ($forcedFace === null) ? ($state['sixStreak'] + 1) : 0;
        } else {
            $state['sixStreak'] = 0;
        }

        $isTripleSix = ($forcedFace === null && $state['sixStreak'] >= 3);
        $state['isTripleSix'] = $isTripleSix;
        $validTokens = $isTripleSix ? [] : self::getValidTokens($state, $teamId, $steps, $face, $isDouble);
        $state['validTokens'] = $validTokens;

        if ($forcedFace === null) {
            $hasInBase = in_array(-1, $p['tokens'], true);
            $p['drySixTurns'] = ($face === 6 || !$hasInBase) ? 0 : ((int)($p['drySixTurns'] ?? 0) + 1);
            $p['noMoveStreak'] = (count($validTokens) === 0 && !$isTripleSix) ? ((int)($p['noMoveStreak'] ?? 0) + 1) : 0;
        }

        $state['phase'] = 'choosing_token';
        $now = self::nowMs();
        $state['turnDeadlineMs'] = $now + self::TURN_TIMEOUT_MS + 1200;
        $state['_nextTickAt'] = $now + self::BOT_PACE_MS;

        $events[] = [
            'type' => 'dice:rolled',
            'payload' => [
                'teamId'       => $teamId,
                'value'        => $face,
                'steps'        => $steps,
                'isDouble'     => $isDouble,
                'isControlled' => $forcedFace !== null,
                'validTokens'  => $validTokens,
                'isTripleSix'  => $isTripleSix,
                'state'        => self::publicState($state),
            ],
        ];

        if ($isTripleSix) {
            $state['sixStreak'] = 0;
            $state['isTripleSix'] = false;
            $events[] = [
                'type' => 'turn:forfeit',
                'payload' => ['teamId' => $teamId, 'reason' => 'triple_six'],
            ];
            self::advanceTurn($state, $events);
            return true;
        }

        if (count($validTokens) === 0) {
            $events[] = [
                'type' => 'turn:forfeit',
                'payload' => ['teamId' => $teamId, 'reason' => 'no_moves', 'value' => $steps],
            ];
            self::advanceTurn($state, $events);
            return true;
        }

        // Single valid move auto-executes cleanly in sequence right after dice animation on clients
        if (count($validTokens) === 1 && empty($p['isBot']) && empty($p['autoPlay'])) {
            self::performMove($state, $teamId, $validTokens[0], true, $events);
        }

        return true;
    }

    public static function performMove(
        array &$state,
        int $teamId,
        int $tokenIndex,
        bool $isAutomated,
        array &$events
    ): bool {
        if ($state['status'] !== 'playing' || $state['phase'] !== 'choosing_token' || $state['currentTeam'] !== $teamId) {
            return false;
        }
        if (!in_array($tokenIndex, $state['validTokens'], true)) {
            return false;
        }

        $p = &$state['players'][$teamId];
        if (!$isAutomated && !empty($p['autoPlay'])) {
            self::setAutoPlay($state, $teamId, false, $events);
        }

        $steps = (int)$state['diceValue'];
        $face  = (int)($state['diceFace'] ?? $steps);
        $fromProgress = (int)$p['tokens'][$tokenIndex];
        $toProgress   = ($fromProgress === -1) ? 0 : ($fromProgress + $steps);

        $path = [];
        if ($fromProgress === -1) {
            $path[] = 0;
        } else {
            for ($step = $fromProgress + 1; $step <= $toProgress; $step++) {
                $path[] = $step;
            }
        }

        $p['tokens'][$tokenIndex] = $toProgress;
        if ($fromProgress === -1) {
            $outNow = count(array_filter($p['tokens'], fn($x) => (int)$x >= 0 && (int)$x < self::MAX_PROGRESS));
            if ($outNow >= 2 || !in_array(-1, $p['tokens'], true)) {
                $p['wasCaptured'] = false;
            }
        }

        $trackIdx = self::progressToTrackIndex($teamId, $toProgress);
        $landedOnSafe = ($trackIdx !== null && self::isSafeTrack($trackIdx));
        $finishedToken = ($toProgress === self::MAX_PROGRESS);
        $captured = [];
        $shieldBlocked = false;

        if ($trackIdx !== null && !$landedOnSafe) {
            foreach ($state['players'] as &$other) {
                if (empty($other['enabled']) || $other['teamId'] === $teamId) {
                    continue;
                }
                foreach ($other['tokens'] as $oIdx => $oProg) {
                    $oTrack = self::progressToTrackIndex((int)$other['teamId'], (int)$oProg);
                    if ($oTrack === $trackIdx) {
                        if (!empty($other['shieldActive'])) {
                            $shieldBlocked = true;
                        } else {
                            $other['tokens'][$oIdx] = -1;
                            $other['wasCaptured'] = true;
                            $p['captures'] += 1;
                            $captured[] = [
                                'teamId'       => (int)$other['teamId'],
                                'tokenIndex'   => (int)$oIdx,
                                'fromProgress' => (int)$oProg,
                            ];
                        }
                    }
                }
            }
            unset($other);
        }

        // Power Tile Pickup (Online Power Mode)
        $pickedPower = null;
        $extraRoll = false;
        if (!empty($state['powerMode']) && $trackIdx !== null) {
            $tiles = is_array($state['powerTiles']) ? $state['powerTiles'] : [];
            if (isset($tiles[(string)$trackIdx])) {
                $pickedPower = (string)$tiles[(string)$trackIdx];
                unset($tiles[(string)$trackIdx]);
                $state['powerTiles'] = $tiles;
                self::respawnPowerInQuadrant($state, (int)floor($trackIdx / 13), $pickedPower, $trackIdx);
                if ($pickedPower === 'extra') {
                    $extraRoll = true;
                } else {
                    $p['powers'][$pickedPower] = ($p['powers'][$pickedPower] ?? 0) + 1;
                }
            }
        }

        $finishedAllFour = true;
        foreach ($p['tokens'] as $tp) {
            if ((int)$tp !== self::MAX_PROGRESS) {
                $finishedAllFour = false;
                break;
            }
        }

        $newlyRanked = null;
        if ($finishedAllFour && !in_array($teamId, $state['rankings'], true)) {
            $state['rankings'][] = $teamId;
            $newlyRanked = count($state['rankings']);
        }

        $targetRankingsToEnd = ($state['playerCount'] <= 2) ? 1 : 2;
        $endsMatch = $finishedAllFour && (count($state['rankings']) >= $targetRankingsToEnd);
        $bonusTurn = !$finishedAllFour && ($face === 6 || count($captured) > 0 || $finishedToken || $extraRoll);

        $state['validTokens'] = [];

        $events[] = [
            'type' => 'token:moved',
            'payload' => [
                'teamId'        => $teamId,
                'tokenIndex'    => $tokenIndex,
                'fromProgress'  => $fromProgress,
                'toProgress'    => $toProgress,
                'path'          => $path,
                'landedOnSafe'  => $landedOnSafe,
                'finishedToken' => $finishedToken,
                'captured'      => $captured,
                'shieldBlocked' => $shieldBlocked,
                'pickedPower'   => $pickedPower,
                'newlyRanked'   => $newlyRanked,
                'bonusTurn'     => $bonusTurn,
                'endsMatch'     => $endsMatch,
                'state'         => self::publicState($state),
            ],
        ];

        $now = self::nowMs();
        if ($endsMatch) {
            $state['status'] = 'finished';
            $state['phase'] = 'finished';
            $state['rankings'] = self::computeFinalRankings($state);
            $state['winner'] = $state['rankings'][0];
            $state['turnDeadlineMs'] = null;
            $events[] = [
                'type' => 'match:victory',
                'payload' => [
                    'winnerTeam' => $state['winner'],
                    'rankings'   => $state['rankings'],
                    'state'      => self::publicState($state),
                ],
            ];
            return true;
        }

        if ($newlyRanked === 1) {
            $events[] = [
                'type' => 'player:ranked',
                'payload' => [
                    'teamId' => $teamId,
                    'rank'   => 1,
                    'state'  => self::publicState($state),
                ],
            ];
            self::advanceTurn($state, $events);
            return true;
        }

        if ($bonusTurn) {
            $state['phase'] = 'waiting_roll';
            $state['diceFace'] = null;
            $state['diceValue'] = null;
            $state['isDoubleRoll'] = false;
            $state['armedDouble'] = false;
            $state['turnDeadlineMs'] = $now + self::TURN_TIMEOUT_MS + 1200;
            $state['_nextTickAt'] = $now + self::BOT_PACE_MS;
            $events[] = [
                'type' => 'turn:change',
                'payload' => [
                    'teamId'  => $state['currentTeam'],
                    'isBonus' => true,
                    'state'   => self::publicState($state),
                ],
            ];
        } else {
            self::advanceTurn($state, $events);
        }

        return true;
    }

    public static function advanceTurn(array &$state, array &$events): void
    {
        if ($state['phase'] === 'finished') {
            return;
        }
        $list = $state['activeTeams'];
        $idx = array_search($state['currentTeam'], $list, true);
        if ($idx === false) {
            $idx = 0;
        }
        $count = count($list);
        for ($step = 1; $step <= $count; $step++) {
            $cand = (int)$list[($idx + $step) % $count];
            $pCand = $state['players'][$cand] ?? null;
            if ($pCand && !empty($pCand['enabled']) && empty($pCand['left']) && !in_array($cand, $state['rankings'], true)) {
                $state['currentTeam'] = $cand;
                break;
            }
        }

        $now = self::nowMs();
        $state['phase'] = 'waiting_roll';
        $state['diceFace'] = null;
        $state['diceValue'] = null;
        $state['isDoubleRoll'] = false;
        $state['isTripleSix'] = false;
        $state['armedDouble'] = false;
        $state['validTokens'] = [];
        $state['sixStreak'] = 0;
        $state['turnNumber'] += 1;
        $state['turnDeadlineMs'] = $now + self::TURN_TIMEOUT_MS + 1200;
        $state['_nextTickAt'] = $now + self::BOT_PACE_MS;

        // Shield expires only when turn cycles back to the shielded player
        if (!empty($state['players'][$state['currentTeam']]['shieldActive'])) {
            $state['players'][$state['currentTeam']]['shieldActive'] = false;
        }

        $events[] = [
            'type' => 'turn:change',
            'payload' => [
                'teamId'  => $state['currentTeam'],
                'isBonus' => false,
                'state'   => self::publicState($state),
            ],
        ];
    }

    public static function leaveMatch(array &$state, int $teamId, array &$events): bool
    {
        if ($state['status'] !== 'playing' || $state['phase'] === 'finished') {
            return false;
        }
        $p = &$state['players'][$teamId];
        if (!$p || !empty($p['left'])) {
            return false;
        }

        // Player already finished and earned a podium spot (e.g. 1st place exiting to lobby):
        // detach their room session cleanly WITHOUT marking them as abandoned or wiping their finish!
        if (in_array($teamId, $state['rankings'], true)) {
            $p['joined'] = false;
            $p['isHost'] = false;
            unset($p);
            unset($state['_secrets'][(string)$teamId]);
            self::transferHostIfNeeded($state);
            return true;
        }

        $p['left'] = true;
        $p['enabled'] = false;
        $p['joined'] = false;
        $p['isHost'] = false;
        $p['isBot'] = false;
        $p['autoPlay'] = false;
        $p['shieldActive'] = false;
        $p['tokens'] = [-1, -1, -1, -1];
        unset($p);
        unset($state['_secrets'][(string)$teamId]);
        self::transferHostIfNeeded($state);

        if (!isset($state['abandoned']) || !is_array($state['abandoned'])) {
            $state['abandoned'] = [];
        }
        if (!in_array($teamId, $state['abandoned'], true)) {
            $state['abandoned'][] = $teamId;
        }

        $events[] = [
            'type' => 'player:left',
            'payload' => [
                'teamId' => $teamId,
                'name'   => $state['players'][$teamId]['name'],
                'state'  => self::publicState($state),
            ],
        ];

        $stillPlaying = [];
        foreach ($state['activeTeams'] as $tid) {
            $pt = $state['players'][$tid] ?? null;
            if ($pt && !empty($pt['enabled']) && empty($pt['left']) && !in_array($tid, $state['rankings'], true)) {
                $stillPlaying[] = (int)$tid;
            }
        }

        $activeNotLeft = count($stillPlaying) + count($state['rankings']);
        // End match immediately when <= 1 non-ranked player remains (forfeit victory!)
        if (count($stillPlaying) <= 1 || $activeNotLeft <= 1) {
            $state['status'] = 'finished';
            $state['phase'] = 'finished';
            $state['rankings'] = self::computeFinalRankings($state);
            $state['winner'] = $state['rankings'][0] ?? $teamId;
            $state['turnDeadlineMs'] = null;
            $events[] = [
                'type' => 'match:victory',
                'payload' => [
                    'winnerTeam' => $state['winner'],
                    'rankings'   => $state['rankings'],
                    'reason'     => 'forfeit',
                    'state'      => self::publicState($state),
                ],
            ];
            return true;
        }

        if ((int)$state['currentTeam'] === $teamId) {
            self::advanceTurn($state, $events);
        }

        return true;
    }

    private static function computeFinalRankings(array $state): array
    {
        $ordered = $state['rankings'];
        $remaining = [];
        $abandoned = [];
        foreach ($state['activeTeams'] as $tid) {
            if (in_array($tid, $ordered, true)) continue;
            if (!empty($state['players'][$tid]['left'])) {
                $abandoned[] = (int)$tid;
            } else {
                $remaining[] = (int)$tid;
            }
        }
        usort($remaining, function (int $a, int $b) use ($state): int {
            $pa = $state['players'][$a]['tokens'];
            $pb = $state['players'][$b]['tokens'];
            $finA = count(array_filter($pa, fn($x) => (int)$x === self::MAX_PROGRESS));
            $finB = count(array_filter($pb, fn($x) => (int)$x === self::MAX_PROGRESS));
            if ($finB !== $finA) return $finB <=> $finA;
            $progA = array_sum(array_map(fn($x) => max(0, (int)$x + 1), $pa));
            $progB = array_sum(array_map(fn($x) => max(0, (int)$x + 1), $pb));
            return $progB <=> $progA;
        });
        return array_merge($ordered, $remaining, array_reverse($abandoned));
    }

    /**
     * Driven on poll: executes 15s turn timeout -> autoPlay, and bot/autoPlay turns smoothly.
     */
    public static function tickRoom(array &$state, array &$events): bool
    {
        if ($state['status'] !== 'playing' || $state['phase'] === 'finished') {
            return false;
        }

        $now = self::nowMs();
        $tid = (int)$state['currentTeam'];
        $cur = $state['players'][$tid] ?? null;
        if (!$cur) {
            return false;
        }

        // Human 15s timeout -> activate server-authoritative autoPlay
        if (empty($cur['isBot']) && empty($cur['autoPlay'])) {
            $deadline = $state['turnDeadlineMs'] ?? null;
            if ($deadline !== null && $now >= $deadline) {
                self::setAutoPlay($state, $tid, true, $events);
                // Fall through to perform their automated action right away
            } else {
                return false;
            }
        } elseif ($now < ($state['_nextTickAt'] ?? 0)) {
            return false;
        }

        $cur = $state['players'][$tid];
        if ($state['phase'] === 'waiting_roll') {
            if (!empty($state['powerMode'])) {
                $hasOnTrack = false;
                $hasRoomDouble = false;
                foreach ($cur['tokens'] as $tp) {
                    if ($tp >= 0 && $tp <= 50) $hasOnTrack = true;
                    if ($tp >= 0 && $tp <= 44) $hasRoomDouble = true;
                }
                if (($cur['powers']['shield'] ?? 0) > 0 && empty($cur['shieldActive']) && $hasOnTrack && random_int(1, 100) <= 45) {
                    self::activateShield($state, $tid, true, $events);
                }
                if (($cur['powers']['double'] ?? 0) > 0 && empty($state['armedDouble']) && $hasRoomDouble && random_int(1, 100) <= 45) {
                    self::toggleDouble($state, $tid, true, $events);
                }
                if (($cur['powers']['control'] ?? 0) > 0 && random_int(1, 100) <= 45) {
                    $face = self::pickBotControlFace($state, $tid);
                    if ($face !== null) {
                        return self::useControl($state, $tid, $face, true, $events);
                    }
                }
            }
            return self::performRoll($state, $tid, true, $events);
        }

        if ($state['phase'] === 'choosing_token' && !empty($state['validTokens'])) {
            $pick = self::chooseBotToken($state, $tid, $state['validTokens'], (int)$state['diceValue']);
            return self::performMove($state, $tid, $pick, true, $events);
        }

        return false;
    }

    private static function pickBotControlFace(array $state, int $teamId): ?int
    {
        $p = $state['players'][$teamId];
        $isDouble = !empty($state['armedDouble']);
        $mult = $isDouble ? 2 : 1;
        $bestPlayable = null;
        for ($f = 6; $f >= 1; $f--) {
            $steps = $f * $mult;
            $valid = self::getValidTokens($state, $teamId, $steps, $f, $isDouble);
            if ($bestPlayable === null && !empty($valid)) {
                $bestPlayable = $f;
            }
            foreach ($valid as $idx) {
                $cur = (int)$p['tokens'][$idx];
                if ($cur >= 0 && $cur + $steps === self::MAX_PROGRESS) {
                    return $f;
                }
                $next = ($cur === -1) ? 0 : ($cur + $steps);
                $ti = self::progressToTrackIndex($teamId, $next);
                if ($ti !== null && !self::isSafeTrack($ti)) {
                    foreach ($state['players'] as $o) {
                        if (empty($o['enabled']) || $o['teamId'] === $teamId || !empty($o['shieldActive'])) continue;
                        foreach ($o['tokens'] as $op) {
                            if (self::progressToTrackIndex((int)$o['teamId'], (int)$op) === $ti) {
                                return $f;
                            }
                        }
                    }
                }
            }
        }
        return $bestPlayable;
    }

    private static function chooseBotToken(array $state, int $teamId, array $validTokens, int $steps): int
    {
        $p = $state['players'][$teamId];
        $bestToken = (int)$validTokens[0];
        $bestScore = -99999;
        $tiles = is_array($state['powerTiles'] ?? null) ? $state['powerTiles'] : [];

        foreach ($validTokens as $idx) {
            $cur = (int)$p['tokens'][$idx];
            $next = ($cur === -1) ? 0 : ($cur + $steps);
            $score = $next;

            if ($next === self::MAX_PROGRESS) $score += 200;

            $ti = self::progressToTrackIndex($teamId, $next);
            if ($ti !== null && !self::isSafeTrack($ti)) {
                foreach ($state['players'] as $o) {
                    if (empty($o['enabled']) || $o['teamId'] === $teamId || !empty($o['shieldActive'])) continue;
                    foreach ($o['tokens'] as $op) {
                        if (self::progressToTrackIndex((int)$o['teamId'], (int)$op) === $ti) {
                            $score += 165;
                            break 2;
                        }
                    }
                }
            }

            if ($ti !== null && !empty($state['powerMode']) && isset($tiles[(string)$ti])) $score += 75;
            if ($ti !== null && self::isSafeTrack($ti)) $score += 65;
            if ($cur === -1) $score += 95;
            if ($cur <= 50 && $next > 50) $score += 85;

            if ($score > $bestScore) {
                $bestScore = $score;
                $bestToken = (int)$idx;
            }
        }
        return $bestToken;
    }
}
