<?php
/**
 * LUDOCO — Production PHP + MySQL JSON API (InfinityFree & XAMPP Ready)
 */

declare(strict_types=1);

ini_set('display_errors', '0');
error_reporting(E_ALL);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: same-origin');

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/engine.php';

function respond(array $data, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function readJsonBody(): array
{
    $raw = file_get_contents('php://input', false, null, 0, 65536);
    if ($raw === false || $raw === '') {
        return [];
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : [];
}

function normalizeCode(string $raw): string
{
    $code = strtoupper(trim($raw));
    if (!preg_match('/^LDC-[A-Z0-9]{4}$/', $code)) {
        respond(['ok' => false, 'error' => 'Código de sala inválido (formato LDC-XXXX)'], 400);
    }
    return $code;
}

function persistRoom(PDO $pdo, array $row, array $state, array $events): array
{
    $seq = (int)$row['last_seq'];
    $now = time();

    if ($events) {
        $ins = $pdo->prepare(
            'INSERT INTO room_events (room_code, seq, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)'
        );
        foreach ($events as &$ev) {
            $seq += 1;
            $ev['seq'] = $seq;
            $ins->execute([
                $row['code'],
                $seq,
                $ev['type'],
                json_encode($ev['payload'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                $now,
            ]);
        }
        unset($ev);
        // Keep room_events lean on shared MySQL hosts (keep latest 80 events per room)
        if ($seq > 100 && ($seq % 50) === 0) {
            $pdo->prepare('DELETE FROM room_events WHERE room_code = ? AND seq <= ?')->execute([$row['code'], $seq - 80]);
        }
    }

    $version = (int)$row['version'] + 1;
    $hostToken = (string)($state['_secrets'][(string)($state['hostTeam'] ?? 0)] ?? $row['host_token']);
    $upd = $pdo->prepare(
        'UPDATE rooms SET host_token = ?, status = ?, player_count = ?, power_mode = ?, version = ?, last_seq = ?, state_json = ?, updated_at = ? WHERE code = ?'
    );
    $upd->execute([
        $hostToken,
        $state['status'],
        (int)$state['playerCount'],
        !empty($state['powerMode']) ? 1 : 0,
        $version,
        $seq,
        json_encode($state, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        $now,
        $row['code'],
    ]);

    return [$version, $seq, $events];
}

try {
    $action = (string)($_GET['action'] ?? '');
    $method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
    if ($action !== 'health' && $action !== 'poll' && $method !== 'POST') {
        respond(['ok' => false, 'error' => 'Método no permitido'], 405);
    }
    $body   = readJsonBody();

    if ($action === 'health') {
        [$pdo, $driver] = LudocoDB::connect();
        respond(['ok' => true, 'driver' => $driver, 'time' => time()]);
    }

    if ($action === 'create') {
        [$pdo] = LudocoDB::connect();
        // Lightweight periodic pruning & anti-flood guard for shared MySQL quotas
        if (random_int(1, 10) === 1) {
            LudocoDB::pruneExpired($pdo);
        }
        $recentStmt = $pdo->prepare('SELECT COUNT(*) FROM rooms WHERE created_at >= ?');
        $recentStmt->execute([time() - 60]);
        if ((int)$recentStmt->fetchColumn() >= 40) {
            LudocoDB::pruneExpired($pdo, 1800);
            respond(['ok' => false, 'error' => 'Demasiadas salas creadas, intenta en un momento'], 429);
        }

        $name        = LudocoEngine::sanitizeName((string)($body['playerName'] ?? 'Player 01'));
        $avatar      = LudocoEngine::sanitizeAvatar($body['playerAvatar'] ?? null);
        $playerCount = in_array((int)($body['playerCount'] ?? 4), [2, 3, 4], true) ? (int)$body['playerCount'] : 4;
        $playerTeam  = max(0, min(3, (int)($body['playerTeam'] ?? 0)));
        $powerMode   = !empty($body['powerMode']);
        $fillBots    = array_key_exists('fillBots', $body) ? (bool)$body['fillBots'] : true;

        $requestedCode = strtoupper(trim((string)($body['code'] ?? '')));
        $code = preg_match('/^LDC-[A-Z0-9]{4}$/', $requestedCode) ? $requestedCode : LudocoEngine::generateCode();

        // Ensure unique code
        $chk = $pdo->prepare('SELECT 1 FROM rooms WHERE code = ?');
        for ($attempt = 0; $attempt < 6; $attempt++) {
            $chk->execute([$code]);
            if (!$chk->fetch()) break;
            $code = LudocoEngine::generateCode();
        }

        $hostToken = LudocoEngine::generateToken();
        $state = LudocoEngine::createRoomState($code, $hostToken, $name, $playerCount, $playerTeam, $powerMode, $fillBots, $avatar);
        $now = time();

        $pdo->prepare(
            'INSERT INTO rooms (code, host_token, status, player_count, power_mode, version, last_seq, state_json, updated_at, created_at)
             VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)'
        )->execute([
            $code,
            $hostToken,
            'waiting',
            $playerCount,
            $powerMode ? 1 : 0,
            json_encode($state, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
            $now,
            $now,
        ]);

        respond([
            'ok'          => true,
            'code'        => $code,
            'playerToken' => $hostToken,
            'teamId'      => $playerTeam,
            'isHost'      => true,
            'version'     => 1,
            'lastSeq'     => 0,
            'state'       => LudocoEngine::publicState($state, $playerTeam),
        ]);
    }

    $code  = normalizeCode((string)($body['code'] ?? $_GET['code'] ?? ''));
    $token = (string)($_SERVER['HTTP_X_PLAYER_TOKEN'] ?? $body['token'] ?? $_GET['token'] ?? '');

    if ($action === 'join') {
        $name = LudocoEngine::sanitizeName((string)($body['playerName'] ?? 'Jugador'));
        $avatar = LudocoEngine::sanitizeAvatar($body['playerAvatar'] ?? null);
        $preferredTeam = isset($body['playerTeam']) ? (int)$body['playerTeam'] : null;

        $res = LudocoDB::withRoomLock($code, function (PDO $pdo, ?array $row) use ($name, $avatar, $preferredTeam, $token) {
            if (!$row) {
                respond(['ok' => false, 'error' => 'Sala no encontrada'], 404);
            }
            $state = json_decode($row['state_json'], true);

            // Reconnect if client already holds a valid token for this room
            $existingTid = LudocoEngine::resolveTeamByToken($state, $token);
            if ($existingTid !== null) {
                return [
                    'ok'          => true,
                    'code'        => $row['code'],
                    'playerToken' => $token,
                    'teamId'      => $existingTid,
                    'isHost'      => ($existingTid === (int)$state['hostTeam']),
                    'version'     => (int)$row['version'],
                    'lastSeq'     => (int)$row['last_seq'],
                    'state'       => LudocoEngine::publicState($state, $existingTid),
                ];
            }

            if ($state['status'] !== 'waiting' && $state['status'] !== 'finished') {
                respond(['ok' => false, 'error' => 'La partida ya comenzó'], 409);
            }

            $seatPool = ($state['status'] === 'finished') ? [0, 1, 2, 3] : $state['activeTeams'];
            $openTeams = [];
            foreach ($seatPool as $tid) {
                if (empty($state['players'][$tid]['joined'])) {
                    $openTeams[] = (int)$tid;
                }
            }
            if (!$openTeams) {
                respond(['ok' => false, 'error' => 'La sala está llena'], 409);
            }

            $assigned = ($preferredTeam !== null && in_array($preferredTeam, $openTeams, true))
                ? $preferredTeam
                : $openTeams[0];

            $newToken = LudocoEngine::generateToken();
            $state['_secrets'][(string)$assigned] = $newToken;
            $state['players'][$assigned]['joined'] = true;
            $state['players'][$assigned]['left']   = false;
            $state['players'][$assigned]['name']   = $name;
            $state['players'][$assigned]['avatar'] = $avatar;
            if ($state['status'] === 'finished') {
                if (!in_array($assigned, $state['activeTeams'], true)) {
                    $state['activeTeams'][] = $assigned;
                    sort($state['activeTeams']);
                    $state['playerCount'] = count($state['activeTeams']);
                }
                if (!in_array($assigned, $state['rematchReady'], true)) {
                    $state['rematchReady'][] = $assigned;
                }
            }

            $events = [[
                'type' => 'room:update',
                'payload' => LudocoEngine::publicState($state),
            ]];
            [$ver, $seq] = persistRoom($pdo, $row, $state, $events);

            return [
                'ok'          => true,
                'code'        => $row['code'],
                'playerToken' => $newToken,
                'teamId'      => $assigned,
                'isHost'      => false,
                'version'     => $ver,
                'lastSeq'     => $seq,
                'state'       => LudocoEngine::publicState($state, $assigned),
            ];
        });

        respond($res);
    }

    if ($action === 'update_room') {
        $res = LudocoDB::withRoomLock($code, function (PDO $pdo, ?array $row) use ($token, $body) {
            if (!$row) respond(['ok' => false, 'error' => 'Sala no encontrada'], 404);
            if (!hash_equals($row['host_token'], $token)) respond(['ok' => false, 'error' => 'Solo el anfitrión puede cambiar las reglas'], 403);

            $state = json_decode($row['state_json'], true);
            if ($state['status'] !== 'waiting') respond(['ok' => false, 'error' => 'La partida ya inició'], 409);

            if (array_key_exists('powerMode', $body)) {
                $state['powerMode'] = !empty($body['powerMode']);
            }
            if (array_key_exists('fillBots', $body)) {
                $state['fillBots'] = (bool)$body['fillBots'];
            }
            if (isset($body['playerCount']) && in_array((int)$body['playerCount'], [2, 3, 4], true)) {
                $newCount = (int)$body['playerCount'];
                $newActive = LudocoEngine::activeTeamsFor($newCount, (int)$state['hostTeam']);
                $allJoinedFit = true;
                foreach ($state['players'] as $pl) {
                    if (!empty($pl['joined']) && !in_array((int)$pl['teamId'], $newActive, true)) {
                        $allJoinedFit = false;
                        break;
                    }
                }
                if ($allJoinedFit) {
                    $state['playerCount'] = $newCount;
                    $state['activeTeams'] = $newActive;
                    foreach ($state['players'] as &$p) {
                        $p['enabled'] = in_array($p['teamId'], $state['activeTeams'], true);
                    }
                    unset($p);
                }
            }
            if (isset($body['playerName'])) {
                $hostTid = (int)$state['hostTeam'];
                $state['players'][$hostTid]['name'] = LudocoEngine::sanitizeName((string)$body['playerName'], $state['players'][$hostTid]['name']);
            }
            if (array_key_exists('playerAvatar', $body)) {
                $hostTid = (int)$state['hostTeam'];
                $state['players'][$hostTid]['avatar'] = LudocoEngine::sanitizeAvatar($body['playerAvatar']);
            }

            $events = [['type' => 'room:update', 'payload' => LudocoEngine::publicState($state)]];
            [$ver, $seq] = persistRoom($pdo, $row, $state, $events);
            return [
                'ok'      => true,
                'version' => $ver,
                'lastSeq' => $seq,
                'state'   => LudocoEngine::publicState($state, (int)$state['hostTeam']),
            ];
        });
        respond($res);
    }

    if ($action === 'start') {
        $res = LudocoDB::withRoomLock($code, function (PDO $pdo, ?array $row) use ($token) {
            if (!$row) respond(['ok' => false, 'error' => 'Sala no encontrada'], 404);
            if (!hash_equals($row['host_token'], $token)) respond(['ok' => false, 'error' => 'Solo el anfitrión puede iniciar'], 403);

            $state = json_decode($row['state_json'], true);
            if ($state['status'] !== 'waiting') respond(['ok' => false, 'error' => 'La partida ya comenzó'], 409);

            $fillBots = array_key_exists('fillBots', $state) ? (bool)$state['fillBots'] : true;
            $joinedCount = count(array_filter($state['players'], fn($p) => !empty($p['enabled']) && !empty($p['joined'])));
            if (!$fillBots && $joinedCount < 2) {
                respond(['ok' => false, 'error' => 'En modo Solo amigos necesitas al menos 2 jugadores'], 409);
            }

            $events = [];
            LudocoEngine::startMatch($state, $events);
            [$ver, $seq, $savedEvents] = persistRoom($pdo, $row, $state, $events);

            return [
                'ok'      => true,
                'version' => $ver,
                'lastSeq' => $seq,
                'events'  => $savedEvents,
                'state'   => LudocoEngine::publicState($state, (int)$state['hostTeam']),
            ];
        });
        respond($res);
    }

    if ($action === 'poll') {
        $since   = max(0, (int)($_GET['since'] ?? 0));
        $version = max(0, (int)($_GET['v'] ?? 0));

        // Fast-path read without write lock if unchanged and no bot/timeout tick is due
        [$pdo] = LudocoDB::connect();
        $stmt = $pdo->prepare('SELECT * FROM rooms WHERE code = ?');
        $stmt->execute([$code]);
        $quick = $stmt->fetch();
        if (!$quick) {
            respond(['ok' => false, 'error' => 'Sala no encontrada'], 404);
        }

        $quickState = json_decode($quick['state_json'], true);
        $viewerTid = LudocoEngine::resolveTeamByToken($quickState, $token);
        if ($viewerTid === null) {
            respond(['ok' => false, 'error' => 'Token de jugador inválido'], 403);
        }
        $nowMs = LudocoEngine::nowMs();

        $needsTick = false;
        if ($quickState['status'] === 'playing' && $quickState['phase'] !== 'finished') {
            $cur = $quickState['players'][$quickState['currentTeam']] ?? null;
            if ($cur && (!empty($cur['isBot']) || !empty($cur['autoPlay']))) {
                $needsTick = $nowMs >= ($quickState['_nextTickAt'] ?? 0);
            } elseif ($cur && !empty($quickState['turnDeadlineMs']) && $nowMs >= $quickState['turnDeadlineMs']) {
                $needsTick = true;
            }
        }

        if (!$needsTick && (int)$quick['version'] === $version && (int)$quick['last_seq'] <= $since) {
            respond(['ok' => true, 'unchanged' => true, 'version' => (int)$quick['version'], 'lastSeq' => (int)$quick['last_seq']]);
        }

        if ($needsTick) {
            LudocoDB::withRoomLock($code, function (PDO $pdo, ?array $row) {
                if (!$row) return;
                $st = json_decode($row['state_json'], true);
                $ev = [];
                if (LudocoEngine::tickRoom($st, $ev) || $ev) {
                    persistRoom($pdo, $row, $st, $ev);
                }
            });
            $stmt->execute([$code]);
            $quick = $stmt->fetch();
            $quickState = json_decode($quick['state_json'], true);
        }

        $evStmt = $pdo->prepare('SELECT seq, event_type, payload_json FROM room_events WHERE room_code = ? AND seq > ? ORDER BY seq ASC LIMIT 60');
        $evStmt->execute([$code, $since]);
        $events = [];
        while ($er = $evStmt->fetch()) {
            $events[] = [
                'seq'     => (int)$er['seq'],
                'type'    => $er['event_type'],
                'payload' => json_decode($er['payload_json'], true),
            ];
        }

        respond([
            'ok'      => true,
            'version' => (int)$quick['version'],
            'lastSeq' => (int)$quick['last_seq'],
            'events'  => $events,
            'state'   => LudocoEngine::publicState($quickState, $viewerTid),
        ]);
    }

    // Authenticated in-game actions
    $res = LudocoDB::withRoomLock($code, function (PDO $pdo, ?array $row) use ($action, $token, $body) {
        if (!$row) respond(['ok' => false, 'error' => 'Sala no encontrada'], 404);
        $state = json_decode($row['state_json'], true);
        $tid = LudocoEngine::resolveTeamByToken($state, $token);
        if ($tid === null) respond(['ok' => false, 'error' => 'Token de jugador inválido'], 403);

        $events = [];
        $changed = false;

        switch ($action) {
            case 'roll':
                $changed = LudocoEngine::performRoll($state, $tid, false, $events);
                break;

            case 'move':
                $tokenIdx = (int)($body['tokenIndex'] ?? -1);
                $changed = LudocoEngine::performMove($state, $tid, $tokenIdx, false, $events);
                break;

            case 'power':
                $power = (string)($body['power'] ?? '');
                if ($power === 'double') {
                    $changed = LudocoEngine::toggleDouble($state, $tid, false, $events);
                } elseif ($power === 'shield') {
                    $changed = LudocoEngine::activateShield($state, $tid, false, $events);
                } elseif ($power === 'control') {
                    $face = (int)($body['face'] ?? 0);
                    $changed = LudocoEngine::useControl($state, $tid, $face, false, $events);
                }
                break;

            case 'autoplay':
                $active = !empty($body['active']);
                $changed = LudocoEngine::setAutoPlay($state, $tid, $active, $events);
                break;

            case 'emote':
            case 'chat':
            case 'interact':
                $nowMs = LudocoEngine::nowMs();
                $lastSocial = (int)($state['_lastSocialAt'][(string)$tid] ?? 0);
                if (($nowMs - $lastSocial) < 450) {
                    respond(['ok' => false, 'error' => 'Espera un momento antes de enviar otro'], 429);
                }
                if ($action === 'emote') {
                    $emoteId = preg_replace('/[^a-z0-9_-]/i', '', (string)($body['emoteId'] ?? '')) ?: 'fino';
                    $label   = LudocoEngine::cutUtf8(trim((string)($body['label'] ?? '')), 24);
                    $events[] = [
                        'type' => 'emote:received',
                        'payload' => ['teamId' => $tid, 'emoteId' => $emoteId, 'label' => $label],
                    ];
                    $state['_lastSocialAt'][(string)$tid] = $nowMs;
                    $changed = true;
                } elseif ($action === 'chat') {
                    $text = LudocoEngine::sanitizeChat((string)($body['text'] ?? ''));
                    if ($text !== '') {
                        $events[] = [
                            'type' => 'chat:received',
                            'payload' => ['teamId' => $tid, 'text' => $text],
                        ];
                        $state['_lastSocialAt'][(string)$tid] = $nowMs;
                        $changed = true;
                    }
                } else {
                    $allowed = ['chancla', 'escoba', 'te', 'flores', 'tomate', 'huevo', 'puno', 'nalgada', 'silencio', 'corazon'];
                    $itemId = (string)($body['itemId'] ?? '');
                    $targetTeam = isset($body['targetTeam']) ? (int)$body['targetTeam'] : -1;
                    if (
                        in_array($itemId, $allowed, true) &&
                        $targetTeam >= 0 && $targetTeam <= 3 &&
                        $targetTeam !== $tid &&
                        !empty($state['players'][$targetTeam]['enabled'])
                    ) {
                        $events[] = [
                            'type' => 'interact:received',
                            'payload' => ['fromTeam' => $tid, 'targetTeam' => $targetTeam, 'itemId' => $itemId],
                        ];
                        $state['_lastSocialAt'][(string)$tid] = $nowMs;
                        $changed = true;
                    }
                }
                break;

            case 'rematch_ready':
                if ($state['status'] === 'finished') {
                    if (!in_array($tid, $state['rematchReady'], true)) {
                        $state['rematchReady'][] = $tid;
                    }
                    $events[] = [
                        'type' => 'rematch:update',
                        'payload' => [
                            'rematchReady' => $state['rematchReady'],
                            'state'        => LudocoEngine::publicState($state),
                        ],
                    ];
                    $changed = true;
                }
                break;

            case 'rematch_start':
                if ($state['status'] !== 'finished' || !hash_equals($row['host_token'], $token)) {
                    respond(['ok' => false, 'error' => 'Solo el anfitrión puede reiniciar la partida'], 403);
                }
                $humanJoined = count(array_filter($state['players'], fn($p) => !empty($p['joined'])));
                $othersReady = count(array_filter($state['rematchReady'], fn($r) => (int)$r !== (int)$state['hostTeam']));
                $fillBots = array_key_exists('fillBots', $state) ? (bool)$state['fillBots'] : true;
                if (!$fillBots && $humanJoined < 2) {
                    respond(['ok' => false, 'error' => 'Necesitas al menos 2 jugadores para la revancha'], 409);
                }
                if ($humanJoined > 1 && $othersReady < 1) {
                    respond(['ok' => false, 'error' => 'Esperando al menos 1 jugador listo'], 409);
                }
                LudocoEngine::startMatch($state, $events);
                $changed = true;
                break;

            case 'leave':
                if ($state['status'] === 'waiting') {
                    $state['players'][$tid]['joined'] = false;
                    $state['players'][$tid]['isHost'] = false;
                    $state['players'][$tid]['name']   = LudocoEngine::BOT_NAMES[$tid];
                    $state['players'][$tid]['avatar'] = null;
                    unset($state['_secrets'][(string)$tid]);
                    if (empty($state['_secrets'])) {
                        $pdo->prepare('DELETE FROM room_events WHERE room_code = ?')->execute([$row['code']]);
                        $pdo->prepare('DELETE FROM rooms WHERE code = ?')->execute([$row['code']]);
                        return ['ok' => true, 'deleted' => true];
                    }
                    LudocoEngine::transferHostIfNeeded($state);
                    $events[] = ['type' => 'room:update', 'payload' => LudocoEngine::publicState($state)];
                    $changed = true;
                } elseif ($state['status'] === 'finished') {
                    $state['players'][$tid]['joined'] = false;
                    $state['players'][$tid]['isHost'] = false;
                    $state['players'][$tid]['left']   = true;
                    $state['rematchReady'] = array_values(array_filter(
                        $state['rematchReady'],
                        fn($r) => (int)$r !== $tid
                    ));
                    unset($state['_secrets'][(string)$tid]);
                    if (empty($state['_secrets'])) {
                        $pdo->prepare('DELETE FROM room_events WHERE room_code = ?')->execute([$row['code']]);
                        $pdo->prepare('DELETE FROM rooms WHERE code = ?')->execute([$row['code']]);
                        return ['ok' => true, 'deleted' => true];
                    }
                    LudocoEngine::transferHostIfNeeded($state);
                    $events[] = ['type' => 'room:update', 'payload' => LudocoEngine::publicState($state)];
                    $changed = true;
                } elseif ($state['status'] === 'playing') {
                    // Real forfeit exit: removes player's pawns, notifies table, awards victory if only 1 remains
                    $changed = LudocoEngine::leaveMatch($state, $tid, $events);
                }
                break;

            default:
                respond(['ok' => false, 'error' => 'Acción desconocida'], 400);
        }

        if (!$changed) {
            return [
                'ok'      => false,
                'error'   => 'Jugada no válida en este momento',
                'version' => (int)$row['version'],
                'lastSeq' => (int)$row['last_seq'],
                'state'   => LudocoEngine::publicState($state, $tid),
            ];
        }

        [$ver, $seq, $savedEvents] = persistRoom($pdo, $row, $state, $events);
        return [
            'ok'      => true,
            'version' => $ver,
            'lastSeq' => $seq,
            'events'  => $savedEvents,
            'state'   => LudocoEngine::publicState($state, $tid),
        ];
    });

    respond($res);
} catch (Throwable $e) {
    respond([
        'ok'    => false,
        'error' => 'Error interno del servidor',
    ], 500);
}
