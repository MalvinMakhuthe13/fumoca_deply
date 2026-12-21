import assert from 'node:assert/strict';
import { clipPlanesFor, fitClipPlanes, MAX_DEPTH_RATIO } from '../js/modules/clip-planes.js';

// Spark's vertex shader (float32 on the GPU) drops a splat when
// abs(clip.z) >= clip.w. Reproduce that test with Math.fround.
const f = Math.fround;
function dropped(near, far, distance) {
  const m22 = f(-(far + near) / (far - near)), m23 = f(-2 * far * near / (far - near));
  const z = f(-distance), clipZ = f(f(m22 * z) + m23), clipW = f(-z);
  return Math.abs(clipZ) >= clipW;
}

// The old published-viewer range hid everything past ~64 units: the dark wall.
assert.equal(dropped(0.000001, 1e9, 30), false);
assert.equal(dropped(0.000001, 1e9, 70), true, 'old range drops splats 70 units away');
assert.equal(dropped(0.000001, 1e9, 500), true, 'old range drops splats 500 units away');

// New range: nothing between the lens and the far side of the scene is dropped,
// for small objects, a quad bike, a street and a whole site.
for (const radius of [0.05, 2, 40, 300, 5000]) {
  for (const distance of [radius * 0.002, radius * 0.3, radius * 2.3, radius * 12]) {
    const { near, far } = clipPlanesFor(distance, radius);
    assert.ok(far / near <= MAX_DEPTH_RATIO * 1.0001, 'depth ratio stays in float32 range');
    assert.ok(far >= distance + radius, `far ${far} reaches the back of the scene`);
    for (let k = 0; k <= 200; k++) {
      const d = near * 1.01 + (distance + radius - near * 1.01) * (k / 200);
      assert.equal(dropped(near, far, d), false, `radius ${radius} cam ${distance}: splat at ${d} kept`);
    }
  }
}

// Off-centre target: the scene centre is farther than the orbit target.
{
  const { far } = clipPlanesFor(5, 100, 180);
  assert.ok(far >= 280, 'far covers the scene from an off-centre orbit');
}

// Bad input falls back to sane values.
{
  const p = clipPlanesFor(NaN, 0);
  assert.ok(p.near > 0 && p.far > p.near);
}

// fitClipPlanes only rebuilds the projection when a plane really moves.
{
  let rebuilt = 0;
  const v = (x, y, z) => ({ x, y, z, distanceTo(o) { return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z); } });
  const cam = { position: v(0, 0, 60), near: 0.000001, far: 1e9, updateProjectionMatrix() { rebuilt++; } };
  const target = v(0, 0, 0);
  assert.equal(fitClipPlanes(cam, target, 25), true);
  assert.equal(rebuilt, 1);
  assert.ok(cam.far >= 85 && cam.far / cam.near <= MAX_DEPTH_RATIO * 1.0001);
  assert.equal(fitClipPlanes(cam, target, 25), false, 'no change, no rebuild');
  cam.position.z = 60.2;
  assert.equal(fitClipPlanes(cam, target, 25), false, 'tiny move, no rebuild');
  cam.position.z = 400;
  assert.equal(fitClipPlanes(cam, target, 25), true, 'zoom out widens the range');
  assert.ok(cam.far >= 425);
}

console.log('clip-planes: all tests passed');
