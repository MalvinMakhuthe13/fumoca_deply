/**
 * Soft contact shadows for objects that move (picked up, carried, separated
 * from the table): a soft dark patch on whatever is under them, darker and
 * tighter when the object is down, fainter and wider as it's lifted.
 *
 * groundMap(): the scene's surfaces seen from above (everything but moving
 * parts), so "what's under it" is a quick lookup, not a search of every splat.
 */

/** Heights of the surfaces in each column (cells across the floor), along `up`. */
export function groundMap(positions, count, { up = [0, 1, 0], exclude = null, cell = 0, opacity = null } = {}) {
  const ul = Math.hypot(...up) || 1, U = up.map(v => v / ul);
  const A = Math.abs(U[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  let X = [U[1] * A[2] - U[2] * A[1], U[2] * A[0] - U[0] * A[2], U[0] * A[1] - U[1] * A[0]];
  const xl = Math.hypot(...X); X = X.map(v => v / xl);
  const Z = [U[1] * X[2] - U[2] * X[1], U[2] * X[0] - U[0] * X[2], U[0] * X[1] - U[1] * X[0]];
  const skip = exclude ? new Uint8Array(count) : null; if (exclude) for (const i of exclude) skip[i] = 1;
  if (!(cell > 0)) {
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < count; i += 13) { const x = positions[i * 3] * X[0] + positions[i * 3 + 1] * X[1] + positions[i * 3 + 2] * X[2]; lo = Math.min(lo, x); hi = Math.max(hi, x); }
    cell = Math.max((hi - lo) / 400, 1e-6);
  }
  const cols = new Map();
  for (let i = 0; i < count; i++) {
    if (skip?.[i] || (opacity && opacity[i] < 0.3)) continue;
    const p0 = positions[i * 3], p1 = positions[i * 3 + 1], p2 = positions[i * 3 + 2];
    const k = Math.floor((p0 * X[0] + p1 * X[1] + p2 * X[2]) / cell) + ',' + Math.floor((p0 * Z[0] + p1 * Z[1] + p2 * Z[2]) / cell);
    let c = cols.get(k); if (!c) cols.set(k, (c = []));
    if (c.length < 48) c.push(p0 * U[0] + p1 * U[1] + p2 * U[2]); else c[(i * 2654435761 >>> 0) % 48] = p0 * U[0] + p1 * U[1] + p2 * U[2];
  }
  return {
    U, X, Z, cell,
    /** The top of the surface under point p (along up), below `below`; null over empty space. */
    under(p, below) {
      const x = Math.floor((p[0] * X[0] + p[1] * X[1] + p[2] * X[2]) / cell), z = Math.floor((p[0] * Z[0] + p[1] * Z[1] + p[2] * Z[2]) / cell);
      let best = -Infinity;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const h of cols.get((x + dx) + ',' + (z + dz)) || []) if (h <= below && h > best) best = h;
      return best === -Infinity ? null : best;
    },
  };
}

function shadowTexture(THREE) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(0,0,0,0.9)'); r.addColorStop(0.45, 'rgba(0,0,0,0.55)'); r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.needsUpdate = true; return t;
}

/** One soft shadow, a child of the splat mesh (same space as the splats). */
export class ContactShadow {
  constructor(THREE, parent) {
    this.THREE = THREE;
    ContactShadow._tex ||= shadowTexture(THREE);
    this.mat = new THREE.MeshBasicMaterial({ map: ContactShadow._tex, transparent: true, depthWrite: false, opacity: 0.6, polygonOffset: true, polygonOffsetFactor: -2 });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.mat);
    this.mesh.name = 'fumoca-contact-shadow'; this.mesh.renderOrder = 5; this.mesh.visible = false;
    parent.add(this.mesh);
  }
  /**
   * Place it: footprint centre `c` (object space), its half-size across `r`,
   * object bottom height `bottom` and ground height `ground` along U.
   */
  place(c, r, bottom, ground, map, strength = 1) {
    const THREE = this.THREE, U = map.U;
    if (ground == null) { this.mesh.visible = false; return; }
    const gap = Math.max(0, bottom - ground), lift = gap / Math.max(r, 1e-6);
    // down: dark and tight; lifted: wider and fainter, gone at about three sizes up
    const fade = Math.max(0, 1 - lift / 3);
    if (fade <= 0.02) { this.mesh.visible = false; return; }
    const along = c[0] * U[0] + c[1] * U[1] + c[2] * U[2], d = ground - along + r * 0.004;
    this.mesh.position.set(c[0] + U[0] * d, c[1] + U[1] * d, c[2] + U[2] * d);
    this.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(U[0], U[1], U[2]));
    const size = r * 2.3 * (1 + lift * 0.6);
    this.mesh.scale.set(size, size, 1);
    this.mat.opacity = 0.62 * fade * strength;
    this.mesh.visible = true;
  }
  dispose() { this.mesh.parent?.remove(this.mesh); this.mesh.geometry.dispose(); this.mat.dispose(); }
}
