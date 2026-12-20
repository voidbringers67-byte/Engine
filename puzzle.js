// IMPORTANT: Match this path to the exact .js file inside your /stockfish/ folder
const STOCKFISH_PATH = 'Stockfish/stockfish-19-lite-single.js';

const engine = new Worker(STOCKFISH_PATH);
let engineReady = false;
let resolveEval = null;
let currentEval = { cp: 0, mate: null, bestMove: null };

// DOM elements
const statusEl = document.getElementById('scan-status');
const progressEl = document.getElementById('scan-progress');
const pgnFileEl = document.getElementById('pgn-file');
const pgnTextEl = document.getElementById('pgn-text');
const puzzleInfoEl = document.getElementById('puzzle-info');
const feedbackEl = document.getElementById('puzzle-feedback');
const missCountEl = document.getElementById('miss-count');
const puzzleListEl = document.getElementById('puzzle-list');

// Puzzle state
let puzzle = [];
let activeIndex = -1;
let puzzleGame = new Chess();
let canPlayerMove = false;

// Initialize Board
const board = Chessboard('puzzle-board', {
  draggable: true,
  position: 'start',
  pieceTheme: 'https://chessboardjs.com/img/chesspieces/wikipedia/{piece}.png',
  onDragStart: (source, piece) => {
    if (!canPlayerMove || puzzleGame.game_over()) return false;
    if ((puzzleGame.turn() === 'w' && piece.search(/^b/) !== -1) ||
        (puzzleGame.turn() === 'b' && piece.search(/^w/) !== -1)) {
      return false;
    }
  },
  onDrop: handlePlayerMove,
  onSnapEnd: () => board.position(puzzleGame.fen())
});

// Stockfish UCI Handler
engine.onmessage = (event) => {
  const line = String(event.data || '');

  if (line.includes('uciok')) {
    engine.postMessage('isready');
    return;
  }

  if (line.includes('readyok')) {
    engineReady = true;
    statusEl.textContent = 'Engine: Ready to scan PGN.';
    return;
  }

  if (line.startsWith('info') && line.includes('score')) {
    const cpMatch = line.match(/score cp (-?\d+)/);
    const mateMatch = line.match(/score mate (-?\d+)/);
    if (mateMatch) {
      const m = parseInt(mateMatch[1], 10);
      currentEval.mate = m;
      currentEval.cp = m > 0 ? 10000 - m * 100 : -10000 - m * 100;
    } else if (cpMatch) {
      currentEval.mate = null;
      currentEval.cp = parseInt(cpMatch[1], 10);
    }
  }

  if (line.startsWith('bestmove')) {
    const match = line.match(/bestmove (\S+)/);
    currentEval.bestMove = match ? match[1] : null;
    if (resolveEval) {
      const fn = resolveEval;
      resolveEval = null;
      fn({ ...currentEval });
    }
  }
};

engine.onerror = (err) => {
  statusEl.textContent = 'Stockfish Error: ' + err.message;
};

engine.postMessage('uci');

/**
 * Splits a PGN string containing 1 or more games into an array of { name, pgn } objects.
 * Works for standard PGNs with [Event ...] headers as well as headerless games.
 */
function splitMultiPgn(rawText, fallbackName = 'Game') {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  let chunks = [];

  // 1. Standard case: split before each [Event "..."] header
  if (/^\[Event\s/m.test(normalized)) {
    chunks = normalized
      .split(/(?=^\[Event\s)/gm)
      .map(c => c.trim())
      .filter(Boolean);
  } else {
    // 2. Fallback for headerless PGNs: split after game termination markers (1-0, 0-1, 1/2-1/2, *)
    chunks = normalized
      .split(/(?<=\s(?:1-0|0-1|1\/2-1\/2|\*))\s*\n+/g)
      .map(c => c.trim())
      .filter(Boolean);
  }

  return chunks.map((pgnChunk, idx) => {
    const whiteMatch = pgnChunk.match(/\[White\s+"([^"]+)"\]/);
    const blackMatch = pgnChunk.match(/\[Black\s+"([^"]+)"\]/);

    let label;
    if (whiteMatch && blackMatch) {
      label = `${whiteMatch[1]} vs ${blackMatch[1]}`;
    } else if (chunks.length > 1) {
      label = `${fallbackName} (Game ${idx + 1})`;
    } else {
      label = fallbackName;
    }

    return { name: label, pgn: pgnChunk };
  });
}

// Helper: Evaluate a single FEN from White's perspective (in pawns)
function evaluateFen(fen, depth) {
  return new Promise((resolve) => {
    currentEval = { cp: 0, mate: null, bestMove: null };
    resolveEval = (res) => {
      const turn = fen.split(' ')[1];
      // Convert Stockfish side-to-move score to White-perspective score in pawns
      const whiteScore = ((turn === 'w' ? res.cp : -res.cp) / 100);
      resolve({ score: whiteScore, bestMove: res.bestMove });
    };
    engine.postMessage(`position fen ${fen}`);
    engine.postMessage(`go depth ${depth}`);
  });
}

// Store uploaded PGN strings (each file can contain 1 or more games)
let loadedGames = [];

// File Upload -> Read ALL selected files and split any multi-game PGNs
pgnFileEl.addEventListener('change', async (e) => {
  const files = Array.from(e.target.files);
  if (files.length === 0) return;

  loadedGames = [];
  const combinedTexts = [];

  for (const file of files) {
    const text = await file.text();
    combinedTexts.push(text.trim());
    loadedGames.push(...splitMultiPgn(text, file.name));
  }

  pgnTextEl.value = combinedTexts.join('\n\n');
  statusEl.textContent = `Loaded ${loadedGames.length} game(s) from ${files.length} file(s). Ready to scan!`;
});

// Reset loadedGames if the user manually edits/pastes into the textarea
pgnTextEl.addEventListener('input', () => {
  loadedGames = [];
});

// Helper: Parse games from either uploaded files or pasted text
function getGamesToScan() {
  if (loadedGames.length > 0) return loadedGames;
  return splitMultiPgn(pgnTextEl.value, 'Pasted Game');
}

// Helper: Parse games from either uploaded files or pasted text
function getGamesToScan() {
  if (loadedGames.length > 0) return loadedGames;

  const rawText = pgnTextEl.value.trim();
  if (!rawText) return [];

  const chunks = rawText.split(/(?=\[Event\s)/g).map(c => c.trim()).filter(Boolean);
  return chunks.map((pgnChunk, idx) => ({
    name: chunks.length > 1 ? `Pasted Game ${idx + 1}` : 'Pasted Game',
    pgn: pgnChunk
  }));
}

// Scan ALL games and combine misses into one puzzle set
document.getElementById('btn-analyze').addEventListener('click', async () => {
  if (!engineReady) {
    statusEl.textContent = 'Wait for Stockfish to finish loading...';
    return;
  }

  const games = getGamesToScan();
  if (games.length === 0) {
    statusEl.textContent = 'Please upload or paste at least one PGN first.';
    return;
  }

  const gainThreshold = parseFloat(document.getElementById('gain-threshold').value) || 2.0;
  const dropThreshold = parseFloat(document.getElementById('drop-threshold').value) || 2.0;
  const depth = parseInt(document.getElementById('scan-depth').value, 10) || 10;

  puzzles = [];
  progressEl.style.width = '0%';

  for (let gIdx = 0; gIdx < games.length; gIdx++) {
    const gameEntry = games[gIdx];
    const fullGame = new Chess();

    if (!fullGame.load_pgn(gameEntry.pgn)) {
      console.warn(`Skipped invalid PGN: ${gameEntry.name}`);
      continue;
    }

    const history = fullGame.history({ verbose: true });
    const temp = new Chess();
    const fens = [temp.fen()];
    for (const m of history) {
      temp.move(m);
      fens.push(temp.fen());
    }

    const evals = [];
    for (let i = 0; i < fens.length; i++) {
      const res = await evaluateFen(fens[i], depth);
      evals.push(res);

      // Overall progress bar across all games
      const gameFraction = (i + 1) / fens.length;
      const totalPct = Math.round(((gIdx + gameFraction) / games.length) * 100);
      progressEl.style.width = `${totalPct}%`;
      statusEl.textContent = `Game ${gIdx + 1}/${games.length} (${gameEntry.name}): ply ${i + 1}/${fens.length}`;
    }

    // Detect misses in this game and push to the combined puzzles array
    for (let i = 0; i < history.length - 1; i++) {
      const badMove = history[i];
      const missMove = history[i + 1];
      const playerColor = missMove.color;
      const mult = playerColor === 'w' ? 1 : -1;

      const evalBeforeBad = evals[i].score * mult;
      const evalAfterBad = evals[i + 1].score * mult;
      const evalAfterMiss = evals[i + 2].score * mult;

      const gain = evalAfterBad - evalBeforeBad;
      const drop = evalAfterBad - evalAfterMiss;

      if (gain >= gainThreshold && drop >= dropThreshold) {
        puzzles.push({
          gameName: gameEntry.name,
          moveNumber: Math.floor((i + 1) / 2) + 1,
          playerColor,
          fenBeforeBadMove: fens[i],
          fenAfterBadMove: fens[i + 1],
          badMoveSan: badMove.san,
          badMoveObj: { from: badMove.from, to: badMove.to, promotion: badMove.promotion },
          missMoveSan: missMove.san,
          bestMoveUci: evals[i + 1].bestMove,
          gain: gain.toFixed(1),
          drop: drop.toFixed(1)
        });
      }
    }
  }

  missCountEl.textContent = puzzles.length;
  renderPuzzleList();

  if (puzzles.length > 0) {
    statusEl.textContent = `Done! Scanned ${games.length} game(s) and found ${puzzles.length} puzzle(s).`;
    loadPuzzle(0);
  } else {
    statusEl.textContent = `Done! Scanned ${games.length} game(s), no misses found.`;
    puzzleInfoEl.textContent = 'Try lowering Min Gain / Min Drop and scanning again.';
  }
});

function renderPuzzleList() {
  if (puzzle.length === 0) {
    puzzleListEl.textContent = 'No misses detected.';
    return;
  }
  puzzleListEl.innerHTML = '';
  puzzle.forEach((p, idx) => {
    const btn = document.createElement('button');
    btn.style.cssText = 'display:block; width:100%; text-align:left; margin-bottom:4px; font-size:0.8rem;';
    const side = p.playerColor === 'w' ? 'White' : 'Black';
    btn.textContent = `#${idx + 1}: Move ${p.moveNumber} (${side}) after ${p.badMoveSan} — missed ${p.missMoveSan} (-${p.drop})`;
    btn.onclick = () => loadPuzzle(idx);
    puzzleListEl.appendChild(btn);
  });
}

function loadPuzzle(index) {
  activeIndex = index;
  const p = puzzle[index];
  canPlayerMove = false;
  feedbackEl.textContent = '';

  const side = p.playerColor === 'w' ? 'White' : 'Black';
  puzzleInfoEl.innerHTML = `<strong>Puzzle ${index + 1} / ${puzzle.length}:</strong> Move ${p.moveNumber} (${side} to punish <code>${p.badMoveSan}</code>). Eval spiked +${p.gain}, then dropped -${p.drop} when <code>${p.missMoveSan}</code> was played.`;

  // 1. Set board orientation & show position BEFORE opponent's bad move
  board.orientation(p.playerColor === 'w' ? 'white' : 'black');
  puzzleGame.load(p.fenBeforeBadMove);
  board.position(puzzleGame.fen(), false);

  // 2. Automatically play the opponent's bad move after 600ms
  setTimeout(() => {
    puzzleGame.move(p.badMoveObj);
    board.position(puzzleGame.fen(), true);
    canPlayerMove = true;
    feedbackEl.style.color = '#ccc';
    feedbackEl.textContent = `Opponent played ${p.badMoveSan}. Find the best reply!`;
  }, 600);
}

function handlePlayerMove(source, target) {
  const p = puzzle[activeIndex];
  const move = puzzleGame.move({ from: source, to: target, promotion: 'q' });
  if (move === null) return 'snapback';

  const uciPlayed = move.from + move.to + (move.promotion || '');
  const bestUci = p.bestMoveUci;

  // Check if player found the engine's best move (match from+to+promotion)
  if (uciPlayed === bestUci || (bestUci && bestUci.startsWith(move.from + move.to))) {
    feedbackEl.style.color = '#73b12c';
    feedbackEl.textContent = `Correct! ${move.san} is the engine's punish!`;
    canPlayerMove = false;
  } else {
    feedbackEl.style.color = '#e06c75';
    feedbackEl.textContent = `${move.san} isn't the best punish. Try again!`;
    puzzleGame.undo();
    return 'snapback';
  }
}

// Controls
document.getElementById('btn-replay').addEventListener('click', () => {
  if (activeIndex >= 0) loadPuzzle(activeIndex);
});

document.getElementById('btn-hint').addEventListener('click', () => {
  if (activeIndex < 0) return;
  const best = puzzle[activeIndex].bestMoveUci;
  if (best) {
    feedbackEl.style.color = '#e5c07b';
    feedbackEl.textContent = `Hint: Move the piece on ${best.slice(0, 2).toUpperCase()}.`;
  }
});

document.getElementById('btn-solution').addEventListener('click', () => {
  if (activeIndex < 0) return;
  const p = puzzle[activeIndex];
  const best = p.bestMoveUci;
  if (!best) return;
  puzzleGame.load(p.fenAfterBadMove);
  const sol = puzzleGame.move({
    from: best.slice(0, 2),
    to: best.slice(2, 4),
    promotion: best[4] || 'q'
  });
  board.position(puzzleGame.fen(), true);
  canPlayerMove = false;
  feedbackEl.style.color = '#61afef';
  feedbackEl.textContent = `Solution: ${sol ? sol.san : best}`;
});

document.getElementById('btn-next').addEventListener('click', () => {
  if (puzzle.length === 0) return;
  loadPuzzle((activeIndex + 1) % puzzle.length);
});
