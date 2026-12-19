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

// File Upload -> Textarea
pgnFileEl.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => { pgnTextEl.value = reader.result; };
  reader.readAsText(file);
});

// Scan PGN for Misses
document.getElementById('btn-analyze').addEventListener('click', async () => {
  if (!engineReady) {
    statusEl.textContent = 'Wait for Stockfish to finish loading...';
    return;
  }

  const pgn = pgnTextEl.value.trim();
  const fullGame = new Chess();
  if (!pgn || !fullGame.load_pgn(pgn)) {
    statusEl.textContent = 'Invalid PGN! Please check the format.';
    return;
  }

  const history = fullGame.history({ verbose: true });
  const gainThreshold = parseFloat(document.getElementById('gain-threshold').value) || 2.0;
  const dropThreshold = parseFloat(document.getElementById('drop-threshold').value) || 2.0;
  const depth = parseInt(document.getElementById('scan-depth').value, 10) || 10;

  // Build FEN list for every ply (0 = start, 1 = after move 1, ...)
  const temp = new Chess();
  const fens = [temp.fen()];
  for (const m of history) {
    temp.move(m);
    fens.push(temp.fen());
  }

  statusEl.textContent = `Scanning ${history.length} half-moves at depth ${depth}...`;
  progressEl.style.width = '0%';

  const evals = [];
  for (let i = 0; i < fens.length; i++) {
    const res = await evaluateFen(fens[i], depth);
    evals.push(res);
    progressEl.style.width = `${Math.round(((i + 1) / fens.length) * 100)}%`;
    statusEl.textContent = `Scanning ply ${i + 1} / ${fens.length}...`;
  }

  // Detect "Miss" pattern:
  // Ply i is opponent's bad move -> eval jumps in player's favor by >= gainThreshold
  // Ply i+1 is player's miss -> eval drops back down by >= dropThreshold
  puzzle = [];
  for (let i = 0; i < history.length - 1; i++) {
    const badMove = history[i];
    const missMove = history[i + 1];
    const playerColor = missMove.color; // 'w' or 'b'
    const mult = playerColor === 'w' ? 1 : -1;

    const evalBeforeBad = evals[i].score * mult;
    const evalAfterBad = evals[i + 1].score * mult;
    const evalAfterMiss = evals[i + 2].score * mult;

    const gain = evalAfterBad - evalBeforeBad;
    const drop = evalAfterBad - evalAfterMiss;

    if (gain >= gainThreshold && drop >= dropThreshold) {
      puzzle.push({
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

  missCountEl.textContent = puzzle.length;
  renderPuzzleList();

  if (puzzle.length > 0) {
    statusEl.textContent = `Done! Found ${puzzle.length} miss puzzle(s).`;
    loadPuzzle(0);
  } else {
    statusEl.textContent = 'Done! No misses found with current thresholds.';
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
