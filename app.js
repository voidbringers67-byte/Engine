// 1. Initialize Chess Logic & Stockfish Worker
const game = new Chess();

// IMPORTANT: Match this path to the exact .js file you downloaded from nmrugg/stockfish.js
const engine = new Worker('Stockfish/stockfish-19-lite-single.js');

const statusEl = document.getElementById('engine-status');
const evalEl = document.getElementById('engine-eval');
const depthEl = document.getElementById('engine-depth');
const pvEl = document.getElementById('engine-pv');
const evalFill = document.getElementById('eval-fill');
const evalLabel = document.getElementById('eval-label');
const movesEl = document.getElementById('move-history');
const fenInput = document.getElementById('fen-input');

// 2. Configure Stockfish UCI Output Handling
engine.onmessage = function (event) {
  const line = event.data;

  if (line === 'readyok') {
    statusEl.textContent = 'Ready';
    analyzePosition();
    return;
  }

  // Parse evaluation & depth from "info depth ... score cp/mate ... pv ..."
  if (line.startsWith('info') && line.includes('score')) {
    const depthMatch = line.match(/depth (\d+)/);
    const cpMatch = line.match(/score cp (-?\d+)/);
    const mateMatch = line.match(/score mate (-?\d+)/);
    const pvMatch = line.match(/ pv (.+)/);

    if (depthMatch) depthEl.textContent = depthMatch[1];

    // Stockfish reports score from the side-to-move's perspective;
    // flip it when it's Black's turn so White is always positive (+).
    const turnMultiplier = game.turn() === 'w' ? 1 : -1;

    if (mateMatch) {
      const mate = parseInt(mateMatch[1], 10) * turnMultiplier;
      const text = mate > 0 ? `M${mate}` : `-M${Math.abs(mate)}`;
      evalEl.textContent = text;
      evalLabel.textContent = text;
      evalFill.style.height = mate > 0 ? '100%' : '0%';
    } else if (cpMatch) {
      const cp = (parseInt(cpMatch[1], 10) * turnMultiplier) / 100;
      const formatted = (cp > 0 ? '+' : '') + cp.toFixed(2);
      evalEl.textContent = formatted;
      evalLabel.textContent = cp.toFixed(1);

      // Map centipawns to bar height (capped at +/- 6 pawns for visual clarity)
      const clamped = Math.max(-6, Math.min(6, cp));
      const pct = 50 + (clamped / 6) * 50;
      evalFill.style.height = `${pct}%`;
    }

    if (pvMatch) {
      pvEl.textContent = pvMatch[1];
    }
  }
};

// Start Stockfish
engine.postMessage('uci');
engine.postMessage('isready');

function analyzePosition() {
  fenInput.value = game.fen();
  movesEl.textContent = game.pgn() || 'No moves yet.';

  engine.postMessage('stop');
  engine.postMessage(`position fen ${game.fen()}`);
  engine.postMessage('go depth 18');
}

// 3. Initialize Chessboard.js
function onDragStart(source, piece) {
  if (game.game_over()) return false;
  if ((game.turn() === 'w' && piece.search(/^b/) !== -1) ||
      (game.turn() === 'b' && piece.search(/^w/) !== -1)) {
    return false;
  }
}

function onDrop(source, target) {
  const move = game.move({
    from: source,
    to: target,
    promotion: 'q' // always promote to queen for simplicity
  });

  if (move === null) return 'snapback';
  analyzePosition();
}

function onSnapEnd() {
  board.position(game.fen());
}

const board = Chessboard('board', {
  draggable: true,
  position: 'start',
  pieceTheme: 'https://chessboardjs.com/img/chesspieces/wikipedia/{piece}.png',
  onDragStart,
  onDrop,
  onSnapEnd
});

// 4. Button Controls
document.getElementById('btn-flip').addEventListener('click', () => board.flip());
document.getElementById('btn-undo').addEventListener('click', () => {
  game.undo();
  board.position(game.fen());
  analyzePosition();
});
document.getElementById('btn-reset').addEventListener('click', () => {
  game.reset();
  board.start();
  analyzePosition();
});
