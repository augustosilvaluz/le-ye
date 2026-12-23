/* ==========================================================================
   Lè Yè (乐夜) — Chinese Radical Match-3 Engine
   Static, zero-backend, bedtime-friendly PWA
   ========================================================================== */

(() => {
  'use strict';

  const GRID_SIZE = 6;
  const STORAGE_KEY = 'leye_state_v1';
  const SWIPE_THRESHOLD = 22;
  const HINT_DELAY_MS = 10000;
  const AFK_DELAY_MS = 30000;
  const BOARD_GAP = 6;

  // D4–D6 Chinese Pentatonic Scale (Hz) — warm, expressive guzheng & temple bell chimes
  const PENTATONIC_HZ = [293.66, 329.63, 369.99, 440.00, 493.88, 587.33, 659.25, 739.99, 880.00, 987.77, 1174.66];

  const LEVEL_SUBTITLES = {
    'nature-1': 'A soft lantern flickers along the stream and bamboo grove.',
    'nature-2': 'Warm embers settle beneath quiet courtyard stones.',
    'nature-3': 'Misty peaks glow softly across the midnight river.',
    'home-1': 'Warm light rests on the threshold of a quiet room.',
    'home-2': 'Peace fills the sheltered courtyard tonight.',
    'home-3': 'Paper lanterns sway behind woven silk curtains.',
    'people-1': 'Kindred companions share a quiet evening cup.',
    'people-2': 'Gentle words drift lightly through the night air.',
    'people-3': 'Heavy eyelids rest beneath calm starlight.',
    'motion-1': 'Open hands let go of the day’s small worries.',
    'motion-2': 'An unhurried evening stroll slows every thought.',
    'motion-3': 'Quiet strength carries you gently into sleep.'
  };

  /* ========================================================================
     1. Pure Grid Logic Engine (Deterministic & Unit-Testable)
     ======================================================================== */

  function cloneCoordKey(r, c) {
    return `${r},${c}`;
  }

  function isInBounds(r, c) {
    return r >= 0 && r < GRID_SIZE && c >= 0 && c < GRID_SIZE;
  }

  function isAdjacent(a, b) {
    return Math.abs(a.row - b.row) + Math.abs(a.col - b.col) === 1;
  }

  function getLevelCharPool(world, level) {
    const byRadical = new Map();
    const all = [];
    const activeSet = new Set(level.activeRadicals);

    for (const radId of level.activeRadicals) {
      if (!activeSet.has(radId)) continue;
      const sorted = world.characters
        .filter((ch) => ch.radicalId === radId)
        .slice()
        .sort((a, b) => a.hsk - b.hsk);
      const sliced = sorted.slice(0, level.charsPerRadical);
      byRadical.set(radId, sliced);
      all.push(...sliced);
    }

    return { byRadical, all };
  }

  function isStoneTile(tile) {
    return Boolean(tile && tile.stoneHp > 0);
  }

  function isScrollTile(tile) {
    return Boolean(tile && tile.isScroll);
  }

  function isSilkTile(tile) {
    return Boolean(tile && tile.silk > 0);
  }

  function isSwappableTile(tile) {
    return Boolean(tile && !isStoneTile(tile) && !isScrollTile(tile) && !isSilkTile(tile));
  }

  function isFallingTile(tile) {
    return Boolean(tile && !isStoneTile(tile) && !isSilkTile(tile));
  }

  function createInkGrid(level) {
    const matrix = Array.from({ length: GRID_SIZE }, () => new Array(GRID_SIZE).fill(0));
    const coords = level && level.obstacles && Array.isArray(level.obstacles.ink)
      ? level.obstacles.ink
      : [];
    for (const pair of coords) {
      const [r, c] = pair;
      if (isInBounds(r, c)) matrix[r][c] = 1;
    }
    return matrix;
  }

  function calculateEarnedStars(moves, par) {
    const p = par && typeof par.three === 'number' && typeof par.two === 'number'
      ? par
      : { three: 18, two: 25 };
    if (moves <= p.three) return 3;
    if (moves <= p.two) return 2;
    return 1;
  }

  function isMatchableTile(tile) {
    return Boolean(tile && tile.radicalId && tile.special !== 'lantern' && !isStoneTile(tile) && !isScrollTile(tile));
  }

  /**
   * Detect horizontal and vertical runs of >= 3 sharing radicalId,
   * merge intersecting same-radical runs into connected clusters,
   * and determine special tile spawn type:
   *  - maxH >= 5 || maxV >= 5 || (hasH && hasV) => 'lantern'
   *  - else maxH === 4 => 'row'
   *  - else maxV === 4 => 'col'
   *  - else null
   */
  function findMatchGroups(grid) {
    const runs = [];

    // Horizontal runs
    for (let r = 0; r < GRID_SIZE; r++) {
      let c = 0;
      while (c < GRID_SIZE) {
        const start = grid[r][c];
        if (!isMatchableTile(start)) {
          c++;
          continue;
        }
        let end = c + 1;
        while (end < GRID_SIZE && isMatchableTile(grid[r][end]) && grid[r][end].radicalId === start.radicalId) {
          end++;
        }
        const len = end - c;
        if (len >= 3) {
          const cells = [];
          for (let k = c; k < end; k++) cells.push({ row: r, col: k });
          runs.push({ radicalId: start.radicalId, orientation: 'h', length: len, cells });
        }
        c = end;
      }
    }

    // Vertical runs
    for (let c = 0; c < GRID_SIZE; c++) {
      let r = 0;
      while (r < GRID_SIZE) {
        const start = grid[r][c];
        if (!isMatchableTile(start)) {
          r++;
          continue;
        }
        let end = r + 1;
        while (end < GRID_SIZE && isMatchableTile(grid[end][c]) && grid[end][c].radicalId === start.radicalId) {
          end++;
        }
        const len = end - r;
        if (len >= 3) {
          const cells = [];
          for (let k = r; k < end; k++) cells.push({ row: k, col: c });
          runs.push({ radicalId: start.radicalId, orientation: 'v', length: len, cells });
        }
        r = end;
      }
    }

    if (runs.length === 0) return [];

    // Union runs that share at least one cell and the same radicalId
    const visitedRun = new Array(runs.length).fill(false);
    const cellToRuns = new Map();
    runs.forEach((run, idx) => {
      for (const cell of run.cells) {
        const key = cloneCoordKey(cell.row, cell.col);
        if (!cellToRuns.has(key)) cellToRuns.set(key, []);
        cellToRuns.get(key).push(idx);
      }
    });

    const groups = [];
    for (let i = 0; i < runs.length; i++) {
      if (visitedRun[i]) continue;
      const queue = [i];
      visitedRun[i] = true;
      const radicalId = runs[i].radicalId;
      let maxH = 0;
      let maxV = 0;
      let hasH = false;
      let hasV = false;
      const cellMap = new Map();

      while (queue.length > 0) {
        const idx = queue.shift();
        const run = runs[idx];
        if (run.orientation === 'h') {
          hasH = true;
          if (run.length > maxH) maxH = run.length;
        } else {
          hasV = true;
          if (run.length > maxV) maxV = run.length;
        }

        for (const cell of run.cells) {
          const key = cloneCoordKey(cell.row, cell.col);
          cellMap.set(key, cell);
          const neighbors = cellToRuns.get(key) || [];
          for (const nIdx of neighbors) {
            if (!visitedRun[nIdx] && runs[nIdx].radicalId === radicalId) {
              visitedRun[nIdx] = true;
              queue.push(nIdx);
            }
          }
        }
      }

      let specialToSpawn = null;
      if (maxH >= 5 || maxV >= 5 || (hasH && hasV)) {
        specialToSpawn = 'lantern';
      } else if (maxH === 4) {
        specialToSpawn = 'row';
      } else if (maxV === 4) {
        specialToSpawn = 'col';
      }

      groups.push({
        radicalId,
        cells: Array.from(cellMap.values()),
        maxH,
        maxV,
        hasH,
        hasV,
        specialToSpawn
      });
    }

    return groups;
  }

  function isSpecialPairSwap(a, b) {
    if (!isSwappableTile(a) || !isSwappableTile(b)) return false;
    if (a.special === 'lantern' || b.special === 'lantern') return true;
    const isPureA = a.special === 'row' || a.special === 'col';
    const isPureB = b.special === 'row' || b.special === 'col';
    return isPureA && isPureB;
  }

  function swapInGrid(grid, a, b) {
    const temp = grid[a.row][a.col];
    grid[a.row][a.col] = grid[b.row][b.col];
    grid[b.row][b.col] = temp;
    if (grid[a.row][a.col]) {
      grid[a.row][a.col].row = a.row;
      grid[a.row][a.col].col = a.col;
    }
    if (grid[b.row][b.col]) {
      grid[b.row][b.col].row = b.row;
      grid[b.row][b.col].col = b.col;
    }
  }

  function findValidMoves(grid) {
    const moves = [];
    const dirs = [
      [0, 1],
      [1, 0]
    ];

    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tileA = grid[r][c];
        if (!isSwappableTile(tileA)) continue;
        for (const [dr, dc] of dirs) {
          const nr = r + dr;
          const nc = c + dc;
          if (!isInBounds(nr, nc)) continue;
          const tileB = grid[nr][nc];
          if (!isSwappableTile(tileB)) continue;

          if (isSpecialPairSwap(tileA, tileB)) {
            moves.push({ a: { row: r, col: c }, b: { row: nr, col: nc } });
            continue;
          }

          if (tileA.radicalId === tileB.radicalId) continue;

          swapInGrid(grid, { row: r, col: c }, { row: nr, col: nc });
          const matched = findMatchGroups(grid).length > 0;
          swapInGrid(grid, { row: r, col: c }, { row: nr, col: nc });

          if (matched) {
            moves.push({ a: { row: r, col: c }, b: { row: nr, col: nc } });
          }
        }
      }
    }

    return moves;
  }

  function pickRandomChar(pool, radId, avoidChars) {
    const candidates = pool.byRadical.get(radId) || [];
    if (candidates.length === 0) return null;
    if (avoidChars && avoidChars.size > 0) {
      const filtered = candidates.filter((ch) => !avoidChars.has(ch.char));
      if (filtered.length > 0) {
        return filtered[Math.floor(Math.random() * filtered.length)];
      }
    }
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  function placeFixedObstacles(grid, level, createTileFn) {
    const obs = level && level.obstacles ? level.obstacles : {};
    if (Array.isArray(obs.stones)) {
      for (const entry of obs.stones) {
        const [r, c, hp = 1] = entry;
        if (isInBounds(r, c)) {
          grid[r][c] = createTileFn(null, r, c, 'stone', { hp });
        }
      }
    }
    if (Array.isArray(obs.scrolls)) {
      for (const entry of obs.scrolls) {
        const [r, c] = entry;
        if (isInBounds(r, c) && !grid[r][c]) {
          grid[r][c] = createTileFn(null, r, c, 'scroll');
        }
      }
    }
  }

  function applyStartingSilk(grid, level) {
    const silkCoords = level && level.obstacles && Array.isArray(level.obstacles.silk)
      ? level.obstacles.silk
      : [];
    for (const entry of silkCoords) {
      const [r, c] = entry;
      if (isInBounds(r, c) && grid[r][c] && !isStoneTile(grid[r][c]) && !isScrollTile(grid[r][c])) {
        grid[r][c].silk = 1;
      }
    }
  }

  function generateInitialBoard(world, level, createTileFn) {
    const pool = getLevelCharPool(world, level);
    const activeRadicals = level.activeRadicals.slice();

    for (let attempt = 0; attempt < 150; attempt++) {
      const grid = Array.from({ length: GRID_SIZE }, () => new Array(GRID_SIZE).fill(null));
      placeFixedObstacles(grid, level, createTileFn);

      for (let r = 0; r < GRID_SIZE; r++) {
        for (let c = 0; c < GRID_SIZE; c++) {
          if (grid[r][c] !== null) continue;

          const forbidden = new Set();
          if (c >= 2) {
            const t1 = grid[r][c - 1];
            const t2 = grid[r][c - 2];
            if (isMatchableTile(t1) && isMatchableTile(t2) && t1.radicalId === t2.radicalId) {
              forbidden.add(t1.radicalId);
            }
          }
          if (r >= 2) {
            const t1 = grid[r - 1][c];
            const t2 = grid[r - 2][c];
            if (isMatchableTile(t1) && isMatchableTile(t2) && t1.radicalId === t2.radicalId) {
              forbidden.add(t1.radicalId);
            }
          }

          let options = activeRadicals.filter((id) => !forbidden.has(id));
          if (options.length === 0) options = activeRadicals;
          const radId = options[Math.floor(Math.random() * options.length)];

          const avoidChars = new Set();
          if (c > 0 && grid[r][c - 1]) avoidChars.add(grid[r][c - 1].char);
          if (r > 0 && grid[r - 1][c]) avoidChars.add(grid[r - 1][c].char);

          const charObj = pickRandomChar(pool, radId, avoidChars);
          grid[r][c] = createTileFn(charObj, r, c, null);
        }
      }

      applyStartingSilk(grid, level);

      if (findMatchGroups(grid).length === 0 && findValidMoves(grid).length > 0) {
        return grid;
      }
    }

    // Fallback safe board keeping fixed obstacles & silk anchored
    const grid = Array.from({ length: GRID_SIZE }, () => new Array(GRID_SIZE).fill(null));
    placeFixedObstacles(grid, level, createTileFn);
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        if (grid[r][c] !== null) continue;
        const radId = activeRadicals[(r * 2 + c) % activeRadicals.length];
        const charObj = pickRandomChar(pool, radId, null);
        grid[r][c] = createTileFn(charObj, r, c, null);
      }
    }
    applyStartingSilk(grid, level);
    if (findMatchGroups(grid).length > 0 || findValidMoves(grid).length === 0) {
      return reshuffleBoard(grid, world, level);
    }
    return grid;
  }

  function findMostFrequentRadical(grid) {
    const counts = new Map();
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = grid[r][c];
        if (t && t.radicalId && t.special !== 'lantern' && !isStoneTile(t) && !isScrollTile(t)) {
          counts.set(t.radicalId, (counts.get(t.radicalId) || 0) + 1);
        }
      }
    }
    let bestId = null;
    let bestCount = -1;
    for (const [id, count] of counts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestId = id;
      }
    }
    return bestId;
  }

  function collectDeliveredScrolls(grid) {
    const delivered = [];
    const r = GRID_SIZE - 1;
    for (let c = 0; c < GRID_SIZE; c++) {
      const t = grid[r][c];
      if (isScrollTile(t)) {
        delivered.push({ row: r, col: c, tile: t });
      }
    }
    return delivered;
  }

  /**
   * Expand matched coordinates with Pure Radical row/col BFS chain reactions,
   * Lantern Wildcard sweeps, Silk-Tied untie vs blast clear, indestructible Scrolls,
   * and Carved Stone Seal beam/adjacent damage.
   */
  function resolveClearSet(grid, initialCoords, specialSpawns = [], options = {}) {
    const autoExpandLantern = options.autoExpandLantern !== false;
    const isSpecialBlast = Boolean(options.isSpecialBlast);
    const forcedBeams = Array.isArray(options.forcedBeams) ? options.forcedBeams : [];
    const clearMap = new Map();
    const specialHitKeys = new Set();
    const queue = [];
    const visitedSpecials = new Set();
    const beams = [];
    const beamKeys = new Set();
    const spawnMap = new Map();

    for (const sp of specialSpawns) {
      spawnMap.set(cloneCoordKey(sp.row, sp.col), sp);
    }

    function enqueueCoord(r, c, fromSpecial = false) {
      if (!isInBounds(r, c)) return;
      const tile = grid[r][c];
      if (!tile || isScrollTile(tile) || isStoneTile(tile)) return;
      const key = cloneCoordKey(r, c);
      if (fromSpecial) specialHitKeys.add(key);
      if (!clearMap.has(key)) {
        clearMap.set(key, { row: r, col: c });
        queue.push({ row: r, col: c });
      }
    }

    function addBeam(type, index) {
      const bk = `${type}:${index}`;
      if (!beamKeys.has(bk)) {
        beamKeys.add(bk);
        beams.push({ type, index });
      }
    }

    for (const fb of forcedBeams) {
      addBeam(fb.type, fb.index);
      if (fb.type === 'row') {
        for (let c = 0; c < GRID_SIZE; c++) enqueueCoord(fb.index, c, true);
      } else if (fb.type === 'col') {
        for (let r = 0; r < GRID_SIZE; r++) enqueueCoord(r, fb.index, true);
      }
    }

    for (const coord of initialCoords) {
      enqueueCoord(coord.row, coord.col, isSpecialBlast);
    }

    while (queue.length > 0) {
      const { row, col } = queue.shift();
      const tile = grid[row][col];
      if (!tile || !tile.special || isStoneTile(tile) || isScrollTile(tile)) continue;

      const skey = cloneCoordKey(row, col);
      if (visitedSpecials.has(skey)) continue;
      visitedSpecials.add(skey);

      if (tile.special === 'row') {
        addBeam('row', row);
        for (let c = 0; c < GRID_SIZE; c++) {
          enqueueCoord(row, c, true);
        }
      } else if (tile.special === 'col') {
        addBeam('col', col);
        for (let r = 0; r < GRID_SIZE; r++) {
          enqueueCoord(r, col, true);
        }
      } else if (tile.special === 'lantern' && autoExpandLantern) {
        const targetRad = findMostFrequentRadical(grid);
        if (targetRad) {
          for (let r = 0; r < GRID_SIZE; r++) {
            for (let c = 0; c < GRID_SIZE; c++) {
              const t = grid[r][c];
              if (t && t.radicalId === targetRad && t.special !== 'lantern') {
                enqueueCoord(r, c, true);
              }
            }
          }
        }
      }
    }

    // Separate cleared tiles, untied silk tiles, and spawned specials
    const clearedCoords = [];
    const allAffectedCoords = [];
    const untiedSilkCoords = [];
    const untiedKeys = new Set();

    for (const [key, coord] of clearMap.entries()) {
      const tile = grid[coord.row][coord.col];
      if (!tile || isStoneTile(tile) || isScrollTile(tile)) continue;

      allAffectedCoords.push(coord);
      const isSpawningHere = spawnMap.has(key);

      if (isSilkTile(tile)) {
        if (!untiedKeys.has(key)) {
          untiedKeys.add(key);
          untiedSilkCoords.push(coord);
        }
        // Normal matches only untie the ribbon; specials untie & clear in one hit
        if (specialHitKeys.has(key) && !isSpawningHere) {
          clearedCoords.push(coord);
        }
      } else if (!isSpawningHere) {
        clearedCoords.push(coord);
      }
    }

    // Check if a special spawns onto a silk tile not otherwise enqueued
    for (const sp of specialSpawns) {
      const key = cloneCoordKey(sp.row, sp.col);
      const t = grid[sp.row][sp.col];
      if (t && isSilkTile(t) && !untiedKeys.has(key)) {
        untiedKeys.add(key);
        untiedSilkCoords.push({ row: sp.row, col: sp.col });
      }
    }

    // Carved Stone Seal damage pass: 1 damage per clear step if hit by a beam OR adjacent to an affected match/clear
    const damagedStoneKeys = new Set();
    const markStoneAt = (r, c) => {
      if (!isInBounds(r, c)) return;
      const t = grid[r][c];
      if (isStoneTile(t)) {
        damagedStoneKeys.add(cloneCoordKey(r, c));
      }
    };

    for (const beam of beams) {
      if (beam.type === 'row') {
        for (let c = 0; c < GRID_SIZE; c++) markStoneAt(beam.index, c);
      } else if (beam.type === 'col') {
        for (let r = 0; r < GRID_SIZE; r++) markStoneAt(r, beam.index);
      }
    }

    const adjDirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (const coord of allAffectedCoords) {
      for (const [dr, dc] of adjDirs) {
        markStoneAt(coord.row + dr, coord.col + dc);
      }
    }

    const crackedStoneCoords = [];
    const shatteredStoneCoords = [];
    for (const skey of damagedStoneKeys) {
      const [sr, sc] = skey.split(',').map(Number);
      const stoneTile = grid[sr][sc];
      if (!isStoneTile(stoneTile)) continue;
      const nextHp = stoneTile.stoneHp - 1;
      if (nextHp <= 0) {
        shatteredStoneCoords.push({ row: sr, col: sc });
        clearedCoords.push({ row: sr, col: sc });
      } else {
        crackedStoneCoords.push({ row: sr, col: sc, newHp: nextHp });
      }
    }

    return {
      clearedCoords,
      allAffectedCoords,
      untiedSilkCoords,
      crackedStoneCoords,
      shatteredStoneCoords,
      beams,
      spawns: specialSpawns
    };
  }

  /**
   * Diagonal-slide gravity: falling tiles drop vertically first, refill row 0,
   * and slide diagonally around locked Silk-Tied tiles and Stone Seals so no empty holes strand.
   */
  function applyGravityAndRefill(grid, world, level, createTileFn) {
    const pool = getLevelCharPool(world, level);
    const activeRadicals = level.activeRadicals;
    const spawned = [];
    const spawnColCounts = new Array(GRID_SIZE).fill(0);

    const maxSteps = GRID_SIZE * GRID_SIZE * 4;
    for (let step = 0; step < maxSteps; step++) {
      let moved = false;

      // 1. Straight vertical drops
      for (let r = GRID_SIZE - 2; r >= 0; r--) {
        for (let c = 0; c < GRID_SIZE; c++) {
          const tile = grid[r][c];
          if (tile && isFallingTile(tile) && grid[r + 1][c] === null) {
            grid[r + 1][c] = tile;
            grid[r][c] = null;
            tile.row = r + 1;
            tile.col = c;
            moved = true;
          }
        }
      }

      // 2. Spawn new tiles into any empty top-row slot
      for (let c = 0; c < GRID_SIZE; c++) {
        if (grid[0][c] === null) {
          const avoidRadicals = new Set();
          if (GRID_SIZE >= 3 && grid[1][c] && grid[2][c] &&
              grid[1][c].radicalId && grid[1][c].radicalId === grid[2][c].radicalId) {
            avoidRadicals.add(grid[1][c].radicalId);
          }
          let radOptions = activeRadicals.filter((id) => !avoidRadicals.has(id));
          if (radOptions.length === 0) radOptions = activeRadicals;
          const radId = radOptions[Math.floor(Math.random() * radOptions.length)];

          const avoidChars = new Set();
          if (grid[1][c]) avoidChars.add(grid[1][c].char);
          if (c > 0 && grid[0][c - 1]) avoidChars.add(grid[0][c - 1].char);

          const charObj = pickRandomChar(pool, radId, avoidChars);
          const tile = createTileFn(charObj, 0, c, null);
          spawnColCounts[c] += 1;
          tile.spawnFromRow = -spawnColCounts[c];
          grid[0][c] = tile;
          spawned.push(tile);
          moved = true;
        }
      }

      if (moved) continue;

      // 3. Diagonal slide around non-falling blockers (stones / silk)
      let slid = false;
      for (let r = GRID_SIZE - 2; r >= 0 && !slid; r--) {
        for (let c = 0; c < GRID_SIZE && !slid; c++) {
          if (grid[r + 1][c] !== null) continue;
          const above = grid[r][c];
          if (!above || isFallingTile(above)) continue;

          const cols = (r + c) % 2 === 0 ? [c - 1, c + 1] : [c + 1, c - 1];
          for (const sc of cols) {
            if (!isInBounds(r, sc)) continue;
            const neighbor = grid[r][sc];
            if (neighbor && isFallingTile(neighbor)) {
              grid[r + 1][c] = neighbor;
              grid[r][sc] = null;
              neighbor.row = r + 1;
              neighbor.col = sc !== c ? c : neighbor.col;
              slid = true;
              break;
            }
          }
        }
      }

      if (!slid) break;
    }

    return spawned;
  }

  function shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function reshuffleBoard(grid, world = null, level = null) {
    // Keep stones, scrolls, and silk-tied tiles strictly pinned in place
    const regularSlots = [];
    const regularTiles = [];
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = grid[r][c];
        if (t && isSwappableTile(t) && !t.special) {
          regularSlots.push({ row: r, col: c });
          regularTiles.push(t);
        }
      }
    }

    for (let attempt = 0; attempt < 80; attempt++) {
      shuffleArray(regularTiles);
      for (let i = 0; i < regularSlots.length; i++) {
        const { row, col } = regularSlots[i];
        const t = regularTiles[i];
        t.row = row;
        t.col = col;
        grid[row][col] = t;
      }
      if (findMatchGroups(grid).length === 0 && findValidMoves(grid).length > 0) {
        return grid;
      }
    }

    // Second pass: shuffle all swappable tiles including specials
    const swappableSlots = [];
    const swappableTiles = [];
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = grid[r][c];
        if (t && isSwappableTile(t)) {
          swappableSlots.push({ row: r, col: c });
          swappableTiles.push(t);
        }
      }
    }

    for (let attempt = 0; attempt < 120; attempt++) {
      shuffleArray(swappableTiles);
      for (let i = 0; i < swappableSlots.length; i++) {
        const { row, col } = swappableSlots[i];
        const t = swappableTiles[i];
        t.row = row;
        t.col = col;
        grid[row][col] = t;
      }
      if (findMatchGroups(grid).length === 0 && findValidMoves(grid).length > 0) {
        return grid;
      }
    }

    // Ultimate guaranteed 1-swap anti-deadlock repair keeping obstacles pinned
    const pool = world && level ? getLevelCharPool(world, level) : null;
    const applyRadicalToTile = (t, src) => {
      t.radicalId = src.radicalId;
      t.radical = src.radical;
      t.color = src.color;
      if (pool) {
        const ch = pickRandomChar(pool, src.radicalId, null);
        if (ch) {
          t.char = ch.char;
          t.pinyin = ch.pinyin;
          t.meaning = ch.meaning;
          t.radical = ch.radical;
          t.hsk = ch.hsk;
        }
      } else {
        t.char = src.char;
      }
    };

    const patterns = [];
    // Horizontal swap (r,c) <-> (r,c+1) or vertical neighbor setups
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        // Horizontal L-step: (r,c), (r,c+1) matching + (r+1,c+2) swapped with (r,c+2)
        if (c + 2 < GRID_SIZE && r + 1 < GRID_SIZE) {
          patterns.push([[r, c], [r, c + 1], [r + 1, c + 2], [r, c + 2]]);
        }
        if (c + 2 < GRID_SIZE && r - 1 >= 0) {
          patterns.push([[r, c], [r, c + 1], [r - 1, c + 2], [r, c + 2]]);
        }
        if (r + 2 < GRID_SIZE && c + 1 < GRID_SIZE) {
          patterns.push([[r, c], [r + 1, c], [r + 2, c + 1], [r + 2, c]]);
        }
        if (r + 2 < GRID_SIZE && c - 1 >= 0) {
          patterns.push([[r, c], [r + 1, c], [r + 2, c - 1], [r + 2, c]]);
        }
      }
    }

    for (const pat of patterns) {
      const [p1, p2, p3, p4] = pat;
      const t1 = grid[p1[0]][p1[1]];
      const t2 = grid[p2[0]][p2[1]];
      const t3 = grid[p3[0]][p3[1]];
      const t4 = grid[p4[0]][p4[1]];
      if (
        t1 && t2 && t3 && t4 &&
        isMatchableTile(t1) && !t1.special &&
        isMatchableTile(t2) && !t2.special &&
        isSwappableTile(t3) && !t3.special &&
        isSwappableTile(t4) && !t4.special
      ) {
        const src = t1;
        applyRadicalToTile(t2, src);
        applyRadicalToTile(t3, src);
        // Ensure t4 has a different radical so no immediate match forms
        if (t4.radicalId === src.radicalId) {
          const other = swappableTiles.find((x) => x.radicalId && x.radicalId !== src.radicalId && !x.special);
          if (other) applyRadicalToTile(t4, other);
        }
        if (findValidMoves(grid).length > 0) return grid;
      }
    }

    return grid;
  }

  function calculateClearScore({
    clearedCount = 0,
    spawns = [],
    beamsCount = 0,
    comboDepth = 0,
    isSpecialBlast = false,
    isLanternBlast = false,
    isDoubleLantern = false,
    isCrossSweep = false,
    triggeredSpecialCount = 0,
    untiedSilkCount = 0,
    damagedStoneCount = 0,
    shatteredStoneCount = 0,
    clearedInkCount = 0,
    deliveredScrollCount = 0
  } = {}) {
    const totalTiles = clearedCount + spawns.length;
    const basePoints = totalTiles * 40;
    const forgeBonus = spawns.reduce(
      (sum, sp) => sum + (sp.special === 'lantern' ? 250 : 120),
      0
    );
    const specialBonus = isDoubleLantern
      ? 800
      : (isLanternBlast ? 350 : 0) + (beamsCount * 150) + (isCrossSweep ? 150 : 0);
    const obstacleBonus =
      (untiedSilkCount * 80) +
      (damagedStoneCount * 70) +
      (shatteredStoneCount * 140) +
      (clearedInkCount * 60) +
      (deliveredScrollCount * 250);
    const comboMult = comboDepth + 1;
    const hasSpecialTrigger = Boolean(isSpecialBlast || beamsCount > 0 || triggeredSpecialCount > 0);
    const isSpecialChain = comboDepth >= 1 && hasSpecialTrigger;
    const chainBoost = isSpecialChain ? 1.5 : 1;
    const points = Math.round(((basePoints + forgeBonus + specialBonus + obstacleBonus) * comboMult * chainBoost) / 10) * 10;
    return { points, comboMult, hasSpecialTrigger, isSpecialChain };
  }

  function getCompletionSceneType(worldIndex, levelIndex, totalWorlds, levelsInWorld) {
    if (totalWorlds <= 0 || levelsInWorld <= 0) return 'level';
    const isLastLevelInWorld = levelIndex >= levelsInWorld - 1;
    const isLastWorld = worldIndex >= totalWorlds - 1;
    if (isLastLevelInWorld && isLastWorld) return 'victory';
    if (isLastLevelInWorld && !isLastWorld) return 'world';
    return 'level';
  }

  const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&': return '&amp;';
        case '<': return '&lt;';
        case '>': return '&gt;';
        case '"': return '&quot;';
        case "'": return '&#39;';
        default: return ch;
      }
    });
  }

  function safeColor(value, fallback = '#C8A252') {
    return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : fallback;
  }

  function toSafeInt(value, fallback = 0, min = 0, max = 100000000) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  }

  function defaultSaveState() {
    return {
      worldIndex: 0,
      levelIndex: 0,
      completedLevels: [],
      trainingWheels: true,
      muted: false,
      tutorialSeen: false,
      totalMatched: 0,
      collection: {},
      seenSpecials: {},
      seenObstacles: {},
      bestScores: {},
      bestStars: {}
    };
  }

  function sanitizeSaveState(raw) {
    const base = defaultSaveState();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return base;
    }

    const levelKeyRe = /^[a-z0-9-]{1,40}$/i;
    const shortKeyRe = /^[a-z0-9_-]{1,32}$/i;

    base.worldIndex = toSafeInt(raw.worldIndex, 0, 0, 99);
    base.levelIndex = toSafeInt(raw.levelIndex, 0, 0, 99);
    base.trainingWheels = typeof raw.trainingWheels === 'boolean' ? raw.trainingWheels : true;
    base.muted = Boolean(raw.muted);
    base.tutorialSeen = Boolean(raw.tutorialSeen);
    base.totalMatched = toSafeInt(raw.totalMatched, 0, 0, 100000000);

    if (Array.isArray(raw.completedLevels)) {
      const seen = new Set();
      for (const item of raw.completedLevels) {
        if (base.completedLevels.length >= 100) break;
        if (typeof item === 'string' && levelKeyRe.test(item) && !seen.has(item)) {
          seen.add(item);
          base.completedLevels.push(item);
        }
      }
    }

    if (raw.bestScores && typeof raw.bestScores === 'object' && !Array.isArray(raw.bestScores)) {
      for (const key of Object.keys(raw.bestScores)) {
        if (FORBIDDEN_KEYS.has(key) || !levelKeyRe.test(key)) continue;
        base.bestScores[key] = toSafeInt(raw.bestScores[key], 0, 0, 100000000);
      }
    }

    if (raw.bestStars && typeof raw.bestStars === 'object' && !Array.isArray(raw.bestStars)) {
      for (const key of Object.keys(raw.bestStars)) {
        if (FORBIDDEN_KEYS.has(key) || !levelKeyRe.test(key)) continue;
        base.bestStars[key] = toSafeInt(raw.bestStars[key], 0, 0, 3);
      }
    }

    for (const flagKey of ['seenSpecials', 'seenObstacles']) {
      const src = raw[flagKey];
      if (src && typeof src === 'object' && !Array.isArray(src)) {
        for (const key of Object.keys(src)) {
          if (FORBIDDEN_KEYS.has(key) || !shortKeyRe.test(key)) continue;
          base[flagKey][key] = Boolean(src[key]);
        }
      }
    }

    if (raw.collection && typeof raw.collection === 'object' && !Array.isArray(raw.collection)) {
      let count = 0;
      for (const key of Object.keys(raw.collection)) {
        if (count >= 500) break;
        if (FORBIDDEN_KEYS.has(key) || key.length < 1 || key.length > 4) continue;
        const entry = raw.collection[key];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        base.collection[key] = {
          count: toSafeInt(entry.count, 1, 0, 1000000),
          radicalId: typeof entry.radicalId === 'string' && shortKeyRe.test(entry.radicalId) ? entry.radicalId : '',
          lastSeen: toSafeInt(entry.lastSeen, 0, 0, 9999999999999)
        };
        count += 1;
      }
    }

    return base;
  }

  // Conditional CommonJS export for automated Node.js unit tests
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      GRID_SIZE,
      getLevelCharPool,
      isStoneTile,
      isScrollTile,
      isSilkTile,
      isSwappableTile,
      isFallingTile,
      createInkGrid,
      calculateEarnedStars,
      collectDeliveredScrolls,
      findMatchGroups,
      findValidMoves,
      generateInitialBoard,
      resolveClearSet,
      applyGravityAndRefill,
      reshuffleBoard,
      swapInGrid,
      calculateClearScore,
      getCompletionSceneType,
      escapeHtml,
      safeColor,
      defaultSaveState,
      sanitizeSaveState
    };
  }

  // Stop here when loaded inside Node.js without a browser DOM
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  /* ========================================================================
     2. Expressive Audio Manager (Web Audio Guzheng/Bells + Reliable Speech)
     ======================================================================== */
  class AudioManager {
    constructor(isMutedFn, resolvePinyinFn = null) {
      this.isMutedFn = isMutedFn;
      this.resolvePinyinFn = resolvePinyinFn;
      this.ctx = null;
      this.masterGain = null;
      this.noiseBuffer = null;
      this.unlocked = false;
      this.preferredVoice = null;
      this._activeUtterance = null;
      this._speakTimer = null;
      this._fallbackTimer = null;
      this._activeVoiceSource = null;
      this._voiceSeq = 0;
      this.spriteMap = null;
      this.spriteBuffer = null;
      this.spriteLoadingPromise = null;
      this.initVoices();
    }

    refreshVoices() {
      if (!('speechSynthesis' in window)) return [];
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        this.preferredVoice =
          voices.find((v) => /tingting/i.test(v.name) && /^zh/i.test(v.lang)) ||
          voices.find((v) => /(meijia|sinji|xiaoxiao|google.*普通话)/i.test(v.name) && /^zh/i.test(v.lang)) ||
          voices.find((v) => /^zh[-_]CN$/i.test(v.lang)) ||
          voices.find((v) => /^zh/i.test(v.lang)) ||
          null;
        return voices;
      } catch {
        this.preferredVoice = null;
        return [];
      }
    }

    initVoices() {
      if (!('speechSynthesis' in window)) return;
      this.refreshVoices();
      const onChange = () => this.refreshVoices();
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', onChange);
      } else {
        window.speechSynthesis.onvoiceschanged = onChange;
      }
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();

        // Shared dynamics compressor + master gain so rich chords stay crisp and warm
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.knee.value = 18;
        comp.ratio.value = 4;
        comp.attack.value = 0.005;
        comp.release.value = 0.16;
        comp.connect(this.ctx.destination);

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = 0.82;
        this.masterGain.connect(comp);

        // Reusable short white-noise buffer for silky paper whooshes
        const len = Math.floor(this.ctx.sampleRate * 0.35);
        this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
        const data = this.noiseBuffer.getChannelData(0);
        for (let i = 0; i < len; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      }
      return this.ctx;
    }

    unlock() {
      try {
        const ctx = this.ensureContext();
        if (!ctx) return;
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        // iOS Safari 1-sample silent buffer unlock
        if (!this.unlocked) {
          const buf = ctx.createBuffer(1, 1, 22050);
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.connect(ctx.destination);
          src.start(0);
          this.unlocked = true;
        }
        this.ensureSpriteLoaded().catch(() => {});
      } catch {
        // Ignore audio context issues silently
      }
    }

    withAudio(fn) {
      if (this.isMutedFn()) return;
      try {
        const ctx = this.ensureContext();
        if (!ctx) return;
        if (ctx.state === 'suspended') {
          ctx.resume().then(() => {
            if (!this.isMutedFn() && ctx.state === 'running') {
              fn(ctx, this.masterGain || ctx.destination);
            }
          }).catch(() => {});
          return;
        }
        fn(ctx, this.masterGain || ctx.destination);
      } catch {
        // Ignore restricted audio environments
      }
    }

    schedulePluck(ctx, out, freq, duration = 0.65, gainPeak = 0.22, delay = 0, bright = 2600) {
      const now = ctx.currentTime + delay;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(bright, now);
      filter.frequency.exponentialRampToValueAtTime(Math.max(420, freq * 1.4), now + duration);
      filter.Q.setValueAtTime(1.2, now);
      filter.connect(out);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, now + duration);
      env.connect(filter);

      // Fundamental warm triangle/sine blend for plucked guzheng character
      const osc1 = ctx.createOscillator();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, now);
      osc1.connect(env);
      osc1.start(now);
      osc1.stop(now + duration + 0.03);

      // Shimmering octave harmonic
      const h2Env = ctx.createGain();
      h2Env.gain.setValueAtTime(0.0001, now);
      h2Env.gain.linearRampToValueAtTime(gainPeak * 0.36, now + 0.008);
      h2Env.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.6);
      h2Env.connect(filter);

      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(freq * 2, now);
      osc2.connect(h2Env);
      osc2.start(now);
      osc2.stop(now + duration * 0.65);

      // Delicate bell overtone (3x partial)
      const h3Env = ctx.createGain();
      h3Env.gain.setValueAtTime(0.0001, now);
      h3Env.gain.linearRampToValueAtTime(gainPeak * 0.12, now + 0.006);
      h3Env.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.35);
      h3Env.connect(filter);

      const osc3 = ctx.createOscillator();
      osc3.type = 'sine';
      osc3.frequency.setValueAtTime(freq * 3, now);
      osc3.connect(h3Env);
      osc3.start(now);
      osc3.stop(now + duration * 0.4);
    }

    scheduleWhoosh(ctx, out, duration = 0.18, startFreq = 420, endFreq = 1600, gainPeak = 0.11, delay = 0) {
      if (!this.noiseBuffer) return;
      const now = ctx.currentTime + delay;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.setValueAtTime(2.0, now);
      filter.frequency.setValueAtTime(startFreq, now);
      filter.frequency.exponentialRampToValueAtTime(endFreq, now + duration);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(gainPeak, now + duration * 0.25);
      env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      src.connect(filter);
      filter.connect(env);
      env.connect(out);
      src.start(now);
      src.stop(now + duration + 0.02);
    }

    playTap() {
      this.withAudio((ctx, out) => {
        // Crisp jade tile click + bright pentatonic ping
        this.schedulePluck(ctx, out, PENTATONIC_HZ[5], 0.18, 0.20, 0, 3200);
        this.schedulePluck(ctx, out, PENTATONIC_HZ[8], 0.10, 0.07, 0.008, 4200);
      });
    }

    playSwap() {
      this.withAudio((ctx, out) => {
        this.scheduleWhoosh(ctx, out, 0.15, 520, 1550, 0.11, 0);
        this.schedulePluck(ctx, out, PENTATONIC_HZ[3], 0.16, 0.12, 0.01, 2100);
      });
    }

    playInvalidSwap() {
      this.withAudio((ctx, out) => {
        // Double hollow wood knock
        this.schedulePluck(ctx, out, 196.0, 0.16, 0.18, 0, 900);
        this.schedulePluck(ctx, out, 164.81, 0.22, 0.16, 0.085, 760);
      });
    }

    playUnmute() {
      this.withAudio((ctx, out) => {
        this.schedulePluck(ctx, out, PENTATONIC_HZ[5], 0.42, 0.20, 0, 3200);
        this.schedulePluck(ctx, out, PENTATONIC_HZ[8], 0.62, 0.22, 0.085, 3800);
      });
    }

    playMatch(comboDepth = 0, matchSize = 3) {
      this.withAudio((ctx, out) => {
        const base = Math.min(comboDepth, 4);
        const bright = 2600 + comboDepth * 420;
        const notes = matchSize >= 4 ? [0, 2, 4, 5] : [0, 2, 4];
        notes.forEach((offset, i) => {
          const hz = PENTATONIC_HZ[Math.min(base + offset, PENTATONIC_HZ.length - 1)];
          this.schedulePluck(ctx, out, hz, 0.65 + i * 0.08, 0.20 - i * 0.015, i * 0.055, bright);
        });
        if (comboDepth >= 1) {
          // Sparkling extra bell on cascade combos
          const shimmer = PENTATONIC_HZ[Math.min(base + 6, PENTATONIC_HZ.length - 1)];
          this.schedulePluck(ctx, out, shimmer, 0.9, 0.14, notes.length * 0.055, 4800);
        }
      });
    }

    playForgeSpecial() {
      this.withAudio((ctx, out) => {
        // Ascending temple harp flourish + shimmering bell
        [2, 4, 5, 7, 9].forEach((idx, i) => {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[idx], 0.72 + i * 0.08, 0.19, i * 0.048, 4200);
        });
        this.scheduleWhoosh(ctx, out, 0.28, 700, 3200, 0.10, 0);
      });
    }

    playSpecial(isLantern = false) {
      this.withAudio((ctx, out) => {
        const now = ctx.currentTime;
        // Warm deep bronze gong sub-bloom
        const subOsc = ctx.createOscillator();
        const subEnv = ctx.createGain();
        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime(isLantern ? 146.83 : 196.0, now);
        subOsc.frequency.exponentialRampToValueAtTime(isLantern ? 110.0 : 146.83, now + 0.55);
        subEnv.gain.setValueAtTime(0.0001, now);
        subEnv.gain.linearRampToValueAtTime(0.28, now + 0.02);
        subEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.78);
        subOsc.connect(subEnv);
        subEnv.connect(out);
        subOsc.start(now);
        subOsc.stop(now + 0.82);

        this.scheduleWhoosh(ctx, out, 0.32, 340, 2900, 0.18, 0);
        const chord = isLantern ? [0, 2, 4, 5, 7, 9, 10] : [2, 4, 6, 8, 9];
        chord.forEach((idx, i) => {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[idx], 1.05, 0.18, 0.03 + i * 0.045, 4500);
        });
      });
    }

    playLevelComplete() {
      this.withAudio((ctx, out) => {
        // Grand warm ascending pentatonic celebration fanfare
        const chord = [0, 2, 3, 5, 7, 8, 10];
        chord.forEach((idx, i) => {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[idx], 1.45, 0.20, i * 0.095, 4200);
        });
        this.scheduleWhoosh(ctx, out, 0.34, 480, 2400, 0.10, 0);
      });
    }

    playSilkUntie() {
      this.withAudio((ctx, out) => {
        this.scheduleWhoosh(ctx, out, 0.16, 1800, 4200, 0.09, 0);
        this.schedulePluck(ctx, out, PENTATONIC_HZ[7], 0.36, 0.14, 0.02, 4600);
        this.schedulePluck(ctx, out, PENTATONIC_HZ[9], 0.44, 0.12, 0.075, 5000);
      });
    }

    playStoneCrack(shattered = false) {
      this.withAudio((ctx, out) => {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(shattered ? 185 : 150, now);
        osc.frequency.exponentialRampToValueAtTime(64, now + (shattered ? 0.24 : 0.15));
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(shattered ? 0.24 : 0.18, now + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, now + (shattered ? 0.26 : 0.17));
        osc.connect(env);
        env.connect(out);
        osc.start(now);
        osc.stop(now + 0.28);

        this.scheduleWhoosh(ctx, out, shattered ? 0.24 : 0.12, 900, 2800, shattered ? 0.13 : 0.08, 0.01);
        if (shattered) {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[6], 0.55, 0.13, 0.04, 4200);
          this.schedulePluck(ctx, out, PENTATONIC_HZ[8], 0.65, 0.11, 0.09, 4600);
        }
      });
    }

    playInkClear() {
      this.withAudio((ctx, out) => {
        this.scheduleWhoosh(ctx, out, 0.22, 600, 2100, 0.08, 0);
        this.schedulePluck(ctx, out, PENTATONIC_HZ[5], 0.45, 0.12, 0.03, 3000);
      });
    }

    playScrollDeliver() {
      this.withAudio((ctx, out) => {
        [3, 5, 7, 8, 10].forEach((idx, i) => {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[idx], 0.9, 0.17, i * 0.06, 4400);
        });
        this.scheduleWhoosh(ctx, out, 0.26, 700, 3100, 0.10, 0.02);
      });
    }

    playWorldComplete() {
      this.withAudio((ctx, out) => {
        [0, 2, 4, 5, 7, 9].forEach((idx, i) => {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[idx], 1.15, 0.16, i * 0.085, 4200);
        });
        this.scheduleWhoosh(ctx, out, 0.35, 520, 2400, 0.08, 0.04);
      });
    }

    playGameVictory() {
      this.withAudio((ctx, out) => {
        [0, 3, 5, 6, 8, 10].forEach((idx, i) => {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[idx], 1.45, 0.17, i * 0.095, 4600);
        });
        [5, 8, 10].forEach((idx) => {
          this.schedulePluck(ctx, out, PENTATONIC_HZ[idx], 2.1, 0.11, 0.62, 3400);
        });
        this.scheduleWhoosh(ctx, out, 0.48, 480, 2800, 0.09, 0.08);
      });
    }

    decodeAudioDataCompat(ctx, arrayBuf) {
      return new Promise((resolve, reject) => {
        try {
          const maybePromise = ctx.decodeAudioData(
            arrayBuf.slice(0),
            (decoded) => resolve(decoded),
            (err) => reject(err)
          );
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(resolve, reject);
          }
        } catch (err) {
          reject(err);
        }
      });
    }

    ensureSpriteLoaded() {
      if (this.spriteBuffer && this.spriteMap) {
        return Promise.resolve(true);
      }
      if (this.spriteLoadingPromise) {
        return this.spriteLoadingPromise;
      }

      this.spriteLoadingPromise = (async () => {
        try {
          const ctx = this.ensureContext();
          if (!ctx) return false;

          let mapData = null;
          let rawBuf = null;

          if (window.__LEYE_AUDIO_SPRITE_B64__ && window.__LEYE_AUDIO_MAP__) {
            mapData = window.__LEYE_AUDIO_MAP__;
            const bin = window.atob(window.__LEYE_AUDIO_SPRITE_B64__);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) {
              bytes[i] = bin.charCodeAt(i);
            }
            rawBuf = bytes.buffer;
          } else {
            const [mapRes, mp3Res] = await Promise.all([
              fetch('./audio/mandarin-map.json'),
              fetch('./audio/mandarin-sprite.mp3')
            ]);
            if (!mapRes.ok || !mp3Res.ok) return false;
            mapData = await mapRes.json();
            rawBuf = await mp3Res.arrayBuffer();
          }

          const decoded = await this.decodeAudioDataCompat(ctx, rawBuf);
          this.spriteMap = mapData;
          this.spriteBuffer = decoded;
          return true;
        } catch {
          this.spriteLoadingPromise = null;
          return false;
        }
      })();

      return this.spriteLoadingPromise;
    }

    stopVoice() {
      this._voiceSeq++;
      window.clearTimeout(this._speakTimer);
      window.clearTimeout(this._fallbackTimer);
      if (this._activeVoiceSource) {
        try { this._activeVoiceSource.stop(); } catch {}
        this._activeVoiceSource = null;
      }
      if ('speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch {}
      }
      this._activeUtterance = null;
    }

    playSprite(pinyinKey, { onStart, onEnd, onUnavailable, _seq } = {}) {
      if (this.isMutedFn() || !pinyinKey) return;
      const seq = _seq != null ? _seq : ++this._voiceSeq;
      this.withAudio(async (ctx, out) => {
        const ok = await this.ensureSpriteLoaded();
        if (this._voiceSeq !== seq) return;
        if (!ok || !this.spriteBuffer || !this.spriteMap || this.isMutedFn()) {
          if (onEnd) onEnd();
          if (onUnavailable) onUnavailable();
          return;
        }

        const slice = this.spriteMap[pinyinKey];
        if (!slice) {
          if (onEnd) onEnd();
          if (onUnavailable) onUnavailable();
          return;
        }

        if (this._activeVoiceSource) {
          try { this._activeVoiceSource.stop(); } catch {}
          this._activeVoiceSource = null;
        }

        const [startSec, durSec] = slice;
        const now = ctx.currentTime;
        const src = ctx.createBufferSource();
        src.buffer = this.spriteBuffer;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.95, now + 0.012);
        const fadeOutStart = Math.max(now + 0.02, now + durSec - 0.024);
        gain.gain.setValueAtTime(0.95, fadeOutStart);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec + 0.01);

        src.connect(gain);
        gain.connect(out);
        this._activeVoiceSource = src;

        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          if (this._activeVoiceSource === src) this._activeVoiceSource = null;
          if (this._voiceSeq === seq && onEnd) onEnd();
        };

        src.onended = done;
        if (this._voiceSeq === seq && onStart) onStart();
        src.start(now, startSec, durSec + 0.015);
        window.setTimeout(done, Math.ceil((durSec + 0.25) * 1000));
      });
    }

    speak(text, { pinyin, onStart, onEnd, onUnavailable } = {}) {
      if (this.isMutedFn() || !text) return;
      const seq = ++this._voiceSeq;
      const pinyinKey = pinyin || (this.resolvePinyinFn ? this.resolvePinyinFn(text) : null);

      window.clearTimeout(this._speakTimer);
      window.clearTimeout(this._fallbackTimer);

      const useSpriteDirectly = () => {
        if (this._voiceSeq !== seq) return;
        if (pinyinKey) {
          this.playSprite(pinyinKey, { onStart, onEnd, onUnavailable, _seq: seq });
        } else if (onUnavailable) {
          onUnavailable();
        }
      };

      // In standalone previews or environments without a genuine Chinese OS voice,
      // play the embedded/local Mandarin audio sprite directly for instant reliable sound.
      if (!this.preferredVoice) {
        this.refreshVoices();
      }
      if (
        window.__LEYE_STANDALONE_PREVIEW__ ||
        !this.preferredVoice ||
        !('speechSynthesis' in window) ||
        typeof SpeechSynthesisUtterance === 'undefined'
      ) {
        useSpriteDirectly();
        return;
      }

      try {
        const synth = window.speechSynthesis;
        let started = false;
        let fellBack = false;
        let finished = false;

        const fallbackToSprite = () => {
          if (this._voiceSeq !== seq || fellBack || started || finished || this.isMutedFn()) return;
          fellBack = true;
          window.clearTimeout(this._fallbackTimer);
          try { synth.cancel(); } catch {}
          this._activeUtterance = null;
          useSpriteDirectly();
        };

        const launch = () => {
          if (this._voiceSeq !== seq) return;
          try {
            if (synth.paused) synth.resume();
            const utter = new SpeechSynthesisUtterance(text);
            utter.lang = 'zh-CN';
            utter.rate = 0.82;
            utter.pitch = 0.98;
            utter.volume = 0.95;
            utter.voice = this.preferredVoice;
            this._activeUtterance = utter;

            const done = () => {
              if (this._voiceSeq !== seq || finished || fellBack) return;
              finished = true;
              window.clearTimeout(this._fallbackTimer);
              if (this._activeUtterance === utter) this._activeUtterance = null;
              if (onEnd) onEnd();
            };

            utter.onstart = () => {
              if (this._voiceSeq !== seq || fellBack) return;
              started = true;
              window.clearTimeout(this._fallbackTimer);
              if (onStart) onStart();
            };
            utter.onend = done;
            utter.onerror = () => {
              if (this._voiceSeq !== seq) return;
              if (!started) {
                fallbackToSprite();
              } else {
                done();
              }
            };

            // 320ms watchdog: if native TTS never actually starts, switch seamlessly to sprite
            this._fallbackTimer = window.setTimeout(fallbackToSprite, 320);
            window.setTimeout(done, 2100);
            synth.speak(utter);
          } catch {
            fallbackToSprite();
          }
        };

        if (synth.speaking || synth.pending) {
          synth.cancel();
          this._speakTimer = window.setTimeout(launch, 35);
        } else {
          launch();
        }
      } catch {
        useSpriteDirectly();
      }
    }
  }

  /* ========================================================================
     3. Persistence Helpers (localStorage)
     ======================================================================== */
  function loadSaveState() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultSaveState();
      return sanitizeSaveState(JSON.parse(raw));
    } catch {
      return defaultSaveState();
    }
  }

  function persistSaveState(save) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(save));
    } catch {
      // Ignore quota or private-mode errors
    }
  }

  /* ========================================================================
     4. Application State & DOM References
     ======================================================================== */
  const app = {
    data: null,
    totalCharacters: 0,
    charLookup: new Map(),
    radicalLookup: new Map(),
    save: loadSaveState(),
    grid: [],
    inkGrid: null,
    nextTileId: 1,
    tileElements: new Map(),
    selected: null,
    isBusy: false,
    levelComplete: false,
    goalProgress: new Map(),
    levelMatchedChars: new Set(),
    pendingSpecialIntros: [],
    stageScore: 0,
    displayedScore: 0,
    stageMoves: 0,
    scoreAnimFrame: null,
    stageBestCombo: 1,
    stageSpecialsTriggered: 0,
    lastInfoChar: null,
    collectionFilter: 'all',
    resetConfirmArmed: false,
    resetTimer: null,
    hintTimer: null,
    afkTimer: null,
    suppressClickUntil: 0,
    toastTimer: null,
    tileSize: 51,
    tileStep: 57,
    pointerState: null,
    tutorialStep: 0,
    tutPracticeTiles: [],
    tutPracticeSelected: null,
    tutPracticeSolved: false,
    hasEnteredGame: false,
    tutorialOpenedFromMenu: false,
    ttsWarned: false,
    audio: null
  };

  app.audio = new AudioManager(
    () => app.save.muted,
    (text) => {
      if (!text) return null;
      if (text === '灯') return 'dēng';
      if (text === '乐') return 'lè';
      if (text === '夜') return 'yè';
      const entry = app.charLookup.get(text);
      if (entry) return entry.pinyin;
      for (const rad of app.radicalLookup.values()) {
        if (rad.symbol === text || rad.display === text) return rad.pinyin;
      }
      return null;
    }
  );

  const dom = {
    shell: document.getElementById('app'),
    brandMenuBtn: document.getElementById('brand-menu-btn'),
    levelBadge: document.getElementById('level-badge'),
    btnWorlds: document.getElementById('btn-worlds'),
    btnTrainingWheels: document.getElementById('btn-training-wheels'),
    btnMute: document.getElementById('btn-mute'),
    btnHelp: document.getElementById('btn-help'),
    worldLevelLabel: document.getElementById('world-level-label'),
    stageScorePill: document.getElementById('stage-score-pill'),
    stageScoreValue: document.getElementById('stage-score-value'),
    stageComboBadge: document.getElementById('stage-combo-badge'),
    stageMovesLabel: document.getElementById('stage-moves-label'),
    stageParLabel: document.getElementById('stage-par-label'),
    goalChips: document.getElementById('goal-chips'),
    infoPill: document.getElementById('info-pill'),
    pillChar: document.getElementById('pill-char'),
    pillPinyin: document.getElementById('pill-pinyin'),
    pillMeaning: document.getElementById('pill-meaning'),
    pillRadicalBadge: document.getElementById('pill-radical-badge'),
    btnSpeak: document.getElementById('btn-speak'),
    boardWrapper: document.getElementById('board-wrapper'),
    boardFrame: document.querySelector('.board-frame'),
    boardStage: document.getElementById('board-stage'),
    boardSlots: document.getElementById('board-slots'),
    boardTiles: document.getElementById('board-tiles'),
    boardInkOverlay: document.getElementById('board-ink-overlay'),
    boardFx: document.getElementById('board-fx'),
    boardToast: document.getElementById('board-toast'),
    radicalLegend: document.getElementById('radical-legend'),
    modeCaption: document.getElementById('mode-caption'),
    learnedCaption: document.getElementById('learned-caption'),
    mainMenu: document.getElementById('main-menu'),
    menuLanternsStat: document.getElementById('menu-lanterns-stat'),
    menuStarsStat: document.getElementById('menu-stars-stat'),
    menuCharsStat: document.getElementById('menu-chars-stat'),
    btnMenuPlay: document.getElementById('btn-menu-play'),
    menuPlayLabel: document.getElementById('menu-play-label'),
    menuPlaySub: document.getElementById('menu-play-sub'),
    btnMenuWorlds: document.getElementById('btn-menu-worlds'),
    btnMenuCollection: document.getElementById('btn-menu-collection'),
    menuCollectionSub: document.getElementById('menu-collection-sub'),
    btnMenuTutorial: document.getElementById('btn-menu-tutorial'),
    btnMenuHints: document.getElementById('btn-menu-hints'),
    menuHintsLabel: document.getElementById('menu-hints-label'),
    btnMenuMute: document.getElementById('btn-menu-mute'),
    menuMuteLabel: document.getElementById('menu-mute-label'),
    drawerOverlay: document.getElementById('drawer-overlay'),
    tabWorlds: document.getElementById('tab-worlds'),
    tabCollection: document.getElementById('tab-collection'),
    btnCloseDrawer: document.getElementById('btn-close-drawer'),
    panelWorlds: document.getElementById('panel-worlds'),
    panelCollection: document.getElementById('panel-collection'),
    celebrationOverlay: document.getElementById('celebration-overlay'),
    celebrationSubtitle: document.getElementById('celebration-subtitle'),
    celebrationStars: document.getElementById('celebration-stars'),
    celebrationScoreValue: document.getElementById('celebration-score-value'),
    celebrationBestBadge: document.getElementById('celebration-best-badge'),
    celebrationMovesStat: document.getElementById('celebration-moves-stat'),
    celebrationComboStat: document.getElementById('celebration-combo-stat'),
    celebrationSpecialStat: document.getElementById('celebration-special-stat'),
    celebrationWords: document.getElementById('celebration-words'),
    btnNextLevel: document.getElementById('btn-next-level'),
    btnReplayLevel: document.getElementById('btn-replay-level'),
    btnCelebMenu: document.getElementById('btn-celeb-menu'),
    tutorialOverlay: document.getElementById('tutorial-overlay'),
    tutorialStepLabel: document.getElementById('tutorial-step-label'),
    btnCloseTutorial: document.getElementById('btn-close-tutorial'),
    tutorialViewport: document.getElementById('tutorial-viewport'),
    tutPracticeRow: document.getElementById('tut-practice-row'),
    tutPracticeHint: document.getElementById('tut-practice-hint'),
    tutSamplePill: document.getElementById('tut-sample-pill'),
    btnTutSpeak: document.getElementById('btn-tut-speak'),
    btnTutPrev: document.getElementById('btn-tut-prev'),
    btnTutNext: document.getElementById('btn-tut-next'),
    specialIntroOverlay: document.getElementById('special-intro-overlay'),
    specialIntroEyebrow: document.getElementById('special-intro-eyebrow'),
    specialIntroSpecimen: document.getElementById('special-intro-specimen'),
    specialIntroTitle: document.getElementById('special-intro-title'),
    specialIntroForged: document.getElementById('special-intro-forged'),
    specialIntroTag1: document.getElementById('special-intro-tag-1'),
    specialIntroTag2: document.getElementById('special-intro-tag-2'),
    specialIntroLook: document.getElementById('special-intro-look'),
    specialIntroEffect: document.getElementById('special-intro-effect'),
    specialIntroTip: document.getElementById('special-intro-tip'),
    btnCloseSpecialIntro: document.getElementById('btn-close-special-intro'),
    bearAfkOverlay: document.getElementById('bear-afk-overlay'),
    bearAfkImg: document.getElementById('bear-afk-img'),
    bearSceneOverlay: document.getElementById('bear-scene-overlay'),
    bearConfettiLayer: document.getElementById('bear-confetti-layer'),
    bearSceneEyebrow: document.getElementById('bear-scene-eyebrow'),
    bearSceneImg: document.getElementById('bear-scene-img'),
    bearSceneTitle: document.getElementById('bear-scene-title'),
    bearSceneSubtitle: document.getElementById('bear-scene-subtitle'),
    bearWorldBridge: document.getElementById('bear-world-bridge'),
    bearFromWorld: document.getElementById('bear-from-world'),
    bearToWorld: document.getElementById('bear-to-world'),
    bearNextZh: document.getElementById('bear-next-zh'),
    bearNextRadicals: document.getElementById('bear-next-radicals'),
    bearVictoryStats: document.getElementById('bear-victory-stats'),
    victoryLanternsVal: document.getElementById('victory-lanterns-val'),
    victoryStarsVal: document.getElementById('victory-stars-val'),
    victoryHanziVal: document.getElementById('victory-hanzi-val'),
    bearSceneStars: document.getElementById('bear-scene-stars'),
    bearSceneScore: document.getElementById('bear-scene-score'),
    bearSceneBestBadge: document.getElementById('bear-scene-best-badge'),
    btnBearScenePrimary: document.getElementById('btn-bear-scene-primary'),
    btnBearSceneReplay: document.getElementById('btn-bear-scene-replay'),
    btnBearSceneMenu: document.getElementById('btn-bear-scene-menu')
  };

  /* ========================================================================
     5. Helpers & Utility Functions
     ======================================================================== */
  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function currentWorld() {
    return app.data.worlds[app.save.worldIndex] || app.data.worlds[0];
  }

  function currentLevel() {
    const w = currentWorld();
    return w.levels[app.save.levelIndex] || w.levels[0];
  }

  function createTileObject(charObj, row, col, special = null, extra = {}) {
    if (special === 'stone') {
      const hp = extra.hp || 1;
      return {
        id: app.nextTileId++,
        row,
        col,
        char: '印',
        pinyin: 'yìn',
        meaning: 'stone seal',
        radical: '印',
        radicalId: null,
        hsk: 3,
        special: 'stone',
        stoneHp: hp,
        maxStoneHp: hp,
        silk: 0,
        isScroll: false,
        color: '#9BA3AD',
        spawnFromRow: null
      };
    }

    if (special === 'scroll') {
      return {
        id: app.nextTileId++,
        row,
        col,
        char: '卷',
        pinyin: 'juǎn',
        meaning: 'moonlit scroll',
        radical: '卷',
        radicalId: null,
        hsk: 3,
        special: 'scroll',
        stoneHp: 0,
        maxStoneHp: 0,
        silk: 0,
        isScroll: true,
        color: '#9CE0C2',
        spawnFromRow: null
      };
    }

    if (special === 'lantern') {
      return {
        id: app.nextTileId++,
        row,
        col,
        char: '灯',
        pinyin: 'dēng',
        meaning: 'lantern wildcard',
        radical: '灯',
        radicalId: null,
        hsk: 3,
        special: 'lantern',
        stoneHp: 0,
        maxStoneHp: 0,
        silk: 0,
        isScroll: false,
        color: '#C8A252',
        spawnFromRow: null
      };
    }

    const rad = app.radicalLookup.get(charObj.radicalId);
    return {
      id: app.nextTileId++,
      row,
      col,
      char: charObj.char,
      pinyin: charObj.pinyin,
      meaning: charObj.meaning,
      radical: charObj.radical,
      radicalId: charObj.radicalId,
      hsk: charObj.hsk,
      special,
      stoneHp: 0,
      maxStoneHp: 0,
      silk: extra.silk || 0,
      isScroll: false,
      color: rad ? rad.color : '#C8A252',
      spawnFromRow: null
    };
  }

  function silkOverlayMarkup() {
    return `
      <svg class="silk-overlay" viewBox="0 0 56 56" fill="none" aria-hidden="true">
        <path d="M-2 10 L10 -2 L58 46 L46 58 Z" fill="#C93B36" fill-opacity="0.72" stroke="#F8D27A" stroke-width="0.9"/>
        <path d="M46 -2 L58 10 L10 58 L-2 46 Z" fill="#B52E2A" fill-opacity="0.72" stroke="#F8D27A" stroke-width="0.9"/>
        <circle cx="28" cy="28" r="5.5" fill="#E85D56" stroke="#FFE6A3" stroke-width="1.4"/>
        <circle cx="28" cy="28" r="1.9" fill="#FFE6A3"/>
      </svg>
    `;
  }

  function stoneSvgMarkup(cracked = false) {
    const cracks = cracked
      ? `
        <path d="M12 6 L22 20 L18 32 L27 42" stroke="#FFE28F" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M22 20 L34 15 L42 26" stroke="#F5C254" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M32 34 L44 40" stroke="#FFE28F" stroke-width="1.6" stroke-linecap="round"/>
      `
      : '';
    return `
      <svg class="tile-stone-svg" viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect x="4" y="4" width="40" height="40" rx="8" fill="#2A3036" stroke="${cracked ? '#F4C95E' : '#8A949E'}" stroke-width="1.8"/>
        <rect x="8" y="8" width="32" height="32" rx="5" fill="#1F2429" stroke="${cracked ? 'rgba(250,217,126,0.55)' : 'rgba(210,218,226,0.22)'}" stroke-width="1.1"/>
        <text x="24" y="25" text-anchor="middle" dominant-baseline="central" font-family="Songti SC, STSong, Noto Serif CJK SC, serif" font-size="22" font-weight="700" fill="${cracked ? '#FCE29B' : '#C8C2B4'}" opacity="${cracked ? '0.95' : '0.82'}">印</text>
        ${cracks}
      </svg>
    `;
  }

  function scrollSvgMarkup(idSuffix = 'sc') {
    const gradId = `scrollPaper_${idSuffix}`;
    return `
      <svg class="tile-scroll-svg" viewBox="0 0 52 52" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#FFFDF4"/>
            <stop offset="52%" stop-color="#ECE0C2"/>
            <stop offset="100%" stop-color="#D4C298"/>
          </linearGradient>
        </defs>
        <rect x="10" y="9" width="32" height="34" rx="4" fill="url(#${gradId})" stroke="#C8A252" stroke-width="1.4"/>
        <rect x="4" y="7" width="44" height="7" rx="3.5" fill="#6AA894" stroke="#E6F8EE" stroke-width="1.1"/>
        <circle cx="5" cy="10.5" r="2.2" fill="#E8C670"/>
        <circle cx="47" cy="10.5" r="2.2" fill="#E8C670"/>
        <rect x="4" y="38" width="44" height="7" rx="3.5" fill="#6AA894" stroke="#E6F8EE" stroke-width="1.1"/>
        <circle cx="5" cy="41.5" r="2.2" fill="#E8C670"/>
        <circle cx="47" cy="41.5" r="2.2" fill="#E8C670"/>
        <line x1="15" y1="19" x2="37" y2="19" stroke="#B6A072" stroke-width="1" stroke-opacity="0.45"/>
        <line x1="15" y1="33" x2="37" y2="33" stroke="#B6A072" stroke-width="1" stroke-opacity="0.45"/>
        <text x="26" y="26.5" text-anchor="middle" dominant-baseline="central" font-family="Songti SC, STSong, Noto Serif CJK SC, serif" font-size="16" font-weight="800" fill="#3A2C1A">卷</text>
      </svg>
    `;
  }

  let lanternSvgSeq = 0;

  function lanternSvgMarkup(idSuffix = null) {
    const gradId = `tileLanternGrad_${idSuffix != null ? idSuffix : ++lanternSvgSeq}`;
    return `
      <svg class="tile-lantern-svg" viewBox="0 0 48 52" fill="none" aria-hidden="true">
        <defs>
          <radialGradient id="${gradId}" cx="50%" cy="46%" r="54%">
            <stop offset="0%" stop-color="#FFE8A3"/>
            <stop offset="50%" stop-color="#D96B52"/>
            <stop offset="100%" stop-color="#8B2E26"/>
          </radialGradient>
        </defs>
        <path d="M7 9l1.2 2.8L11 13l-2.8 1.2L7 17l-1.2-2.8L3 13l2.8-1.2z" fill="#FFE69B"/>
        <path d="M41 7l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" fill="#FFD97D"/>
        <path d="M40 37l.9 2 2 .9-2 .9-.9 2-.9-2-2-.9 2-.9z" fill="#FFE69B" opacity="0.9"/>
        <path d="M8 38l.8 1.8 1.8.8-1.8.8-.8 1.8-.8-1.8-1.8-.8 1.8-.8z" fill="#FFD97D" opacity="0.85"/>
        <line x1="24" y1="1.5" x2="24" y2="8.5" stroke="#FAD97E" stroke-width="1.8" stroke-linecap="round"/>
        <rect x="16.5" y="7.5" width="15" height="4" rx="1.6" fill="#FAD97E"/>
        <rect x="8.5" y="11.5" width="31" height="27.5" rx="13.5" fill="url(#${gradId})" stroke="#FFE6A3" stroke-width="1.8"/>
        <path d="M17.5 13 Q13.5 25.5 17.5 37.5" stroke="#5A2018" stroke-width="0.9" stroke-opacity="0.32"/>
        <path d="M30.5 13 Q34.5 25.5 30.5 37.5" stroke="#5A2018" stroke-width="0.9" stroke-opacity="0.32"/>
        <text x="24" y="26.2" text-anchor="middle" dominant-baseline="central" font-family="Songti SC, STSong, Noto Serif CJK SC, serif" font-size="17" font-weight="700" fill="#2A120E" opacity="0.9">灯</text>
        <rect x="16.5" y="39" width="15" height="4" rx="1.6" fill="#FAD97E"/>
        <line x1="24" y1="43" x2="24" y2="50" stroke="#E85D56" stroke-width="2.2" stroke-linecap="round"/>
      </svg>
    `;
  }

  function pureRadicalMarkup(glyph, direction) {
    const arrows = direction === 'row'
      ? `
        <svg class="special-arrow left" viewBox="0 0 10 12" fill="currentColor" aria-hidden="true"><path d="M8.5 1 2 6l6.5 5z"/></svg>
        <svg class="special-arrow right" viewBox="0 0 10 12" fill="currentColor" aria-hidden="true"><path d="M1.5 1 8 6l-6.5 5z"/></svg>
      `
      : `
        <svg class="special-arrow top" viewBox="0 0 12 10" fill="currentColor" aria-hidden="true"><path d="M1 8.5 6 2l5 6.5z"/></svg>
        <svg class="special-arrow bottom" viewBox="0 0 12 10" fill="currentColor" aria-hidden="true"><path d="M1 1.5 6 8l5-6.5z"/></svg>
      `;
    return `
      <span class="special-beam-track" aria-hidden="true"></span>
      <span class="special-rad-pip" aria-hidden="true"></span>
      ${arrows}
      <span class="tile-char">${glyph}</span>
    `;
  }

  const SPECIAL_INTRO_INFO = {
    row: {
      title: 'Pure Radical · Row Sweeper',
      zh: '横扫灵印',
      forged: 'Matched 4 in a row',
      look: 'Glowing gold border with left/right ◀ ▶ arrows and a horizontal light band.',
      effect: 'Match it with its radical family (or swap it with another special) to sweep the entire row!',
      tip: 'Chain a <strong>2× combo</strong> into a special blast for <strong>1.5× bonus points</strong>!'
    },
    col: {
      title: 'Pure Radical · Column Sweeper',
      zh: '纵扫灵印',
      forged: 'Matched 4 in a column',
      look: 'Glowing gold border with up/down ▲ ▼ arrows and a vertical light band.',
      effect: 'Match it with its radical family (or swap it with another special) to sweep the entire column!',
      tip: 'Chain a <strong>2× combo</strong> into a special blast for <strong>1.5× bonus points</strong>!'
    },
    lantern: {
      title: 'Lantern Wildcard',
      zh: '万能灯',
      forged: 'Matched 5 in a line or L / T shape',
      look: 'Radiant crimson-gold lantern marked 灯 surrounded by twinkling golden stars.',
      effect: 'Swap with ANY tile to clear every character of that radical — or swap two Lanterns for a full-board Harmony clear!',
      tip: 'Chain a <strong>2× combo</strong> into a special blast for <strong>1.5× bonus points</strong>!'
    }
  };

  const OBSTACLE_INTRO_INFO = {
    ink: {
      title: 'Ink Wash Slots',
      zh: '染宣',
      forged: 'New Board Challenge',
      look: 'Luminous frosted-indigo ink frames marked 墨 glowing around tiles on the board.',
      effect: 'Match or blast any tile sitting on top of an ink slot to wash the parchment clean!',
      tip: 'Pure Radical beams clear multiple stained slots in one sweep for <strong>+60 bonus pts</strong> each.'
    },
    silk: {
      title: 'Silk-Tied Tiles',
      zh: '缚丝',
      forged: 'New Board Challenge',
      look: 'Tiles bound with a criss-cross crimson silk ribbon and golden center knot.',
      effect: 'Cannot swap or fall. Match it in place to untie the ribbon first (counting its radical!) — or blast it with a special to clear it in one hit.',
      tip: 'Tiles slide diagonally around tied blocks, so gaps below still refill naturally!'
    },
    stone: {
      title: 'Carved Stone Seals',
      zh: '印石',
      forged: 'New Board Challenge',
      look: 'Heavy carved granite blocks marked 印. Tougher seals crack with glowing amber lines after the first hit.',
      effect: 'Match right beside a stone seal (up, down, left, or right) or sweep it with a Pure Radical beam to crack and shatter it.',
      tip: 'Shattering a stone seal awards <strong>+140 bonus pts</strong> before combo multipliers!'
    },
    scroll: {
      title: 'Moonlit Calligraphy Scroll',
      zh: '卷轴',
      forged: 'New Board Challenge',
      look: 'Ivory-and-gold rolled scroll with jade rods marked 卷 — completely distinct from the red Lantern Wildcard (灯).',
      effect: 'Cannot be swapped or destroyed. Clear tiles beneath it to guide it safely down to the glowing bottom row!',
      tip: 'A vertical Pure Radical column beam drops a scroll dramatically for <strong>+250 pts</strong> on delivery.'
    }
  };

  function openNextSpecialIntro() {
    if (!dom.specialIntroOverlay || app.pendingSpecialIntros.length === 0) return;
    if (isAnyModalOpen()) return;
    const entry = app.pendingSpecialIntros.shift();
    const isObstacle = entry.kind === 'obstacle';
    const key = entry.key || entry.special;
    const info = isObstacle ? OBSTACLE_INTRO_INFO[key] : SPECIAL_INTRO_INFO[key];
    if (!info) return;

    if (isObstacle) {
      if (!app.save.seenObstacles || typeof app.save.seenObstacles !== 'object') app.save.seenObstacles = {};
      app.save.seenObstacles[key] = true;
    } else {
      if (!app.save.seenSpecials || typeof app.save.seenSpecials !== 'object') app.save.seenSpecials = {};
      app.save.seenSpecials[key] = true;
    }
    persistSaveState(app.save);

    if (dom.specialIntroEyebrow) {
      dom.specialIntroEyebrow.textContent = isObstacle ? 'New Challenge · 新局初遇' : 'New Special Tile · 灵灯初现';
      dom.specialIntroEyebrow.classList.toggle('is-obstacle', isObstacle);
    }
    if (dom.specialIntroTag1) dom.specialIntroTag1.textContent = 'Look for';
    if (dom.specialIntroTag2) dom.specialIntroTag2.textContent = isObstacle ? 'How to clear' : 'Power';
    if (dom.specialIntroTip) dom.specialIntroTip.innerHTML = info.tip;

    dom.specialIntroTitle.innerHTML = `${info.title} <span class="intro-zh">· ${info.zh}</span>`;
    dom.specialIntroForged.textContent = info.forged;
    dom.specialIntroLook.textContent = info.look;
    dom.specialIntroEffect.textContent = info.effect;

    dom.specialIntroSpecimen.innerHTML = '';
    if (isObstacle && key === 'ink') {
      const wrap = document.createElement('div');
      wrap.className = 'ink-specimen-wrap';
      const sampleTile = document.createElement('div');
      sampleTile.className = 'tile';
      sampleTile.style.setProperty('--rad-color', '#4CC47A');
      const sampleFace = document.createElement('div');
      sampleFace.className = 'tile-face';
      sampleFace.innerHTML = '<span class="tile-radical-tag">木</span><span class="tile-char">树</span>';
      sampleTile.appendChild(sampleFace);
      const overlay = document.createElement('div');
      overlay.className = 'ink-cell has-ink';
      wrap.appendChild(sampleTile);
      wrap.appendChild(overlay);
      dom.specialIntroSpecimen.appendChild(wrap);
    } else {
      const specimen = document.createElement('div');
      const face = document.createElement('div');
      face.className = 'tile-face';
      if (isObstacle && key === 'silk') {
        specimen.className = 'tile is-silk';
        specimen.style.setProperty('--rad-color', '#4FA8E8');
        face.innerHTML = `<span class="tile-radical-tag" style="opacity:0.95">宀</span><span class="tile-char">家</span>${silkOverlayMarkup()}`;
      } else if (isObstacle && key === 'stone') {
        const showCracked = (entry.levelStoneHp || 1) >= 2;
        specimen.className = `tile is-stone${showCracked ? ' is-stone-cracked' : ''}`;
        face.innerHTML = stoneSvgMarkup(showCracked);
      } else if (isObstacle && key === 'scroll') {
        specimen.className = 'tile is-scroll';
        face.innerHTML = scrollSvgMarkup('intro');
      } else if (key === 'lantern') {
        specimen.className = 'tile special-lantern';
        specimen.style.setProperty('--rad-color', '#C8A252');
        face.innerHTML = lanternSvgMarkup('intro');
      } else {
        const rad = app.radicalLookup.get(entry.radicalId);
        const glyph = rad ? rad.symbol : '氵';
        specimen.className = `tile special-${key}`;
        specimen.style.setProperty('--rad-color', rad ? rad.color : '#4FA8E8');
        face.innerHTML = pureRadicalMarkup(glyph, key);
      }
      specimen.appendChild(face);
      dom.specialIntroSpecimen.appendChild(specimen);
    }

    clearHints();
    window.clearTimeout(app.hintTimer);
    clearAfkTimer();
    dom.specialIntroOverlay.classList.add('is-open');
    dom.specialIntroOverlay.setAttribute('aria-hidden', 'false');
  }

  function closeSpecialIntro() {
    if (!dom.specialIntroOverlay || !dom.specialIntroOverlay.classList.contains('is-open')) return;
    dom.specialIntroOverlay.classList.remove('is-open');
    dom.specialIntroOverlay.setAttribute('aria-hidden', 'true');
    if (app.pendingSpecialIntros.length > 0) {
      window.setTimeout(() => openNextSpecialIntro(), 180);
    } else if (!app.levelComplete) {
      resetHintTimer();
      resetAfkTimer();
    }
  }

  function showToast(msg, duration = 1800) {
    dom.boardToast.textContent = msg;
    dom.boardToast.classList.add('is-visible');
    window.clearTimeout(app.toastTimer);
    app.toastTimer = window.setTimeout(() => {
      dom.boardToast.classList.remove('is-visible');
    }, duration);
  }

  function clearHints() {
    for (const el of app.tileElements.values()) {
      el.classList.remove('is-hint');
    }
  }

  function getBearAssetUrl(kind) {
    if (window.__LEYE_BEAR_ASSETS__ && window.__LEYE_BEAR_ASSETS__[kind]) {
      return window.__LEYE_BEAR_ASSETS__[kind];
    }
    return `./assets/bear-${kind}.png`;
  }

  function isAfkBearOpen() {
    return Boolean(dom.bearAfkOverlay && dom.bearAfkOverlay.classList.contains('is-open'));
  }

  function isMainMenuOpen() {
    return Boolean(dom.mainMenu && dom.mainMenu.classList.contains('is-open'));
  }

  function isAnyModalOpen() {
    return isMainMenuOpen() ||
      isAfkBearOpen() ||
      dom.drawerOverlay.classList.contains('is-open') ||
      (dom.tutorialOverlay && dom.tutorialOverlay.classList.contains('is-open')) ||
      (dom.specialIntroOverlay && dom.specialIntroOverlay.classList.contains('is-open')) ||
      (dom.celebrationOverlay && dom.celebrationOverlay.classList.contains('is-open')) ||
      (dom.bearSceneOverlay && dom.bearSceneOverlay.classList.contains('is-open'));
  }

  function clearAfkTimer() {
    window.clearTimeout(app.afkTimer);
    app.afkTimer = null;
  }

  function showAfkBear() {
    if (!dom.bearAfkOverlay || app.isBusy || app.levelComplete || isAnyModalOpen()) return;
    if (dom.bearAfkImg && !dom.bearAfkImg.getAttribute('src')) {
      dom.bearAfkImg.src = getBearAssetUrl('afk');
    }
    clearHints();
    window.clearTimeout(app.hintTimer);
    clearAfkTimer();
    dom.bearAfkOverlay.classList.add('is-open');
    dom.bearAfkOverlay.setAttribute('aria-hidden', 'false');
  }

  function dismissAfkBear() {
    if (!isAfkBearOpen()) return;
    dom.bearAfkOverlay.classList.remove('is-open');
    dom.bearAfkOverlay.setAttribute('aria-hidden', 'true');
    resetHintTimer();
    resetAfkTimer();
  }

  function resetAfkTimer() {
    clearAfkTimer();
    if (app.levelComplete || isAnyModalOpen()) return;
    app.afkTimer = window.setTimeout(() => {
      showAfkBear();
    }, AFK_DELAY_MS);
  }

  function resetHintTimer() {
    clearHints();
    window.clearTimeout(app.hintTimer);
    if (app.levelComplete || isAnyModalOpen()) return;
    app.hintTimer = window.setTimeout(() => {
      if (app.isBusy || app.levelComplete || isAnyModalOpen()) return;
      const moves = findValidMoves(app.grid);
      if (moves.length > 0) {
        const move = moves[0];
        const tA = app.grid[move.a.row][move.a.col];
        const tB = app.grid[move.b.row][move.b.col];
        if (tA && app.tileElements.has(tA.id)) app.tileElements.get(tA.id).classList.add('is-hint');
        if (tB && app.tileElements.has(tB.id)) app.tileElements.get(tB.id).classList.add('is-hint');
      }
    }, HINT_DELAY_MS);
  }

  /* ========================================================================
     6. Rendering: Board Sizing, Tiles, HUD, Pill, Legend, Drawers
     ======================================================================== */
  function initSlots() {
    dom.boardSlots.innerHTML = '';
    const slotFrag = document.createDocumentFragment();
    const inkFrag = dom.boardInkOverlay ? document.createDocumentFragment() : null;
    if (dom.boardInkOverlay) dom.boardInkOverlay.innerHTML = '';
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const slot = document.createElement('div');
        slot.className = 'board-slot';
        slot.dataset.row = String(r);
        slot.dataset.col = String(c);
        slotFrag.appendChild(slot);
        if (inkFrag) {
          const inkCell = document.createElement('div');
          inkCell.className = 'ink-cell';
          inkCell.dataset.row = String(r);
          inkCell.dataset.col = String(c);
          inkFrag.appendChild(inkCell);
        }
      }
    }
    dom.boardSlots.appendChild(slotFrag);
    if (dom.boardInkOverlay && inkFrag) dom.boardInkOverlay.appendChild(inkFrag);
  }

  function renderBoardSlots() {
    const l = currentLevel();
    const hasScrolls = Boolean(l.obstacles && l.obstacles.scrolls && l.obstacles.scrolls.length > 0);
    const slots = dom.boardSlots.querySelectorAll('.board-slot');
    slots.forEach((slot) => {
      const r = Number(slot.dataset.row);
      const c = Number(slot.dataset.col);
      const hasInk = Boolean(app.inkGrid && app.inkGrid[r] && app.inkGrid[r][c] > 0);
      slot.classList.toggle('has-ink', hasInk);
      slot.classList.remove('is-ink-clearing');
      const isExit = hasScrolls && r === GRID_SIZE - 1;
      slot.classList.toggle('is-scroll-exit', isExit);
      const existingArrow = slot.querySelector('.scroll-exit-arrow');
      if (isExit && !existingArrow) {
        const arrow = document.createElement('span');
        arrow.className = 'scroll-exit-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        arrow.textContent = '▾';
        slot.appendChild(arrow);
      } else if (!isExit && existingArrow) {
        existingArrow.remove();
      }
    });
    if (dom.boardInkOverlay) {
      const inkCells = dom.boardInkOverlay.querySelectorAll('.ink-cell');
      inkCells.forEach((cell) => {
        const r = Number(cell.dataset.row);
        const c = Number(cell.dataset.col);
        const hasInk = Boolean(app.inkGrid && app.inkGrid[r] && app.inkGrid[r][c] > 0);
        cell.classList.toggle('has-ink', hasInk);
        cell.classList.remove('is-ink-clearing');
      });
    }
  }

  function updateBoardDimensions() {
    const rect = dom.boardWrapper.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const maxBoard = Math.floor(Math.min(rect.width - 28, rect.height - 24, 420));
    const safeBoard = Math.max(240, maxBoard);
    const tileSize = Math.floor((safeBoard - BOARD_GAP * (GRID_SIZE - 1)) / GRID_SIZE);
    const actualBoard = tileSize * GRID_SIZE + BOARD_GAP * (GRID_SIZE - 1);

    app.tileSize = tileSize;
    app.tileStep = tileSize + BOARD_GAP;

    dom.boardStage.style.setProperty('--board-size', `${actualBoard}px`);
    dom.boardStage.style.setProperty('--board-gap', `${BOARD_GAP}px`);
    dom.boardStage.style.setProperty('--tile-size', `${tileSize}px`);
    dom.boardStage.style.setProperty('--tile-step', `${app.tileStep}px`);
  }

  function createTileElement(tile) {
    const el = document.createElement('div');
    el.className = 'tile';
    el.dataset.id = String(tile.id);

    const face = document.createElement('div');
    face.className = 'tile-face';
    el.appendChild(face);

    syncTileElementContent(el, tile);
    return el;
  }

  function syncTileElementContent(el, tile) {
    el.style.setProperty('--row', String(tile.row));
    el.style.setProperty('--col', String(tile.col));
    el.style.setProperty('--rad-color', safeColor(tile.color));

    el.classList.toggle('special-row', tile.special === 'row');
    el.classList.toggle('special-col', tile.special === 'col');
    el.classList.toggle('special-lantern', tile.special === 'lantern');
    el.classList.toggle('is-stone', isStoneTile(tile));
    el.classList.toggle('is-stone-cracked', isStoneTile(tile) && tile.stoneHp === 1 && tile.maxStoneHp >= 2);
    el.classList.toggle('is-scroll', isScrollTile(tile));
    el.classList.toggle('is-silk', isSilkTile(tile));

    const face = el.firstElementChild;
    if (isStoneTile(tile)) {
      face.innerHTML = stoneSvgMarkup(tile.stoneHp === 1 && tile.maxStoneHp >= 2);
    } else if (isScrollTile(tile)) {
      face.innerHTML = scrollSvgMarkup(`s${Math.floor(Number(tile.id) || 0)}`);
    } else if (tile.special === 'lantern') {
      face.innerHTML = lanternSvgMarkup(`t${Math.floor(Number(tile.id) || 0)}`);
    } else if (tile.special === 'row' || tile.special === 'col') {
      const rad = app.radicalLookup.get(tile.radicalId);
      const glyph = rad ? rad.symbol : tile.radical;
      face.innerHTML = pureRadicalMarkup(escapeHtml(glyph), tile.special) + (isSilkTile(tile) ? silkOverlayMarkup() : '');
    } else {
      face.innerHTML = `
        <span class="tile-radical-tag">${escapeHtml(tile.radical)}</span>
        <span class="tile-char">${escapeHtml(tile.char)}</span>
        ${isSilkTile(tile) ? silkOverlayMarkup() : ''}
      `;
    }
  }

  function renderFullBoard() {
    dom.boardTiles.innerHTML = '';
    app.tileElements.clear();
    const frag = document.createDocumentFragment();

    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = app.grid[r][c];
        if (!tile) continue;
        const el = createTileElement(tile);
        app.tileElements.set(tile.id, el);
        frag.appendChild(el);
      }
    }

    dom.boardTiles.appendChild(frag);
  }

  function syncTilePositions() {
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = app.grid[r][c];
        if (!tile) continue;
        const el = app.tileElements.get(tile.id);
        if (el) {
          el.style.setProperty('--row', String(tile.row));
          el.style.setProperty('--col', String(tile.col));
        }
      }
    }
  }

  function updateInfoPill(entry, pulse = true) {
    if (!entry) return;
    app.lastInfoChar = entry;

    if (isStoneTile(entry) || entry.special === 'stone') {
      const hpText = entry.stoneHp >= 2 ? '2 hits left · match beside' : 'match beside to crack';
      dom.pillChar.textContent = '印';
      dom.pillPinyin.textContent = 'yìn';
      dom.pillMeaning.textContent = hpText;
      dom.pillRadicalBadge.textContent = 'Stone Seal';
      dom.pillRadicalBadge.style.setProperty('--pill-rad-color', '#C4B39A');
    } else if (isScrollTile(entry) || entry.special === 'scroll') {
      dom.pillChar.textContent = '卷';
      dom.pillPinyin.textContent = 'juǎn';
      dom.pillMeaning.textContent = 'clear below to deliver';
      dom.pillRadicalBadge.textContent = 'Scroll';
      dom.pillRadicalBadge.style.setProperty('--pill-rad-color', '#9CE0C2');
    } else if (entry.special === 'lantern') {
      dom.pillChar.textContent = '灯';
      dom.pillPinyin.textContent = 'wildcard';
      dom.pillMeaning.textContent = 'swap to clear a radical';
      dom.pillRadicalBadge.textContent = 'Lantern';
      dom.pillRadicalBadge.style.setProperty('--pill-rad-color', '#C8A252');
    } else if (entry.special === 'row' || entry.special === 'col') {
      const rad = app.radicalLookup.get(entry.radicalId);
      const dir = entry.special === 'row' ? 'clears row' : 'clears column';
      dom.pillChar.textContent = rad ? rad.symbol : entry.radical;
      dom.pillPinyin.textContent = rad ? rad.pinyin : '';
      dom.pillMeaning.textContent = isSilkTile(entry) ? `${dir} · silk-tied` : dir;
      dom.pillRadicalBadge.textContent = rad ? `${rad.display} ${rad.name}` : 'Pure Radical';
      dom.pillRadicalBadge.style.setProperty('--pill-rad-color', rad ? rad.color : '#C8A252');
    } else {
      const rad = app.radicalLookup.get(entry.radicalId);
      dom.pillChar.textContent = entry.char;
      dom.pillPinyin.textContent = entry.pinyin;
      dom.pillMeaning.textContent = isSilkTile(entry) ? `${entry.meaning} · silk-tied` : entry.meaning;
      dom.pillRadicalBadge.textContent = rad ? `${entry.radical} ${rad.name}` : entry.radical;
      dom.pillRadicalBadge.style.setProperty('--pill-rad-color', rad ? rad.color : '#4FA8E8');
    }

    if (pulse) {
      dom.infoPill.classList.remove('is-pulsed');
      void dom.infoPill.offsetWidth;
      dom.infoPill.classList.add('is-pulsed');
    }
  }

  function getRadicalSpeakChar(radicalId) {
    if (!radicalId || !app.data) return '灯';
    const w = currentWorld();
    const matchInWorld = w.characters.find((c) => c.radicalId === radicalId);
    if (matchInWorld) return matchInWorld.char;
    const rad = app.radicalLookup.get(radicalId);
    return rad ? rad.symbol : '灯';
  }

  function speakWithPillFeedback(text, pinyin = null) {
    if (!text) return;
    if (app.save.muted) {
      showToast('Audio is muted — tap speaker icon to enable', 2200);
      return;
    }
    app.audio.speak(text, {
      pinyin,
      onStart: () => {
        dom.infoPill.classList.add('is-speaking');
        if (dom.btnSpeak) dom.btnSpeak.classList.add('is-speaking');
      },
      onEnd: () => {
        dom.infoPill.classList.remove('is-speaking');
        if (dom.btnSpeak) dom.btnSpeak.classList.remove('is-speaking');
      },
      onUnavailable: () => {
        if (!app.ttsWarned) {
          app.ttsWarned = true;
          showToast('Pronunciation audio failed to load', 2600);
        }
      }
    });
  }

  function updateHeaderAndModeUI() {
    const w = currentWorld();
    const l = currentLevel();

    dom.levelBadge.textContent = `W${w.index + 1} · L${l.number} · ${w.zhTitle}`;
    dom.worldLevelLabel.textContent = l.title;

    dom.shell.classList.toggle('training-wheels-on', app.save.trainingWheels);
    dom.shell.classList.toggle('training-wheels-off', !app.save.trainingWheels);
    dom.btnTrainingWheels.setAttribute('aria-pressed', String(app.save.trainingWheels));
    dom.modeCaption.textContent = app.save.trainingWheels
      ? 'Guided · Color Cues On'
      : 'Focus · Reveal on Tap';

    dom.btnMute.setAttribute('aria-pressed', String(app.save.muted));

    const discoveredCount = Object.keys(app.save.collection).length;
    dom.learnedCaption.textContent = `${discoveredCount} / ${app.totalCharacters} learned`;

    updateMainMenuUI();
  }

  function updateMainMenuUI() {
    if (!dom.mainMenu || !app.data) return;
    const w = currentWorld();
    const l = currentLevel();
    const totalLevels = app.data.worlds.reduce((sum, item) => sum + item.levels.length, 0);
    const maxStars = totalLevels * 3;
    const completedCount = app.save.completedLevels.length;
    const totalStars = app.data.worlds.reduce((sum, world) => (
      sum + world.levels.reduce((ls, lv) => {
        const saved = (app.save.bestStars && app.save.bestStars[lv.id]) || 0;
        const done = app.save.completedLevels.includes(lv.id) ? 1 : 0;
        return ls + Math.max(saved, done);
      }, 0)
    ), 0);
    const discoveredCount = Object.keys(app.save.collection).length;
    const hasProgress = app.hasEnteredGame ||
      app.save.totalMatched > 0 ||
      completedCount > 0 ||
      app.save.worldIndex > 0 ||
      app.save.levelIndex > 0;

    if (dom.menuLanternsStat) {
      dom.menuLanternsStat.textContent = `${completedCount}/${totalLevels} Lanterns`;
    }
    if (dom.menuStarsStat) {
      dom.menuStarsStat.textContent = `★ ${totalStars}/${maxStars}`;
    }
    if (dom.menuCharsStat) {
      dom.menuCharsStat.textContent = `${discoveredCount}/${app.totalCharacters} Hanzi`;
    }
    if (dom.menuCollectionSub) {
      dom.menuCollectionSub.textContent = `${discoveredCount} / ${app.totalCharacters}`;
    }
    if (dom.menuPlayLabel) {
      dom.menuPlayLabel.textContent = hasProgress ? 'Continue · 继续' : 'Begin · 开始';
    }
    if (dom.menuPlaySub) {
      dom.menuPlaySub.textContent = `W${w.index + 1} · L${l.number} · ${l.title}`;
    }
    if (dom.btnMenuHints) {
      dom.btnMenuHints.setAttribute('aria-pressed', String(app.save.trainingWheels));
      dom.menuHintsLabel.textContent = app.save.trainingWheels ? 'Guided: On' : 'Focus: Off';
    }
    if (dom.btnMenuMute) {
      dom.btnMenuMute.setAttribute('aria-pressed', String(app.save.muted));
      dom.menuMuteLabel.textContent = app.save.muted ? 'Muted' : 'Sound: On';
    }
  }

  function openMainMenu() {
    clearHints();
    clearSelectionVisuals();
    window.clearTimeout(app.hintTimer);
    clearAfkTimer();
    updateMainMenuUI();
    if (dom.mainMenu) {
      dom.mainMenu.classList.add('is-open');
      dom.mainMenu.setAttribute('aria-hidden', 'false');
    }
    dom.shell.classList.add('is-behind-menu');
    dom.shell.setAttribute('aria-hidden', 'true');
  }

  function closeMainMenu() {
    if (dom.mainMenu) {
      dom.mainMenu.classList.remove('is-open');
      dom.mainMenu.setAttribute('aria-hidden', 'true');
    }
    dom.shell.classList.remove('is-behind-menu');
    dom.shell.setAttribute('aria-hidden', 'false');
    app.hasEnteredGame = true;
    updateBoardDimensions();
    syncTilePositions();
    updateMainMenuUI();
    if (!isAnyModalOpen() && app.pendingSpecialIntros.length > 0) {
      clearAfkTimer();
      window.setTimeout(() => openNextSpecialIntro(), 240);
      return;
    }
    resetHintTimer();
    resetAfkTimer();
  }

  function toggleTrainingWheels() {
    app.audio.unlock();
    app.audio.playTap();
    app.save.trainingWheels = !app.save.trainingWheels;
    persistSaveState(app.save);
    updateHeaderAndModeUI();
    if (!isMainMenuOpen()) {
      showToast(app.save.trainingWheels ? 'Guided color cues on' : 'Focus mode: tap to reveal');
    }
  }

  function toggleMute() {
    app.audio.unlock();
    app.save.muted = !app.save.muted;
    persistSaveState(app.save);
    updateHeaderAndModeUI();
    if (app.save.muted) {
      app.audio.stopVoice();
      dom.infoPill.classList.remove('is-speaking');
      if (dom.btnSpeak) dom.btnSpeak.classList.remove('is-speaking');
      if (dom.btnTutSpeak) dom.btnTutSpeak.classList.remove('is-speaking');
    } else {
      app.audio.playUnmute();
    }
    if (!isMainMenuOpen()) {
      showToast(app.save.muted ? 'Audio muted' : 'Chimes & Mandarin voice on');
    }
  }

  const OBSTACLE_GOAL_META = {
    ink: { glyph: '墨', name: 'Ink', color: '#9CD2FF' },
    silk: { glyph: '丝', name: 'Silk', color: '#E86C62' },
    stone: { glyph: '印', name: 'Seals', color: '#C4B39A' },
    scroll: { glyph: '卷', name: 'Scrolls', color: '#9CE0C2' }
  };

  function renderGoals(bumpedIds = null) {
    const l = currentLevel();
    dom.goalChips.innerHTML = '';
    dom.goalChips.classList.toggle('has-four-goals', l.goals.length >= 4);

    for (const goal of l.goals) {
      const key = getGoalKey(goal);
      const target = Math.max(1, Math.floor(Number(goal.target) || 1));
      const count = Math.min(Math.max(0, Math.floor(Number(app.goalProgress.get(key) || 0) || 0)), target);
      const pct = Math.min(100, Math.max(0, Math.round((count / target) * 100)));
      const complete = count >= target;
      const bumped = bumpedIds && bumpedIds.has(key);

      let glyph = '';
      let name = '';
      let color = '#EAB844';
      if (goal.obstacle) {
        const meta = OBSTACLE_GOAL_META[goal.obstacle] || { glyph: '✦', name: goal.obstacle, color: '#EAB844' };
        glyph = meta.glyph;
        name = meta.name;
        color = meta.color;
      } else {
        const rad = app.radicalLookup.get(goal.radicalId);
        glyph = rad ? rad.display : goal.radicalId;
        name = rad ? rad.name : '';
        color = rad ? rad.color : '#EAB844';
      }

      const chip = document.createElement('div');
      chip.className = `goal-chip${complete ? ' is-complete' : ''}${bumped ? ' is-bumped' : ''}`;
      chip.style.setProperty('--rad-color', safeColor(color));
      chip.innerHTML = `
        <span class="goal-chip-left">
          <span class="goal-chip-glyph">${escapeHtml(glyph)}</span>
          <span class="goal-chip-name">${escapeHtml(name)}</span>
        </span>
        <span class="goal-chip-count">${complete ? 'Lit' : `${count}/${target}`}</span>
        <span class="goal-chip-bar"><span class="goal-chip-fill" style="--progress:${pct}%"></span></span>
      `;
      dom.goalChips.appendChild(chip);
    }
  }

  function renderRadicalLegend() {
    const l = currentLevel();
    dom.radicalLegend.innerHTML = '';

    for (const radId of l.activeRadicals) {
      const rad = app.radicalLookup.get(radId);
      if (!rad) continue;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'legend-chip';
      btn.style.setProperty('--rad-color', safeColor(rad.color));
      btn.innerHTML = `
        <span class="legend-glyph">${escapeHtml(rad.display)}</span>
        <span class="legend-name">${escapeHtml(rad.name)}</span>
      `;
      btn.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        const sampleChar = currentWorld().characters.find((c) => c.radicalId === radId);
        if (sampleChar) {
          updateInfoPill({
            char: rad.symbol,
            pinyin: rad.pinyin,
            meaning: `${rad.name.toLowerCase()} radical`,
            radical: rad.display,
            radicalId: rad.id,
            speakText: sampleChar.char
          });
        }
      });
      dom.radicalLegend.appendChild(btn);
    }
  }

  /* ========================================================================
     7. FX Layer: Sweep Beams, Shockwaves, Star Bursts, Rays & Callouts
     ======================================================================== */
  function spawnSweepBeam(type, index) {
    const beam = document.createElement('div');
    beam.className = `sweep-beam ${type}`;
    beam.style.setProperty('--index', String(index));
    dom.boardFx.appendChild(beam);
    window.setTimeout(() => beam.remove(), 480);
  }

  function spawnShockwave(row, col, color, isBig = false) {
    const ring = document.createElement('div');
    ring.className = `fx-ring${isBig ? ' is-big' : ''}`;
    ring.style.left = `${col * app.tileStep + app.tileSize * 0.5}px`;
    ring.style.top = `${row * app.tileStep + app.tileSize * 0.5}px`;
    ring.style.setProperty('--ring-color', color || '#EAB844');
    dom.boardFx.appendChild(ring);
    window.setTimeout(() => ring.remove(), isBig ? 620 : 500);
  }

  function spawnStarBurst(row, col, color, count = 6) {
    const cx = col * app.tileStep + app.tileSize * 0.5;
    const cy = row * app.tileStep + app.tileSize * 0.5;

    for (let i = 0; i < count; i++) {
      const isStar = i % 2 === 0;
      const el = document.createElement('div');
      el.className = isStar ? 'fx-star' : 'ember-spark';
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.55;
      const dist = (isStar ? 22 : 18) + Math.random() * 28;
      const dx = Math.round(Math.cos(angle) * dist);
      const dy = Math.round(Math.sin(angle) * dist - 10);
      el.style.left = `${cx}px`;
      el.style.top = `${cy}px`;
      el.style.setProperty('--spark-color', i % 3 === 0 ? '#F6DC8C' : (color || '#EAB844'));
      el.style.setProperty('--dx', `${dx}px`);
      el.style.setProperty('--dy', `${dy}px`);
      dom.boardFx.appendChild(el);
      window.setTimeout(() => el.remove(), 660);
    }
  }

  function spawnLanternRay(fromRow, fromCol, toRow, toCol, color) {
    const x1 = fromCol * app.tileStep + app.tileSize * 0.5;
    const y1 = fromRow * app.tileStep + app.tileSize * 0.5;
    const x2 = toCol * app.tileStep + app.tileSize * 0.5;
    const y2 = toRow * app.tileStep + app.tileSize * 0.5;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 6) return;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;

    const ray = document.createElement('div');
    ray.className = 'fx-ray';
    ray.style.left = `${x1}px`;
    ray.style.top = `${y1 - 2}px`;
    ray.style.width = `${len}px`;
    ray.style.setProperty('--angle', `${angle}deg`);
    ray.style.setProperty('--ray-color', color || '#EAB844');
    dom.boardFx.appendChild(ray);
    window.setTimeout(() => ray.remove(), 460);
  }

  function spawnCallout(row, col, text, color = '#EAB844') {
    const el = document.createElement('div');
    el.className = 'fx-callout';
    const clampedCol = Math.max(1.1, Math.min(GRID_SIZE - 1.1, col + 0.5));
    const clampedRow = Math.max(0.8, Math.min(GRID_SIZE - 0.8, row + 0.5));
    el.style.left = `${clampedCol * app.tileStep - BOARD_GAP * 0.5}px`;
    el.style.top = `${clampedRow * app.tileStep - BOARD_GAP * 0.5}px`;
    el.style.setProperty('--callout-color', color);
    el.textContent = text;
    dom.boardFx.appendChild(el);
    window.setTimeout(() => el.remove(), 940);
  }

  function pulseBoardImpact() {
    if (!dom.boardFrame) return;
    dom.boardFrame.classList.remove('is-impact');
    void dom.boardFrame.offsetWidth;
    dom.boardFrame.classList.add('is-impact');
    window.setTimeout(() => dom.boardFrame.classList.remove('is-impact'), 350);
  }

  function spawnScorePopup(row, col, scoreResult) {
    if (!scoreResult || scoreResult.points <= 0) return;
    const el = document.createElement('div');
    let cls = 'fx-score';
    let text = `+${scoreResult.points}`;
    if (scoreResult.isSpecialChain) {
      cls += ' is-mega';
      text = `CHAIN ×${scoreResult.comboMult}! +${scoreResult.points}`;
    } else if (scoreResult.hasSpecialTrigger) {
      cls += ' is-big';
      text = `SPECIAL +${scoreResult.points}`;
    } else if (scoreResult.comboMult >= 2) {
      cls += ' is-combo';
      text = `×${scoreResult.comboMult} · +${scoreResult.points}`;
    }
    el.className = cls;
    const clampedCol = Math.max(1.25, Math.min(GRID_SIZE - 1.25, col + 0.5));
    const clampedRow = Math.max(0.75, Math.min(GRID_SIZE - 0.75, row + 0.5));
    el.style.left = `${clampedCol * app.tileStep - BOARD_GAP * 0.5}px`;
    el.style.top = `${clampedRow * app.tileStep - BOARD_GAP * 0.5}px`;
    el.textContent = text;
    dom.boardFx.appendChild(el);
    window.setTimeout(() => el.remove(), 920);
  }

  function animateStageScore(targetScore, isBig = false) {
    if (!dom.stageScoreValue) return;
    if (app.scoreAnimFrame) {
      window.cancelAnimationFrame(app.scoreAnimFrame);
      app.scoreAnimFrame = null;
    }

    const startScore = app.displayedScore;
    const diff = targetScore - startScore;
    if (diff <= 0) {
      app.displayedScore = targetScore;
      dom.stageScoreValue.textContent = targetScore.toLocaleString();
      return;
    }

    const duration = isBig ? 420 : 260;
    const startTs = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - startTs) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      app.displayedScore = Math.round(startScore + diff * eased);
      dom.stageScoreValue.textContent = app.displayedScore.toLocaleString();
      if (t < 1) {
        app.scoreAnimFrame = window.requestAnimationFrame(tick);
      } else {
        app.displayedScore = targetScore;
        dom.stageScoreValue.textContent = targetScore.toLocaleString();
        app.scoreAnimFrame = null;
      }
    };
    app.scoreAnimFrame = window.requestAnimationFrame(tick);

    if (dom.stageScorePill) {
      const cls = isBig ? 'is-big-score' : 'is-scored';
      dom.stageScorePill.classList.remove('is-scored', 'is-big-score');
      void dom.stageScorePill.offsetWidth;
      dom.stageScorePill.classList.add(cls);
      window.setTimeout(() => dom.stageScorePill.classList.remove('is-scored', 'is-big-score'), 460);
    }
  }

  function spawnEmbers(row, col, color, count = 5) {
    spawnStarBurst(row, col, color, count);
  }

  /* ========================================================================
     8. Level Loading, Swap Pipeline & Cascade Resolution
     ======================================================================== */
  function getGoalKey(goal) {
    return goal.obstacle ? `obs:${goal.obstacle}` : goal.radicalId;
  }

  function updateParUI() {
    const l = currentLevel();
    const par = l.par || { three: 18, two: 25 };
    if (dom.stageMovesLabel) {
      dom.stageMovesLabel.textContent = `${app.stageMoves} ${app.stageMoves === 1 ? 'move' : 'moves'}`;
    }
    if (dom.stageParLabel) {
      dom.stageParLabel.classList.remove('is-two-star', 'is-cozy');
      if (app.stageMoves <= par.three) {
        dom.stageParLabel.textContent = `★★★ ≤ ${par.three}`;
      } else if (app.stageMoves <= par.two) {
        dom.stageParLabel.textContent = `★★☆ ≤ ${par.two}`;
        dom.stageParLabel.classList.add('is-two-star');
      } else {
        dom.stageParLabel.textContent = '★☆☆ · cozy';
        dom.stageParLabel.classList.add('is-cozy');
      }
    }
  }

  function loadLevel(worldIndex, levelIndex, shouldPersist = true) {
    app.save.worldIndex = worldIndex;
    app.save.levelIndex = levelIndex;
    if (shouldPersist) persistSaveState(app.save);

    app.selected = null;
    app.isBusy = false;
    app.levelComplete = false;
    app.levelMatchedChars.clear();
    app.goalProgress.clear();
    app.pendingSpecialIntros = [];
    app.stageScore = 0;
    app.displayedScore = 0;
    app.stageMoves = 0;
    app.stageBestCombo = 1;
    app.stageSpecialsTriggered = 0;
    if (app.scoreAnimFrame) {
      window.cancelAnimationFrame(app.scoreAnimFrame);
      app.scoreAnimFrame = null;
    }
    if (dom.stageScoreValue) dom.stageScoreValue.textContent = '0';
    if (dom.stageComboBadge) {
      dom.stageComboBadge.hidden = true;
      dom.stageComboBadge.classList.remove('is-chain');
    }

    const w = currentWorld();
    const l = currentLevel();
    for (const g of l.goals) {
      app.goalProgress.set(getGoalKey(g), 0);
    }

    app.inkGrid = createInkGrid(l);
    app.grid = generateInitialBoard(w, l, createTileObject);
    dom.boardFx.innerHTML = '';
    renderBoardSlots();
    renderFullBoard();
    updateHeaderAndModeUI();
    updateParUI();
    renderGoals();
    renderRadicalLegend();

    // Seed info pill with a regular character tile on the board
    let sampleTile = null;
    for (let r = 0; r < GRID_SIZE && !sampleTile; r++) {
      for (let c = 0; c < GRID_SIZE && !sampleTile; c++) {
        const t = app.grid[r][c];
        if (t && !isStoneTile(t) && !isScrollTile(t)) sampleTile = t;
      }
    }
    if (sampleTile) {
      updateInfoPill(sampleTile, false);
    }

    // Queue first-time obstacle discovery cards for any unseen obstacle present on this level
    const obs = l.obstacles || {};
    const presentObstacles = [];
    if (obs.ink && obs.ink.length > 0) presentObstacles.push('ink');
    if (obs.silk && obs.silk.length > 0) presentObstacles.push('silk');
    if (obs.stones && obs.stones.length > 0) presentObstacles.push('stone');
    if (obs.scrolls && obs.scrolls.length > 0) presentObstacles.push('scroll');
    for (const key of presentObstacles) {
      if (!app.save.seenObstacles || !app.save.seenObstacles[key]) {
        app.pendingSpecialIntros.push({ kind: 'obstacle', key, levelStoneHp: key === 'stone' ? (obs.stones[0][2] || 1) : 1 });
      }
    }

    if (!isAnyModalOpen() && app.pendingSpecialIntros.length > 0) {
      clearAfkTimer();
      window.setTimeout(() => openNextSpecialIntro(), 220);
      return;
    }

    resetHintTimer();
    resetAfkTimer();
  }

  function recordMatchedTile(tile) {
    if (!tile || tile.special === 'lantern' || !tile.radicalId || isStoneTile(tile) || isScrollTile(tile)) return;

    // Progress level goal
    if (app.goalProgress.has(tile.radicalId)) {
      app.goalProgress.set(tile.radicalId, app.goalProgress.get(tile.radicalId) + 1);
    }

    // Track character in global collection (skip pure radical placeholder text)
    if (!tile.special) {
      app.save.totalMatched += 1;
      app.levelMatchedChars.add(tile.char);
      const existing = app.save.collection[tile.char];
      app.save.collection[tile.char] = {
        count: existing ? existing.count + 1 : 1,
        radicalId: tile.radicalId,
        lastSeen: Date.now()
      };
    }
  }

  function areAllGoalsComplete() {
    const l = currentLevel();
    return l.goals.every((g) => (app.goalProgress.get(getGoalKey(g)) || 0) >= g.target);
  }

  function selectTileAt(row, col) {
    clearSelectionVisuals();
    const tile = app.grid[row][col];
    if (!tile) return;
    if (isStoneTile(tile) || isScrollTile(tile)) {
      const el = app.tileElements.get(tile.id);
      if (el) {
        el.classList.remove('is-locked-nudge');
        void el.offsetWidth;
        el.classList.add('is-locked-nudge');
        window.setTimeout(() => el.classList.remove('is-locked-nudge'), 280);
      }
      updateInfoPill(tile);
      app.audio.playTap();
      return;
    }
    app.selected = { row, col };
    const el = app.tileElements.get(tile.id);
    if (el) el.classList.add('is-selected');
    updateInfoPill(tile);
    app.audio.playTap();
  }

  function clearSelectionVisuals() {
    app.selected = null;
    for (const el of app.tileElements.values()) {
      el.classList.remove('is-selected');
    }
  }

  async function attemptSwap(a, b) {
    if (app.isBusy || app.levelComplete) return;
    if (!isInBounds(a.row, a.col) || !isInBounds(b.row, b.col)) return;
    if (!isAdjacent(a, b)) return;

    const tileA = app.grid[a.row][a.col];
    const tileB = app.grid[b.row][b.col];
    if (!tileA || !tileB) return;

    // Obstacles (Stone Seals, Scrolls, Silk-Tied tiles) cannot be swapped directly
    if (!isSwappableTile(tileA) || !isSwappableTile(tileB)) {
      clearSelectionVisuals();
      app.audio.playInvalidSwap();
      const lockedTile = !isSwappableTile(tileA) ? tileA : tileB;
      const elLocked = app.tileElements.get(lockedTile.id);
      if (elLocked) {
        elLocked.classList.remove('is-locked-nudge');
        void elLocked.offsetWidth;
        elLocked.classList.add('is-locked-nudge');
        window.setTimeout(() => elLocked.classList.remove('is-locked-nudge'), 280);
      }
      updateInfoPill(lockedTile);
      if (isSilkTile(lockedTile)) {
        showToast('Silk-tied — match it in place to untie', 1700);
      } else if (isStoneTile(lockedTile)) {
        showToast('Stone seal — match beside it to crack', 1700);
      } else if (isScrollTile(lockedTile)) {
        showToast('Moonlit scroll — clear tiles below it', 1700);
      }
      return;
    }

    clearHints();
    clearSelectionVisuals();
    app.isBusy = true;

    try {
      // Animate swap forward with silky paper-whoosh SFX
      app.audio.playSwap();
      swapInGrid(app.grid, a, b);
      syncTilePositions();
      await wait(220);

      // Check Special Swaps first (Lantern or Pure+Pure)
      const isLanternA = tileA.special === 'lantern';
      const isLanternB = tileB.special === 'lantern';
      const isPureA = tileA.special === 'row' || tileA.special === 'col';
      const isPureB = tileB.special === 'row' || tileB.special === 'col';

      if (isLanternA || isLanternB) {
        app.stageMoves += 1;
        updateParUI();
        const initialCoords = [];
        const lanternCoord = isLanternA ? { row: tileA.row, col: tileA.col } : { row: tileB.row, col: tileB.col };
        if (isLanternA && isLanternB) {
          // Double Lantern: radiant full-board lantern clear (scrolls remain protected)
          for (let r = 0; r < GRID_SIZE; r++) {
            for (let c = 0; c < GRID_SIZE; c++) {
              initialCoords.push({ row: r, col: c });
            }
          }
          showToast('Lantern harmony!');
          spawnShockwave(lanternCoord.row, lanternCoord.col, '#EAB844', true);
          spawnCallout(2.5, 2.5, 'Harmony! · 和', '#EAB844');
        } else {
          const otherTile = isLanternA ? tileB : tileA;
          const rad = app.radicalLookup.get(otherTile.radicalId);
          const rayColor = rad ? rad.color : '#EAB844';
          initialCoords.push(lanternCoord);
          spawnShockwave(lanternCoord.row, lanternCoord.col, '#F2CE74', true);
          for (let r = 0; r < GRID_SIZE; r++) {
            for (let c = 0; c < GRID_SIZE; c++) {
              const t = app.grid[r][c];
              if (t && t.radicalId === otherTile.radicalId) {
                initialCoords.push({ row: r, col: c });
                spawnLanternRay(lanternCoord.row, lanternCoord.col, r, c, rayColor);
              }
            }
          }
          if (rad) showToast(`${rad.display} ${rad.name} cleared!`);
        }

        const resolved = resolveClearSet(app.grid, initialCoords, [], {
          autoExpandLantern: false,
          isSpecialBlast: true
        });
        await clearDropAndCascade(resolved, 0, true, true, { isDoubleLantern: isLanternA && isLanternB });
        return;
      }

      if (isPureA && isPureB) {
        app.stageMoves += 1;
        updateParUI();
        // Cross clear centered at destination b
        const initialCoords = [{ row: a.row, col: a.col }, { row: b.row, col: b.col }];
        for (let c = 0; c < GRID_SIZE; c++) initialCoords.push({ row: b.row, col: c });
        for (let r = 0; r < GRID_SIZE; r++) initialCoords.push({ row: r, col: b.col });
        const resolved = resolveClearSet(app.grid, initialCoords, [], {
          isSpecialBlast: true,
          forcedBeams: [{ type: 'row', index: b.row }, { type: 'col', index: b.col }]
        });
        spawnShockwave(b.row, b.col, '#EAB844', true);
        spawnCallout(b.row, b.col, 'Cross Sweep!', '#EAB844');
        await clearDropAndCascade(resolved, 0, true, false, { isCrossSweep: true });
        return;
      }

      // Normal Match-3+ detection
      const groups = findMatchGroups(app.grid);
      if (groups.length === 0) {
        // Soft bounce back without penalty (0 moves charged!)
        app.audio.playInvalidSwap();
        const elA = app.tileElements.get(tileA.id);
        const elB = app.tileElements.get(tileB.id);
        if (elA) elA.classList.add('is-invalid');
        if (elB) elB.classList.add('is-invalid');

        swapInGrid(app.grid, a, b);
        syncTilePositions();
        await wait(240);

        if (elA) elA.classList.remove('is-invalid');
        if (elB) elB.classList.remove('is-invalid');
        return;
      }

      app.stageMoves += 1;
      updateParUI();
      await runCascadeLoop(groups, [b, a]);
    } finally {
      app.isBusy = false;
      if (dom.stageComboBadge) {
        dom.stageComboBadge.hidden = true;
        dom.stageComboBadge.classList.remove('is-chain');
      }
      if (!app.levelComplete && !isAnyModalOpen()) {
        resetHintTimer();
        resetAfkTimer();
      }
    }
  }

  function buildSpecialSpawnsFromGroups(groups, preferredCoords = []) {
    const spawns = [];
    for (const group of groups) {
      if (!group.specialToSpawn) continue;

      let chosen = null;
      for (const pref of preferredCoords) {
        if (pref && group.cells.some((c) => c.row === pref.row && c.col === pref.col)) {
          chosen = { row: pref.row, col: pref.col };
          break;
        }
      }
      if (!chosen) {
        chosen = group.cells[Math.floor(group.cells.length / 2)];
      }

      const sourceTile = app.grid[chosen.row][chosen.col];
      spawns.push({
        row: chosen.row,
        col: chosen.col,
        special: group.specialToSpawn,
        radicalId: group.radicalId,
        sourceChar: sourceTile ? sourceTile.char : null
      });
    }
    return spawns;
  }

  async function clearDropAndCascade(resolved, comboDepth, isSpecialBlast = false, isLanternBlast = false, extraMeta = {}) {
    const matchSize = resolved.clearedCoords.length + resolved.spawns.length;
    const isBigEffect = isSpecialBlast || resolved.beams.length > 0 || comboDepth >= 1 || matchSize >= 6;
    const untiedList = resolved.untiedSilkCoords || [];
    const crackedList = resolved.crackedStoneCoords || [];
    const shatteredList = resolved.shatteredStoneCoords || [];

    // 1. Trigger expressive audio, beams & board impact pulse
    if (isSpecialBlast || resolved.beams.length > 0) {
      app.audio.playSpecial(isLanternBlast);
    } else if (resolved.spawns.length > 0) {
      app.audio.playForgeSpecial();
    } else {
      app.audio.playMatch(comboDepth, matchSize);
    }

    if (untiedList.length > 0) {
      app.audio.playSilkUntie();
    }
    if (shatteredList.length > 0) {
      app.audio.playStoneCrack(true);
    } else if (crackedList.length > 0) {
      app.audio.playStoneCrack(false);
    }

    if (isBigEffect) {
      pulseBoardImpact();
    }

    for (const beam of resolved.beams) {
      spawnSweepBeam(beam.type, beam.index);
    }

    // Track goals before incrementing so bumped chips pop visually
    const prevGoalCounts = new Map(app.goalProgress);

    // 2. Highlight matching tiles, count triggered specials, handle obstacles & score
    let infoSample = null;
    let sumRow = 0;
    let sumCol = 0;
    let countPos = 0;
    let triggeredSpecialCount = 0;
    let clearedInkCount = 0;
    const clearedKeySet = new Set(resolved.clearedCoords.map((c) => cloneCoordKey(c.row, c.col)));
    const spawnKeySet = new Set(resolved.spawns.map((s) => cloneCoordKey(s.row, s.col)));
    const burstCap = resolved.clearedCoords.length > 16 ? 16 : resolved.clearedCoords.length;
    const particlePerTile = resolved.clearedCoords.length > 16 ? 3 : (isSpecialBlast ? 7 : 6);

    resolved.clearedCoords.forEach((coord, idx) => {
      const tile = app.grid[coord.row][coord.col];
      if (!tile) return;
      if (tile.special && tile.special !== 'stone' && tile.special !== 'scroll') {
        triggeredSpecialCount += 1;
      }
      if (!isStoneTile(tile) && !isScrollTile(tile)) {
        recordMatchedTile(tile);
        if (!infoSample && !tile.special) infoSample = tile;
      }
      sumRow += coord.row;
      sumCol += coord.col;
      countPos += 1;

      const el = app.tileElements.get(tile.id);
      if (el) el.classList.add('is-matching');
      if (idx < burstCap) {
        spawnStarBurst(coord.row, coord.col, isStoneTile(tile) ? '#B8A896' : tile.color, particlePerTile);
        if (idx % 2 === 0 || isSpecialBlast) {
          spawnShockwave(coord.row, coord.col, isStoneTile(tile) ? '#EAB844' : tile.color, false);
        }
      }
    });

    // Also record tiles transformed into specials
    for (const sp of resolved.spawns) {
      const existing = app.grid[sp.row][sp.col];
      if (existing && !isStoneTile(existing) && !isScrollTile(existing)) {
        recordMatchedTile(existing);
        if (!infoSample && !existing.special) infoSample = existing;
      }
    }

    // Untie Silk-Tied tiles (some remain on the board; specials also clear them)
    for (const u of untiedList) {
      const key = cloneCoordKey(u.row, u.col);
      const tile = app.grid[u.row][u.col];
      if (!tile) continue;
      tile.silk = 0;
      if (app.goalProgress.has('obs:silk')) {
        app.goalProgress.set('obs:silk', app.goalProgress.get('obs:silk') + 1);
      }
      if (!clearedKeySet.has(key) && !spawnKeySet.has(key)) {
        recordMatchedTile(tile);
        if (!infoSample && !tile.special) infoSample = tile;
        sumRow += u.row;
        sumCol += u.col;
        countPos += 1;
      }
      const el = app.tileElements.get(tile.id);
      if (el) {
        el.classList.add('is-silk-untying');
        spawnStarBurst(u.row, u.col, '#F2796E', 5);
      }
    }

    // Damage surviving Carved Stone Seals (show amber cracks immediately)
    for (const cr of crackedList) {
      const tile = app.grid[cr.row][cr.col];
      if (!tile) continue;
      tile.stoneHp = cr.newHp;
      const el = app.tileElements.get(tile.id);
      if (el) {
        syncTileElementContent(el, tile);
        el.classList.add('is-locked-nudge');
        window.setTimeout(() => el.classList.remove('is-locked-nudge'), 280);
      }
      spawnStarBurst(cr.row, cr.col, '#EAB844', 5);
    }

    // Count shattered Stone Seals toward stone goal
    if (shatteredList.length > 0 && app.goalProgress.has('obs:stone')) {
      app.goalProgress.set('obs:stone', app.goalProgress.get('obs:stone') + shatteredList.length);
    }

    // Wash Ink Wash Slots clean underneath any affected non-stone cell
    if (app.inkGrid) {
      for (const coord of resolved.allAffectedCoords || []) {
        if (!isInBounds(coord.row, coord.col)) continue;
        if (app.inkGrid[coord.row][coord.col] > 0) {
          app.inkGrid[coord.row][coord.col] = 0;
          clearedInkCount += 1;
          if (app.goalProgress.has('obs:ink')) {
            app.goalProgress.set('obs:ink', app.goalProgress.get('obs:ink') + 1);
          }
          const slot = dom.boardSlots.querySelector(`.board-slot[data-row="${coord.row}"][data-col="${coord.col}"]`);
          if (slot) {
            slot.classList.remove('has-ink');
            slot.classList.add('is-ink-clearing');
            window.setTimeout(() => slot.classList.remove('is-ink-clearing'), 440);
          }
          if (dom.boardInkOverlay) {
            const inkCell = dom.boardInkOverlay.querySelector(`.ink-cell[data-row="${coord.row}"][data-col="${coord.col}"]`);
            if (inkCell) {
              inkCell.classList.remove('has-ink');
              inkCell.classList.add('is-ink-clearing');
              window.setTimeout(() => inkCell.classList.remove('is-ink-clearing'), 440);
            }
          }
        }
      }
      if (clearedInkCount > 0) {
        app.audio.playInkClear();
      }
    }

    const scoreResult = calculateClearScore({
      clearedCount: resolved.clearedCoords.length,
      spawns: resolved.spawns,
      beamsCount: resolved.beams.length,
      comboDepth,
      isSpecialBlast,
      isLanternBlast,
      isDoubleLantern: Boolean(extraMeta.isDoubleLantern),
      isCrossSweep: Boolean(extraMeta.isCrossSweep),
      triggeredSpecialCount,
      untiedSilkCount: untiedList.length,
      damagedStoneCount: crackedList.length,
      shatteredStoneCount: shatteredList.length,
      clearedInkCount
    });

    app.stageScore += scoreResult.points;
    if (scoreResult.comboMult > app.stageBestCombo) {
      app.stageBestCombo = scoreResult.comboMult;
    }
    if (triggeredSpecialCount > 0) {
      app.stageSpecialsTriggered += triggeredSpecialCount;
    } else if (isSpecialBlast) {
      app.stageSpecialsTriggered += 1;
    }

    animateStageScore(app.stageScore, scoreResult.hasSpecialTrigger || scoreResult.isSpecialChain || scoreResult.comboMult >= 3);
    if (dom.stageComboBadge) {
      if (scoreResult.comboMult >= 2) {
        dom.stageComboBadge.hidden = false;
        dom.stageComboBadge.textContent = scoreResult.isSpecialChain
          ? `⚡×${scoreResult.comboMult}`
          : `×${scoreResult.comboMult}`;
        dom.stageComboBadge.classList.toggle('is-chain', scoreResult.isSpecialChain);
      } else {
        dom.stageComboBadge.hidden = true;
        dom.stageComboBadge.classList.remove('is-chain');
      }
    }

    const avgR = countPos > 0 ? sumRow / countPos : 2.5;
    const avgC = countPos > 0 ? sumCol / countPos : 2.5;

    if (countPos > 0 && comboDepth >= 1 && !scoreResult.isSpecialChain) {
      const label = comboDepth >= 3
        ? `Combo ×${comboDepth + 1}! · 绝`
        : comboDepth === 2
          ? `Combo ×3! · 妙`
          : `Combo ×2!`;
      spawnCallout(avgR, avgC, label, infoSample ? infoSample.color : '#EAB844');
      spawnScorePopup(avgR + 0.58, avgC, scoreResult);
    } else if (scoreResult.points > 0) {
      spawnScorePopup(avgR, avgC, scoreResult);
    }

    if (infoSample) {
      updateInfoPill(infoSample);
    }

    const bumpedIds = new Set();
    for (const [gk, val] of app.goalProgress.entries()) {
      if (val > (prevGoalCounts.get(gk) || 0)) {
        bumpedIds.add(gk);
      }
    }

    renderGoals(bumpedIds);
    persistSaveState(app.save);
    updateHeaderAndModeUI();

    await wait(290);

    // 3. Remove cleared tiles, finalize untied surviving silk tiles & forge new specials
    for (const u of untiedList) {
      const key = cloneCoordKey(u.row, u.col);
      if (clearedKeySet.has(key) || spawnKeySet.has(key)) continue;
      const tile = app.grid[u.row][u.col];
      if (!tile) continue;
      const el = app.tileElements.get(tile.id);
      if (el) {
        el.classList.remove('is-silk-untying');
        syncTileElementContent(el, tile);
      }
    }

    for (const coord of resolved.clearedCoords) {
      const tile = app.grid[coord.row][coord.col];
      if (!tile) continue;
      const el = app.tileElements.get(tile.id);
      if (el) {
        el.remove();
        app.tileElements.delete(tile.id);
      }
      app.grid[coord.row][coord.col] = null;
    }

    for (const sp of resolved.spawns) {
      const oldTile = app.grid[sp.row][sp.col];
      if (oldTile) {
        const oldEl = app.tileElements.get(oldTile.id);
        if (oldEl) {
          oldEl.remove();
          app.tileElements.delete(oldTile.id);
        }
      }
      const charRef = currentWorld().characters.find((ch) => ch.radicalId === sp.radicalId);
      const newSpecial = createTileObject(charRef, sp.row, sp.col, sp.special);
      app.grid[sp.row][sp.col] = newSpecial;
      const newEl = createTileElement(newSpecial);
      newEl.classList.add('is-forged');
      app.tileElements.set(newSpecial.id, newEl);
      dom.boardTiles.appendChild(newEl);
      spawnShockwave(sp.row, sp.col, '#EAB844', true);
      spawnStarBurst(sp.row, sp.col, '#F8DE8C', 10);
      spawnCallout(sp.row, sp.col, sp.special === 'lantern' ? 'Lantern Forged!' : 'Pure Radical!', '#EAB844');
      window.setTimeout(() => newEl.classList.remove('is-forged'), 450);

      if (
        (!app.save.seenSpecials || !app.save.seenSpecials[sp.special]) &&
        !app.pendingSpecialIntros.some((item) => item.kind === 'special' && item.key === sp.special)
      ) {
        app.pendingSpecialIntros.push({ kind: 'special', key: sp.special, radicalId: sp.radicalId });
      }
    }

    // 4. Diagonal-slide gravity + refill new tiles from above
    const dropAndRefill = async () => {
      const spawnedTiles = applyGravityAndRefill(app.grid, currentWorld(), currentLevel(), createTileObject);
      for (const tile of spawnedTiles) {
        const el = createTileElement(tile);
        el.classList.add('no-transition');
        el.style.setProperty('--row', String(tile.spawnFromRow));
        el.style.setProperty('--col', String(tile.col));
        app.tileElements.set(tile.id, el);
        dom.boardTiles.appendChild(el);
      }
      void dom.boardTiles.offsetHeight;
      for (const tile of spawnedTiles) {
        const el = app.tileElements.get(tile.id);
        if (el) el.classList.remove('no-transition');
      }
      syncTilePositions();
      await wait(240);
      for (const tile of spawnedTiles) {
        const el = app.tileElements.get(tile.id);
        if (el) {
          el.classList.add('is-landing');
          window.setTimeout(() => el.classList.remove('is-landing'), 210);
        }
      }
      await wait(60);
    };

    await dropAndRefill();

    // 4b. Deliver any Moonlit Calligraphy Scrolls that reached the bottom row
    let delivered = collectDeliveredScrolls(app.grid);
    while (delivered.length > 0) {
      app.audio.playScrollDeliver();
      for (const d of delivered) {
        if (app.goalProgress.has('obs:scroll')) {
          app.goalProgress.set('obs:scroll', app.goalProgress.get('obs:scroll') + 1);
        }
        const el = app.tileElements.get(d.tile.id);
        if (el) el.classList.add('is-matching');
        spawnShockwave(d.row, d.col, '#BEEAD4', true);
        spawnStarBurst(d.row, d.col, '#FFE8A3', 10);
        spawnCallout(d.row, d.col, 'Scroll Delivered! +250', '#D4F5E2');
      }
      const deliveryScore = calculateClearScore({ deliveredScrollCount: delivered.length, comboDepth });
      app.stageScore += deliveryScore.points;
      animateStageScore(app.stageScore, true);
      renderGoals(new Set(['obs:scroll']));
      showToast(delivered.length > 1 ? 'Moonlit Scrolls delivered!' : 'Moonlit Scroll delivered!');
      await wait(260);
      for (const d of delivered) {
        const el = app.tileElements.get(d.tile.id);
        if (el) {
          el.remove();
          app.tileElements.delete(d.tile.id);
        }
        app.grid[d.row][d.col] = null;
      }
      await dropAndRefill();
      delivered = collectDeliveredScrolls(app.grid);
    }

    // 5. Continue cascading if refill created new matches
    const nextGroups = findMatchGroups(app.grid);
    if (nextGroups.length > 0) {
      await runCascadeLoop(nextGroups, [], comboDepth + 1);
      return;
    }

    // 6. Check goal completion first — gentle celebration
    if (areAllGoalsComplete()) {
      app.pendingSpecialIntros = [];
      await triggerLevelCelebration();
      return;
    }

    // 7. Deadlock check — soft ink swirl reshuffle (keeps obstacles anchored)
    if (findValidMoves(app.grid).length === 0) {
      await performSoftReshuffle();
    }

    // 8. Show first-time special tile / obstacle discovery card after cascade settles
    if (app.pendingSpecialIntros.length > 0) {
      await wait(340);
      openNextSpecialIntro();
    }
  }

  async function runCascadeLoop(groups, preferredCoords = [], comboDepth = 0) {
    const initialCoords = [];
    const seen = new Set();
    for (const g of groups) {
      for (const c of g.cells) {
        const k = cloneCoordKey(c.row, c.col);
        if (!seen.has(k)) {
          seen.add(k);
          initialCoords.push(c);
        }
      }
    }

    const spawns = buildSpecialSpawnsFromGroups(groups, preferredCoords);
    if (spawns.some((s) => s.special === 'lantern')) {
      showToast('Lantern Wildcard forged!');
    } else if (spawns.length > 0) {
      showToast('Pure Radical forged!');
    }

    const resolved = resolveClearSet(app.grid, initialCoords, spawns, { isSpecialBlast: false });
    await clearDropAndCascade(resolved, comboDepth, false);
  }

  async function performSoftReshuffle() {
    showToast('Ink swirls softly…', 1700);
    for (const el of app.tileElements.values()) {
      el.classList.add('is-shuffling');
    }
    await wait(280);

    reshuffleBoard(app.grid, currentWorld(), currentLevel());
    // Re-sync tile DOM contents in case emergency anti-deadlock aligned a radical
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = app.grid[r][c];
        if (!tile) continue;
        const el = app.tileElements.get(tile.id);
        if (el) syncTileElementContent(el, tile);
      }
    }
    syncTilePositions();
    await wait(240);

    for (const el of app.tileElements.values()) {
      el.classList.remove('is-shuffling');
    }
  }

  function spawnBearConfetti(count) {
    if (!dom.bearConfettiLayer) return;
    dom.bearConfettiLayer.innerHTML = '';
    const palette = ['#FFE496', '#E85D56', '#4FA8E8', '#4CC47A', '#B97AE8', '#FCE9B2'];
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const piece = document.createElement('span');
      const isStar = i % 5 === 0 || i % 7 === 0;
      piece.className = `bear-confetti-piece${isStar ? ' is-star' : ''}`;
      piece.style.left = `${(4 + Math.random() * 92).toFixed(1)}%`;
      piece.style.setProperty('--cf-color', palette[i % palette.length]);
      piece.style.setProperty('--cf-drift', `${Math.round((Math.random() - 0.5) * 76)}px`);
      piece.style.setProperty('--cf-dur', `${(2.8 + Math.random() * 2.1).toFixed(2)}s`);
      piece.style.setProperty('--cf-delay', `${(-Math.random() * 1.6 + Math.random() * 0.8).toFixed(2)}s`);
      frag.appendChild(piece);
    }
    dom.bearConfettiLayer.appendChild(frag);
  }

  function renderStarRowSvg(earnedStars) {
    return [1, 2, 3].map((n) => `
      <svg class="celeb-star${n <= earnedStars ? ' is-lit' : ''}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2.2 14.95 8.2l6.62.96-4.78 4.66 1.13 6.58L12 17.28l-5.92 3.12 1.13-6.58-4.78-4.66 6.62-.96L12 2.2z"/>
      </svg>
    `).join('');
  }

  function openBearCompletionScene(sceneType, ctx) {
    if (!dom.bearSceneOverlay) return;
    const isVictory = sceneType === 'victory';
    dom.bearSceneOverlay.dataset.scene = isVictory ? 'victory' : 'world';

    if (dom.bearSceneImg) {
      dom.bearSceneImg.src = getBearAssetUrl(isVictory ? 'victory' : 'world');
      dom.bearSceneImg.alt = isVictory ? 'Triumphant bear celebrating game completion' : 'Cheering bear celebrating world completion';
    }

    if (isVictory) {
      app.audio.playGameVictory();
      if (dom.bearSceneEyebrow) dom.bearSceneEyebrow.textContent = 'Journey Complete · 乐夜圆满';
      if (dom.bearSceneTitle) dom.bearSceneTitle.textContent = 'All Lanterns Lit!';
      if (dom.bearSceneSubtitle) dom.bearSceneSubtitle.textContent = "You're the best Lê. 💗";
      if (dom.bearWorldBridge) dom.bearWorldBridge.hidden = true;
      if (dom.bearVictoryStats) dom.bearVictoryStats.hidden = false;

      const totalLevels = app.data.worlds.reduce((sum, item) => sum + item.levels.length, 0);
      const maxStars = totalLevels * 3;
      const completedCount = app.save.completedLevels.length;
      const totalStars = app.data.worlds.reduce((sum, world) => (
        sum + world.levels.reduce((ls, lv) => {
          const saved = (app.save.bestStars && app.save.bestStars[lv.id]) || 0;
          const done = app.save.completedLevels.includes(lv.id) ? 1 : 0;
          return ls + Math.max(saved, done);
        }, 0)
      ), 0);
      const discoveredCount = Object.keys(app.save.collection).length;

      if (dom.victoryLanternsVal) dom.victoryLanternsVal.textContent = `${completedCount}/${totalLevels}`;
      if (dom.victoryStarsVal) dom.victoryStarsVal.textContent = `★ ${totalStars}/${maxStars}`;
      if (dom.victoryHanziVal) dom.victoryHanziVal.textContent = `${discoveredCount}/${app.totalCharacters}`;
      if (dom.btnBearScenePrimary) dom.btnBearScenePrimary.textContent = 'Play Again · 再游乐夜';
      spawnBearConfetti(34);
    } else {
      app.audio.playWorldComplete();
      const nextWorldIndex = Math.min(app.data.worlds.length - 1, app.save.worldIndex + 1);
      const nextWorld = app.data.worlds[nextWorldIndex];
      if (dom.bearSceneEyebrow) dom.bearSceneEyebrow.textContent = 'World Complete · 境界通关';
      if (dom.bearSceneTitle) dom.bearSceneTitle.textContent = `World ${app.save.worldIndex + 1} Cleared!`;
      if (dom.bearSceneSubtitle) dom.bearSceneSubtitle.textContent = `Next: ${nextWorld.title} — ${nextWorld.subtitle}`;
      if (dom.bearWorldBridge) dom.bearWorldBridge.hidden = false;
      if (dom.bearVictoryStats) dom.bearVictoryStats.hidden = true;

      if (dom.bearFromWorld) dom.bearFromWorld.textContent = `W${app.save.worldIndex + 1}`;
      if (dom.bearToWorld) dom.bearToWorld.textContent = `W${nextWorldIndex + 1} · ${nextWorld.title}`;
      if (dom.bearNextZh) dom.bearNextZh.textContent = nextWorld.zhTitle;
      if (dom.bearNextRadicals) {
        dom.bearNextRadicals.innerHTML = nextWorld.radicals
          .map((r) => `<span class="mini-rad-pill" style="--rad-color:${safeColor(r.color)}">${escapeHtml(r.display)} ${escapeHtml(r.name)}</span>`)
          .join('');
      }
      if (dom.btnBearScenePrimary) dom.btnBearScenePrimary.textContent = `Enter World ${nextWorldIndex + 1} · 进入下一境`;
      spawnBearConfetti(24);
    }

    if (dom.bearSceneStars) {
      dom.bearSceneStars.innerHTML = renderStarRowSvg(ctx.earnedStars);
      dom.bearSceneStars.setAttribute('aria-label', `${ctx.earnedStars} out of 3 stars earned`);
    }
    if (dom.bearSceneScore) dom.bearSceneScore.textContent = app.stageScore.toLocaleString();
    if (dom.bearSceneBestBadge) {
      dom.bearSceneBestBadge.textContent = ctx.isNewBest ? 'NEW BEST!' : `Best: ${ctx.bestShown.toLocaleString()}`;
      dom.bearSceneBestBadge.classList.toggle('is-new-best', ctx.isNewBest);
    }
    if (dom.btnBearSceneReplay) {
      dom.btnBearSceneReplay.textContent = ctx.earnedStars < 3 ? 'Replay for ★★★' : 'Replay Stage';
    }

    dom.bearSceneOverlay.classList.add('is-open');
    dom.bearSceneOverlay.setAttribute('aria-hidden', 'false');
  }

  function closeBearScene() {
    if (!dom.bearSceneOverlay) return;
    dom.bearSceneOverlay.classList.remove('is-open');
    dom.bearSceneOverlay.setAttribute('aria-hidden', 'true');
    if (dom.bearConfettiLayer) {
      dom.bearConfettiLayer.innerHTML = '';
    }
  }

  async function triggerLevelCelebration() {
    app.levelComplete = true;
    clearHints();
    clearSelectionVisuals();
    window.clearTimeout(app.hintTimer);
    clearAfkTimer();

    const w = currentWorld();
    const l = currentLevel();
    if (!app.save.completedLevels.includes(l.id)) {
      app.save.completedLevels.push(l.id);
    }
    if (!app.save.bestScores || typeof app.save.bestScores !== 'object') {
      app.save.bestScores = {};
    }
    if (!app.save.bestStars || typeof app.save.bestStars !== 'object') {
      app.save.bestStars = {};
    }
    const prevBest = app.save.bestScores[l.id] || 0;
    const isNewBest = app.stageScore > prevBest;
    if (isNewBest) {
      app.save.bestScores[l.id] = app.stageScore;
    }
    const bestShown = Math.max(prevBest, app.stageScore);

    const earnedStars = calculateEarnedStars(app.stageMoves, l.par);
    const prevStars = app.save.bestStars[l.id] || 0;
    if (earnedStars > prevStars) {
      app.save.bestStars[l.id] = earnedStars;
    }
    persistSaveState(app.save);

    const sceneType = getCompletionSceneType(
      app.save.worldIndex,
      app.save.levelIndex,
      app.data.worlds.length,
      w.levels.length
    );
    if (sceneType === 'world' || sceneType === 'victory') {
      await wait(260);
      openBearCompletionScene(sceneType, { world: w, level: l, earnedStars, isNewBest, bestShown });
      return;
    }

    app.audio.playLevelComplete();

    dom.celebrationSubtitle.textContent = LEVEL_SUBTITLES[l.id] || `A warm lantern glows over ${w.title}.`;
    if (dom.celebrationStars) {
      dom.celebrationStars.innerHTML = renderStarRowSvg(earnedStars);
      dom.celebrationStars.setAttribute('aria-label', `${earnedStars} out of 3 stars earned`);
    }
    if (dom.celebrationScoreValue) {
      dom.celebrationScoreValue.textContent = app.stageScore.toLocaleString();
    }
    if (dom.celebrationBestBadge) {
      dom.celebrationBestBadge.textContent = isNewBest ? 'NEW BEST!' : `Best: ${bestShown.toLocaleString()}`;
      dom.celebrationBestBadge.classList.toggle('is-new-best', isNewBest);
    }
    if (dom.celebrationMovesStat) {
      dom.celebrationMovesStat.textContent = `${app.stageMoves} ${app.stageMoves === 1 ? 'Move' : 'Moves'}`;
    }
    if (dom.celebrationComboStat) {
      dom.celebrationComboStat.textContent = `Best Combo ×${Math.max(1, app.stageBestCombo)}`;
    }
    if (dom.celebrationSpecialStat) {
      dom.celebrationSpecialStat.textContent = `Specials ${app.stageSpecialsTriggered}`;
    }
    dom.celebrationWords.innerHTML = '';

    const matchedList = Array.from(app.levelMatchedChars).slice(0, 12);
    for (const ch of matchedList) {
      const entry = app.charLookup.get(ch);
      if (!entry) continue;
      const rad = app.radicalLookup.get(entry.radicalId);
      const token = document.createElement('button');
      token.type = 'button';
      token.className = 'word-token';
      token.style.setProperty('--rad-color', rad ? safeColor(rad.color) : '#C8A252');
      token.innerHTML = `<span class="word-token-zh">${escapeHtml(entry.char)}</span><span class="word-token-py">${escapeHtml(entry.pinyin)}</span>`;
      token.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.speak(entry.char);
      });
      dom.celebrationWords.appendChild(token);
    }

    const hasNextInWorld = app.save.levelIndex < w.levels.length - 1;
    const hasNextWorld = app.save.worldIndex < app.data.worlds.length - 1;
    dom.btnNextLevel.textContent = hasNextInWorld
      ? 'Next Lantern'
      : hasNextWorld
        ? 'Next World'
        : 'Rest & Begin Again';
    if (dom.btnReplayLevel) {
      dom.btnReplayLevel.textContent = earnedStars < 3 ? 'Replay for ★★★' : 'Stay & Replay';
    }

    await wait(260);
    dom.celebrationOverlay.classList.add('is-open');
    dom.celebrationOverlay.setAttribute('aria-hidden', 'false');
  }

  /* ========================================================================
     9. Unified Pointer Controls (Swipe + Tap-to-Swap)
     ======================================================================== */
  function pointToCell(clientX, clientY) {
    const rect = dom.boardTiles.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;

    const col = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(x / app.tileStep)));
    const row = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor(y / app.tileStep)));
    return { row, col };
  }

  function bindBoardInput() {
    dom.boardTiles.addEventListener('pointerdown', (e) => {
      app.audio.unlock();
      if (app.isBusy || app.levelComplete) return;
      if (e.button !== undefined && e.button !== 0) return;

      const cell = pointToCell(e.clientX, e.clientY);
      if (!cell) return;

      e.preventDefault();
      resetHintTimer();
      app.pointerState = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startCell: cell,
        swiped: false
      };

      try {
        dom.boardTiles.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture isn't supported
      }
    });

    dom.boardTiles.addEventListener('pointermove', (e) => {
      if (!app.pointerState || app.pointerState.id !== e.pointerId || app.pointerState.swiped) return;
      if (app.isBusy || app.levelComplete) return;

      const dx = e.clientX - app.pointerState.startX;
      const dy = e.clientY - app.pointerState.startY;
      if (Math.hypot(dx, dy) < SWIPE_THRESHOLD) return;

      app.pointerState.swiped = true;
      const { row, col } = app.pointerState.startCell;
      let target = null;
      if (Math.abs(dx) > Math.abs(dy)) {
        target = { row, col: col + (dx > 0 ? 1 : -1) };
      } else {
        target = { row: row + (dy > 0 ? 1 : -1), col };
      }

      if (isInBounds(target.row, target.col)) {
        attemptSwap({ row, col }, target);
      }
    });

    function finishPointer(e) {
      if (!app.pointerState || app.pointerState.id !== e.pointerId) return;
      const { startCell, swiped } = app.pointerState;
      app.pointerState = null;

      try {
        dom.boardTiles.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      if (swiped || app.isBusy || app.levelComplete) return;

      // Tap-then-tap handling
      if (!app.selected) {
        selectTileAt(startCell.row, startCell.col);
        return;
      }

      if (app.selected.row === startCell.row && app.selected.col === startCell.col) {
        // Re-tapping selected tile gently deselects
        clearSelectionVisuals();
        return;
      }

      if (isAdjacent(app.selected, startCell)) {
        const origin = { ...app.selected };
        attemptSwap(origin, startCell);
      } else {
        selectTileAt(startCell.row, startCell.col);
      }
    }

    dom.boardTiles.addEventListener('pointerup', finishPointer);
    dom.boardTiles.addEventListener('pointercancel', () => {
      app.pointerState = null;
    });
  }

  /* ========================================================================
     10. Worlds & Collection Slide-Up Drawer
     ======================================================================== */
  function openDrawer(tab = 'worlds') {
    app.audio.unlock();
    app.audio.playTap();
    clearHints();
    window.clearTimeout(app.hintTimer);
    clearAfkTimer();
    app.resetConfirmArmed = false;

    dom.drawerOverlay.classList.add('is-open');
    dom.drawerOverlay.setAttribute('aria-hidden', 'false');
    switchDrawerTab(tab);
  }

  function closeDrawer() {
    dom.drawerOverlay.classList.remove('is-open');
    dom.drawerOverlay.setAttribute('aria-hidden', 'true');
    app.resetConfirmArmed = false;
    window.clearTimeout(app.resetTimer);
    resetHintTimer();
    resetAfkTimer();
  }

  function switchDrawerTab(tab) {
    const showWorlds = tab === 'worlds';
    dom.tabWorlds.classList.toggle('is-active', showWorlds);
    dom.tabWorlds.setAttribute('aria-selected', String(showWorlds));
    dom.tabCollection.classList.toggle('is-active', !showWorlds);
    dom.tabCollection.setAttribute('aria-selected', String(!showWorlds));

    dom.panelWorlds.hidden = !showWorlds;
    dom.panelCollection.hidden = showWorlds;

    if (showWorlds) {
      renderWorldsPanel();
    } else {
      renderCollectionPanel();
    }
  }

  function renderWorldsPanel() {
    dom.panelWorlds.innerHTML = '';

    for (const world of app.data.worlds) {
      const card = document.createElement('article');
      card.className = `world-card${world.index === app.save.worldIndex ? ' is-current' : ''}`;

      const radPills = world.radicals
        .map((r) => `<span class="mini-rad-pill" style="--rad-color:${safeColor(r.color)}">${escapeHtml(r.display)} ${escapeHtml(r.name)}</span>`)
        .join('');

      card.innerHTML = `
        <div class="world-card-header">
          <h3 class="world-card-title">${Math.floor(Number(world.index) || 0) + 1}. ${escapeHtml(world.title)}</h3>
          <span class="world-card-zh">${escapeHtml(world.zhTitle)}</span>
        </div>
        <p class="world-card-sub">${escapeHtml(world.subtitle)}</p>
        <div class="world-radicals-row">${radPills}</div>
        <div class="level-grid"></div>
      `;

      const levelGrid = card.querySelector('.level-grid');
      for (let li = 0; li < world.levels.length; li++) {
        const level = world.levels[li];
        const isDone = app.save.completedLevels.includes(level.id);
        const isActive = world.index === app.save.worldIndex && li === app.save.levelIndex;

        const bestScore = Math.max(0, Math.floor(Number((app.save.bestScores && app.save.bestScores[level.id]) || 0) || 0));
        const starsEarned = Math.min(3, Math.max(0, Math.floor(Number((app.save.bestStars && app.save.bestStars[level.id]) || (isDone ? 1 : 0)) || 0)));
        const starsHtml = starsEarned > 0
          ? `<span class="level-btn-stars" aria-label="${starsEarned} of 3 stars">${[1, 2, 3].map((n) => `<span class="${n <= starsEarned ? 'is-lit' : ''}">★</span>`).join('')}</span>`
          : '';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `level-btn${isActive ? ' is-active' : ''}${isDone ? ' is-done' : ''}`;
        btn.innerHTML = `
          <span class="level-btn-top"><span class="level-btn-dot"></span>L${Math.floor(Number(level.number) || 0)}</span>
          <span class="level-btn-title">${escapeHtml(level.title)}</span>
          ${starsHtml}
          ${bestScore > 0 ? `<span class="level-btn-score">${bestScore.toLocaleString()} pts</span>` : ''}
        `;
        btn.addEventListener('click', () => {
          app.audio.unlock();
          app.audio.playTap();
          closeDrawer();
          if (isMainMenuOpen()) closeMainMenu();
          loadLevel(world.index, li);
        });
        levelGrid.appendChild(btn);
      }

      dom.panelWorlds.appendChild(card);
    }
  }

  function renderCollectionPanel() {
    dom.panelCollection.innerHTML = '';

    const discoveredCount = Math.max(0, Object.keys(app.save.collection).length);
    const totalChars = Math.max(0, Math.floor(Number(app.totalCharacters) || 0));
    const totalMatched = Math.max(0, Math.floor(Number(app.save.totalMatched) || 0));
    const summary = document.createElement('div');
    summary.className = 'collection-summary';
    summary.innerHTML = `
      <div class="collection-stat">
        <span class="collection-stat-num">${discoveredCount} / ${totalChars}</span>
        <span class="collection-stat-label">Characters learned</span>
      </div>
      <div class="collection-stat" style="text-align:right">
        <span class="collection-stat-num">${totalMatched}</span>
        <span class="collection-stat-label">Total matches</span>
      </div>
    `;
    dom.panelCollection.appendChild(summary);

    // World filter pills
    const filters = document.createElement('div');
    filters.className = 'filter-pills';
    const filterItems = [{ id: 'all', label: 'All Worlds' }, ...app.data.worlds.map((w) => ({ id: w.id, label: w.title.split(' ')[0] }))];

    for (const item of filterItems) {
      const fp = document.createElement('button');
      fp.type = 'button';
      fp.className = `filter-pill${app.collectionFilter === item.id ? ' is-active' : ''}`;
      fp.textContent = item.label;
      fp.addEventListener('click', () => {
        app.collectionFilter = item.id;
        renderCollectionPanel();
      });
      filters.appendChild(fp);
    }
    dom.panelCollection.appendChild(filters);

    // Radical-grouped characters
    const targetWorlds = app.collectionFilter === 'all'
      ? app.data.worlds
      : app.data.worlds.filter((w) => w.id === app.collectionFilter);

    for (const world of targetWorlds) {
      for (const rad of world.radicals) {
        const chars = world.characters.filter((c) => c.radicalId === rad.id);
        const seenCount = chars.filter((c) => Boolean(app.save.collection[c.char])).length;

        const group = document.createElement('div');
        group.className = 'collection-group';
        group.style.setProperty('--rad-color', safeColor(rad.color));

        const header = document.createElement('div');
        header.className = 'collection-group-header';
        header.innerHTML = `
          <span><span class="group-zh">${escapeHtml(rad.display)}</span>${escapeHtml(rad.name)} · ${escapeHtml(rad.pinyin)}</span>
          <span class="group-count">${seenCount}/${chars.length}</span>
        `;
        group.appendChild(header);

        const grid = document.createElement('div');
        grid.className = 'char-grid';

        for (const ch of chars) {
          const seen = app.save.collection[ch.char];
          const card = document.createElement('button');
          card.type = 'button';
          card.className = `char-card${seen ? ' is-seen' : ''}`;
          card.innerHTML = `
            <span class="char-card-glyph">${escapeHtml(ch.char)}</span>
            <span class="char-card-pinyin">${seen ? escapeHtml(ch.pinyin) : '···'}</span>
            <span class="char-card-meaning">${seen ? escapeHtml(ch.meaning) : 'HSK ' + Math.floor(Number(ch.hsk) || 1)}</span>
          `;
          card.addEventListener('click', () => {
            app.audio.unlock();
            app.audio.playTap();
            updateInfoPill(ch);
            app.audio.speak(ch.char);
          });
          grid.appendChild(card);
        }

        group.appendChild(grid);
        dom.panelCollection.appendChild(group);
      }
    }

    // Inline 2-step reset progress control
    const footer = document.createElement('div');
    footer.className = 'drawer-footer-actions';
    footer.innerHTML = `<span style="font-size:0.72rem;color:var(--ink-dim)">Tap any character to hear Mandarin</span>`;

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = `btn-reset${app.resetConfirmArmed ? ' is-confirming' : ''}`;
    resetBtn.textContent = app.resetConfirmArmed ? 'Tap again to reset' : 'Reset Progress';
    resetBtn.addEventListener('click', () => {
      if (!app.resetConfirmArmed) {
        app.resetConfirmArmed = true;
        resetBtn.classList.add('is-confirming');
        resetBtn.textContent = 'Tap again to reset';
        window.clearTimeout(app.resetTimer);
        app.resetTimer = window.setTimeout(() => {
          app.resetConfirmArmed = false;
          resetBtn.classList.remove('is-confirming');
          resetBtn.textContent = 'Reset Progress';
        }, 4000);
        return;
      }

      window.clearTimeout(app.resetTimer);
      app.resetConfirmArmed = false;
      const keepMuted = app.save.muted;
      const keepHints = app.save.trainingWheels;
      const keepTutorial = app.save.tutorialSeen;
      app.save = defaultSaveState();
      app.save.muted = keepMuted;
      app.save.trainingWheels = keepHints;
      app.save.tutorialSeen = keepTutorial || true;
      persistSaveState(app.save);
      loadLevel(0, 0);
      renderCollectionPanel();
      showToast('Progress cleared softly');
    });

    footer.appendChild(resetBtn);
    dom.panelCollection.appendChild(footer);
  }

  /* ========================================================================
     10B. Interactive 4-Step How to Play Tutorial
     ======================================================================== */
  const TUT_TOTAL_STEPS = 4;

  function makePracticeTiles() {
    return [
      { char: '河', radical: '氵', color: '#4FA8E8', isWater: true },
      { char: '海', radical: '氵', color: '#4FA8E8', isWater: true },
      { char: '本', radical: '木', color: '#4CC47A', isWater: false },
      { char: '洗', radical: '氵', color: '#4FA8E8', isWater: true }
    ];
  }

  function resetPracticeDemo() {
    app.tutPracticeTiles = makePracticeTiles();
    app.tutPracticeSelected = null;
    app.tutPracticeSolved = false;
    renderPracticeDemo();
    if (dom.tutPracticeHint) {
      dom.tutPracticeHint.classList.remove('is-solved');
      dom.tutPracticeHint.textContent = 'Try it: tap or drag 本 and 洗 to swap';
    }
  }

  function completePracticeSwap() {
    const tiles = app.tutPracticeTiles;
    const temp = tiles[2];
    tiles[2] = tiles[3];
    tiles[3] = temp;
    app.tutPracticeSelected = null;
    app.tutPracticeSolved = true;
    renderPracticeDemo();

    app.audio.playMatch(0);

    if (dom.tutPracticeHint) {
      dom.tutPracticeHint.classList.add('is-solved');
      dom.tutPracticeHint.innerHTML = 'Matched! 河 · 海 · 洗 share 氵 Water ';
      const replayBtn = document.createElement('button');
      replayBtn.type = 'button';
      replayBtn.className = 'tut-replay-link';
      replayBtn.textContent = 'Replay';
      replayBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        app.audio.unlock();
        app.audio.playTap();
        resetPracticeDemo();
      });
      dom.tutPracticeHint.appendChild(replayBtn);
    }
  }

  function handlePracticeTileTap(idx) {
    app.audio.unlock();
    const tile = app.tutPracticeTiles[idx];
    if (!tile) return;

    if (app.tutPracticeSolved) {
      app.audio.playTap();
      return;
    }

    if (app.tutPracticeSelected === null) {
      app.tutPracticeSelected = idx;
      app.audio.playTap();
      renderPracticeDemo();
      return;
    }

    if (app.tutPracticeSelected === idx) {
      app.tutPracticeSelected = null;
      renderPracticeDemo();
      return;
    }

    const pair = new Set([app.tutPracticeSelected, idx]);
    if (pair.has(2) && pair.has(3)) {
      completePracticeSwap();
    } else {
      app.tutPracticeSelected = idx;
      app.audio.playTap();
      renderPracticeDemo();
    }
  }

  function renderPracticeDemo() {
    if (!dom.tutPracticeRow) return;
    dom.tutPracticeRow.innerHTML = '';

    app.tutPracticeTiles.forEach((tile, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tut-tile';
      btn.style.setProperty('--rad-color', tile.color);
      btn.dataset.tutIdx = String(idx);
      btn.setAttribute('aria-label', `${tile.char} (${tile.radical})`);

      if (app.tutPracticeSolved && idx <= 2) {
        btn.classList.add('is-matched');
      } else if (!app.tutPracticeSolved && app.tutPracticeSelected === idx) {
        btn.classList.add('is-selected');
      } else if (!app.tutPracticeSolved && (idx === 2 || idx === 3)) {
        btn.classList.add('is-cue');
      }

      btn.innerHTML = `<span class="tut-tile-tag">${tile.radical}</span><span class="tut-tile-char">${tile.char}</span>`;

      let startX = 0;
      let pointerId = null;
      let swiped = false;

      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        pointerId = e.pointerId;
        startX = e.clientX;
        swiped = false;
        try { btn.setPointerCapture(e.pointerId); } catch {}
      });

      btn.addEventListener('pointermove', (e) => {
        if (pointerId !== e.pointerId || swiped || app.tutPracticeSolved) return;
        const dx = e.clientX - startX;
        if (Math.abs(dx) < 18) return;
        swiped = true;
        if ((idx === 2 && dx > 0) || (idx === 3 && dx < 0)) {
          app.audio.unlock();
          completePracticeSwap();
        }
      });

      btn.addEventListener('pointerup', (e) => {
        if (pointerId !== e.pointerId) return;
        pointerId = null;
        try { btn.releasePointerCapture(e.pointerId); } catch {}
        if (!swiped) {
          handlePracticeTileTap(idx);
        }
      });

      btn.addEventListener('pointercancel', () => {
        pointerId = null;
      });

      dom.tutPracticeRow.appendChild(btn);
    });

    if (!app.tutPracticeSolved) {
      const badge = document.createElement('span');
      badge.className = 'tut-swap-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = '↔';
      dom.tutPracticeRow.appendChild(badge);
    }
  }

  function setTutorialStep(index) {
    const clamped = Math.max(0, Math.min(TUT_TOTAL_STEPS - 1, index));
    app.tutorialStep = clamped;

    const slides = dom.tutorialOverlay.querySelectorAll('.tutorial-slide');
    slides.forEach((slide) => {
      const isMatch = Number(slide.dataset.step) === clamped;
      slide.classList.toggle('is-active', isMatch);
      slide.hidden = !isMatch;
    });

    const dots = dom.tutorialOverlay.querySelectorAll('.tutorial-dot');
    dots.forEach((dot) => {
      const isMatch = Number(dot.dataset.tutDot) === clamped;
      dot.classList.toggle('is-active', isMatch);
      dot.setAttribute('aria-selected', String(isMatch));
    });

    dom.tutorialStepLabel.textContent = `${clamped + 1} / ${TUT_TOTAL_STEPS} · How to Play`;
    dom.btnTutPrev.textContent = clamped === 0 ? 'Skip' : 'Back';
    dom.btnTutNext.textContent = clamped === TUT_TOTAL_STEPS - 1 ? 'Start Playing · 开始' : 'Next';
  }

  function openTutorial(stepIndex = 0, fromMenu = false) {
    app.audio.unlock();
    clearHints();
    window.clearTimeout(app.hintTimer);
    clearAfkTimer();
    app.tutorialOpenedFromMenu = fromMenu;
    resetPracticeDemo();
    setTutorialStep(stepIndex);
    dom.tutorialOverlay.classList.add('is-open');
    dom.tutorialOverlay.setAttribute('aria-hidden', 'false');
  }

  function closeTutorial(startPlaying = false) {
    dom.tutorialOverlay.classList.remove('is-open');
    dom.tutorialOverlay.setAttribute('aria-hidden', 'true');
    app.save.tutorialSeen = true;
    persistSaveState(app.save);
    if (startPlaying && isMainMenuOpen()) {
      closeMainMenu();
      return;
    }
    if (!isAnyModalOpen() && app.pendingSpecialIntros.length > 0) {
      clearAfkTimer();
      window.setTimeout(() => openNextSpecialIntro(), 220);
      return;
    }
    resetHintTimer();
    resetAfkTimer();
  }

  /* ========================================================================
     11. UI Event Binding & Boot Sequence
     ======================================================================== */
  function bindUIEvents() {
    // Unlock audio on the very first tap anywhere
    document.addEventListener('pointerdown', () => app.audio.unlock(), { once: true, passive: true });

    // Gameplay header brand returns to Main Menu
    dom.brandMenuBtn.addEventListener('click', () => {
      app.audio.unlock();
      app.audio.playTap();
      openMainMenu();
    });

    // Main Menu buttons
    if (dom.btnMenuPlay) {
      dom.btnMenuPlay.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        closeMainMenu();
        if (!app.save.tutorialSeen) {
          openTutorial(0, false);
        }
      });
    }
    if (dom.btnMenuWorlds) {
      dom.btnMenuWorlds.addEventListener('click', () => openDrawer('worlds'));
    }
    if (dom.btnMenuCollection) {
      dom.btnMenuCollection.addEventListener('click', () => openDrawer('collection'));
    }
    if (dom.btnMenuTutorial) {
      dom.btnMenuTutorial.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        openTutorial(0, true);
      });
    }
    if (dom.btnMenuHints) {
      dom.btnMenuHints.addEventListener('click', toggleTrainingWheels);
    }
    if (dom.btnMenuMute) {
      dom.btnMenuMute.addEventListener('click', toggleMute);
    }

    dom.btnWorlds.addEventListener('click', () => openDrawer('worlds'));
    dom.btnHelp.addEventListener('click', () => {
      app.audio.unlock();
      app.audio.playTap();
      openTutorial(0, false);
    });
    dom.btnCloseDrawer.addEventListener('click', closeDrawer);
    dom.drawerOverlay.querySelector('[data-close-drawer]').addEventListener('click', closeDrawer);

    dom.btnCloseTutorial.addEventListener('click', () => {
      app.audio.unlock();
      app.audio.playTap();
      closeTutorial(false);
    });
    dom.tutorialOverlay.querySelector('[data-close-tutorial]').addEventListener('click', () => closeTutorial(false));

    dom.btnTutPrev.addEventListener('click', () => {
      app.audio.unlock();
      app.audio.playTap();
      if (app.tutorialStep === 0) {
        closeTutorial(false);
      } else {
        setTutorialStep(app.tutorialStep - 1);
      }
    });

    dom.btnTutNext.addEventListener('click', () => {
      app.audio.unlock();
      app.audio.playTap();
      if (app.tutorialStep === TUT_TOTAL_STEPS - 1) {
        closeTutorial(true);
      } else {
        setTutorialStep(app.tutorialStep + 1);
      }
    });

    dom.tutorialOverlay.querySelectorAll('.tutorial-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        setTutorialStep(Number(dot.dataset.tutDot));
      });
    });

    if (dom.btnTutSpeak) {
      dom.btnTutSpeak.addEventListener('click', (e) => {
        e.stopPropagation();
        app.audio.unlock();
        if (app.save.muted) {
          showToast('Audio is muted — tap speaker icon to enable', 2200);
          return;
        }
        app.audio.speak('河', {
          pinyin: 'hé',
          onStart: () => dom.btnTutSpeak.classList.add('is-speaking'),
          onEnd: () => dom.btnTutSpeak.classList.remove('is-speaking'),
          onUnavailable: () => {
            if (!app.ttsWarned) {
              app.ttsWarned = true;
              showToast('Pronunciation audio failed to load', 2600);
            }
          }
        });
      });
    }

    // Horizontal swipe between tutorial slides (ignoring practice row touches)
    let tutSwipeStartX = null;
    dom.tutorialViewport.addEventListener('pointerdown', (e) => {
      if (e.target.closest('#tut-practice-row')) {
        tutSwipeStartX = null;
        return;
      }
      tutSwipeStartX = e.clientX;
    });
    dom.tutorialViewport.addEventListener('pointerup', (e) => {
      if (tutSwipeStartX === null) return;
      const dx = e.clientX - tutSwipeStartX;
      tutSwipeStartX = null;
      if (Math.abs(dx) < 42) return;
      if (dx < 0 && app.tutorialStep < TUT_TOTAL_STEPS - 1) {
        setTutorialStep(app.tutorialStep + 1);
      } else if (dx > 0 && app.tutorialStep > 0) {
        setTutorialStep(app.tutorialStep - 1);
      }
    });

    dom.tabWorlds.addEventListener('click', () => switchDrawerTab('worlds'));
    dom.tabCollection.addEventListener('click', () => switchDrawerTab('collection'));

    dom.btnTrainingWheels.addEventListener('click', toggleTrainingWheels);
    dom.btnMute.addEventListener('click', toggleMute);

    if (dom.btnSpeak) {
      dom.btnSpeak.addEventListener('click', () => {
        app.audio.unlock();
        if (app.save.muted) {
          showToast('Audio is muted — tap speaker icon to enable', 2200);
          return;
        }
        if (!app.lastInfoChar) return;
        if (app.lastInfoChar.special === 'stone' || app.lastInfoChar.isStone) {
          showToast('Match beside a Stone Seal to crack it', 1800);
          return;
        }
        if (app.lastInfoChar.special === 'scroll' || app.lastInfoChar.isScroll) {
          showToast('Clear tiles below the Scroll to guide it down', 1800);
          return;
        }
        const text = app.lastInfoChar.speakText || (
          app.lastInfoChar.special === 'lantern'
            ? '灯'
            : app.lastInfoChar.special
              ? getRadicalSpeakChar(app.lastInfoChar.radicalId)
              : app.lastInfoChar.char
        );
        const pinyin = app.lastInfoChar.speakText
          ? null
          : (app.lastInfoChar.special === 'lantern'
              ? 'dēng'
              : (app.lastInfoChar.special ? null : app.lastInfoChar.pinyin || null));
        if (text) {
          dom.infoPill.classList.remove('is-pulsed');
          void dom.infoPill.offsetWidth;
          dom.infoPill.classList.add('is-pulsed');
          speakWithPillFeedback(text, pinyin);
        }
      });
    }

    dom.btnNextLevel.addEventListener('click', () => {
      app.audio.unlock();
      app.audio.playTap();
      dom.celebrationOverlay.classList.remove('is-open');
      dom.celebrationOverlay.setAttribute('aria-hidden', 'true');

      const w = currentWorld();
      if (app.save.levelIndex < w.levels.length - 1) {
        loadLevel(app.save.worldIndex, app.save.levelIndex + 1);
      } else if (app.save.worldIndex < app.data.worlds.length - 1) {
        loadLevel(app.save.worldIndex + 1, 0);
      } else {
        loadLevel(0, 0);
      }
    });

    dom.btnReplayLevel.addEventListener('click', () => {
      app.audio.unlock();
      app.audio.playTap();
      dom.celebrationOverlay.classList.remove('is-open');
      dom.celebrationOverlay.setAttribute('aria-hidden', 'true');
      loadLevel(app.save.worldIndex, app.save.levelIndex);
    });

    if (dom.btnCelebMenu) {
      dom.btnCelebMenu.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        dom.celebrationOverlay.classList.remove('is-open');
        dom.celebrationOverlay.setAttribute('aria-hidden', 'true');
        openMainMenu();
      });
    }

    if (dom.btnCloseSpecialIntro) {
      dom.btnCloseSpecialIntro.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        closeSpecialIntro();
      });
    }
    if (dom.specialIntroOverlay) {
      const backdrop = dom.specialIntroOverlay.querySelector('[data-close-special-intro]');
      if (backdrop) {
        backdrop.addEventListener('click', () => closeSpecialIntro());
      }
    }

    // Bear scene action buttons (World Complete & Game Complete)
    if (dom.btnBearScenePrimary) {
      dom.btnBearScenePrimary.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        const scene = dom.bearSceneOverlay ? dom.bearSceneOverlay.dataset.scene : 'world';
        closeBearScene();
        if (scene === 'world' && app.save.worldIndex < app.data.worlds.length - 1) {
          loadLevel(app.save.worldIndex + 1, 0);
        } else {
          loadLevel(0, 0);
        }
      });
    }
    if (dom.btnBearSceneReplay) {
      dom.btnBearSceneReplay.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        closeBearScene();
        loadLevel(app.save.worldIndex, app.save.levelIndex);
      });
    }
    if (dom.btnBearSceneMenu) {
      dom.btnBearSceneMenu.addEventListener('click', () => {
        app.audio.unlock();
        app.audio.playTap();
        closeBearScene();
        openMainMenu();
      });
    }

    // AFK companion bear: absorbs any wake-up tap/click/key without touching the board
    if (dom.bearAfkOverlay) {
      dom.bearAfkOverlay.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dismissAfkBear();
      });
    }
    document.addEventListener('pointerdown', (e) => {
      if (isAfkBearOpen()) {
        app.suppressClickUntil = (window.performance ? performance.now() : Date.now()) + 450;
        e.preventDefault();
        e.stopPropagation();
        dismissAfkBear();
        return;
      }
      if (!app.levelComplete && !isAnyModalOpen()) {
        resetAfkTimer();
      }
    }, true);
    document.addEventListener('click', (e) => {
      const now = window.performance ? performance.now() : Date.now();
      if (now < app.suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    window.addEventListener('keydown', (e) => {
      if (isAfkBearOpen()) {
        e.preventDefault();
        dismissAfkBear();
        return;
      }
      if (!app.levelComplete && !isAnyModalOpen()) {
        resetAfkTimer();
      }
      if (dom.specialIntroOverlay && dom.specialIntroOverlay.classList.contains('is-open')) {
        if (e.key === 'Escape' || e.key === 'Enter') {
          closeSpecialIntro();
        }
        return;
      }
      if (dom.tutorialOverlay.classList.contains('is-open')) {
        if (e.key === 'Escape') {
          closeTutorial(false);
        } else if (e.key === 'ArrowRight' && app.tutorialStep < TUT_TOTAL_STEPS - 1) {
          setTutorialStep(app.tutorialStep + 1);
        } else if (e.key === 'ArrowLeft' && app.tutorialStep > 0) {
          setTutorialStep(app.tutorialStep - 1);
        }
        return;
      }
      if (e.key === 'Escape' && dom.drawerOverlay.classList.contains('is-open')) {
        closeDrawer();
      }
    });

    bindBoardInput();
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {
          // Service worker registration optional during local non-HTTPS previews
        });
      });
    }
  }

  async function init() {
    try {
      initSlots();
      if (window.__LEYE_WORLDS_DATA__) {
        app.data = window.__LEYE_WORLDS_DATA__;
      } else {
        const res = await fetch('./data/worlds.json');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        app.data = await res.json();
      }

      // Build fast lookups
      app.totalCharacters = 0;
      for (const w of app.data.worlds) {
        for (const r of w.radicals) {
          app.radicalLookup.set(r.id, r);
        }
        for (const ch of w.characters) {
          app.charLookup.set(ch.char, ch);
          app.totalCharacters += 1;
        }
      }

      // Clamp saved indices safely
      if (app.save.worldIndex >= app.data.worlds.length || app.save.worldIndex < 0) {
        app.save.worldIndex = 0;
      }
      const w = currentWorld();
      if (app.save.levelIndex >= w.levels.length || app.save.levelIndex < 0) {
        app.save.levelIndex = 0;
      }

      updateBoardDimensions();
      if ('ResizeObserver' in window) {
        const ro = new ResizeObserver(() => {
          updateBoardDimensions();
          syncTilePositions();
        });
        ro.observe(dom.boardWrapper);
      } else {
        window.addEventListener('resize', () => {
          updateBoardDimensions();
          syncTilePositions();
        });
      }

      if (dom.bearAfkImg) {
        dom.bearAfkImg.src = getBearAssetUrl('afk');
      }
      bindUIEvents();
      loadLevel(app.save.worldIndex, app.save.levelIndex, false);
      openMainMenu();
      if (!window.__LEYE_STANDALONE_PREVIEW__) {
        registerServiceWorker();
      }
    } catch (err) {
      console.error('Failed to initialize Lè Yè:', err);
      showToast('Could not load worlds data', 5000);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
