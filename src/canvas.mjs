// The canvas animation loop. The renderer is kept out of Lustre's virtual DOM:
// Gleam computes the full curve of every path once (whenever the code or
// `shape_slider` changes) and pushes it here via `setDrawing`. A single
// requestAnimationFrame loop owns the clock and, each frame, reveals a growing
// prefix of the precomputed points straight to the 2D context. So per frame
// there is no geometry work and no vdom diffing — just canvas strokes — which
// is what lets many paths animate at high frames per second.
//
// Values cross the Gleam/JS boundary directly — no JSON: a Gleam record arrives
// as an object with named fields, and a Gleam list is iterable.


let canvas = null;
let ctx = null;
// { paths, endClock, samples, sampleDt }
// samples[i] is a Float64Array [x0,y0,...] of the ten balls at simulation step i.
let drawing = null;
let ballColors = [];
let launchVx = [];
let rate = 1; // a multiple of normal speed; negative plays the drawing backward
let clock = 0; // the drawing's time, in tenths of a second, in [0, endClock]
let lastTs = 0;
let running = false;
let framesWithoutCanvas = 0;

const TENTHS_PER_SECOND = 10;
// How many frames (about 10 seconds' worth) to wait for the canvas to appear
// before reporting that it hasn't.
const MAX_FRAMES_WITHOUT_CANVAS = 600;

// Replace the drawing being animated. `pathList` is the List(RenderPath) built
// by render.gleam; each path's points are packed into a flat Float64Array so
// the per-frame draw loop touches only contiguous numbers.
export function setDrawing(pathList) {
  const paths = [];
  for (const p of pathList) {
    const flat = [];
    for (const q of p.points) flat.push(q.x, q.y);
    paths.push({
      pts: new Float64Array(flat),
      thickness: p.thickness,
      color: p.color,
      start: p.start,
      end: p.end,
    });
  }
  // Keep the current clock across drawing swaps: dragging the shape slider on an
  // already-finished drawing shows the new shape complete, rather than restarting.
  // endClock is the later of the last path and the moment every ball is at rest,
  // so the time slider covers the whole fall.
  const wasFinished =
    drawing !== null &&
    Number.isFinite(drawing.endClock) &&
    clock >= drawing.endClock - 1e-6;
  if (launchVx.length !== BALL_COUNT) rollLaunch();
  drawing = { paths, endClock: 0, samples: [], sampleDt: PHYS_DT };
  applySimulation(paths);
  if (wasFinished) clock = drawing.endClock;
  if (!running) {
    running = true;
    lastTs = performance.now();
    requestAnimationFrame(frame);
  }
}

// The clock at which every path has fully drawn — the largest per-path finish
// time (u = 1). A path finishes at its `end` time, or right at `start` when it
// has no positive duration (end ≤ start, an instant path). An empty drawing
// has nothing to finish, so time runs on unbounded (Infinity).
function drawingEndClock(paths) {
  let end = Infinity;
  for (const p of paths) {
    const finish = Math.max(p.start, p.end);
    end = end === Infinity ? finish : Math.max(end, finish);
  }
  return end;
}

export function setSpeed(r) {
  rate = r;
}

// Jump the animation back to the start (empty canvas). A reset is a new attempt:
// new colors and a new sideways launch for every ball.
export function resetClock() {
  clock = 0;
  rollBallColors();
  rollLaunch();
  if (drawing) applySimulation(drawing.paths);
}

// Fraction of the drawing that has played, 0 at the start and 1 when the last
// path has finished. An empty drawing has no end, so the scrubber stays at 0.
export function clockFraction() {
  if (!drawing) return 0;
  const end = drawing.endClock;
  if (!Number.isFinite(end) || end <= 0) return 0;
  return clamp(clock / end, 0, 1);
}

// The score stays at 0 until the animation has finished and every ball has
// stopped. It is one number for that finished state, so it does not change
// while a ball is still bouncing inside a bin.
export function currentScore() {
  if (!drawing || !Number.isFinite(drawing.endClock)) return 0;
  if (clock < drawing.endClock - 1e-4) return 0;
  return drawing.finalScore || 0;
}

// Jump to a fraction of the drawing. 0.5 is halfway between the start and the
// moment the last path finishes.
export function setClockFraction(fraction) {
  if (!drawing) return;
  const end = drawing.endClock;
  if (!Number.isFinite(end)) return;
  clock = clamp(fraction, 0, 1) * Math.max(end, 0);
}

// Tell the app when the played percent changes, so a timeline slider can follow
// the clock without a Lustre update on every frame.
export function watchClock(callback) {
  let last = null;
  let lastScore = null;
  function tick() {
    const pct = Math.round(clockFraction() * 100);
    const score = currentScore();
    if (pct !== last || score !== lastScore) {
      last = pct;
      lastScore = score;
      callback(pct);
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function frame(ts) {
  // Cap dt so a backgrounded/paused tab can't jump the clock far ahead.
  const dt = Math.min((ts - lastTs) / 1000, 0.1);
  lastTs = ts;
  // The clock runs forward, each path drawing in over its window and then
  // staying; there is no loop back to an empty canvas. It is bounded at both
  // ends: reverse rewinds only as far as the start (0), and forward stops the
  // instant the last path has fully drawn (endClock), so time never runs on past
  // a finished drawing.
  clock += dt * rate * TENTHS_PER_SECOND;
  clock = clamp(clock, 0, drawing.endClock);
  render();
  requestAnimationFrame(frame);
}

// Match the backing store to the element's CSS size (× device pixel ratio) so
// the drawing stays crisp; only touched when the size actually changes.
function ensureSize() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (w > 0 && h > 0 && (canvas.width !== w || canvas.height !== h)) {
    canvas.width = w;
    canvas.height = h;
  }
}

// Find the page's canvas, which Lustre can add to the page after the first drawing
// arrives. Returns whether it is there.
function findCanvas() {
  const el = document.getElementById("animation-canvas");
  if (!el) {
    framesWithoutCanvas += 1;
    if (framesWithoutCanvas === MAX_FRAMES_WITHOUT_CANVAS) {
      console.error('The page has no <canvas id="animation-canvas"> element to draw on.');
    }
    return false;
  }
  if (el !== canvas) {
    canvas = el;
    ctx = canvas.getContext("2d");
  }
  return true;
}

function render() {
  if (!findCanvas()) return;
  ensureSize();
  const w = canvas.width;
  const h = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  // Draw functions work in a 0..1000 world centred on the origin: scale it to
  // fill the canvas and translate (0, 0) to the middle, so positive coordinates
  // run toward the bottom-right corner.
  ctx.setTransform(w / 1000, 0, 0, h / 1000, w / 2, h / 2);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  drawBoard();
  for (const p of drawing.paths) {
    // Each path is revealed by a parameter u ∈ [0, 1] that advances at a steady
    // rate. A path is complete once u reaches 1.
    const u = penU(p);
    // `u` clamps to 0 both before a path starts and at the very instant it
    // does, so it can't tell "not yet" from "just begun". Gate on the start
    // time instead, so a just-begun path is shown at rest at u = 0
    // rather than staying hidden until the clock advances.
    if (clock >= p.start) {
      drawUpToU(p, u);
    }
  }
  drawBalls();
}

// How much of a path is revealed now: its parameter u ∈ [0, 1], advancing
// linearly from its start time to its end time — 0 before it starts, 1 once
// done. A path with no positive duration (end ≤ start) appears complete the
// moment it starts.
function penU(p) {
  const duration = p.end - p.start;
  if (duration <= 0) return clock >= p.start ? 1 : 0;
  const u = (clock - p.start) / duration;
  return u < 0 ? 0 : u > 1 ? 1 : u;
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

// Stroke the first `u` fraction of a path's polyline, interpolating the final
// partial segment so the curve reveals smoothly rather than a vertex at a time.
function drawUpToU(p, u) {
  const pts = p.pts;
  const count = pts.length / 2;
  if (count < 2) return;
  const segs = count - 1;
  const f = u * segs;
  const k = Math.min(segs, Math.floor(f));
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 1; i <= k; i++) ctx.lineTo(pts[2 * i], pts[2 * i + 1]);
  const frac = f - k;
  if (k < segs && frac > 0) {
    const ax = pts[2 * k];
    const ay = pts[2 * k + 1];
    const bx = pts[2 * k + 2];
    const by = pts[2 * k + 3];
    ctx.lineTo(ax + (bx - ax) * frac, ay + (by - ay) * frac);
  }
  ctx.lineWidth = p.thickness;
  ctx.strokeStyle = p.color;
  ctx.stroke();
}

// ── Falling balls ─────────────────────────────────────────────────────────────
//
// Ten balls are dropped from a horizontal line at the top of the frame. Their
// positions are simulated once, from the clock's zero, and stored. Playback,
// pause, reverse, reset, and the time slider only move `clock`, then the frame
// looks up where the balls were at that time. A ball collides with the frame
// and with the parts of the drawing the pen has already revealed.

const BALL_COUNT = 10;
// Narrow enough that a ball, plus a little air on each side, fits in one bin.
const BALL_R = 3.2;
const HALF = 500; // world coordinates run from -500 to 500
const BIN_COUNT = 50;
const BIN_WIDTH = (HALF * 2) / BIN_COUNT;
const BIN_TOP = 270;
const PEG_R = 1.35;
// Twice the previous gaps, so the board has about a quarter as many pegs.
const PEG_COL_GAP = 40;
const PEG_ROW_GAP = 60;
// A ball only scores once it has essentially stopped.
const SETTLED_SPEED = 4;
// World units per second squared. Positive y is down. 1600 carries a ball
// across the 1000-unit frame in about a second.
const GRAVITY = 1600;
const PHYS_DT = 1 / 90;
const MAX_FALL_SECONDS = 24;
// A collision keeps 95% of the momentum along the contact normal.
const RESTITUTION = 0.95;
// 75% less friction than the previous 0.35.
const FRICTION = 0.35 * 0.25;
// Sideways launch speed, in world units per second. Every ball gets one so the
// fall is an arc, and the speed is large enough that the path is not vertical.
const LAUNCH_MIN = 40;
const LAUNCH_MAX = 110;
const SLEEP_SPEED = 16;
const CELL = 40;

function rollBallColors() {
  ballColors = [];
  for (let i = 0; i < BALL_COUNT; i++) {
    const hue = Math.floor(Math.random() * 360);
    ballColors.push(`hsl(${hue}, 72%, 60%)`);
  }
}

function rollLaunch() {
  launchVx = [];
  for (let i = 0; i < BALL_COUNT; i++) {
    const mag = LAUNCH_MIN + Math.random() * (LAUNCH_MAX - LAUNCH_MIN);
    launchVx.push(Math.random() < 0.5 ? -mag : mag);
  }
}

// Replace the stored fall with a new simulation of the current drawing. The
// launch speeds stay as they are, so the shape slider does not reroll them.
function applySimulation(paths) {
  const pathEnd = drawingEndClock(paths);
  currentBoard = plinkoBoard(paths);
  const sim = simulateFall(paths);
  const endClock = Math.max(Number.isFinite(pathEnd) ? pathEnd : 0, sim.endTenths);
  drawing.paths = paths;
  drawing.endClock = endClock;
  drawing.samples = sim.samples;
  drawing.finalScore = sim.finalScore;
  drawing.sampleDt = sim.dt;
  if (clock > endClock) clock = endClock;
}

function drawBalls() {
  const samples = drawing.samples;
  if (!samples || samples.length === 0) return;
  if (ballColors.length !== BALL_COUNT) rollBallColors();
  const seconds = clock / TENTHS_PER_SECOND;
  const f = seconds / drawing.sampleDt;
  const i = clamp(Math.floor(f), 0, samples.length - 1);
  const j = Math.min(samples.length - 1, i + 1);
  const u = i === j ? 0 : f - i;
  const a = samples[i];
  const b = samples[j];
  for (let n = 0; n < BALL_COUNT; n++) {
    const x = a[n * 2] + (b[n * 2] - a[n * 2]) * u;
    const y = a[n * 2 + 1] + (b[n * 2 + 1] - a[n * 2 + 1]) * u;
    ctx.beginPath();
    ctx.arc(x, y, BALL_R, 0, Math.PI * 2);
    ctx.fillStyle = ballColors[n];
    ctx.fill();
    ctx.lineWidth = 0.6;
    ctx.strokeStyle = "rgba(8, 8, 16, 0.55)";
    ctx.stroke();
  }
}

// Every stroke of the drawing, with the clock time (in tenths of a second) at
// which the pen first reaches it. Sorted by that time so the simulation can
// turn obstacles on as they are drawn.
function collectSegments(paths) {
  const segs = [];
  for (const p of paths) {
    const pts = p.pts;
    const count = pts.length / 2;
    if (count < 2) continue;
    const pieces = count - 1;
    const radius = Math.max(0.75, p.thickness / 2);
    const duration = p.end - p.start;
    for (let i = 0; i < pieces; i++) {
      const appear = duration <= 0 ? p.start : p.start + duration * (i / pieces);
      segs.push({
        ax: pts[2 * i],
        ay: pts[2 * i + 1],
        bx: pts[2 * i + 2],
        by: pts[2 * i + 3],
        r: radius,
        appear,
      });
    }
  }
  segs.sort((p, q) => p.appear - q.appear);
  return segs;
}

let currentBoard = null;

// Pegs in staggered rows, and a divider between every bin. Rebuilt with the
// drawing, because pegs are left out of the area the drawing occupies. The
// score label is not part of this geometry, so balls never bounce off it.
function plinkoBoard(paths) {
  const pegs = [];
  const clear = drawingBounds(paths);
  for (let y = -340, row = 0; y < BIN_TOP - PEG_ROW_GAP; y += PEG_ROW_GAP, row++) {
    const offset = row % 2 === 0 ? 0 : PEG_COL_GAP / 2;
    for (
      let x = -HALF + PEG_COL_GAP / 2 + offset;
      x < HALF - PEG_COL_GAP / 2;
      x += PEG_COL_GAP
    ) {
      if (clear && x >= clear.minX && x <= clear.maxX && y >= clear.minY && y <= clear.maxY) {
        continue;
      }
      pegs.push({ x, y, r: PEG_R });
    }
  }
  const walls = [];
  for (let i = 1; i < BIN_COUNT; i++) {
    const x = -HALF + i * BIN_WIDTH;
    walls.push({ ax: x, ay: BIN_TOP, bx: x, by: HALF, r: 0.55 });
  }
  const grid = buildGrid(walls);
  addPegs(grid, pegs);
  return { pegs, grid };
}

// The rectangle the current drawing occupies, padded so pegs do not sit on
// the strokes. Null when nothing is drawn.
function drawingBounds(paths) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of paths) {
    const pts = p.pts;
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i];
      const y = pts[i + 1];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (minX === Infinity) return null;
  const pad = 16;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

function addPegs(map, pegs) {
  const pad = BALL_R;
  for (let i = 0; i < pegs.length; i++) {
    const p = pegs[i];
    const x0 = Math.floor((p.x - p.r - pad) / CELL);
    const x1 = Math.floor((p.x + p.r + pad) / CELL);
    const y0 = Math.floor((p.y - p.r - pad) / CELL);
    const y1 = Math.floor((p.y + p.r + pad) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = x + y * 4096;
        let bucket = map.get(key);
        if (!bucket) map.set(key, (bucket = []));
        bucket.push(p);
      }
    }
  }
}

function drawBoard() {
  const board = currentBoard;
  if (!board) return;
  ctx.strokeStyle = "rgba(232, 216, 176, 0.45)";
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  for (let i = 1; i < BIN_COUNT; i++) {
    const x = -HALF + i * BIN_WIDTH;
    ctx.moveTo(x, BIN_TOP);
    ctx.lineTo(x, HALF);
  }
  ctx.moveTo(-HALF, BIN_TOP);
  ctx.lineTo(HALF, BIN_TOP);
  ctx.stroke();
  ctx.fillStyle = "#c792ea";
  for (let i = 0; i < board.pegs.length; i++) {
    const p = board.pegs[i];
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.font = "22px ui-monospace, monospace";
  ctx.fillStyle = "rgba(243, 230, 200, 0.85)";
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  for (const n of [1, 25, 50]) {
    ctx.fillText(String(n), -HALF + (n - 0.5) * BIN_WIDTH, BIN_TOP - 4);
  }
}

function scoreOf(balls) {
  let total = 0;
  for (let i = 0; i < balls.length; i++) total += binPoints(balls[i]);
  return total;
}

// Points for a ball that has stopped inside a slot. 0 while it is still moving
// or any part of it is still above the bins. The left slot is worth 1 and the
// right slot is worth BIN_COUNT.
function binPoints(b) {
  if (b.vx * b.vx + b.vy * b.vy > SETTLED_SPEED * SETTLED_SPEED) return 0;
  if (b.y < BIN_TOP + BALL_R) return 0;
  let index = Math.floor((b.x + HALF) / BIN_WIDTH);
  if (index < 0) index = 0;
  else if (index >= BIN_COUNT) index = BIN_COUNT - 1;
  return index + 1;
}

function simulateFall(paths) {
  const segs = collectSegments(paths);
  const balls = [];
  const left = -HALF + BALL_R;
  const right = HALF - BALL_R;
  for (let i = 0; i < BALL_COUNT; i++) {
    balls.push({
      x: left + ((right - left) * (i + 0.5)) / BALL_COUNT,
      y: -HALF + BALL_R + 0.5,
      vx: launchVx[i],
      vy: 0,
    });
  }
  const samples = [];
  const board = currentBoard;
  let active = [];
  let grid = buildGrid(active);
  let nextSeg = 0;
  let asleepFor = 0;
  let steps = 0;
  let finalScore = 0;
  const maxSteps = Math.ceil(MAX_FALL_SECONDS / PHYS_DT);
  while (steps < maxSteps) {
    samples.push(packBalls(balls));
    const tenths = steps * PHYS_DT * TENTHS_PER_SECOND;
    let grew = false;
    while (nextSeg < segs.length && segs[nextSeg].appear <= tenths) {
      active.push(segs[nextSeg]);
      nextSeg += 1;
      grew = true;
    }
    if (grew) grid = buildGrid(active);
    integrate(balls, grid, board.grid, PHYS_DT);
    steps += 1;
    if (allAtRest(balls)) {
      asleepFor += PHYS_DT;
      if (asleepFor >= 0.45) {
        finalScore = scoreOf(balls);
        break;
      }
    } else {
      asleepFor = 0;
    }
  }
  samples.push(packBalls(balls));
  if (finalScore === 0 && allAtRest(balls)) finalScore = scoreOf(balls);
  return {
    samples,
    finalScore,
    dt: PHYS_DT,
    endTenths: (samples.length - 1) * PHYS_DT * TENTHS_PER_SECOND,
  };
}

function packBalls(balls) {
  const flat = new Float64Array(BALL_COUNT * 2);
  for (let i = 0; i < BALL_COUNT; i++) {
    flat[i * 2] = balls[i].x;
    flat[i * 2 + 1] = balls[i].y;
  }
  return flat;
}

function allAtRest(balls) {
  for (let i = 0; i < balls.length; i++) {
    if (!balls[i].settled) return false;
  }
  return true;
}

function settle(b) {
  b.vx = 0;
  b.vy = 0;
  b.settled = true;
  b.restX = b.x;
  b.restY = b.y;
}

function holdSettled(b) {
  if (!b.settled) return;
  b.x = b.restX;
  b.y = b.restY;
  b.vx = 0;
  b.vy = 0;
}

function integrate(balls, grid, boardGrid, dt) {
  let maxSpeed = 0;
  for (let i = 0; i < balls.length; i++) {
    const s = Math.hypot(balls[i].vx, balls[i].vy);
    if (s > maxSpeed) maxSpeed = s;
  }
  // Keep each substep shorter than a peg, so a fast ball cannot skip one.
  const sub = Math.max(1, Math.ceil((maxSpeed * dt) / PEG_R));
  const h = dt / sub;
  for (let s = 0; s < sub; s++) {
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.settled) continue;
      b.contact = false;
      b.vy += GRAVITY * h;
      b.x += b.vx * h;
      b.y += b.vy * h;
    }
    for (let iter = 0; iter < 4; iter++) {
      for (let i = 0; i < balls.length; i++) {
        if (balls[i].settled) continue;
        resolveWalls(balls[i]);
        collideDrawn(balls[i], grid);
        collideDrawn(balls[i], boardGrid);
      }
      collideBalls(balls);
    }
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.settled) {
        holdSettled(b);
        continue;
      }
      const slow = b.vx * b.vx + b.vy * b.vy < SLEEP_SPEED * SLEEP_SPEED;
      if (!slow) continue;
      // Inside a slot, stop for good. Above the slots, a ball resting on a peg
      // gets a few nudges so it keeps falling; after that it is allowed to stop.
      if (b.y >= BIN_TOP + BALL_R) {
        settle(b);
      } else if (b.contact && (b.nudges || 0) < 8) {
        b.vy += 30;
        b.nudges = (b.nudges || 0) + 1;
      } else if (b.contact) {
        settle(b);
      }
    }
  }
}

function resolveWalls(b) {
  const lo = -HALF + BALL_R;
  const hi = HALF - BALL_R;
  if (b.x < lo) {
    b.x = lo;
    b.contact = true;
    if (b.vx < 0) bounceAxis(b, "vx", "vy");
  } else if (b.x > hi) {
    b.x = hi;
    b.contact = true;
    if (b.vx > 0) bounceAxis(b, "vx", "vy");
  }
  if (b.y < lo) {
    b.y = lo;
    b.contact = true;
    if (b.vy < 0) bounceAxis(b, "vy", "vx");
  } else if (b.y > hi) {
    b.y = hi;
    b.contact = true;
    if (b.vy > 0) bounceAxis(b, "vy", "vx");
    // The floor scrubs off sideways speed so the pile can stop. 0.975 removes
    // one quarter as much speed per step as the previous 0.9.
    if (Math.abs(b.vy) < 40) b.vx *= 0.975;
  }
}

function bounceAxis(b, normal, tangent) {
  b[normal] = -b[normal] * RESTITUTION;
  b[tangent] *= 1 - FRICTION;
}

// Segments are stored in every grid cell they touch, expanded by a ball radius,
// so a ball only tests the lines in its own cell.
function buildGrid(segs) {
  const map = new Map();
  const pad = BALL_R + 8;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const x0 = Math.floor((Math.min(s.ax, s.bx) - pad) / CELL);
    const x1 = Math.floor((Math.max(s.ax, s.bx) + pad) / CELL);
    const y0 = Math.floor((Math.min(s.ay, s.by) - pad) / CELL);
    const y1 = Math.floor((Math.max(s.ay, s.by) + pad) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = x + y * 4096;
        let bucket = map.get(key);
        if (!bucket) map.set(key, (bucket = []));
        bucket.push(s);
      }
    }
  }
  return map;
}

function collideDrawn(b, grid) {
  const key = Math.floor(b.x / CELL) + Math.floor(b.y / CELL) * 4096;
  const bucket = grid.get(key);
  if (!bucket) return;
  for (let i = 0; i < bucket.length; i++) {
    const item = bucket[i];
    if (item.ax === undefined) collidePeg(b, item);
    else collideSegment(b, item);
  }
}

function collidePeg(b, peg) {
  let nx = b.x - peg.x;
  let ny = b.y - peg.y;
  let dist = Math.hypot(nx, ny);
  const min = BALL_R + peg.r;
  if (dist >= min) return;
  if (dist < 1e-6) {
    nx = 0;
    ny = -1;
    dist = 0;
  } else {
    nx /= dist;
    ny /= dist;
  }
  const pen = min - dist;
  b.x += nx * pen;
  b.y += ny * pen;
  b.contact = true;
  const vn = b.vx * nx + b.vy * ny;
  if (vn < 0) {
    b.vx -= (1 + RESTITUTION) * vn * nx;
    b.vy -= (1 + RESTITUTION) * vn * ny;
  }
}

function collideSegment(b, s) {
  const abx = s.bx - s.ax;
  const aby = s.by - s.ay;
  const apx = b.x - s.ax;
  const apy = b.y - s.ay;
  const ab2 = abx * abx + aby * aby;
  let t = ab2 < 1e-8 ? 0 : (apx * abx + apy * aby) / ab2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = s.ax + abx * t;
  const cy = s.ay + aby * t;
  let nx = b.x - cx;
  let ny = b.y - cy;
  let dist = Math.hypot(nx, ny);
  const min = BALL_R + s.r;
  if (dist >= min) return;
  if (dist < 1e-6) {
    const len = Math.hypot(abx, aby) || 1;
    nx = -aby / len;
    ny = abx / len;
    dist = 0;
  } else {
    nx /= dist;
    ny /= dist;
  }
  const pen = min - dist;
  b.x += nx * pen;
  b.y += ny * pen;
  b.contact = true;
  const vn = b.vx * nx + b.vy * ny;
  if (vn < 0) {
    b.vx -= (1 + RESTITUTION) * vn * nx;
    b.vy -= (1 + RESTITUTION) * vn * ny;
    const tx = -ny;
    const ty = nx;
    const vt = b.vx * tx + b.vy * ty;
    const take = Math.min(Math.abs(vt), FRICTION * (pen + Math.abs(vn)));
    const sign = vt < 0 ? -1 : 1;
    b.vx -= sign * take * tx;
    b.vy -= sign * take * ty;
  }
}

function collideBalls(balls) {
  const min = BALL_R * 2;
  for (let i = 0; i < balls.length; i++) {
    for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i];
      const b = balls[j];
      if (a.settled && b.settled) continue;
      let nx = b.x - a.x;
      let ny = b.y - a.y;
      let dist = Math.hypot(nx, ny);
      if (dist >= min) continue;
      if (dist < 1e-6) {
        nx = 1;
        ny = 0;
        dist = 0;
      } else {
        nx /= dist;
        ny /= dist;
      }
      const pen = min - dist;
      if (a.settled) {
        b.x += nx * pen;
        b.y += ny * pen;
        b.contact = true;
        const vn = b.vx * nx + b.vy * ny;
        if (vn < 0) {
          b.vx -= (1 + RESTITUTION) * vn * nx;
          b.vy -= (1 + RESTITUTION) * vn * ny;
        }
      } else if (b.settled) {
        a.x -= nx * pen;
        a.y -= ny * pen;
        a.contact = true;
        const vn = a.vx * nx + a.vy * ny;
        if (vn > 0) {
          a.vx -= (1 + RESTITUTION) * vn * nx;
          a.vy -= (1 + RESTITUTION) * vn * ny;
        }
      } else {
        a.x -= nx * pen * 0.5;
        a.y -= ny * pen * 0.5;
        b.x += nx * pen * 0.5;
        b.y += ny * pen * 0.5;
        a.contact = true;
        b.contact = true;
        const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (rv < 0) {
          const impulse = (-(1 + RESTITUTION) * rv) / 2;
          a.vx -= impulse * nx;
          a.vy -= impulse * ny;
          b.vx += impulse * nx;
          b.vy += impulse * ny;
        }
      }
    }
  }
}

