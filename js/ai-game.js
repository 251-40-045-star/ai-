(() => {
  const SIZE = 6;
  const MAX_TURNS = 30;
  const DIRS = {
    UP: [-1, 0],
    DOWN: [1, 0],
    LEFT: [0, -1],
    RIGHT: [0, 1],
    WAIT: [0, 0]
  };

  const boardEl = document.getElementById('gridBoard');
  const pScoreEl = document.getElementById('playerScore');
  const aScoreEl = document.getElementById('aiScore');
  const turnEl = document.getElementById('turnCount');
  const bestEl = document.getElementById('bestScore');
  const stratEl = document.getElementById('aiStrategy');
  const predEl = document.getElementById('aiPrediction');
  const confFill = document.getElementById('confFill');
  const confLabel = document.getElementById('confLabel');
  const levelEl = document.getElementById('aiLevel');
  const shieldEl = document.getElementById('shieldStatus');
  const logEl = document.getElementById('aiLog');
  const bannerEl = document.getElementById('gameBanner');
  const soundBtn = document.getElementById('soundToggle');
  const restartBtn = document.getElementById('restartBtn');

  let soundOn = true;
  let audioCtx = null;
  let state = {};

  function beep(freq, dur = 0.08) {
    if (!soundOn) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = freq;
      gain.gain.value = 0.05;
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + dur);
    } catch (_e) {}
  }

  function key(r, c) { return `${r},${c}`; }
  function inBounds(r, c) { return r >= 0 && r < SIZE && c >= 0 && c < SIZE; }
  function dist(a, b) { return Math.abs(a.r - b.r) + Math.abs(a.c - b.c); }

  function addLog(text) {
    const li = document.createElement('li');
    li.textContent = `[T${state.turn}] ${text}`;
    logEl.prepend(li);
    if (logEl.children.length > 10) logEl.removeChild(logEl.lastChild);
  }

  function randomFreeCell(excludeKeys) {
    const free = [];
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (!excludeKeys.has(key(r, c))) free.push({ r, c });
      }
    }
    return free[Math.floor(Math.random() * free.length)];
  }

  function initGame() {
    state = {
      player: { r: 5, c: 0 },
      ai: { r: 0, c: 5 },
      cores: [],
      shield: null,
      hazards: [{ r: 2, c: 2 }, { r: 3, c: 3 }],
      playerScore: 0,
      aiScore: 0,
      turn: 0,
      shieldTurns: 0,
      over: false,
      lastPlayerDir: 'UP',
      markov: {
        UP: { UP: 1, DOWN: 1, LEFT: 1, RIGHT: 1 },
        DOWN: { UP: 1, DOWN: 1, LEFT: 1, RIGHT: 1 },
        LEFT: { UP: 1, DOWN: 1, LEFT: 1, RIGHT: 1 },
        RIGHT: { UP: 1, DOWN: 1, LEFT: 1, RIGHT: 1 }
      },
      predictedCell: null
    };
    for (let i = 0; i < 3; i++) spawnItem('core');
    spawnItem('shield');
    bannerEl.className = 'game-banner hidden';
    logEl.innerHTML = '<li>AI initialized Markov transition matrix &amp; heuristic evaluator.</li>';
    bestEl.textContent = localStorage.getItem('neurogrid_best') || '0';
    updateTelemetry('Balanced Patrol', 'Learning...', 25);
    render();
  }

  function spawnItem(type) {
    const used = new Set([
      key(state.player.r, state.player.c),
      key(state.ai.r, state.ai.c),
      ...state.cores.map((x) => key(x.r, x.c)),
      ...state.hazards.map((x) => key(x.r, x.c)),
      ...(state.shield ? [key(state.shield.r, state.shield.c)] : [])
    ]);
    const cell = randomFreeCell(used);
    if (!cell) return;
    if (type === 'core') state.cores.push(cell);
    else state.shield = cell;
  }

  function predictPlayerNext() {
    const row = state.markov[state.lastPlayerDir] || state.markov.UP;
    let bestDir = 'UP';
    let bestCount = -1;
    let total = 0;
    Object.entries(row).forEach(([d, cnt]) => {
      total += cnt;
      if (cnt > bestCount) { bestCount = cnt; bestDir = d; }
    });
    const [dr, dc] = DIRS[bestDir];
    let pr = state.player.r + dr;
    let pc = state.player.c + dc;
    if (!inBounds(pr, pc)) { pr = state.player.r; pc = state.player.c; }
    const conf = Math.min(95, Math.round((bestCount / total) * 100));
    return { dir: bestDir, cell: { r: pr, c: pc }, conf };
  }

  function chooseAIMove(prediction) {
    const candidates = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'WAIT'].map((d) => {
      const [dr, dc] = DIRS[d];
      return { dir: d, r: state.ai.r + dr, c: state.ai.c + dc };
    }).filter((m) => inBounds(m.r, m.c));

    const adaptBoost = state.playerScore >= 45 ? 1.5 : state.playerScore >= 20 ? 1.2 : 1.0;
    let strategy = 'Intercept Prediction';
    if (state.shieldTurns > 0) strategy = 'Evade Shielded Player';

    let bestMove = candidates[0];
    let bestUtility = -Infinity;

    candidates.forEach((m) => {
      let u = 0;
      const isHazard = state.hazards.some((h) => h.r === m.r && h.c === m.c);
      if (isHazard) u -= 50;

      // Nearest energy core utility (resource denial + AI points)
      let minCore = 99;
      state.cores.forEach((c) => {
        const d = dist(m, c);
        if (d < minCore) minCore = d;
        if (d === 0) u += 28;
      });
      u += (10 - minCore) * 3.2;

      const dPred = dist(m, prediction.cell);
      const dReal = dist(m, state.player);

      if (state.shieldTurns > 0) {
        u += dReal * 6.5;
      } else {
        // Predictive intercept weighted by Markov confidence
        const predWeight = (prediction.conf / 100) * 6.0 * adaptBoost;
        u += (10 - dPred) * predWeight + (10 - dReal) * 2.5;
        if (dReal === 0) u += 35;
      }

      if (u > bestUtility) {
        bestUtility = u;
        bestMove = m;
      }
    });

    if (state.shieldTurns === 0 && bestUtility > 25 && state.cores.some((c) => c.r === bestMove.r && c.c === bestMove.c)) {
      strategy = 'Resource Denial + Core Grab';
    }
    return { move: bestMove, strategy };
  }

  function updateTelemetry(strategy, predText, conf) {
    stratEl.textContent = strategy;
    predEl.textContent = predText;
    confFill.style.width = `${conf}%`;
    confLabel.textContent = `Pattern Confidence: ${conf}%`;
    if (state.playerScore >= 45) levelEl.textContent = 'Tier 3 — Predictive Lock';
    else if (state.playerScore >= 20) levelEl.textContent = 'Tier 2 — Adapting';
    else levelEl.textContent = 'Tier 1 — Observing';
    shieldEl.textContent = state.shieldTurns > 0 ? `Active (${state.shieldTurns} turns)` : 'Inactive';
  }

  function step(dirName) {
    if (state.over) return;
    const [dr, dc] = DIRS[dirName];
    const nr = state.player.r + dr;
    const nc = state.player.c + dc;
    if (!inBounds(nr, nc)) return;

    // Update Markov matrix before overwriting lastPlayerDir
    if (dirName !== 'WAIT') {
      state.markov[state.lastPlayerDir][dirName] = (state.markov[state.lastPlayerDir][dirName] || 1) + 1;
      state.lastPlayerDir = dirName;
    }

    state.turn += 1;
    state.player = { r: nr, c: nc };

    // Player tile interactions
    const coreIdx = state.cores.findIndex((c) => c.r === nr && c.c === nc);
    if (coreIdx !== -1) {
      state.cores.splice(coreIdx, 1);
      state.playerScore += 15;
      beep(620);
      spawnItem('core');
    }
    if (state.shield && state.shield.r === nr && state.shield.c === nc) {
      state.shieldTurns = 4;
      state.shield = null;
      beep(780);
      addLog('Player picked up Shield! AI switching to evasion.');
    }
    if (state.hazards.some((h) => h.r === nr && h.c === nc)) {
      state.playerScore = Math.max(0, state.playerScore - 10);
      beep(210);
      addLog('Player stepped on hazard (-10 pts).');
    }

    // AI Prediction & Move
    const prediction = predictPlayerNext();
    state.predictedCell = prediction.cell;
    const { move, strategy } = chooseAIMove(prediction);
    state.ai = { r: move.r, c: move.c };

    const aiCore = state.cores.findIndex((c) => c.r === move.r && c.c === move.c);
    if (aiCore !== -1) {
      state.cores.splice(aiCore, 1);
      state.aiScore += 15;
      spawnItem('core');
    }

    // Collision check
    if (state.ai.r === state.player.r && state.ai.c === state.player.c) {
      if (state.shieldTurns > 0) {
        state.playerScore += 20;
        state.ai = { r: 0, c: 5 };
        addLog('Shield counter! Player repelled AI (+20 pts).');
      } else {
        state.aiScore += 20;
        beep(180, 0.16);
        addLog(`AI intercepted player at (${nr},${nc}) (+20 AI pts)!`);
      }
    }

    if (state.shieldTurns > 0) state.shieldTurns -= 1;
    if (!state.shield && state.turn % 7 === 0) spawnItem('shield');

    updateTelemetry(strategy, `${prediction.dir} -> (${prediction.cell.r + 1},${prediction.cell.c + 1})`, prediction.conf);

    if (state.turn >= MAX_TURNS) {
      state.over = true;
      const best = Math.max(Number(localStorage.getItem('neurogrid_best') || 0), state.playerScore);
      localStorage.setItem('neurogrid_best', String(best));
      bestEl.textContent = String(best);
      const won = state.playerScore >= state.aiScore;
      bannerEl.className = won ? 'game-banner' : 'game-banner lost';
      bannerEl.textContent = won
        ? `Victory! You outsmarted the Adaptive AI (${state.playerScore} vs ${state.aiScore}).`
        : `AI Wins (${state.aiScore} vs ${state.playerScore})! The Markov predictor adapted to your pathing.`;
    }
    render();
  }

  function render() {
    pScoreEl.textContent = String(state.playerScore);
    aScoreEl.textContent = String(state.aiScore);
    turnEl.textContent = `${state.turn} / ${MAX_TURNS}`;
    boardEl.innerHTML = '';

    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const div = document.createElement('div');
        div.className = 'cell';
        const isAdj = Math.abs(r - state.player.r) + Math.abs(c - state.player.c) === 1;
        if (isAdj && !state.over) {
          div.classList.add('reachable');
          div.addEventListener('click', () => {
            if (r < state.player.r) step('UP');
            else if (r > state.player.r) step('DOWN');
            else if (c < state.player.c) step('LEFT');
            else if (c > state.player.c) step('RIGHT');
          });
        }
        if (state.predictedCell && state.predictedCell.r === r && state.predictedCell.c === c) {
          div.classList.add('predicted');
        }
        if (state.hazards.some((h) => h.r === r && h.c === c)) {
          div.classList.add('hazard');
          div.textContent = '🔥';
        }
        if (state.cores.some((x) => x.r === r && x.c === c)) div.textContent = '⚡';
        if (state.shield && state.shield.r === r && state.shield.c === c) div.textContent = '🛡️';
        if (state.ai.r === r && state.ai.c === c) {
          div.classList.add('ai');
          div.textContent = 'AI';
        }
        if (state.player.r === r && state.player.c === c) {
          div.classList.add('player');
          div.textContent = 'P';
        }
        boardEl.appendChild(div);
      }
    }
  }

  window.addEventListener('keydown', (e) => {
    const map = { ArrowUp: 'UP', w: 'UP', W: 'UP', ArrowDown: 'DOWN', s: 'DOWN', S: 'DOWN', ArrowLeft: 'LEFT', a: 'LEFT', A: 'LEFT', ArrowRight: 'RIGHT', d: 'RIGHT', D: 'RIGHT', ' ': 'WAIT' };
    if (map[e.key]) {
      e.preventDefault();
      step(map[e.key]);
    }
  });

  document.querySelectorAll('.dpad button').forEach((btn) => {
    btn.addEventListener('click', () => step(btn.dataset.dir));
  });

  soundBtn.addEventListener('click', () => {
    soundOn = !soundOn;
    soundBtn.textContent = `Sound: ${soundOn ? 'ON' : 'OFF'}`;
  });
  restartBtn.addEventListener('click', initGame);

  initGame();
})();
