/**
 * FUMOCA product kits — a product that does what it really does, in a few clicks.
 *
 * Pick the kind of product, then select each piece when asked (the cap, the
 * nozzle…). Every step becomes a moving part with its own motion, sound and
 * effect, and a hotspot pinned on it in 3D. Steps run in order on the
 * published page: tap "Spray" on a capped perfume and the cap comes off first.
 * Kits without an order (a car: doors, bonnet, boot) give each piece its own
 * hotspot. No AI: the visitor sees the real scan move.
 *
 * Each step's `kind` names a part kind in the Parts tab (parts-panel KINDS).
 */

export const KITS = {
  perfume: {
    label: '🧴 Perfume / aerosol', group: 'Perfume', steps: [
      { kind: 'perfumeCap', ask: 'Select the cap.', hotspot: 'Take the cap off', icon: '🧴' },
      { kind: 'perfumeNozzle', ask: 'Select the spray nozzle (the part you press).', hotspot: 'Spray', icon: '💨' },
    ],
  },
  snack: {
    label: '🥨 Snack bag / packet', group: 'Snack', steps: [
      { kind: 'snackTear', ask: 'Select the top strip of the bag, above where it tears.', hotspot: 'Tear it open', icon: '✋' },
      { kind: 'snackPiece', ask: 'Select one chip / sweet / piece at the opening.', hotspot: 'Take one', icon: '🥨' },
    ],
  },
  can: {
    label: '🥤 Drinks can', group: 'Can', steps: [
      { kind: 'canRing', ask: 'Select the ring pull.', hotspot: 'Crack it open', icon: '🥤' },
    ],
  },
  soda: {
    label: '🍾 Fizzy drink bottle', group: 'Bottle', steps: [
      { kind: 'bottleCap', ask: 'Select the cap.', hotspot: 'Twist it open', icon: '🍾' },
    ],
  },
  jar: {
    label: '🫙 Jar / tub / spread', group: 'Jar', steps: [
      { kind: 'jarLid', ask: 'Select the lid.', hotspot: 'Open the lid', icon: '🫙' },
    ],
  },
  lipstick: {
    label: '💄 Lipstick / balm', group: 'Lipstick', steps: [
      { kind: 'lipstickCap', ask: 'Select the cap.', hotspot: 'Take the cap off', icon: '💄' },
      { kind: 'lipstickBullet', ask: 'Select the lipstick itself (the colour).', hotspot: 'Twist it up', icon: '✨' },
    ],
  },
  compact: {
    label: '🪞 Make-up compact / case', group: 'Compact', steps: [
      { kind: 'compactLid', ask: 'Select the lid.', hotspot: 'Open it', icon: '🪞' },
    ],
  },
  pump: {
    label: '🧴 Pump bottle (lotion, soap, sanitiser)', group: 'Pump', steps: [
      { kind: 'pumpHead', ask: 'Select the pump head.', hotspot: 'Pump', icon: '👇' },
    ],
  },
  suitcase: {
    label: '🧳 Suitcase / bag with a zip', group: 'Suitcase', steps: [
      { kind: 'zipPull', ask: 'Select the zip pull.', hotspot: 'Unzip', icon: '🤏' },
      { kind: 'clasp', ask: 'Select a clasp / latch (or Skip).', hotspot: 'Unclip', icon: '🔓', optional: true },
      { kind: 'caseLid', ask: 'Select the lid.', hotspot: 'Open it', icon: '🧳' },
    ],
  },
  pizzaBox: {
    label: '🍕 Pizza box (several slices)', group: 'Pizza', steps: [
      { kind: 'boxLid', ask: 'Select the box lid.', hotspot: 'Open the box', icon: '📦' },
      { kind: 'pizza', ask: 'Select one slice.', hotspot: 'Take a slice', icon: '🍕', order: 2, name: 'Slice 1' },
      { kind: 'pizza', ask: 'Select another slice (or Skip).', hotspot: 'Take another slice', icon: '🍕', order: 2, optional: true, name: 'Slice 2' },
      { kind: 'pizza', ask: 'Select another slice (or Skip).', hotspot: 'Take another slice', icon: '🍕', order: 2, optional: true, name: 'Slice 3' },
      { kind: 'pizza', ask: 'Select another slice (or Skip).', hotspot: 'Take another slice', icon: '🍕', order: 2, optional: true, name: 'Slice 4' },
    ],
  },
  bucket: {
    label: '🍗 Chicken bucket / meal tub', group: 'Bucket', steps: [
      { kind: 'tubLid', ask: 'Select the lid.', hotspot: 'Open the bucket', icon: '🍗' },
      { kind: 'piece', ask: 'Select one piece.', hotspot: 'Take a piece', icon: '🍗', order: 2, name: 'Piece 1' },
      { kind: 'piece', ask: 'Select another piece (or Skip).', hotspot: 'Take another piece', icon: '🍗', order: 2, optional: true, name: 'Piece 2' },
      { kind: 'piece', ask: 'Select another piece (or Skip).', hotspot: 'Take another piece', icon: '🍗', order: 2, optional: true, name: 'Piece 3' },
      { kind: 'piece', ask: 'Select another piece (or Skip).', hotspot: 'Take another piece', icon: '🍗', order: 2, optional: true, name: 'Piece 4' },
      { kind: 'piece', ask: 'Select another piece (or Skip).', hotspot: 'Take another piece', icon: '🍗', order: 2, optional: true, name: 'Piece 5' },
    ],
  },
  mealBox: {
    label: '🍔 Burger / meal box', group: 'Meal', steps: [
      { kind: 'boxLid', ask: 'Select the box lid.', hotspot: 'Open the box', icon: '📦' },
      { kind: 'piece', ask: 'Select one item.', hotspot: 'Take a item', icon: '🍔', order: 2, name: 'Item 1' },
      { kind: 'piece', ask: 'Select another item (or Skip).', hotspot: 'Take another item', icon: '🍔', order: 2, optional: true, name: 'Item 2' },
      { kind: 'piece', ask: 'Select another item (or Skip).', hotspot: 'Take another item', icon: '🍔', order: 2, optional: true, name: 'Item 3' },
    ],
  },
  sweet: {
    label: '🍬 Wrapped sweet (twisted ends)', group: 'Sweet', steps: [
      { kind: 'wrapEnd', ask: 'Select one twisted end of the wrapper.', hotspot: 'Untwist', icon: '🍬' },
      { kind: 'wrapEnd', ask: 'Select the other twisted end (or Skip).', hotspot: 'Untwist the other end', icon: '🍬', optional: true, order: 1, name: 'Wrapper end 2' },
      { kind: 'wrapPeel', ask: 'Select the wrapper flap that opens (or Skip).', hotspot: 'Unwrap it', icon: '✋', optional: true },
      { kind: 'piece', ask: 'Select the sweet itself.', hotspot: 'Take the sweet', icon: '🍬' },
    ],
  },
  gum: {
    label: '🍫 Gum / chocolate bar (sleeve + foil)', group: 'Gum', steps: [
      { kind: 'sleeve', ask: 'Select the paper sleeve (or Skip).', hotspot: 'Slide the sleeve off', icon: '🍫', optional: true },
      { kind: 'wrapPeel', ask: 'Select the foil / wrapper flap.', hotspot: 'Peel the foil', icon: '✋' },
      { kind: 'piece', ask: 'Select the stick / piece (or Skip).', hotspot: 'Take a piece', icon: '🍫', optional: true },
    ],
  },
  bag: {
    label: '🛍️ Bag / pouch / box of items', group: 'Bag', steps: [
      { kind: 'bagFlap', ask: 'Select the top / flap that opens.', hotspot: 'Open it', icon: '🛍️' },
      { kind: 'item', ask: 'Select one item.', hotspot: 'Take a item', icon: '🎁', order: 2, name: 'Item 1' },
      { kind: 'item', ask: 'Select another item (or Skip).', hotspot: 'Take another item', icon: '🎁', order: 2, optional: true, name: 'Item 2' },
      { kind: 'item', ask: 'Select another item (or Skip).', hotspot: 'Take another item', icon: '🎁', order: 2, optional: true, name: 'Item 3' },
      { kind: 'item', ask: 'Select another item (or Skip).', hotspot: 'Take another item', icon: '🎁', order: 2, optional: true, name: 'Item 4' },
      { kind: 'item', ask: 'Select another item (or Skip).', hotspot: 'Take another item', icon: '🎁', order: 2, optional: true, name: 'Item 5' },
    ],
  },
  giftBox: {
    label: '🎁 Gift / watch / jewellery box', group: 'Box', steps: [
      { kind: 'boxLid', ask: 'Select the lid.', hotspot: 'Open it', icon: '🎁' },
    ],
  },
  laptop: {
    label: '💻 Laptop', group: 'Laptop', steps: [
      { kind: 'laptop', ask: 'Select the screen.', hotspot: 'Open it', icon: '💻' },
    ],
  },
  car: {
    label: '🚗 Car (doors, bonnet, boot)', group: '', steps: [
      { kind: 'carDoor', ask: 'Select the driver door (or Skip).', hotspot: 'Open the door', icon: '🚪', optional: true },
      { kind: 'carDoor', ask: 'Select the passenger door (or Skip).', hotspot: 'Open the door', icon: '🚪', optional: true, name: 'Passenger door' },
      { kind: 'bonnet', ask: 'Select the bonnet (or Skip).', hotspot: 'Open the bonnet', icon: '🔧', optional: true },
      { kind: 'boot', ask: 'Select the boot (or Skip).', hotspot: 'Open the boot', icon: '🧳', optional: true },
    ],
  },
  kitchen: {
    label: '🏠 Kitchen / furniture', group: '', steps: [
      { kind: 'fridge', ask: 'Select the fridge door (or Skip).', hotspot: 'Open the fridge', icon: '🧊', optional: true },
      { kind: 'cupboard', ask: 'Select a cupboard door (or Skip).', hotspot: 'Open', icon: '🚪', optional: true },
      { kind: 'drawer', ask: 'Select a drawer (or Skip).', hotspot: 'Pull it out', icon: '🗄️', optional: true },
      { kind: 'ovenDoor', ask: 'Select the oven door (or Skip).', hotspot: 'Open the oven', icon: '🔥', optional: true },
    ],
  },
};

/** The hotspot that plays one kit step: pinned on the part, runs it straight away. */
export function kitHotspot(part, step, kit) {
  const b = part.box, c = b.min.map((v, i) => (v + b.max[i]) / 2);
  // sit on top of the piece so the pin isn't hidden inside it
  const at = [c[0], b.max[1], c[2]];
  return {
    id: 'hs_kit_' + part.id,
    title: step.hotspot,
    label: step.hotspot,
    type: 'info',
    wx: at[0], wy: at[1], wz: at[2],
    reaction: 'custom', showCard: false, flyOnActivate: false, keepInteractive: true,
    autoRunActions: true,
    actions: [{ id: 'kit_' + part.id, fromExperience: true, auto: true, icon: step.icon || '👆', label: step.hotspot,
      action: { type: 'part', partId: part.id, step: !!kit.group } }],
    kit: { name: kit.label, step: step.hotspot },
  };
}

export function kitById(id) { return KITS[id] || null; }

export default { KITS, kitHotspot, kitById };
