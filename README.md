# LUDOCO

**Cuatro colores. Un solo trono.**

Juego web multijugador de Ludo por **Ecuoia Studio**, construido con gráficos vectoriales propios, animaciones fluidas en GSAP 3, sonido procedural en Web Audio API y backend autoritativo en PHP + MySQL.

## Modos de juego

- **Vs Bots:** partidas de 2, 3 o 4 jugadores contra IA.
- **Local:** multijugador en el mismo dispositivo (2P, 3P o 4P).
- **Sala Online:** salas privadas por código (`LDC-XXXX`) con opción de rellenar espacios con bots o jugar **Solo amigos**, traspaso automático de anfitrión y sala de revancha.
  - **Modo Clásico:** reglas tradicionales de Ludo con zonas seguras, capturas y podio.
  - **Modo Poder:** casillas especiales distribuidas de forma equitativa por cuadrante con cuatro poderes acumulables e instantáneos:
    - **`+1` Tiro:** otorga un lanzamiento extra al instante.
    - **`×2` Doble:** lanza dos dados simultáneos y avanza el doble con fichas en tablero.
    - **`Escudo`:** protege tus fichas contra capturas durante una ronda completa.
    - **`Control`:** elige la cara exacta del dado (`1–6`).

## Características principales

- **Perspectiva fija para cada jugador:** en online cada participante ve su base siempre en la esquina inferior izquierda, rotando el tablero a su vista.
- **Dado balanceado y transparente:** bolsa mezclada por jugador combinada con reglas simétricas anti-frustración iguales para humanos y bots.
- **Social en partida:** foto de perfil opcional, chat rápido sobre la base, emotes ilustrados por categoría y 10 interacciones animadas entre avatares con efectos de sonido propios.
- **Rendimiento adaptable:** alternancia entre **FX Full** y **FX Suave** (optimizado para celulares de gama media y baja) con preferencia guardada.
- **Audio 100% procedural:** efectos de dado, saltos, capturas, poderes e interacciones generados en tiempo real con Web Audio API, sin archivos externos.

## Controles (PC)

- `Espacio`: lanzar dado (o mover automáticamente si hay una sola jugada válida).
- `1`–`4`: seleccionar ficha.
- `Esc`: cerrar paneles y modales.

## Stack

- **Frontend:** HTML5, CSS3, JavaScript ES Modules, SVG personalizado, GSAP 3 (`CustomEase`, `MotionPathPlugin`), Web Audio API.
- **Backend:** PHP 8+, PDO (MySQL InnoDB / SQLite).
