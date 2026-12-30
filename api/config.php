<?php
/**
 * LUDOCO — Database Configuration (InfinityFree MySQL + Local XAMPP)
 *
 * Para desplegar en InfinityFree:
 * 1. Crea una base de datos MySQL en tu panel de InfinityFree.
 * 2. Rellena DB_HOST, DB_NAME, DB_USER y DB_PASS abajo con los datos del panel.
 * 3. Cambia DB_DRIVER a 'mysql'. Las tablas se crean automáticamente en la primera petición
 *    (o puedes importar api/schema.sql manualmente desde phpMyAdmin).
 */

declare(strict_types=1);

// Opcional en producción (InfinityFree): guarda tus credenciales en api/config.prod.php
// para poder actualizar el resto de archivos sin sobrescribir tu conexión MySQL.
if (is_file(__DIR__ . '/config.prod.php')) {
    return require __DIR__ . '/config.prod.php';
}

return [
    // 'auto' usa MySQL si está activo y cae a SQLite local en XAMPP si MySQL está apagado.
    // En InfinityFree pon 'mysql'.
    'driver' => getenv('LUDOCO_DB_DRIVER') ?: 'auto',

    // Datos MySQL (InfinityFree ejemplo: host 'sql123.infinityfree.com', name 'if0_123456_ludoco')
    'host'   => getenv('LUDOCO_DB_HOST') ?: '127.0.0.1',
    'port'   => (int)(getenv('LUDOCO_DB_PORT') ?: 3306),
    'name'   => getenv('LUDOCO_DB_NAME') ?: 'ludoco',
    'user'   => getenv('LUDOCO_DB_USER') ?: 'root',
    'pass'   => getenv('LUDOCO_DB_PASS') !== false ? getenv('LUDOCO_DB_PASS') : '',

    // Respaldo automático solo para desarrollo local sin MySQL encendido
    'sqlite_path' => __DIR__ . '/data/ludoco.sqlite',
];
