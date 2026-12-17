/**
 * Studio "Parts" tab: make moving parts from a selection — car doors,
 * bonnet, boot, house doors, drawers, bottle caps, can lids, a reclining
 * couch — and wire them to hotspots in the viewer. CPU only, no AI.
 */
import * as THREE from 'three';
import { PartAnimator, normalizeParts, suggestHinge, cellsFromIndices, MAX_SOUND_BYTES, fitPanelHinge, guessSceneUp } from './part-animator.js';
import './part-effects.js';   // sounds and mist for parts
import { regionFromPoints } from './food-pick.js';
import { toPartCurve } from './motion-recorder.js';
import { framesFromVideo, learnOpening, loadFeels, saveFeel, soundFromVideo } from './video-motion.js';
import { KITS, kitHotspot } from './product-kits.js';
import { mountSkeletonTeach } from './skeleton-teach.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Ready-made starting points; everything stays editable.
const KINDS = {
  part:     { label: '🧩 Any part (choose how it moves next)', name: 'Part', type: 'hinge', side: 'front', angle: 60, ease: 'ease-in-out', duration: 1.0 },
  carDoor:  { label: 'Car door',        name: 'Driver door', type: 'hinge', side: 'front', angle: 62, ease: 'spring', duration: 1.3 },
  bonnet:   { label: 'Bonnet / hood',   name: 'Bonnet',      type: 'hinge', side: 'back', axisKey: 'x', angle: -55, ease: 'ease-in-out', duration: 1.6 },
  boot:     { label: 'Boot / trunk',    name: 'Boot',        type: 'hinge', side: 'top', axisKey: 'x', angle: 60, ease: 'ease-in-out', duration: 1.6 },
  houseDoor:{ label: 'House door',      name: 'Front door',  type: 'hinge', side: 'left', angle: -95, ease: 'ease-in-out', duration: 1.8 },
  drawer:   { label: 'Drawer',          name: 'Drawer',      type: 'slide', axisKey: 'z', distanceFrac: 0.8, ease: 'ease-out', duration: 0.9 },
  cap:      { label: 'Bottle cap',      name: 'Cap',         type: 'twist', side: 'center', axisKey: 'y', angle: -540, liftFrac: 1.6, ease: 'ease-in-out', duration: 1.6 },
  canLid:   { label: 'Can ring / lid',  name: 'Ring pull',   type: 'hinge', side: 'back', axisKey: 'x', angle: -75, ease: 'spring', duration: 0.8 },
  recline:  { label: 'Recliner back',   name: 'Backrest',    type: 'hinge', side: 'bottom', axisKey: 'x', angle: -28, ease: 'ease-in-out', duration: 2.2 },
  binLid:   { label: 'Bin lid (flips up)', name: 'Bin lid',    type: 'hinge', side: 'back', axisKey: 'x', angle: -105, ease: 'spring', duration: 1.1 },
  boxLid:   { label: 'Box / chest lid',  name: 'Lid',          type: 'hinge', side: 'back', axisKey: 'x', angle: -100, ease: 'ease-in-out', duration: 1.6 },
  potLid:   { label: 'Pot / pan lid (lifts off)', name: 'Pot lid', type: 'lift', side: 'center', axisKey: 'y', angle: 14, liftSpanFrac: 0.45, ease: 'ease-out', duration: 1.0 },
  jarLid:   { label: 'Jar / tub lid (unscrews)', name: 'Jar lid', type: 'twist', side: 'center', axisKey: 'y', angle: -360, liftFrac: 1.4, ease: 'ease-in-out', duration: 1.4 },
  laptop:   { label: 'Laptop / case lid', name: 'Screen',      type: 'hinge', side: 'back', axisKey: 'x', angle: -110, ease: 'ease-in-out', duration: 1.8 },
  toiletLid:{ label: 'Toilet / seat lid', name: 'Seat lid',    type: 'hinge', side: 'back', axisKey: 'x', angle: -95, ease: 'ease-out', duration: 1.2 },
  ovenDoor: { label: 'Oven / dishwasher door (drops down)', name: 'Oven door', type: 'hinge', side: 'bottom', axisKey: 'x', angle: 85, ease: 'ease-in-out', duration: 1.4 },
  cupboard: { label: 'Cupboard / wardrobe door', name: 'Cupboard door', type: 'hinge', side: 'left', angle: -100, ease: 'ease-in-out', duration: 1.3 },
  fridge:   { label: 'Fridge door',      name: 'Fridge door',  type: 'hinge', side: 'left', angle: -110, ease: 'spring', duration: 1.5 },
  sliding:  { label: 'Sliding door / panel', name: 'Sliding door', type: 'slide', axisKey: 'x', distanceFrac: 0.9, ease: 'ease-in-out', duration: 1.4 },
  // perfume & aerosols: the cap comes off, then a press sprays mist
  perfumeCap: { label: '🧴 Perfume cap (lifts off)', name: 'Perfume cap', type: 'lift', side: 'center', axisKey: 'y', angle: 6, liftSpanFrac: 0.9, ease: 'ease-out', duration: 0.9, group: 'Perfume', order: 1, sound: 'click' },
  perfumeNozzle: { label: '🧴 Perfume nozzle (press → mist)', name: 'Spray nozzle', type: 'slide', axisKey: 'y', distanceFrac: -0.25, ease: 'ease-out', duration: 0.18, group: 'Perfume', order: 2, sound: 'spray', springBack: true, mist: true },
  // snacks & drinks: tear it open and take one; crack the can (fizz); twist the soda cap (fizz)
  snackTear: { label: '🥨 Snack bag top (tears open)', name: 'Bag top', type: 'hinge', side: 'left', axisKey: 'z', angle: -150, ease: 'ease-out', duration: 0.9, sound: 'zip' },
  snackPiece: { label: '🥨 Chip / sweet (taken out)', name: 'Chip', type: 'pick', food: { utensil: 'none', hold: 'top', lift: 1.5, dist: 0.25, angle: 18, droop: 0.02, stretch: 0, zone: 0 }, ease: 'ease-in-out', duration: 1.6 },
  canRing:  { label: '🥤 Can ring pull (crack + fizz)', name: 'Ring pull', type: 'hinge', side: 'back', axisKey: 'x', angle: -75, ease: 'spring', duration: 0.6, sound: 'click', mist: { dir: 'up', color: '#ffffff', amount: 0.45, spread: 12 } },
  lace: { label: '🧵 Lace / cable / strap (bends, swings)', name: 'Lace', type: 'bend', angle: 70, ease: 'ease-in-out', duration: 1.2, sway: 0.9 },
  tail: { label: '🐾 Tail / hose / hair (curls up)', name: 'Curl', type: 'bend', angle: 120, ease: 'ease-in-out', duration: 1.4 },
  propeller: { label: '🚁 Propeller / fan (spins while on)', name: 'Propeller', type: 'twist', side: 'center', axisKey: 'y', angle: 360, liftFrac: 0, ease: 'linear', duration: 1, sound: 'whoosh', spin: 420 },
  bottleCap: { label: '🍾 Fizzy bottle cap (twist + fizz)', name: 'Bottle cap', type: 'twist', side: 'center', axisKey: 'y', angle: -720, liftFrac: 1.3, ease: 'ease-in-out', duration: 1.4, sound: 'whoosh', mist: { dir: 'up', color: '#ffffff', amount: 0.4, spread: 14 } },
  // beauty: lipstick cap off, bullet twists up; compact flips open; pump squirts
  lipstickCap: { label: '💄 Lipstick cap (pulls off)', name: 'Lipstick cap', type: 'lift', side: 'center', axisKey: 'y', angle: 0, liftSpanFrac: 1.1, ease: 'ease-out', duration: 0.8, sound: 'click' },
  lipstickBullet: { label: '💄 Lipstick (twists up)', name: 'Lipstick', type: 'twist', side: 'center', axisKey: 'y', angle: -270, liftFrac: 0.45, ease: 'ease-in-out', duration: 1.5 },
  compactLid: { label: '🪞 Compact / case lid', name: 'Compact lid', type: 'hinge', side: 'back', axisKey: 'x', angle: -110, ease: 'spring', duration: 1.0, sound: 'click' },
  pumpHead: { label: '🧴 Pump head (press → squirt)', name: 'Pump', type: 'slide', axisKey: 'y', distanceFrac: -0.3, ease: 'ease-out', duration: 0.25, sound: 'click', springBack: true, mist: { dir: 'view', color: '#fff6e8', amount: 0.3, spread: 7 } },
  // games: visitors pick it up, carry it, throw it; it falls and lands on things
  grabbable: { label: '🎮 Can be picked up (games)', name: 'Object', type: 'grab', ease: 'ease-out', duration: 0.6 },
  button:   { label: 'Button / switch (press)', name: 'Button', type: 'slide', axisKey: 'y', distanceFrac: -0.2, ease: 'ease-out', duration: 0.15, sound: 'click', springBack: true },
  // suitcase: zip pull runs round the seam, clasps click, then the lid swings up
  zipPull:  { label: '🧳 Suitcase zip pull (runs round the seam)', name: 'Zip pull', type: 'path', ease: 'ease-in-out', duration: 1.8, group: 'Suitcase', order: 1, sound: 'zip', autoPath: true },
  clasp:    { label: '🧳 Suitcase clasp / latch (clicks open)', name: 'Clasp', type: 'hinge', side: 'top', axisKey: 'x', angle: -45, ease: 'spring', duration: 0.3, group: 'Suitcase', order: 2, sound: 'click' },
  caseLid:  { label: '🧳 Suitcase lid (opens last)', name: 'Suitcase lid', type: 'hinge', side: 'back', axisKey: 'x', angle: -95, ease: 'ease-in-out', duration: 1.6, group: 'Suitcase', order: 3, sound: 'whoosh' },
  // food that reacts when picked up (select the piece: a slice, a bite, a dumpling)
  pizza:    { label: '🍕 Pizza slice (cheese pull)', name: 'Pizza slice', type: 'pick', food: { utensil: 'none', hold: 'crust', lift: 0.55, dist: 0.45, angle: 10, droop: 0.4, stretch: 0.95, zone: 0.2 }, ease: 'ease-in-out', duration: 2.2 },
  pie:      { label: '🥧 Pie / cake / lasagne slice (server)', name: 'Pie slice', type: 'pick', food: { utensil: 'server', hold: 'bottom', lift: 0.5, dist: 0.5, angle: 4, droop: 0.05, stretch: 0.45, zone: 0.12 }, ease: 'ease-in-out', duration: 2.4 },
  chop:     { label: '🥢 With chopsticks (meat, sushi, dumpling)', name: 'Bite', type: 'pick', food: { utensil: 'chopsticks', hold: 'top', lift: 1.1, dist: 0.25, angle: 14, droop: 0.12, stretch: 0.2, zone: 0.08 }, ease: 'ease-in-out', duration: 1.8 },
  noodles:  { label: '🍜 Noodles / salad with chopsticks', name: 'Noodles', type: 'pick', food: { utensil: 'chopsticks', hold: 'top', lift: 1.3, dist: 0.15, angle: 6, droop: 0.9, stretch: 0.6, zone: 0.12 }, ease: 'ease-in-out', duration: 2.2 },
  // wrappers, bags, buckets and boxes: open it, then take what's inside
  wrapEnd:  { label: '🍬 Sweet wrapper twisted end (untwists)', name: 'Wrapper end', type: 'twist', side: 'center', axisKey: 'x', angle: 540, liftFrac: 0, ease: 'ease-out', duration: 0.8, sound: 'click' },
  wrapPeel: { label: '🍬 Wrapper / foil flap (peels open)', name: 'Wrapper', type: 'bend', angle: 150, ease: 'ease-out', duration: 1.0, sound: 'zip' },
  sleeve:   { label: '🍫 Gum / bar sleeve (slides off)', name: 'Sleeve', type: 'slide', axisKey: 'x', distanceFrac: 1.15, ease: 'ease-in-out', duration: 0.9, sound: 'whoosh' },
  bagFlap:  { label: '🛍️ Bag / pouch top (opens)', name: 'Bag top', type: 'hinge', side: 'back', axisKey: 'x', angle: -120, ease: 'ease-out', duration: 0.9, sound: 'zip' },
  tubLid:   { label: '🍗 Bucket / tub lid (lifts off)', name: 'Lid', type: 'lift', side: 'center', axisKey: 'y', angle: 18, liftSpanFrac: 0.8, ease: 'ease-out', duration: 1.0, sound: 'whoosh' },
  piece:    { label: '🍗 Food piece (picked up by hand)', name: 'Piece', type: 'pick', food: { utensil: 'none', hold: 'top', lift: 1.4, dist: 0.3, angle: 16, droop: 0.06, stretch: 0.1, zone: 0.06 }, ease: 'ease-in-out', duration: 1.7 },
  item:     { label: '🎁 Item inside (comes out)', name: 'Item', type: 'lift', side: 'center', axisKey: 'y', angle: 8, liftSpanFrac: 1.3, ease: 'spring', duration: 1.2, sound: 'whoosh' },
  fork:     { label: '🍴 On a fork (steak, salad, cake)', name: 'Fork bite', type: 'pick', food: { utensil: 'fork', hold: 'top', lift: 1.0, dist: 0.3, angle: 10, droop: 0.06, stretch: 0.15, zone: 0.06 }, ease: 'ease-in-out', duration: 1.8 },
};
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
// which part kinds get their hinge fitted to the scanned panel, and how
const PANEL_FIT = { carDoor: 'door', houseDoor: 'door', fridge: 'door', cupboard: 'door', boot: 'hatch', bonnet: 'bonnet',
  boxLid: 'lid', binLid: 'lid', caseLid: 'lid', laptop: 'lid', toiletLid: 'lid', compactLid: 'lid' };

export function mountPartsPanel(container, { onStatus } = {}) {
  if (!container) return null;
  container.innerHTML = `
    <div class="section" id="ptKitSec">
      <div class="sec-head"><span class="sec-label">🛍️ Product kit</span><span class="sec-badge">hotspots</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint">Make a product do what it really does. Pick it, then select each piece when asked: every step gets its motion, sound and effect, and a tap-able hotspot on it. Steps play in order (tap Spray and the cap comes off first).</div>
        <div style="display:flex;gap:6px;margin-top:6px"><select id="ptKit" class="ac-select" style="flex:1">${Object.entries(KITS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select><button type="button" class="ac-btn lime" id="ptKitStart">Start</button></div>
        <div id="ptKitRun" style="display:none;margin-top:8px">
          <div id="ptKitSteps" style="font-size:12px;line-height:1.7"></div>
          <div class="hint" id="ptKitAsk" style="margin-top:4px;font-weight:600"></div>
          <div style="display:flex;gap:6px;margin-top:6px">
            <button type="button" class="ac-btn lime" id="ptKitMake" style="flex:2">Make this step</button>
            <button type="button" class="ac-btn" id="ptKitSkip" style="flex:1">Skip</button>
            <button type="button" class="ac-btn" id="ptKitStop" style="flex:1">Done</button>
          </div>
        </div>
        <button type="button" class="ac-btn full" id="ptKitDemo" style="margin-top:6px;display:none">▶ Play the product demo</button>
      </div>
    </div>
    <div class="section" id="ptVidSec">
      <div class="sec-head"><span class="sec-label">🎥 Learn a motion from a video</span><span class="sec-badge">NO AI</span></div>
      <div class="sec-body" style="padding:10px">
        <div id="ptVid">
                    <div class="hint">Film the real thing opening (a car door, a bin lid, a drawer, a flip phone) with the phone held still. Fumoca follows it and copies its real timing, no AI. You don&rsquo;t need a part yet: save it as a feel and use it on any part later.</div>
          <button type="button" class="ac-btn full" id="ptVidPick" style="margin-top:4px">＋ Choose a video</button>
          <input type="file" id="ptVidFile" accept="video/*,.mp4,.mov,.webm" hidden>
          <div id="ptVidStage" style="display:none;margin-top:6px">
            <canvas id="ptVidCanvas" style="width:100%;border-radius:8px;touch-action:none;cursor:crosshair;background:#000"></canvas>
            <div class="hint" id="ptVidHint">Drag a box around the part that moves, as it is at the start.</div>
            <button type="button" class="ac-btn lime full" id="ptVidLearn" disabled>Learn the motion</button>
          </div>
          <div id="ptVidResult" style="display:none;margin-top:6px">
            <canvas id="ptVidGraph" width="300" height="80" style="width:100%;background:#11151a;border-radius:8px"></canvas>
            <div class="hint" id="ptVidInfo"></div>
            <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin:4px 0"><input type="checkbox" id="ptVidSound" checked> Take the sound of that moment from the video too</label>
            <button type="button" class="ac-btn lime full" id="ptVidUse">Use on this part</button>
            <div class="hint" id="ptVidUseHint" style="display:none">Pick or make a part below to use it on, or save it as a feel.</div>
            <div style="display:flex;gap:6px;margin-top:4px"><input id="ptVidName" class="ac-input" placeholder="Name this feel (e.g. Car door)" maxlength="40" style="flex:1;padding:6px 8px"><button type="button" class="ac-btn" id="ptVidSave">Save feel</button></div>
          </div>
          <div id="ptFeelRow" style="display:none;margin-top:6px">
            <div class="ctrl-row"><span class="ctrl-label">Learned feels (use on any part)</span></div>
            <div style="display:flex;gap:6px"><select id="ptFeelSel" class="ac-select" style="flex:1"></select><button type="button" class="ac-btn" id="ptFeelUse">Use</button></div>
          </div>
        </div>
      </div>
    </div>
    <div class="section">
      <div class="sec-head"><span class="sec-label">Moving parts</span><span class="sec-badge">CPU</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint">Select the part in the viewport (lasso / brush), pick what it is, and press <b>Make part</b>. Then link it to a hotspot in the viewer so visitors can open it.</div>
        <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">It is a…</span></div>
        <select id="ptKind" class="ac-select" style="width:100%">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('')}</select>
        <button type="button" class="ac-btn lime full" id="ptMake" style="margin-top:6px">Make part from selection</button>
      </div>
    </div>
    <div class="section" id="ptEditSec" style="display:none">
      <div class="sec-head"><span class="sec-label" id="ptEditTitle">Part</span></div>
      <div class="sec-body" style="padding:10px">
        <input id="ptName" class="ac-input" style="width:100%;padding:6px 8px" maxlength="60">
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Motion</span></div>
        <select id="ptType" class="ac-select" style="width:100%"><option value="hinge">Swing on a hinge</option><option value="slide">Slide</option><option value="twist">Twist off (caps, lids)</option><option value="lift">Lift off (pot lids)</option><option value="pick">Pick up (food)</option><option value="path">Follow a path (zip pull)</option><option value="grab">Can be picked up (games)</option><option value="poses">Through scanned states (Inside tab ⑤)</option><option value="bend">Bend / curl (laces, cables, straps, tails)</option></select>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Hinge / pivot on</span></div>
        <select id="ptSide" class="ac-select" style="width:100%"><option value="fitted">Fitted to the panel (automatic)</option>${['left', 'right', 'front', 'back', 'top', 'bottom', 'center'].map(s => `<option value="${s}">${s[0].toUpperCase() + s.slice(1)} edge</option>`).join('').replace('Center edge', 'Centre')}</select>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Axis</span></div>
        <select id="ptAxis" class="ac-select" style="width:100%"><option value="auto">Automatic</option><option value="x">Left–right (X)</option><option value="y">Up–down (Y)</option><option value="z">Front–back (Z)</option></select>
        <div id="ptAngleRow"><div class="ctrl-row"><span class="ctrl-label">Opens by</span><span class="ctrl-val" id="ptAngleVal"></span></div><input type="range" id="ptAngle" min="-720" max="720" step="1" style="width:100%"></div>
        <div id="ptDistRow"><div class="ctrl-row"><span class="ctrl-label">Slides by</span><span class="ctrl-val" id="ptDistVal"></span></div><input type="range" id="ptDist" min="-1" max="1" step="0.001" style="width:100%"></div>
        <div id="ptLiftRow"><div class="ctrl-row"><span class="ctrl-label">Lifts by</span><span class="ctrl-val" id="ptLiftVal"></span></div><input type="range" id="ptLift" min="0" max="1" step="0.001" style="width:100%"></div>
        <div id="ptFoodRows">
          <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Picked up with</span></div>
          <select id="ptUtensil" class="ac-select" style="width:100%"><option value="none">Nothing shown (by hand)</option><option value="chopsticks">Chopsticks</option><option value="fork">Fork</option><option value="server">Pie / cake server</option></select>
          <div class="ctrl-row"><span class="ctrl-label">Pulls away by</span><span class="ctrl-val" id="ptReachVal"></span></div><input type="range" id="ptReach" min="0" max="1" step="0.001" style="width:100%">
          <div class="ctrl-row"><span class="ctrl-label">Cheese / filling stretch</span><span class="ctrl-val" id="ptStretchVal"></span></div><input type="range" id="ptStretch" min="0" max="1" step="0.01" style="width:100%">
          <div class="ctrl-row"><span class="ctrl-label">Floppiness (droops)</span><span class="ctrl-val" id="ptDroopVal"></span></div><input type="range" id="ptDroop" min="0" max="1.5" step="0.01" style="width:100%">
        </div>
        <div class="ctrl-row"><span class="ctrl-label">Speed</span><span class="ctrl-val" id="ptDurVal"></span></div>
        <input type="range" id="ptDur" min="0.2" max="6" step="0.1" style="width:100%">
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Feel</span></div>
        <select id="ptEase" class="ac-select" style="width:100%"><option value="ease-in-out">Smooth</option><option value="spring">Sprung (little bounce)</option><option value="ease-out">Quick then soft</option><option value="linear">Mechanical</option></select>
        <div id="ptGrabRows" style="display:none;margin-top:6px;padding:8px;border:1px solid #2b313a;border-radius:10px">
          <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-bottom:6px" title="A soft shadow on the table / floor under it that follows it when it's picked up and moved"><input type="checkbox" id="ptShadow"> Soft shadow under it (follows it when moved)</label>
          <div class="ctrl-row"><span class="ctrl-label">🎮 Game goal (optional)</span></div>
          <div class="hint">Where should visitors put it? Select that place (the bin, the shelf, the basket), then press the button. Landing it there scores.</div>
          <div style="display:flex;gap:6px;margin-top:4px"><button type="button" class="ac-btn" id="ptGoalSet" style="flex:2">Goal = current selection</button><button type="button" class="ac-btn" id="ptGoalClear" style="flex:1">No goal</button></div>
          <input id="ptGoalMsg" class="ac-input" placeholder="Message when it's done, e.g. In the bin!" maxlength="80" style="width:100%;padding:6px 8px;margin-top:4px">
          <div class="hint" id="ptGoalInfo"></div>
        </div>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Exploded view: flies out</span></div>
        <select id="ptExDir" class="ac-select" style="width:100%"><option value="auto">Away from the middle (automatic)</option><option value="up">Up</option><option value="down">Down</option><option value="left">Left</option><option value="right">Right</option><option value="front">Front</option><option value="back">Back</option></select>
        <div id="ptPathRows">
          <div class="hint" style="margin-top:6px">The zip pull follows a path. Place outline dots (⬠, O) along the zip, then press “Path = outline dots” — or let Fumoca trace the seam round the case.</div>
          <div style="display:flex;gap:6px;margin-top:4px">
            <button type="button" class="ac-btn" id="ptPathDots" style="flex:1">Path = outline dots</button>
            <button type="button" class="ac-btn" id="ptPathAuto" style="flex:1">Trace the seam</button>
          </div>
          <div class="hint" id="ptPathInfo"></div>
        </div>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Sound</span></div>
        <select id="ptSound" class="ac-select" style="width:100%"><option value="none">No sound</option><option value="click">Click (clasp, latch, button)</option><option value="zip">Zip</option><option value="spray">Spray hiss</option><option value="thunk">Thunk when it shuts</option><option value="whoosh">Whoosh</option></select>
        <div style="margin-top:6px;padding:8px;border:1px dashed rgba(200,255,0,.3);border-radius:8px">
          <div style="display:flex;gap:6px;align-items:center"><span class="ctrl-label" style="flex:1">Your own recording</span><button type="button" class="ac-btn" id="ptSoundUp">＋ Upload</button><input type="file" id="ptSoundFile" accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.webm" hidden></div>
          <div class="hint" id="ptSoundName">Record it yourself and upload it (.mp3 / .wav / .ogg / .m4a, up to 1.5 MB). It replaces the built-in sound and is saved with the asset.</div>
          <div id="ptSoundRows" style="display:none">
            <select id="ptSoundOn" class="ac-select" style="width:100%;margin-top:4px"><option value="open">Plays when it opens</option><option value="close">Plays when it closes</option><option value="both">Plays both ways</option></select>
            <div class="ctrl-row"><span class="ctrl-label">Volume</span><span class="ctrl-val" id="ptSoundVolVal"></span></div><input type="range" id="ptSoundVol" min="0" max="1" step="0.05" style="width:100%">
            <div style="display:flex;gap:6px;margin-top:4px"><button type="button" class="ac-btn" id="ptSoundTry" style="flex:1">▶ Listen</button><button type="button" class="ac-btn" id="ptSoundDel" style="flex:1">Remove</button></div>
          </div>
        </div>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="ptSpring"> Springs back by itself (a press: nozzle, button)</label>
        <div id="ptLoopRow" style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px" title="0 = opens and closes once. Above 0: keeps going while it's on (propellers spin, laces swing)">
          <span id="ptLoopLbl">Keeps moving while on</span><input type="number" id="ptLoop" min="0" max="3000" step="0.1" value="0" style="width:70px;padding:3px;background:var(--surface2);border:1px solid var(--border2);border-radius:6px;color:var(--text)"><span id="ptLoopUnit">per second</span>
        </div>
        <div id="ptDropRows" style="display:none;margin-top:8px;padding:8px;border:1px solid #2b313a;border-radius:10px">
          <div class="ctrl-row"><span class="ctrl-label">💧 Drop it on the table</span></div>
          <div class="hint">The lace falls, hits the table (the scan itself is solid) and curls up on it. Opening plays the drop; closing picks it back up.</div>
          <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" id="ptDropPinned" checked> The tied end stays (still on the shoe)</label>
          <div class="ctrl-row"><span class="ctrl-label">Curls ↔ stiff</span><span class="ctrl-val" id="ptDropStiffVal">25</span></div>
          <input type="range" id="ptDropStiff" min="0" max="100" value="25" style="width:100%">
          <div class="ctrl-row"><span class="ctrl-label">Slides ↔ grips the table</span><span class="ctrl-val" id="ptDropFricVal">70</span></div>
          <input type="range" id="ptDropFric" min="0" max="100" value="70" style="width:100%">
          <div style="display:flex;gap:6px;margin-top:6px"><button type="button" class="ac-btn lime" id="ptDropGo" style="flex:2">💧 Drop it</button><button type="button" class="ac-btn" id="ptDropAgain" style="flex:1" title="Another fall (it lands a little differently each time)">🎲 Another</button><button type="button" class="ac-btn" id="ptDropOff" style="flex:1">Remove</button></div>
          <div class="hint" id="ptDropInfo"></div>
        </div>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px" title="Visitors can't open it until a hotspot unlocks it (car locked, safe, child lock)"><input type="checkbox" id="ptLocked"> Locked — visitors can't open it until a hotspot unlocks it</label>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Effect</span></div>
        <select id="ptEffect" class="ac-select" style="width:100%"><option value="none">None</option><option value="mist">Mist / spray (perfume, aerosol)</option></select>
        <div id="ptMistRows">
          <div class="ctrl-row"><span class="ctrl-label">Mist sprays toward</span></div>
          <select id="ptMistDir" class="ac-select" style="width:100%"><option value="view">Where I'm looking from now</option><option value="front">Front (+Z)</option><option value="back">Back (−Z)</option><option value="left">Left (−X)</option><option value="right">Right (+X)</option><option value="up">Up</option></select>
          <div style="display:flex;gap:6px;align-items:center;margin-top:4px"><span class="ctrl-label" style="flex:1">Mist colour</span><input type="color" id="ptMistColor" value="#e8f1ff"></div>
          <div class="ctrl-row"><span class="ctrl-label">Amount</span><span class="ctrl-val" id="ptMistAmtVal"></span></div><input type="range" id="ptMistAmt" min="0.05" max="1" step="0.05" style="width:100%">
          <div class="ctrl-row"><span class="ctrl-label">Spread</span><span class="ctrl-val" id="ptMistSpreadVal"></span></div><input type="range" id="ptMistSpread" min="4" max="45" step="1" style="width:100%">
          <button type="button" class="ac-btn full" id="ptMistTry" style="margin-top:4px">💨 Try the mist</button>
        </div>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Plays in a sequence</span></div>
        <div style="display:flex;gap:6px"><input id="ptGroup" class="ac-input" placeholder="e.g. Suitcase (blank = on its own)" style="flex:2;padding:6px 8px" maxlength="30"><input id="ptOrder" class="ac-input" type="number" min="0" max="99" title="Order in the sequence" style="flex:1;padding:6px 8px"></div>
        <div class="hint">Parts with the same sequence name play in order when any of them is clicked (zip → clasps → lid), and close in reverse.</div>
        <button type="button" class="ac-btn full" id="ptPlaySeq" style="margin-top:4px">▶ Play the sequence</button>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">On the published page</span></div>
        <select id="ptAuto" class="ac-select" style="width:100%"><option value="none">Opens when clicked (hotspot)</option><option value="once">Opens by itself once</option><option value="loop">Keeps opening and closing</option></select>
        <div id="ptHoldRow"><div class="ctrl-row"><span class="ctrl-label">Pause open / closed</span><span class="ctrl-val" id="ptHoldVal"></span></div><input type="range" id="ptHold" min="0" max="6" step="0.1" style="width:100%"></div>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Try it</span><span class="ctrl-val" id="ptOpenVal">closed</span></div>
        <input type="range" id="ptOpen" min="0" max="1" step="0.01" value="0" style="width:100%">
        <div style="display:flex;gap:6px;align-items:center;margin-top:4px">
          <button type="button" class="ac-btn" id="ptAct" style="flex:1" title="Press, then drag “Try it” to open it the way a real hand would. Press again to stop.">🎬 Act it out</button>
          <button type="button" class="ac-btn" id="ptActClear" style="flex:1;display:none">Use Speed / Feel again</button>
        </div>
        <div class="hint" id="ptActInfo"></div>
        <button type="button" class="ac-btn full" id="ptVidJump" style="margin-top:8px">🎥 Learn this part&rsquo;s motion from a video…</button>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button type="button" class="ac-btn lime" id="ptPlay" style="flex:1">▶ Open / close</button>
          <button type="button" class="ac-btn" id="ptFlip" style="flex:1" title="Swings or slides the wrong way? Reverse it.">⇄ Other way</button>
          <button type="button" class="ac-btn" id="ptDelete" style="flex:1">Delete part</button>
        </div>
        <button type="button" class="ac-btn full" id="ptReselect" style="margin-top:6px" title="Select the part's area again (lasso, box or outline points), then press this">Area = current selection</button>
      </div>
    </div>
    <div class="section">
      <div class="sec-head"><span class="sec-label">Parts in this scan</span></div>
      <div class="sec-body" style="padding:10px" id="ptList"><div class="hint">No parts yet.</div></div>
      <div style="padding:0 10px 10px;display:none" id="ptPlayRow">
        <button type="button" class="ac-btn lime full" id="ptGrabPlay">🎮 Play: pick things up</button>
        <div class="hint" style="margin-top:4px">Press an object in the viewport and drag it; let go (or flick) to drop or throw it. Published pages work like this for visitors.</div>
      </div>
    </div>
    <div class="section" id="ptColorSec">
      <div class="sec-head"><span class="sec-label">🎨 Colour this part</span><span class="sec-badge">KEEPS SHADING</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint" id="ptColHint">Make a part (select the car body, the cap, the sofa…) or pick one in <b>Parts in this scan</b>, then choose its colour. The scan's folds, shadows and shine stay.</div>
        <div id="ptColBody" style="display:none">
          <div class="ctrl-row"><span class="ctrl-label" id="ptColTitle">Colour</span><span class="ctrl-val" id="ptColVal">scanned</span></div>
          <div style="display:flex;gap:6px;align-items:center">
            <input type="color" id="ptColPick" value="#c81e1e" style="width:44px;height:32px;padding:0;border:1px solid #2b313a;border-radius:8px;background:none;cursor:pointer" title="Choose any colour">
            <div id="ptColQuick" style="display:flex;gap:4px;flex-wrap:wrap;flex:1"></div>
          </div>
          <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Strength</span><span class="ctrl-val" id="ptColAmtVal">100%</span></div>
          <input type="range" id="ptColAmt" min="10" max="100" step="5" value="100" style="width:100%">
          <div style="display:flex;gap:6px;margin-top:6px">
            <button type="button" class="ac-btn lime" id="ptColApply" style="flex:1">Apply colour</button>
            <button type="button" class="ac-btn" id="ptColReset" style="flex:1" title="Back to the colour that was scanned">Scanned colour</button>
          </div>
          <div class="ctrl-row" style="margin-top:10px"><span class="ctrl-label">Colour choices for visitors</span></div>
          <div class="hint">Add the colours this product comes in. Visitors switch between them with a hotspot.</div>
          <div style="display:flex;gap:6px;margin-top:4px"><input id="ptColName" class="ac-input" placeholder="Name (e.g. Flame Red)" maxlength="30" style="flex:1;padding:6px 8px"><button type="button" class="ac-btn" id="ptColAdd">＋ Add this colour</button></div>
          <div id="ptColSwatches" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"></div>
          <button type="button" class="ac-btn full" id="ptColHot" style="margin-top:6px">＋ Hotspot with these colour choices</button>
        </div>
      </div>
    </div>
    <div class="section" id="ptExSec">
      <div class="sec-head"><span class="sec-label">💥 Exploded view</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint">Every part you made flies out along its own way, one after another, then comes back together. Make the pieces parts first (sole, upper, laces; lid, screen; bottle, cap, nozzle).</div>
        <div class="ctrl-row"><span class="ctrl-label">Explode</span><span class="ctrl-val" id="ptExVal">0%</span></div>
        <input type="range" id="ptEx" min="0" max="100" value="0" style="width:100%">
        <div class="ctrl-row"><span class="ctrl-label">Spread</span><span class="ctrl-val" id="ptExSpreadVal">1.0×</span></div>
        <input type="range" id="ptExSpread" min="10" max="250" value="100" style="width:100%">
        <div style="display:flex;gap:6px;margin-top:6px">
          <button type="button" class="ac-btn lime" id="ptExPlay" style="flex:1">💥 Explode / assemble</button>
          <button type="button" class="ac-btn" id="ptExHot" style="flex:1">＋ Hotspot for it</button>
        </div>
      </div>
    </div>
    <div class="hint" id="ptStatus" role="status" style="margin:8px 10px"></div>`;

  const q = (s) => container.querySelector(s);
  const status = (m) => { q('#ptStatus').textContent = m; onStatus?.(m); };
  let parts = [], editing = null, animator = null, animMesh = null;
  const sparkMesh = () => (window.FumocaSparkGaussian?.isEnabled?.() ? window.FumocaSparkGaussian.getMesh?.() : null);

  function ensureAnimator() {
    const mesh = sparkMesh();
    if (!mesh) return null;
    if (animator && animMesh === mesh) return animator;
    animator?.dispose?.();
    try { animator = new PartAnimator(THREE, mesh, parts); animMesh = mesh; }
    catch (e) { animator = null; status(e.message); }
    return animator;
  }
  // Studio wrote the splats (an edit, a selection): take new geometry when all
  // parts are closed; otherwise put the open parts back where they are.
  window.addEventListener('fumoca:sparkInPlaceUpdate', () => { if (animator && !animator.refreshGeometry?.()) animator.reapply?.(); });
  const changed = () => {
    window.dispatchEvent(new CustomEvent('fumoca:partsChange', { detail: parts }));
    ensureAnimator()?.setParts(parts);
    renderList();
  };

  function boxSpan(p) { return Math.max(...p.box.max.map((v, i) => v - p.box.min[i])); }

  function selectionBox() {
    // an outline still open (dots placed, not finished): use it
    if (window.FumocaOutline?.points?.() >= 3) window.FumocaOutline.finish();
    const S = window.S;
    if (!S?.selected || !S.positions) return null;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    let n = 0; const indices = [];
    for (let i = 0; i < S.selected.length; i++) {
      if (!S.selected[i] || (S.alive && !S.alive[i])) continue;
      n++; indices.push(i);
      for (let k = 0; k < 3; k++) { const v = S.positions[i * 3 + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
    }
    if (n < 10) return null;
    const pad = Math.max(...max.map((v, i) => v - min[i])) * 0.015;
    return { box: { min: min.map(v => v - pad), max: max.map(v => v + pad) }, n, indices };
  }

  function motionFromKind(kindKey, box) {
    const k = KINDS[kindKey] || KINDS.carDoor;
    if (k.type === 'bend') {
      // along its longest side, fixed at the top end (hanging) or the near end; curls sideways
      const ext = box.max.map((v, i) => v - box.min[i]), li = ext.indexOf(Math.max(...ext));
      const axis = [0, 0, 0]; axis[li] = li === 1 ? -1 : 1;
      const pivot = box.min.map((v, i) => (v + box.max[i]) / 2); pivot[li] = li === 1 ? box.max[1] : box.min[li];
      let bendDir = li === 1 ? [1, 0, 0] : [0, 1, 0];
      if (li === 1 && window.camera) { const c = window.camera.position; const d = [c.x - pivot[0], 0, c.z - pivot[2]], l = Math.hypot(...d) || 1; bendDir = [-d[2] / l, 0, d[0] / l]; }
      return { type: 'bend', pivot, axis, bendDir, length: ext[li], angle: k.angle, duration: k.duration, ease: k.ease, side: 'center', axisKey: 'auto' };
    }
    const h = suggestHinge(box, k.side || 'center');
    const span = Math.max(...box.max.map((v, i) => v - box.min[i]));
    return {
      type: k.type, pivot: h.pivot, axis: k.axisKey ? AXES[k.axisKey] : h.axis,
      angle: k.angle ?? 0, distance: (k.distanceFrac || 0) * span, lift: (k.liftSpanFrac ? k.liftSpanFrac * span : (k.liftFrac || 0) * (box.max[1] - box.min[1])),
      duration: k.duration, ease: k.ease, side: k.side || 'center', axisKey: k.axisKey || 'auto',
    };
  }

  /**
   * A food piece from the selection: its outline (so a wedge stays a wedge),
   * where it is held, which way it is pulled from the rest, and its size.
   */
  function foodFromSelection(f, box) {
    const S = window.S, idx = [];
    for (let i = 0; i < S.selected.length; i++) if (S.selected[i] && (!S.alive || S.alive[i])) idx.push(i);
    const region = regionFromPoints(S.positions, idx);
    const c = [0, 0, 0]; for (const i of idx) for (let k = 0; k < 3; k++) c[k] += S.positions[i * 3 + k] / idx.length;
    // the dish: everything else nearby (centre of all live splats)
    const all = [0, 0, 0]; let n = 0; const st = Math.max(1, Math.floor(S.alive.length / 30000));
    for (let i = 0; i < S.alive.length; i += st) if (S.alive[i]) { for (let k = 0; k < 3; k++) all[k] += S.positions[i * 3 + k]; n++; }
    for (let k = 0; k < 3; k++) all[k] /= n || 1;
    const size = Math.max(box.max[0] - box.min[0], box.max[2] - box.min[2], 1e-4);
    // pull away from the dish; a piece in the middle comes towards the viewer
    let dir = [c[0] - all[0], 0, c[2] - all[2]];
    if (Math.hypot(dir[0], dir[2]) < size * 0.15 && window.camera) dir = [window.camera.position.x - c[0], 0, window.camera.position.z - c[2]];
    const dl = Math.hypot(dir[0], dir[2]) || 1; dir = [dir[0] / dl, 0, dir[2] / dl];
    const top = region.ymax, bottom = region.ymin;
    const pivot = f.hold === 'bottom' ? [c[0], bottom, c[2]]
      : f.hold === 'crust' ? [c[0] + dir[0] * size * 0.4, (top + bottom) / 2, c[2] + dir[2] * size * 0.4]
      : [c[0], top, c[2]];
    return {
      region,
      motion: {
        type: 'pick', pivot, axis: [0, 1, 0], dir, size, bottom,
        lift: f.lift * size, distance: f.dist * size, angle: f.angle, droop: f.droop, stretch: f.stretch, zone: f.zone * size,
        utensil: f.utensil, side: 'center', axisKey: 'auto',
      },
    };
  }

  // How big the whole object is (robust), so a spray carries a believable distance.
  function objectSize() {
    const S = window.S; if (!S?.alive) return 0;
    const st = Math.max(1, Math.floor(S.alive.length / 40000)), xs = [[], [], []];
    for (let i = 0; i < S.alive.length; i += st) if (S.alive[i]) for (let k = 0; k < 3; k++) xs[k].push(S.positions[i * 3 + k]);
    let d = 0; for (let k = 0; k < 3; k++) { xs[k].sort((a, b) => a - b); const e = xs[k][Math.floor(xs[k].length * 0.98)] - xs[k][Math.floor(xs[k].length * 0.02)]; d = Math.max(d, e || 0); }
    return d;
  }
  // A new part's mist (perfume spray, can fizz, lotion squirt): leaves the side it goes out of.
  function mistFrom(b, { dir: dirKey = 'view', color = '#e8f1ff', amount = 0.6, spread = 16 } = {}) {
    const c = b.min.map((v, i) => (v + b.max[i]) / 2), span = Math.max(...b.max.map((v, i) => v - b.min[i]), 1e-4);
    let dir = { front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], up: [0, 1, 0] }[dirKey] || [0, 0, 1];
    if (dirKey === 'view' && window.camera) { dir = [window.camera.position.x - c[0], 0, window.camera.position.z - c[2]]; const l = Math.hypot(dir[0], dir[2]) || 1; dir = [dir[0] / l, 0, dir[2] / l]; }
    const half = b.max.map((v, i) => (v - b.min[i]) / 2);
    const reach = dirKey === 'up' ? Math.max(span * 3, objectSize() * 0.8) : Math.max(span * 4, objectSize() * 2);
    return { type: 'mist', origin: c.map((v, i) => v + dir[i] * half[i]), dir, color, amount, spread, reach, _dirKey: dirKey };
  }
  // Mist leaves the nozzle on the side it sprays from; perfume carries ~2× the bottle.
  function mistFor(part, dirKey) {
    const b = part.box, c = b.min.map((v, i) => (v + b.max[i]) / 2), span = Math.max(...b.max.map((v, i) => v - b.min[i]), 1e-4);
    let dir;
    // same direction as before: keep where it sprays from (only colour / amount / spread change)
    if (part.effect?.type === 'mist' && part.effect._dirKey === dirKey && part.effect.origin && part.effect.dir)
      return { ...part.effect, color: q('#ptMistColor').value, amount: +q('#ptMistAmt').value, spread: +q('#ptMistSpread').value };
    if (dirKey === 'view' && window.camera) {
      dir = [window.camera.position.x - c[0], 0, window.camera.position.z - c[2]];
      const l = Math.hypot(dir[0], dir[2]) || 1; dir = [dir[0] / l, 0, dir[2] / l];
    } else dir = { front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], up: [0, 1, 0] }[dirKey] || part.effect?.dir || [0, 0, 1];
    const half = b.max.map((v, i) => (v - b.min[i]) / 2);
    const origin = c.map((v, i) => v + dir[i] * half[i]);
    return { type: 'mist', origin, dir, color: q('#ptMistColor').value, amount: +q('#ptMistAmt').value, spread: +q('#ptMistSpread').value, reach: Math.max(span * 4, objectSize() * 2), _dirKey: dirKey };
  }
  // The seam of a case: round its outline at the pull's height, starting at the
  // pull and running three sides (a zip-round suitcase), slightly inset.
  function seamPath(part) {
    const S = window.S, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const st = Math.max(1, Math.floor(S.alive.length / 60000)), xs = [[], [], []];
    for (let i = 0; i < S.alive.length; i += st) if (S.alive[i] && !S.layerHidden?.[i]) for (let k = 0; k < 3; k++) xs[k].push(S.positions[i * 3 + k]);
    for (let k = 0; k < 3; k++) { xs[k].sort((a, b) => a - b); lo[k] = xs[k][Math.floor(xs[k].length * 0.02)]; hi[k] = xs[k][Math.floor(xs[k].length * 0.98)]; }
    const ext = hi.map((v, i) => v - lo[i]), thin = ext.indexOf(Math.min(...ext));
    const [a, b] = [0, 1, 2].filter(k => k !== thin);
    const pc = part.box.min.map((v, i) => (v + part.box.max[i]) / 2);
    const inset = Math.min(ext[a], ext[b]) * 0.03;
    const A0 = lo[a] + inset, A1 = hi[a] - inset, B0 = lo[b] + inset, B1 = hi[b] - inset;
    const corners = [[A0, B0], [A1, B0], [A1, B1], [A0, B1]];
    const per = 2 * ((A1 - A0) + (B1 - B0));
    // where on the perimeter the pull is
    const along = (pa, pb) => {
      const d = [Math.abs(pb - B0), Math.abs(pa - A1), Math.abs(pb - B1), Math.abs(pa - A0)], side = d.indexOf(Math.min(...d));
      const L = [A1 - A0, B1 - B0, A1 - A0, B1 - B0];
      const off = [Math.max(0, Math.min(L[0], pa - A0)), Math.max(0, Math.min(L[1], pb - B0)), Math.max(0, Math.min(L[2], A1 - pa)), Math.max(0, Math.min(L[3], B1 - pb))][side];
      return L.slice(0, side).reduce((x, y) => x + y, 0) + off;
    };
    const at = (s) => {
      s = ((s % per) + per) % per;
      const L = [A1 - A0, B1 - B0, A1 - A0, B1 - B0];
      for (let k = 0; k < 4; k++) { if (s <= L[k]) { const p = corners[k], q2 = corners[(k + 1) % 4], f = L[k] ? s / L[k] : 0; return [p[0] + (q2[0] - p[0]) * f, p[1] + (q2[1] - p[1]) * f]; } s -= L[k]; }
      return corners[0];
    };
    const s0 = along(pc[a], pc[b]), pts = [];
    for (let k = 0; k <= 48; k++) {
      const [pa, pb] = at(s0 + per * 0.75 * k / 48), p3 = [0, 0, 0];
      p3[a] = pa; p3[b] = pb; p3[thin] = pc[thin];
      pts.push(p3);
    }
    // start exactly at the pull so it doesn't jump
    const d0 = pts[0].map((v, i) => pc[i] - v);
    return pts.map(p => p.map((v, i) => v + d0[i] * Math.max(0, 1 - pts.indexOf(p) / 4)));
  }

  function edit(id) {
    editing = parts.find(p => p.id === id) || null;
    q('#ptEditSec').style.display = editing ? '' : 'none';
    syncVidUse(); syncColour();
    if (!editing) return;
    const m = editing.motion, span = boxSpan(editing);
    q('#ptEditTitle').textContent = editing.name;
    q('#ptName').value = editing.name;
    q('#ptType').value = m.type; q('#ptSide').value = m.side || 'center'; q('#ptAxis').value = m.axisKey || 'auto';
    q("#ptLocked").checked = !!editing.locked;
    q('#ptShadow').checked = !!editing.shadow;
    q('#ptDropRows').style.display = m.type === 'bend' ? '' : 'none';
    q('#ptDropInfo').textContent = m.rope ? `Dropped: ${m.rope.frames.length} frames, ${(m.rope.frames.length / (m.rope.fps || 30)).toFixed(1)} s. Open to watch it fall, close to pick it up.` : '';
    { const loop = m.type === 'twist' || m.type === 'bend'; q('#ptLoopRow').style.display = loop ? 'flex' : 'none';
      q('#ptLoopLbl').textContent = m.type === 'twist' ? 'Spins while on (0 = no):' : 'Swings while on (0 = no):'; q('#ptLoopUnit').textContent = m.type === 'twist' ? 'turns a minute' : 'swings a second';
      q("#ptLoop").value = m.type === "twist" ? (editing.spin || 0) : (editing.sway || 0); }
    q('#ptAngle').value = m.angle; q('#ptDur').value = m.duration; q('#ptEase').value = m.ease;
    q('#ptDist').min = -2 * span; q('#ptDist').max = 2 * span; q('#ptDist').step = span / 500; q('#ptDist').value = m.distance;
    q('#ptLift').max = 2 * span; q('#ptLift').step = span / 500; q('#ptLift').value = m.lift;
    q('#ptAuto').value = editing.autoplay || 'none'; q('#ptHold').value = editing.hold ?? 1.2;
    q('#ptSound').value = editing.sound || 'none'; q('#ptSpring').checked = !!editing.springBack;
    const sf = editing.soundFile;
    q('#ptSoundRows').style.display = sf ? '' : 'none';
    q('#ptSoundName').textContent = sf ? `🎵 ${sf.name} — replaces the built-in sound` : 'Record it yourself and upload it (.mp3 / .wav / .ogg / .m4a, up to 1.5 MB). It replaces the built-in sound and is saved with the asset.';
    if (sf) { q('#ptSoundOn').value = sf.on || 'open'; q('#ptSoundVol').value = sf.volume ?? 0.9; q('#ptSoundVolVal').textContent = Math.round((sf.volume ?? 0.9) * 100) + '%'; }
    q('#ptGroup').value = editing.group || ''; q('#ptOrder').value = editing.order ?? 0;
    const ef = editing.effect;
    q('#ptEffect').value = ef?.type || 'none';
    q('#ptMistColor').value = ef?.color || '#e8f1ff'; q('#ptMistAmt').value = ef?.amount ?? 0.6; q('#ptMistSpread').value = ef?.spread ?? 16;
    q('#ptMistDir').value = ef?._dirKey || 'view';
    { const d = editing.explode?.dir, names = { up: [0, 1, 0], down: [0, -1, 0], left: [-1, 0, 0], right: [1, 0, 0], front: [0, 0, 1], back: [0, 0, -1] };
      q('#ptExDir').value = d ? (Object.entries(names).find(([, v]) => v.every((x, i) => Math.abs(x - d[i]) < 1e-6))?.[0] || 'auto') : 'auto'; }
    q('#ptGoalMsg').value = editing.goal?.message || '';
    q('#ptGoalInfo').textContent = editing.goal ? '✓ Goal set. Try it with 🎮 Play.' : 'No goal: it can just be picked up and played with.';
    q('#ptPathInfo').textContent = m.type === 'path' ? (m.points?.length >= 2 ? `Path: ${m.points.length} points` : 'No path yet') : '';
    // remember what the hinge controls showed, so only a real change moves the hinge
    editing._shown = { side: q('#ptSide').value, axisKey: q('#ptAxis').value };
    if (m.type === 'pick') {
      const sz = m.size || span;
      q('#ptUtensil').value = m.utensil || 'none';
      q('#ptReach').max = 2 * sz; q('#ptReach').step = sz / 500; q('#ptReach').value = m.distance;
      q('#ptStretch').value = m.stretch ?? 0; q('#ptDroop').value = m.droop ?? 0;
    }
    syncEditLabels(); showActInfo(); renderFeels();
  }

  function syncEditLabels() {
    if (!editing) return;
    const t = q('#ptType').value;
    q('#ptAngleRow').style.display = t === 'slide' ? 'none' : '';
    q('#ptDistRow').style.display = t === 'slide' ? '' : 'none';
    q('#ptLiftRow').style.display = t === 'twist' || t === 'lift' ? '' : 'none';
    q('#ptAngleRow').querySelector('.ctrl-label').textContent = t === 'lift' ? 'Tips by' : t === 'twist' ? 'Turns by' : 'Opens by';
    q('#ptHoldRow').style.display = q('#ptAuto').value === 'loop' ? '' : 'none';
    q('#ptFoodRows').style.display = t === 'pick' ? '' : 'none';
    q('#ptPathRows').style.display = t === 'path' ? '' : 'none';
    if (t === 'path') { q('#ptAngleRow').style.display = 'none'; q('#ptSide').style.display = 'none'; q('#ptAxis').style.display = 'none'; }
    q('#ptMistRows').style.display = q('#ptEffect').value === 'mist' ? '' : 'none';
    q('#ptGrabRows').style.display = t === 'grab' ? '' : 'none';
    if (t === 'grab') { for (const id of ['#ptAngleRow', '#ptDistRow', '#ptLiftRow']) q(id).style.display = 'none'; q('#ptSide').style.display = 'none'; q('#ptAxis').style.display = 'none'; }
    q('#ptMistAmtVal').textContent = Math.round(+q('#ptMistAmt').value * 100) + '%';
    q('#ptMistSpreadVal').textContent = Math.round(+q('#ptMistSpread').value) + '°';
    q('#ptSide').closest('select') && (q('#ptSide').style.display = t === 'pick' ? 'none' : '');
    q('#ptAxis').style.display = t === 'pick' ? 'none' : '';
    if (t === 'pick') {
      q('#ptAngleRow').querySelector('.ctrl-label').textContent = 'Tips by';
      q('#ptLiftRow').style.display = '';
      q('#ptReachVal').textContent = (+q('#ptReach').value).toFixed(3);
      q('#ptStretchVal').textContent = Math.round(+q('#ptStretch').value * 100) + '%';
      q('#ptDroopVal').textContent = Math.round(+q('#ptDroop').value * 100) + '%';
    }
    q('#ptHoldVal').textContent = (+q('#ptHold').value).toFixed(1) + ' s';
    q('#ptAngleVal').textContent = Math.round(+q('#ptAngle').value) + '°';
    q('#ptDistVal').textContent = (+q('#ptDist').value).toFixed(3);
    q('#ptLiftVal').textContent = (+q('#ptLift').value).toFixed(3);
    q('#ptDurVal').textContent = (+q('#ptDur').value).toFixed(1) + ' s';
    const o = +q('#ptOpen').value;
    q('#ptOpenVal').textContent = o < 0.01 ? 'closed' : o > 0.99 ? 'open' : Math.round(o * 100) + '%';
  }

  function readEdit() {
    if (!editing) return;
    const side = q('#ptSide').value, axisKey = q('#ptAxis').value;
    // a measured hinge (from two scans) or one set earlier stays unless the
    // hinge side / axis controls were actually changed
    const hingeChanged = !editing._shown || editing._shown.side !== side || editing._shown.axisKey !== axisKey;
    const h = hingeChanged && side !== 'fitted' ? suggestHinge(editing.box, side) : { pivot: editing.motion.pivot, axis: editing.motion.axis };
    editing._shown = { side, axisKey };
    editing.sound = q('#ptSound').value; editing.springBack = q('#ptSpring').checked;
    editing.locked = q('#ptLocked').checked || undefined;
    { const v = +q('#ptLoop').value || 0, t0 = q('#ptType').value; delete editing.spin; delete editing.sway;
      if (v > 0 && t0 === 'twist') editing.spin = v; if (v > 0 && t0 === 'bend') editing.sway = v; }
    if (editing.soundFile) { editing.soundFile = { ...editing.soundFile, on: q('#ptSoundOn').value, volume: +q('#ptSoundVol').value }; q('#ptSoundVolVal').textContent = Math.round(+q('#ptSoundVol').value * 100) + '%'; }
    editing.group = q('#ptGroup').value.trim().slice(0, 30); editing.order = Math.max(0, Math.min(99, Math.round(+q('#ptOrder').value || 0)));
    editing.effect = q('#ptEffect').value === 'mist' ? mistFor(editing, q('#ptMistDir').value) : undefined;
    editing.name = q('#ptName').value.trim().slice(0, 60) || 'Part';
    editing.autoplay = q('#ptAuto').value; editing.hold = +q('#ptHold').value;
    const t = q('#ptType').value;
    editing.motion = t === 'pick' && editing.motion.type === 'pick'
      ? { ...editing.motion, angle: +q('#ptAngle').value, lift: +q('#ptLift').value, distance: +q('#ptReach').value,
          stretch: +q('#ptStretch').value, droop: +q('#ptDroop').value, utensil: q('#ptUtensil').value,
          duration: +q('#ptDur').value, ease: q('#ptEase').value }
      : {
        ...editing.motion,
        type: t === 'pick' ? 'hinge' : t, side, axisKey, pivot: h.pivot, axis: !hingeChanged ? h.axis : axisKey === 'auto' ? h.axis : AXES[axisKey],
        angle: +q('#ptAngle').value, distance: +q('#ptDist').value, lift: +q('#ptLift').value,
        duration: +q('#ptDur').value, ease: q('#ptEase').value,
      };
    if (t === 'pick' && editing.motion.type !== 'pick') status('To make food, select the piece and pick a food type above, then “Make part”.');
    parts = normalizeParts(parts.map(p => (p.id === editing.id ? editing : p))).map((p) => {
      const src = p.id === editing.id ? editing : parts.find(x => x.id === p.id);
      return { ...p, motion: { ...p.motion, side: src?.motion?.side, axisKey: src?.motion?.axisKey }, ...(src?.effect ? { effect: { ...p.effect, _dirKey: src.effect._dirKey } } : {}) };
    });
    const shown = editing._shown;
    editing = parts.find(p => p.id === editing.id);
    editing._shown = shown;
    q('#ptEditTitle').textContent = editing.name;
    const a = ensureAnimator();
    if (a) { a.setParts(parts); a.set(editing.id, +q('#ptOpen').value); }
  }

  function renderList() {
    { const row = container.querySelector('#ptPlayRow'); if (row) row.style.display = parts.some(p => p.motion.type === 'grab' || p.motion.rope) ? '' : 'none'; }
    if (!parts.length) { q('#ptList').innerHTML = '<div class="hint">No parts yet.</div>'; return; }
    const info = new Map((animator?.list() || []).map(x => [x.id, x]));
    q('#ptList').innerHTML = parts.map(p => `
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px">
        <button type="button" class="ac-btn" data-run="${esc(p.id)}" title="Open / close" style="padding:4px 8px">▶</button>
        <span style="flex:1;font-size:12px">${esc(p.name)} <span style="opacity:.5">· ${esc(p.motion.type)} · ${(info.get(p.id)?.members ?? 0).toLocaleString()} splats</span></span>
        <button type="button" class="ac-btn" data-edit="${esc(p.id)}" style="padding:4px 8px">Edit</button>
      </div>`).join('');
    q('#ptList').querySelectorAll('[data-run]').forEach(b => b.addEventListener('click', () => ensureAnimator()?.run(b.dataset.run, 'toggle', { by: 'studio' })));
    q('#ptList').querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => edit(b.dataset.edit)));
  }

  q('#ptMake').addEventListener('click', async () => {
    if (!sparkMesh()) {
      status('Turning Photoreal (Spark) on — parts move the photoreal splats…');
      if (!(await window.FumocaStudioHooks?.ensureSpark?.())) { status('Photoreal (Spark) could not start on this device — parts need it.'); return; }
      await new Promise(r => setTimeout(r, 600));
    }
    const sel = selectionBox();
    if (!sel) { status('Select the part first (at least a few splats), e.g. with the lasso on the door.'); return; }
    makeFrom(sel, q('#ptKind').value);
  });

  /** A part of a kind from the selection (also used by product kits). Returns the part. */
  function makeFrom(sel, kind, { name: wanted = null, group = null, order = null, quiet = false } = {}) {
    const base = KINDS[kind];
    const baseName = wanted || base.name;
    let name = baseName, k = 2;
    while (parts.some(p => p.name === name)) name = `${baseName} ${k++}`;
    // Exact area (cells hugging the selected splats), so only what you picked moves.
    const cells = base.type === 'pick' ? null : cellsFromIndices(window.S.positions, sel.indices);
    const part = { id: 'part_' + Date.now().toString(36), name, box: sel.box, ...(cells ? { cells } : {}), motion: motionFromKind(kind, sel.box) };
    // doors, boots, bonnets and lids: hinge fitted to the real panel (scans are rarely lined up with the grid)
    const fit = PANEL_FIT[kind];
    if (fit) {
      try {
        const S = window.S, span = Math.max(...sel.box.max.map((v, i) => v - sel.box.min[i]));
        const c0 = sel.box.min.map((v, i) => (v + sel.box.max[i]) / 2), inSel = new Set(sel.indices), mid = [0, 0, 0];
        let m = 0; const st = Math.max(1, Math.floor(S.alive.length / 60000));
        for (let i = 0; i < S.alive.length; i += st) { if (!S.alive[i] || inSel.has(i)) continue; const p = [S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2]]; if (Math.hypot(p[0] - c0[0], p[1] - c0[1], p[2] - c0[2]) < span * 2.5) { mid[0] += p[0]; mid[1] += p[1]; mid[2] += p[2]; m++; } }
        const viewer = window.camera ? (() => { const v = window.camera.position.clone(); const mesh = sparkMesh(); if (mesh) { mesh.updateMatrixWorld?.(true); v.applyMatrix4(mesh.matrixWorld.clone().invert()); } return [v.x, v.y, v.z]; })() : null;
        const steep = fit === 'hatch';
        const h = fitPanelHinge(S.positions, sel.indices, fit, { up: guessSceneUp(S.positions, S.alive), centre: m ? mid.map(v => v / m) : null, viewer, angle: steep ? Math.max(Math.abs(part.motion.angle), 80) : part.motion.angle });
        if (h) part.motion = { ...part.motion, pivot: h.pivot, axis: h.axis, angle: h.angle, side: 'fitted', axisKey: 'auto' };
      } catch (e) { console.warn('[parts] hinge fit', e); }
    }
    if (base.type === 'pick') Object.assign(part, foodFromSelection(base.food, sel.box));
    // the experience that comes with this kind: sequence, sound, press, mist, zip path
    if (base.group) { part.group = base.group; part.order = base.order ?? 0; }
    if (group !== null) { part.group = group; part.order = order ?? 0; }
    if (base.sound) part.sound = base.sound;
    if (base.springBack) part.springBack = true;
    if (base.spin) { part.spin = base.spin; part.motion.lift = 0; }
    if (base.sway) part.sway = base.sway;
    if (base.mist) part.effect = mistFrom(sel.box, base.mist === true ? {} : base.mist);
    if (base.autoPath) part.motion.points = seamPath(part);
    parts = normalizeParts([...parts, part]).map(p => (p.id === part.id ? { ...p, motion: { ...p.motion, side: part.motion.side, axisKey: part.motion.axisKey } } : p));
    changed();
    edit(part.id);
    // Clear the selection so its dots don't sit on top of the part and hide it moving.
    try { const S = window.S; if (S?.selected) { S.selected.fill(0); window.rebuildGeometry?.(); } } catch (_) {}
    if (!quiet) status(`${name} made from ${sel.n.toLocaleString()} selected splats. Press ▶ to try it; adjust the hinge side if it swings the wrong way.`);
    return parts.find(p => p.id === part.id);
  }
  const EDIT_IDS = ['ptName', 'ptType', 'ptSide', 'ptAxis', 'ptAngle', 'ptDist', 'ptLift', 'ptDur', 'ptEase', 'ptAuto', 'ptHold', 'ptUtensil', 'ptReach', 'ptStretch', 'ptDroop',
    'ptSound', 'ptSoundOn', 'ptSoundVol', 'ptSpring', 'ptLoop', 'ptLocked', 'ptEffect', 'ptMistDir', 'ptMistColor', 'ptMistAmt', 'ptMistSpread', 'ptGroup', 'ptOrder'];
  // zip path
  q('#ptPathDots').addEventListener('click', () => {
    if (!editing) return;
    const S = window.S, dots = (S?.outlinePts || []).map(v => [v.x, v.y, v.z]);
    if (dots.length < 2) { status('Place at least 2 outline dots (⬠ tool, O) along the zip first — don’t finish the outline.'); return; }
    // start the path where the pull is
    const c = editing.box.min.map((v, i) => (v + editing.box.max[i]) / 2);
    const d0 = Math.hypot(...dots[0].map((v, i) => v - c[i])), d1 = Math.hypot(...dots[dots.length - 1].map((v, i) => v - c[i]));
    const pts = d1 < d0 ? dots.reverse() : dots;
    pts.unshift(c);
    updatePathOf(editing.id, pts);
    window.FumocaOutline?.cancel?.();
    status(`Zip path set from ${dots.length} dots. Press ▶ to run it.`);
  });
  q('#ptPathAuto').addEventListener('click', () => {
    if (!editing) return;
    updatePathOf(editing.id, seamPath(editing));
    status('Traced the seam round the case from the zip pull. Press ▶ to run it.');
  });
  function updatePathOf(id, pts) {
    parts = normalizeParts(parts.map(p => (p.id === id ? { ...p, motion: { ...p.motion, type: 'path', points: pts } } : p)))
      .map(p => { const old = parts.find(x => x.id === p.id); return { ...p, motion: { ...p.motion, side: old?.motion?.side, axisKey: old?.motion?.axisKey } }; });
    changed(); edit(id);
  }
  // your own recording
  q('#ptSoundUp').addEventListener('click', () => q('#ptSoundFile').click());
  q('#ptSoundFile').addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f || !editing) return;
    if (f.size > MAX_SOUND_BYTES) { status(`“${f.name}” is over 1.5 MB — trim it or export it as .mp3 / .m4a.`); return; }
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('read')); r.readAsDataURL(f); }).catch(() => null);
    if (!dataUrl || !/^data:audio\//.test(dataUrl)) { status('That file is not an audio file this browser can read.'); return; }
    const fx = await import('./part-effects.js');
    const ok = await fx.playRecording({ name: f.name, dataUrl, volume: 0.9 });
    if (!ok) { status(`This browser couldn’t play “${f.name}” — try .mp3 or .wav.`); return; }
    setPartField(editing.id, { soundFile: { name: f.name, dataUrl, on: 'open', volume: 0.9 } });
    status(`🎵 ${f.name} added — it plays when this part opens.`);
  });
  q('#ptSoundTry').addEventListener('click', async () => { if (editing?.soundFile) (await import('./part-effects.js')).playRecording(editing.soundFile); });
  q('#ptSoundDel').addEventListener('click', () => { if (!editing) return; setPartField(editing.id, { soundFile: undefined }); status('Recording removed — the built-in sound is used again.'); });
  function setPartField(id, patch) {
    const shown = editing?._shown;
    parts = normalizeParts(parts.map(p => (p.id === id ? { ...p, ...patch } : p)))
      .map(p => { const old = parts.find(x => x.id === p.id); return { ...p, motion: { ...p.motion, side: old?.motion?.side, axisKey: old?.motion?.axisKey }, ...(old?.effect?._dirKey && p.effect ? { effect: { ...p.effect, _dirKey: old.effect._dirKey } } : {}) }; });
    changed(); edit(id); if (editing) editing._shown = shown;
  }
  q('#ptMistTry').addEventListener('click', async () => {
    if (!editing) return;
    readEdit();
    const mesh = sparkMesh(); if (!mesh) { status('Turn Photoreal (Spark) on to see the mist.'); return; }
    const ef = editing.effect || mistFor(editing, q('#ptMistDir').value);
    const fx = await import('./part-effects.js');
    fx.sounds.spray(0.9); fx.sprayMist(THREE, mesh, ef);
  });
  q('#ptPlaySeq').addEventListener('click', () => {
    if (!editing?.group) { status('Give this part a sequence name first (e.g. Suitcase), and the same name to the others.'); return; }
    const a = ensureAnimator(); if (!a) { status('Turn Photoreal (Spark) on to play parts.'); return; }
    a.runSequence(editing.group, 'toggle', { by: 'studio' });
  });
  EDIT_IDS.forEach(id =>
    q('#' + id).addEventListener('input', () => { syncEditLabels(); readEdit(); }));
  EDIT_IDS.forEach(id =>
    q('#' + id).addEventListener('change', () => changed()));
  q('#ptOpen').addEventListener('input', () => { syncEditLabels(); if (editing) ensureAnimator()?.set(editing.id, +q('#ptOpen').value); if (acting) acting.push({ t: performance.now() / 1000, v: +q('#ptOpen').value }); });

  // ── Act it out: drag “Try it” at your own pace; that timing becomes the part's opening ──
  let acting = null, actTimer = 0;
  function showActInfo() {
    const c = editing?.motion?.curve;
    q('#ptActClear').style.display = c && !acting ? '' : 'none';
    q('#ptActInfo').textContent = acting ? '● Recording: drag “Try it” from closed to open (or open to closed), then press Stop.'
      : c ? `Acted timing: ${c.duration.toFixed(1)} s, ${c.keys.length} keys. It plays instead of Speed / Feel (closing plays it backwards).` : '';
  }
  q('#ptAct').addEventListener('click', () => {
    if (!editing) return;
    if (!acting) {
      acting = [{ t: performance.now() / 1000, v: +q('#ptOpen').value }];
      // keep sampling while the hand pauses, so holds are part of the timing
      actTimer = setInterval(() => acting && acting.push({ t: performance.now() / 1000, v: +q('#ptOpen').value }), 33);
      q('#ptAct').textContent = '■ Stop'; q('#ptAct').classList.add('lime'); showActInfo();
      return;
    }
    clearInterval(actTimer);
    const take = acting; acting = null;
    q('#ptAct').textContent = '🎬 Act it out'; q('#ptAct').classList.remove('lime');
    take.push({ t: performance.now() / 1000, v: +q('#ptOpen').value });
    const curve = toPartCurve(take);
    if (!curve) { showActInfo(); status('Nothing was acted: press Act it out, then drag “Try it” all the way.'); return; }
    editing.motion = { ...editing.motion, curve };
    parts = normalizeParts(parts.map(p => (p.id === editing.id ? { ...editing, motion: { ...editing.motion } } : p)));
    editing = parts.find(p => p.id === editing.id) || editing;
    changed(); showActInfo();
    status(`Acted opening saved: ${curve.duration.toFixed(1)} s. Press ▶ Open / close to watch it.`);
  });
  // ── Learn it from a video ──
  let vid = null, vidBox = null, learned = null, learnedAt = null;
  function applyCurve(curve, label) {
    if (!editing || !curve) return;
    editing.motion = { ...editing.motion, curve };
    parts = normalizeParts(parts.map(p => (p.id === editing.id ? { ...editing, motion: { ...editing.motion } } : p)));
    editing = parts.find(p => p.id === editing.id) || editing;
    changed(); showActInfo();
    status(`${label} timing on “${editing.name}”: ${curve.duration.toFixed(1)} s. Press ▶ Open / close to watch it.`);
  }
  function renderFeels() {
    const feels = loadFeels();
    q('#ptFeelRow').style.display = feels.length ? '' : 'none';
    q('#ptFeelSel').innerHTML = feels.map((f, i) => `<option value="${i}">${esc(f.name)} · ${f.curve.duration.toFixed(1)} s</option>`).join('');
  }
  function drawVid() {
    const cv = q('#ptVidCanvas'), ctx = cv.getContext('2d');
    if (!vid?.img) return;
    ctx.drawImage(vid.img, 0, 0, cv.width, cv.height);
    if (vidBox) {
      const [x0, y0, x1, y1] = vidBox;
      ctx.strokeStyle = '#c8ff00'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
      ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.setLineDash([]);
    }
  }
  function drawGraph(curve) {
    const g = q('#ptVidGraph'), ctx = g.getContext('2d'), W = g.width, H = g.height, top = 10, bot = H - 10;
    const y = (v) => bot - (v / 1.25) * (bot - top);
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#2b313a'; ctx.beginPath(); ctx.moveTo(0, y(1)); ctx.lineTo(W, y(1)); ctx.moveTo(0, y(0)); ctx.lineTo(W, y(0)); ctx.stroke();
    ctx.fillStyle = '#8a919b'; ctx.font = '10px system-ui'; ctx.fillText('open', 4, y(1) - 3); ctx.fillText('closed', 4, y(0) - 3);
    ctx.strokeStyle = '#c8ff00'; ctx.lineWidth = 2; ctx.beginPath();
    curve.keys.forEach((k, i) => { const X = 4 + k.t * (W - 8), Y = y(k.v); if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
    ctx.stroke();
  }
  q('#ptVidPick').addEventListener('click', () => q('#ptVidFile').click());
  q('#ptVidFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    q('#ptVidResult').style.display = 'none'; learned = null; vidBox = null;
    q('#ptVidLearn').disabled = true;
    status('Reading the video…');
    try {
      const r = await framesFromVideo(file, { fps: 30, size: 288, maxSeconds: 8, onProgress: p => status(`Reading the video… ${Math.round(p * 100)}%`) });
      const img = new Image(); img.src = r.firstImage; await img.decode();
      vid = { ...r, img, file };
      const cv = q('#ptVidCanvas'); cv.width = r.width; cv.height = r.height;
      q('#ptVidStage').style.display = ''; drawVid();
      window.FumocaParts?.skeleton?.refresh?.();
      status(`${r.frames.length} frames${r.truncated ? ' (first 8 s)' : ''}. Now drag a box around the part that moves.`);
    } catch (err) { status(err.message || String(err)); }
  });
  {
    const cv = q('#ptVidCanvas');
    const at = (ev) => { const r = cv.getBoundingClientRect(); return [(ev.clientX - r.left) / r.width * cv.width, (ev.clientY - r.top) / r.height * cv.height]; };
    cv.addEventListener('pointerdown', (ev) => { if (!vid) return; cv.setPointerCapture(ev.pointerId); const p = at(ev); vidBox = [p[0], p[1], p[0], p[1]]; drawVid(); });
    cv.addEventListener('pointermove', (ev) => { if (!vidBox || !cv.hasPointerCapture(ev.pointerId)) return; const p = at(ev); vidBox[2] = p[0]; vidBox[3] = p[1]; drawVid(); });
    cv.addEventListener('pointerup', (ev) => {
      if (!vidBox) return; cv.releasePointerCapture?.(ev.pointerId);
      const [x0, y0, x1, y1] = vidBox; vidBox = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
      const big = vidBox[2] - vidBox[0] > 12 && vidBox[3] - vidBox[1] > 12;
      q('#ptVidLearn').disabled = !big;
      q('#ptVidHint').textContent = big ? 'Good. Press “Learn the motion”.' : 'That box is too small: drag around the whole part.';
      drawVid();
    });
  }
  function learnInWorker(frames, box, fps) {
    return new Promise((resolve, reject) => {
      let w;
      try { w = new Worker(new URL('./video-motion-worker.js', import.meta.url), { type: 'module' }); }
      catch (_) { try { resolve(learnOpening(frames, box, { fps })); } catch (e) { reject(e); } return; }
      w.onmessage = (m) => {
        const d = m.data;
        if (d.progress != null) { status(`Following the part… ${Math.round(d.progress * 100)}%`); return; }
        w.terminate();
        if (d.error) reject(new Error(d.error)); else resolve(d);
      };
      w.onerror = (e) => { w.terminate(); try { resolve(learnOpening(frames, box, { fps })); } catch (err) { reject(err); } };
      w.postMessage({ frames, box, fps });
    });
  }
  q('#ptVidLearn').addEventListener('click', async () => {
    if (!vid || !vidBox) return;
    q('#ptVidLearn').disabled = true;
    status('Following the part…');
    try {
      const res = await learnInWorker(vid.frames, vidBox, vid.fps);
      if (!res.curve) throw new Error('No clear opening found: film it from closed to fully open.');
      learned = res.curve; learnedAt = { start: res.start, end: res.end };
      q('#ptVidResult').style.display = ''; drawGraph(learned);
      const qa = res.quality;
      q('#ptVidInfo').textContent = `${learned.duration.toFixed(1)} s · ${qa.measure === 'turn' ? `turns ${Math.round(qa.turnedDeg)}°` : `moves ${Math.round(qa.travel)} px`} in the video · ${qa.points} points followed${qa.cutAt != null ? ` · the video cuts to another shot at ${qa.cutAt.toFixed(1)} s, so it used up to there` : ''}${qa.ok ? '' : ' · the part was hard to follow for a while: check the curve looks right'}`;
      status('Learned. Use it on this part, or save it as a feel for other parts.');
    } catch (err) { status(err.message || String(err)); }
    finally { q('#ptVidLearn').disabled = false; }
  });
  // The video section lives at the top of the tab; using a motion needs a part.
  function syncVidUse() {
    const has = !!editing;
    q('#ptVidUse').disabled = !has; q('#ptFeelUse').disabled = !has;
    q('#ptVidUse').textContent = has ? `Use on “${editing.name}”` : 'Use on this part';
    q('#ptVidUseHint').style.display = has ? 'none' : '';
  }
  // ── Colour this part ──
  const QUICK = [['Red', '#c81e1e'], ['Blue', '#1f4fd1'], ['Black', '#141414'], ['White', '#f2f2f2'], ['Silver', '#a9adb3'], ['Yellow', '#f2c81f'], ['Green', '#2f8f3a'], ['Orange', '#e86a17'], ['Pink', '#e05a9c']];
  q('#ptColQuick').innerHTML = QUICK.map(([n, h]) => `<button type="button" data-hex="${h}" title="${n}" style="width:22px;height:22px;border-radius:50%;border:1px solid rgba(255,255,255,.35);background:${h};cursor:pointer;padding:0"></button>`).join('');
  q('#ptShadow').addEventListener('change', () => { setPartFields({ shadow: q('#ptShadow').checked || null }); status(q('#ptShadow').checked ? 'A soft shadow now sits under it and follows it when it is picked up.' : 'Shadow off.'); });
  // 💧 drop a lace: simulate it falling onto the scan, record it as the part's motion
  let dropSeed = 7;
  q('#ptDropStiff').addEventListener('input', () => { q('#ptDropStiffVal').textContent = q('#ptDropStiff').value; });
  q('#ptDropFric').addEventListener('input', () => { q('#ptDropFricVal').textContent = q('#ptDropFric').value; });
  async function dropIt() {
    if (!editing || editing.motion.type !== 'bend') return;
    const a = ensureAnimator(), e = a?.parts?.get(editing.id);
    if (!a || !e) { status('Turn Photoreal on first: the drop moves the photoreal splats.'); return; }
    q('#ptDropInfo').textContent = 'Dropping…'; await new Promise(r => setTimeout(r, 30));
    try {
      const { solidGrid, simulateRopeDrop } = await import('./rope-drop.js');
      const m = editing.motion, r = a.rest, L = m.length || 1;
      // the table / shoe as solid cells, a little finer than the lace is long
      const world = solidGrid(r.positions, r.count, e.members, Math.max(L / 45, 1e-4), { opacity: r.opacity });
      const mesh = sparkMesh(); mesh.updateMatrixWorld(true);
      const up = new THREE.Vector3(0, 1, 0).transformDirection(mesh.matrixWorld.clone().invert());
      const rope = simulateRopeDrop({ pivot: m.pivot, axis: m.axis, length: L, up: [up.x, up.y, up.z], world, n: 24,
        pinned: q('#ptDropPinned').checked, stiffness: +q('#ptDropStiff').value / 100 * 0.8, friction: 0.25 + +q('#ptDropFric').value / 100 * 0.7, seed: dropSeed });
      // a dropped lace lies still where it lands (no swinging on top of the fall)
      q('#ptLoop').value = 0;
      setPartFields({ sway: null, motion: { ...editing.motion, rope: { n: rope.n, frames: rope.frames, fps: rope.fps, pinned: q('#ptDropPinned').checked }, chain: undefined,
        curve: { keys: [{ t: 0, v: 0 }, { t: 1, v: 1 }], duration: +Math.min(20, Math.max(0.3, rope.duration)).toFixed(3) } } });
      ensureAnimator()?.run(editing.id, 'open');
      q('#ptDropInfo').textContent = `Dropped: it settles in ${rope.duration.toFixed(1)} s. Open = it falls; close = picked back up. 🎲 for another fall.`;
      status(`💧 “${editing.name}” now falls onto the table and curls up. Tap it again (close) to pick it back up.`);
    } catch (err) { q('#ptDropInfo').textContent = err.message || String(err); }
  }
  q('#ptDropGo').addEventListener('click', () => { dropSeed = 7; dropIt(); });
  q('#ptDropAgain').addEventListener('click', () => { dropSeed = (dropSeed * 31 + 17) % 100000; dropIt(); });
  q('#ptDropOff').addEventListener('click', () => { if (!editing?.motion?.rope) return; const { rope, curve, ...rest } = editing.motion; setPartFields({ motion: rest }); q('#ptDropInfo').textContent = 'Back to a plain bend.'; });

  function setPartFields(patch) {
    if (!editing) return;
    editing = { ...editing, ...patch };
    for (const k of Object.keys(patch)) if (patch[k] == null) delete editing[k];
    parts = normalizeParts(parts.map(p => (p.id === editing.id ? editing : p)));
    editing = parts.find(p => p.id === editing.id) || editing;
    changed(); syncColour();
  }
  function applyColour() {
    setPartFields({ paint: { hex: q('#ptColPick').value, amount: +q('#ptColAmt').value / 100 } });
    status(`“${editing.name}” is now ${q('#ptColPick').value}. It shows like this on the published page.`);
  }
  function syncColour() {
    const has = !!editing;
    q('#ptColBody').style.display = has ? '' : 'none';
    q('#ptColHint').style.display = has ? 'none' : '';
    if (!has) return;
    q('#ptColTitle').textContent = `Colour of “${editing.name}”`;
    q('#ptColVal').textContent = editing.paint ? `${editing.paint.hex} · ${Math.round(editing.paint.amount * 100)}%` : 'scanned';
    if (editing.paint) { q('#ptColPick').value = editing.paint.hex; q('#ptColAmt').value = Math.round(editing.paint.amount * 100); q('#ptColAmtVal').textContent = q('#ptColAmt').value + '%'; }
    const sw = editing.swatches || [];
    q('#ptColSwatches').innerHTML = sw.length ? sw.map((w, i) => `<span style="display:inline-flex;align-items:center;gap:5px;padding:3px 6px 3px 4px;border:1px solid #2b313a;border-radius:999px;font-size:11px"><button type="button" data-try="${i}" title="Try it" style="width:16px;height:16px;border-radius:50%;border:1px solid rgba(255,255,255,.4);background:${w.hex};cursor:pointer;padding:0"></button>${esc(w.name)}<button type="button" data-del="${i}" title="Remove" style="background:none;border:0;color:#ff8a8a;cursor:pointer;padding:0 2px">✕</button></span>`).join('') : '<span class="hint" style="margin:0">No colour choices yet.</span>';
    q('#ptColHot').disabled = !sw.length;
  }
  q('#ptColQuick').addEventListener('click', (e) => { const b = e.target.closest('[data-hex]'); if (!b || !editing) return; q('#ptColPick').value = b.dataset.hex; q('#ptColName').value = b.title; applyColour(); });
  q('#ptColPick').addEventListener('input', () => { if (!editing) return; ensureAnimator()?.setPaint?.(editing.id, { hex: q('#ptColPick').value, amount: +q('#ptColAmt').value / 100 }); });
  q('#ptColPick').addEventListener('change', applyColour);
  q('#ptColAmt').addEventListener('input', () => { q('#ptColAmtVal').textContent = q('#ptColAmt').value + '%'; if (editing) ensureAnimator()?.setPaint?.(editing.id, { hex: q('#ptColPick').value, amount: +q('#ptColAmt').value / 100 }); });
  q('#ptColAmt').addEventListener('change', () => { if (editing?.paint) applyColour(); });
  q('#ptColApply').addEventListener('click', applyColour);
  q('#ptColReset').addEventListener('click', () => { setPartFields({ paint: null }); status(`“${editing?.name}” is back to its scanned colour.`); });
  q('#ptColAdd').addEventListener('click', () => {
    if (!editing) return;
    const hex = q('#ptColPick').value, name = q('#ptColName').value.trim() || hex;
    const sw = (editing.swatches || []).filter(w => w.hex !== hex.toLowerCase());
    if (sw.length >= 12) { status('Up to 12 colour choices per part.'); return; }
    setPartFields({ swatches: [...sw, { name, hex }] }); q('#ptColName').value = '';
  });
  q('#ptColSwatches').addEventListener('click', (e) => {
    const t = e.target.closest('[data-try]'), d = e.target.closest('[data-del]');
    const sw = editing?.swatches || [];
    if (t) { const w = sw[+t.dataset.try]; q('#ptColPick').value = w.hex; applyColour(); }
    if (d) { const next = sw.filter((_, i) => i !== +d.dataset.del); setPartFields({ swatches: next.length ? next : null }); }
  });
  q('#ptColHot').addEventListener('click', () => {
    if (!editing?.swatches?.length) return;
    const b = editing.box, id = 'hs_colour_' + editing.id;
    window.FumocaHotspotPro?.addHotspots?.([{
      id, title: `${editing.name}: colours`, label: 'Colours', type: 'info',
      wx: (b.min[0] + b.max[0]) / 2, wy: b.max[1], wz: (b.min[2] + b.max[2]) / 2,
      description: `Choose a colour for ${editing.name}.`, reaction: 'detail', flyOnActivate: false, keepInteractive: true,
      actions: [...editing.swatches.map((w, i) => ({ id: `col_${i}`, label: w.name, action: { type: 'paint', partId: editing.id, hex: w.hex } })),
        { id: 'col_scan', label: 'As scanned', action: { type: 'paint', partId: editing.id, hex: null } }],
    }]);
    status(`Colour hotspot added on top of “${editing.name}”: visitors tap it and pick a colour.`);
  });

  q('#ptVidJump').addEventListener('click', () => {
    const sec = q('#ptVidSec'); sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    sec.classList.remove('fumoca-flash'); void sec.offsetWidth; sec.classList.add('fumoca-flash');
  });
  q('#ptVidUse').addEventListener('click', async () => {
    applyCurve(learned, 'Learned');
    // the video's own sound at that moment (a door's clunk, a cap's pop) plays with the motion
    if (!q('#ptVidSound').checked || !vid?.file || !learnedAt || !editing) return;
    status('Taking the sound of that moment from the video…');
    try {
      const snd = await soundFromVideo(vid.file, learnedAt.start, learnedAt.end);
      if (!snd) { status('Learned. (The video has no sound at that moment, so the part keeps its own.)'); return; }
      setPartFields({ soundFile: { name: `From the video (${snd.seconds.toFixed(1)} s)`, dataUrl: snd.dataUrl, on: 'open', volume: 0.9 } });
      status(`Learned the motion and its sound (${snd.seconds.toFixed(1)} s from the video). They play together.`);
    } catch (e) { status('Learned the motion; the sound could not be read: ' + (e.message || e)); }
  });
  q('#ptVidSave').addEventListener('click', () => {
    if (!learned) return;
    const name = q('#ptVidName').value.trim() || editing?.name || 'Learned';
    saveFeel(name, learned); renderFeels();
    status(`Saved “${name}”. Pick it under Learned feels to give any part this motion.`);
  });
  q('#ptFeelUse').addEventListener('click', () => { const f = loadFeels()[+q('#ptFeelSel').value]; if (f) applyCurve(f.curve, `“${f.name}”`); });
  renderFeels(); syncVidUse();

  // ── Games: pick things up ──
  let play = null;
  function setGoal(goal) {
    if (!editing) return;
    editing = { ...editing, goal };
    if (!goal) delete editing.goal;
    parts = normalizeParts(parts.map(p => (p.id === editing.id ? editing : p)));
    editing = parts.find(p => p.id === editing.id);
    changed(); edit(editing.id);
  }
  q('#ptGoalSet').addEventListener('click', () => {
    const sel = selectionBox();
    if (!sel) { status('Select the goal first (the bin, the shelf…) with the lasso or box, then press this.'); return; }
    setGoal({ min: sel.box.min, max: sel.box.max, message: q('#ptGoalMsg').value.trim() });
    try { const S = window.S; if (S?.selected) { S.selected.fill(0); window.rebuildGeometry?.(); } } catch (_) {}
    status(`Goal set for ${editing.name}. Press 🎮 Play and drop it there.`);
  });
  q('#ptGoalClear').addEventListener('click', () => setGoal(null));
  q('#ptGoalMsg').addEventListener('change', () => { if (editing?.goal) setGoal({ ...editing.goal, message: q('#ptGoalMsg').value.trim() }); });
  let ropePlay = null;
  q('#ptGrabPlay').addEventListener('click', async () => {
    if (play || ropePlay) { play?.stop(); play?.reset(); play = null; ropePlay?.stop(); ropePlay = null; q('#ptGrabPlay').textContent = '🎮 Play: pick things up'; status('Play stopped: everything is back where it started.'); return; }
    const a = ensureAnimator(); if (!a) return;
    const btn = q('#ptGrabPlay'); btn.disabled = true; btn.textContent = 'Starting…';
    const { startGrabPlay } = await import('./grab-runtime.js').finally(() => { btn.disabled = false; btn.textContent = '🎮 Play: pick things up'; });
    play = startGrabPlay(THREE, { mesh: a.mesh, animator: a, camera: () => window.camera, controls: () => window.controls, dom: document.getElementById('viewport') || document.body });
    // dropped laces can be picked up by hand too
    { const { startRopePlay } = await import('./rope-play.js'); ropePlay = startRopePlay(THREE, { mesh: a.mesh, animator: a, camera: () => window.camera, controls: () => window.controls, dom: document.getElementById('fumocaWebGLCanvas') || document.getElementById('viewport') || document.body }); window._fumocaRopePlayStudio = ropePlay; }
    if (!play && !ropePlay) { status('Make an object “Can be picked up”, or drop a lace (💧), first.'); return; }
    window._fumocaGrabPlayStudio = play;
    q('#ptGrabPlay').textContent = '■ Stop playing';
    status('Playing: press an object in the viewport and drag it. Flick to throw.');
  });

  // ── Exploded view ──
  const EX_DIRS = { up: [0, 1, 0], down: [0, -1, 0], left: [-1, 0, 0], right: [1, 0, 0], front: [0, 0, 1], back: [0, 0, -1] };
  const spread = () => +q('#ptExSpread').value / 100;
  function exParts() { return parts.filter(p => p.motion.type !== 'pick'); }
  function withSpread() {
    // spread is saved on the parts, so the published page explodes the same way
    const dist = 0.35 * spread();
    parts = normalizeParts(parts.map(p => (p.motion.type === 'pick' ? p : { ...p, explode: { ...(p.explode || {}), dist } })));
  }
  q('#ptEx').addEventListener('input', (e) => {
    q('#ptExVal').textContent = e.target.value + '%';
    const a = ensureAnimator(); if (!a) return;
    a.setExplode(+e.target.value / 100);
  });
  q('#ptExSpread').addEventListener('input', (e) => {
    q('#ptExSpreadVal').textContent = (e.target.value / 100).toFixed(1) + '×';
    withSpread();
    const a = ensureAnimator(); if (a) { a.setParts(parts); a.setExplode(+q('#ptEx').value / 100); }
  });
  q('#ptExSpread').addEventListener('change', () => changed());
  q('#ptExPlay').addEventListener('click', async () => {
    if (exParts().length < 1) { status('Make at least one part first: the exploded view moves your parts apart.'); return; }
    const a = ensureAnimator(); if (!a) return;
    withSpread(); a.setParts(parts);
    await a.explode('toggle');
    q('#ptEx').value = Math.round(a.explodeT * 100); q('#ptExVal').textContent = q('#ptEx').value + '%';
  });
  q('#ptExHot').addEventListener('click', () => {
    if (exParts().length < 1) { status('Make the parts first, then add the exploded-view hotspot.'); return; }
    const S = window.S, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p.box.min[k]); hi[k] = Math.max(hi[k], p.box.max[k]); }
    if (S?.positions) { const n = S.alive?.length || 0, st = Math.max(1, Math.floor(n / 20000)); for (let i = 0; i < n; i += st) if (!S.alive || S.alive[i]) for (let k = 0; k < 3; k++) { const v = S.positions[i * 3 + k]; lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); } }
    withSpread(); changed();
    window.FumocaHotspotPro?.addHotspots?.([{
      id: 'hs_explode', title: 'See inside', label: 'See inside', type: 'info',
      wx: (lo[0] + hi[0]) / 2, wy: hi[1], wz: (lo[2] + hi[2]) / 2,
      reaction: 'custom', showCard: false, flyOnActivate: false, keepInteractive: true, autoRunActions: true,
      actions: [{ id: 'exp_explode', fromExperience: true, auto: true, icon: '💥', label: 'See inside', action: { type: 'explode', to: 'toggle' } }],
    }]);
    status('“See inside” hotspot added on top: tap it to explode the product and again to put it back together.');
  });
  q('#ptExDir').addEventListener('change', () => {
    if (!editing) return;
    const v = q('#ptExDir').value, ex = { ...(editing.explode || {}) };
    if (v === 'auto') delete ex.dir; else ex.dir = EX_DIRS[v];
    editing = { ...editing, explode: Object.keys(ex).length ? ex : undefined };
    parts = normalizeParts(parts.map(p => (p.id === editing.id ? editing : p)));
    editing = parts.find(p => p.id === editing.id);
    changed();
    const a = ensureAnimator(); if (a?.explodeT) a.setExplode(a.explodeT);
  });

  // ── Product kits ──
  let kit = null;   // { id, step, made: [partIds], skipped: Set }
  function renderKit() {
    q('#ptKitRun').style.display = kit ? '' : 'none';
    q('#ptKitStart').textContent = kit ? 'Restart' : 'Start';
    if (!kit) return;
    const K = KITS[kit.id];
    q('#ptKitSteps').innerHTML = K.steps.map((st, i) => {
      const mark = kit.made[i] ? '✅' : kit.skipped.has(i) ? '⏭️' : i === kit.step ? '👉' : '▫️';
      return `<div>${mark} ${i + 1}. ${esc(st.hotspot)}</div>`;
    }).join('');
    const st = K.steps[kit.step];
    q('#ptKitAsk').textContent = st ? `Step ${kit.step + 1} of ${K.steps.length}: ${st.ask} Then press “Make this step”.` : 'All done. Tap the hotspots to try it, or play the demo.';
    q('#ptKitMake').disabled = !st; q('#ptKitSkip').disabled = !st || !st.optional;
    q('#ptKitDemo').style.display = kit.made.some(Boolean) && K.group ? '' : 'none';
  }
  q('#ptKitStart').addEventListener('click', () => {
    kit = { id: q('#ptKit').value, step: 0, made: [], skipped: new Set() };
    renderKit();
    status(`${KITS[kit.id].label}: ${KITS[kit.id].steps[0].ask}`);
  });
  q('#ptKitMake').addEventListener('click', async () => {
    if (!kit) return;
    const K = KITS[kit.id], st = K.steps[kit.step];
    if (!st) return;
    if (!sparkMesh()) {
      status('Turning Photoreal (Spark) on — parts move the photoreal splats…');
      if (!(await window.FumocaStudioHooks?.ensureSpark?.())) { status('Photoreal (Spark) could not start on this device — parts need it.'); return; }
      await new Promise(r => setTimeout(r, 600));
    }
    const sel = selectionBox();
    if (!sel) { status(st.ask + ' (Nothing is selected yet: use the lasso, box or brush.)'); return; }
    const group = K.group ? K.group : '';
    const part = makeFrom(sel, st.kind, { name: st.name || null, group, order: st.order || kit.step + 1, quiet: true });
    if (!part) { status('That piece could not be made into a part. Try selecting it again.'); return; }
    kit.made[kit.step] = part.id;
    window.FumocaHotspotPro?.addHotspots?.([kitHotspot(part, st, K)]);
    do kit.step++; while (kit.step < K.steps.length && kit.made[kit.step]);
    renderKit();
    const next = K.steps[kit.step];
    status(`✅ ${part.name}: “${st.hotspot}” hotspot added.${next ? ' Next: ' + next.ask : ' Kit finished: tap the hotspots to try it.'}`);
  });
  q('#ptKitSkip').addEventListener('click', () => { if (!kit) return; kit.skipped.add(kit.step); kit.step++; renderKit(); const n = KITS[kit.id].steps[kit.step]; status(n ? n.ask : 'Kit finished.'); });
  q('#ptKitStop').addEventListener('click', () => { if (!kit) return; kit.step = KITS[kit.id].steps.length; renderKit(); status('Kit finished. Tap the hotspots to try it.'); });
  q('#ptKitDemo').addEventListener('click', async () => {
    if (!kit) return;
    const a = ensureAnimator(); if (!a) return;
    const ids = kit.made.filter(Boolean);
    // reset, then play each step in order like a visitor tapping through
    await a.closeAll?.();
    for (const id of ids) { await a.runStep(id, { by: 'studio' }); await new Promise(r => setTimeout(r, 350)); }
  });

  q('#ptActClear').addEventListener('click', () => {
    if (!editing?.motion?.curve) return;
    const { curve, ...rest } = editing.motion; editing.motion = rest;
    parts = parts.map(p => (p.id === editing.id ? { ...p, motion: rest } : p));
    changed(); showActInfo(); status('Back to Speed / Feel timing.');
  });
  q('#ptPlay').addEventListener('click', async () => {
    if (!editing) { status('Choose a part first: click its name in the list, then ▶ plays it.'); return; }
    const a = ensureAnimator(); if (!a) return;
    await a.run(editing.id);
    q('#ptOpen').value = a.parts.get(editing.id)?.t ?? 0; syncEditLabels();
  });
  q('#ptFlip').addEventListener('click', () => {
    if (!editing) return;
    q('#ptAngle').value = -(+q('#ptAngle').value); q('#ptDist').value = -(+q('#ptDist').value);
    syncEditLabels(); readEdit(); changed();
  });
  q('#ptReselect').addEventListener('click', () => {
    if (!editing) return;
    const sel = selectionBox();
    if (!sel) { status('Select the part again first (at least a few splats), then press this.'); return; }
    const a = ensureAnimator(); a?.set(editing.id, 0);
    const cells = cellsFromIndices(window.S.positions, sel.indices);
    parts = parts.map(p => (p.id === editing.id ? { ...p, box: sel.box, ...(cells ? { cells } : {}) } : p));
    try { window.S.selected.fill(0); window.rebuildGeometry?.(); } catch (_) {}
    changed(); edit(editing.id);
    status(`${editing.name}: area updated from ${sel.n.toLocaleString()} selected splats.`);
  });
  q('#ptDelete').addEventListener('click', () => {
    if (!editing) return;
    ensureAnimator()?.set(editing.id, 0);
    parts = parts.filter(p => p.id !== editing.id);
    // its product-kit hotspot goes with it
    window.FumocaHotspotPro?.removeHotspots?.(['hs_kit_' + editing.id]);
    if (kit) { const i = kit.made.indexOf(editing.id); if (i >= 0) { kit.made[i] = undefined; kit.step = Math.min(kit.step, i); renderKit(); } }
    edit(null); changed(); status('Part deleted.');
  });

  // Spark rebuilds its mesh after edits; follow it and keep parts where they were.
  setInterval(() => {
    const mesh = sparkMesh();
    if (parts.length && mesh && animator && mesh !== animMesh) {
      Promise.resolve(mesh.initialized).then(() => { animator = null; ensureAnimator(); renderList(); });
    }
  }, 800);

  window.addEventListener('fumoca:fileLoaded', () => {
    animator?.dispose?.(); animator = null; animMesh = null; edit(null);
    parts = normalizeParts(window._fumocaCurrentRecord?.meta?.present?.parts);
    renderList();
    if (parts.length) setTimeout(() => { ensureAnimator(); renderList(); }, 2200);
  });

  const api = {
    getParts: () => parts.map(p => ({ ...p })),
    // free moves and laces show up next to parts (hotspots can play them too)
    list: () => [...parts.map(p => ({ id: p.id, name: p.name })), ...(window.FumocaMotionExtrasStudio?.list?.() || [])],
    run: (id, to) => (window.FumocaMotionExtrasStudio?.has?.(id) ? window.FumocaMotionExtrasStudio.run(id, to) : ensureAnimator()?.run(id, to)),
    runStep: (id) => ensureAnimator()?.runStep?.(id, { by: 'studio' }),
    explode: (to = 'toggle') => ensureAnimator()?.explode?.(to),
    paint: (id, hex) => ensureAnimator()?.setPaint?.(String(id), hex ? { hex, amount: 1 } : null),
    setLocked: (id, to) => ensureAnimator()?.setLocked?.(String(id), to),
    get animator() { return ensureAnimator(); },
    /** Change a part (used when a second scan's door panel is attached). */
    updatePart(id, patch) {
      const i = parts.findIndex(p => p.id === id);
      if (i < 0) return false;
      const next = normalizeParts([{ ...parts[i], ...patch, id }])[0];
      if (!next) return false;
      parts[i] = next; changed();
      if (editing?.id === id) edit(id);   // the open editor shows the new motion (and won't write the old one back)
      return true;
    },
    get(id) { const p = parts.find(x => x.id === id); return p ? JSON.parse(JSON.stringify(p)) : null; },
    /** Add a part made elsewhere (e.g. found from an open and a closed scan). Returns its id. */
    addPart(part) {
      let name = part.name || 'Part', k = 2;
      while (parts.some(p => p.name === name)) name = `${part.name || 'Part'} ${k++}`;
      const next = normalizeParts([{ ...part, name, id: part.id || 'part_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) }])[0];
      if (!next) return null;
      parts = [...parts, next]; changed(); renderList();
      return next.id;
    },
  };
  window.FumocaParts = api;
  // 🎯 teach a part from a video, point by point (anchors on the video ↔ the scan)
  try {
    const vs = q('#ptVidSec');
    const holder = document.createElement('div'); vs.after(holder);
    const sk = mountSkeletonTeach(holder, {
      THREE,
      getPart: () => editing,
      getVideo: () => vid,
      status,
      setPart: (patch) => { if (editing) { setPartFields(patch); if (patch.spin && q("#ptLoop")) q("#ptLoop").value = patch.spin; } },
      setMotion: (patch) => {
        if (!editing) return;
        editing = { ...editing, motion: { ...editing.motion, ...patch } };
        parts = normalizeParts(parts.map(p => (p.id === editing.id ? editing : p)));
        editing = parts.find(p => p.id === editing.id) || editing;
        changed(); showActInfo?.();
      },
    });
    api.skeleton = sk;
    // studio preview of a frame: put the part at that point of the video
    api.setProgress = (id, t) => ensureAnimator()?.set?.(id, t);
  } catch (e) { console.warn('[parts] skeleton teach', e); }
  // the hotspot editor lists locked parts (for 🔓 unlock buttons)
  window.FumocaPartsList = () => parts.map(p => ({ id: p.id, name: p.name, locked: !!p.locked }));
  return api;
}
