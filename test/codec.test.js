import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodePoints,
  decodePoints,
  toBase64,
  fromBase64,
  inkCost,
  simplifyPoints,
  validateAndDecodeStroke,
  CODEC_LIMITS,
} from '../public/shared/codec.js';

test('base64 round trip and hostile inputs', () => {
  for (let len = 0; len <= 35; len++) {
    const buf = new Uint8Array(len);
    for (let i = 0; i < len; i++) buf[i] = (i * 37 + 13) & 255;
    const b64 = toBase64(buf);
    const back = fromBase64(b64);
    assert.deepEqual(back, buf);
  }
  assert.throws(() => fromBase64(123));
  assert.throws(() => fromBase64('abc'));
  assert.throws(() => fromBase64('ab$d'));
  assert.throws(() => fromBase64('AA=A'));
  assert.throws(() => fromBase64('AB==')); // non-zero trailing pad bits
  assert.throws(() => fromBase64('AAB=')); // non-zero trailing pad bits
});

test('codec point encode/decode round trip including negative and large coords', () => {
  const ox = -500_000_000;
  const oy = 400_000_000;
  const q = 0.125;
  const pts = [
    { x: ox, y: oy, p: 0.2 },
    { x: ox + 10.5, y: oy - 3.25, p: 0.75 },
    { x: ox - 100.125, y: oy + 50.5, p: 1.0 },
    { x: ox + 0.125, y: oy + 0.25, p: 0.0 },
  ];
  const bytes = encodePoints(pts, ox, oy, q);
  const decoded = decodePoints(bytes, ox, oy, q);
  assert.equal(decoded.length, pts.length);
  for (let i = 0; i < pts.length; i++) {
    assert.ok(Math.abs(decoded[i].x - pts[i].x) <= q);
    assert.ok(Math.abs(decoded[i].y - pts[i].y) <= q);
    assert.ok(Math.abs(decoded[i].p - pts[i].p) <= 1 / 255 + 1e-9);
  }
});

test('codec rejects hostile varints, trailing bytes, pressure and bounds overflows', () => {
  // Empty
  assert.throws(() => decodePoints(new Uint8Array(0), 0, 0, 0.125));
  // Truncated varint (MSB set at end)
  assert.throws(() => decodePoints(new Uint8Array([0x80]), 0, 0, 0.125));
  // Non-canonical varint (0x80 0x00)
  assert.throws(() => decodePoints(new Uint8Array([0x80, 0x00, 0, 0]), 0, 0, 0.125));
  // Trailing bytes (incomplete triple: 2 varints instead of 3)
  assert.throws(() => decodePoints(new Uint8Array([0, 0]), 0, 0, 0.125));
  // Trailing bytes after a valid triple
  assert.throws(() => decodePoints(new Uint8Array([0, 0, 0, 2]), 0, 0, 0.125));
  // Overlong varint (> 8 bytes)
  assert.throws(() => decodePoints(new Uint8Array([0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x01]), 0, 0, 0.125));
  // Pressure < 0 (zigzag 1 -> -1)
  assert.throws(() => decodePoints(new Uint8Array([0, 0, 1]), 0, 0, 0.125));
  // Pressure > 255 (256 -> zigzag 512 -> 0x80 0x04)
  assert.throws(() => decodePoints(new Uint8Array([0, 0, 0x80, 0x04]), 0, 0, 0.125));
  // Out-of-bounds world coordinate
  const big = encodePoints([{ x: CODEC_LIMITS.WORLD_MAX, y: 0, p: 0.5 }], CODEC_LIMITS.WORLD_MAX, 0, 0.125);
  assert.ok(decodePoints(big, CODEC_LIMITS.WORLD_MAX, 0, 0.125));
  assert.throws(() => decodePoints(
    encodePoints([{ x: CODEC_LIMITS.WORLD_MAX + 10, y: 0, p: 0.5 }], CODEC_LIMITS.WORLD_MAX, 0, 0.125),
    CODEC_LIMITS.WORLD_MAX,
    0,
    0.125,
  ));
  // Too many points (> 2000)
  const many = new Uint8Array((CODEC_LIMITS.STROKE_MAX_POINTS + 1) * 3);
  assert.throws(() => decodePoints(many, 0, 0, 0.125));
  // Payload > 8 KB
  const huge = new Uint8Array(CODEC_LIMITS.STROKE_MAX_BYTES + 1);
  assert.throws(() => decodePoints(huge, 0, 0, 0.125));
});

test('validateAndDecodeStroke validates fields and computes ink and bbox', () => {
  const pts = [{ x: 0, y: 0, p: 0.5 }, { x: 100, y: 0, p: 0.5 }];
  const b64 = toBase64(encodePoints(pts, 0, 0, 0.125));
  const base = {
    brush: 'pen',
    color: '#1A2B3C',
    opacity: 0.8,
    width: 10,
    seed: 42,
    ox: 0,
    oy: 0,
    q: 0.125,
    pts: b64,
  };
  const parsed = validateAndDecodeStroke(base);
  assert.equal(parsed.color, '#1a2b3c');
  assert.equal(parsed.length, 100);
  assert.equal(parsed.ink, inkCost(100, 10));
  assert.equal(parsed.ink, 1200);
  assert.ok(parsed.minx < 0 && parsed.maxx > 100);
  assert.ok(parsed.extent > 100);

  // Hostile fields
  assert.throws(() => validateAndDecodeStroke({ ...base, brush: 'nonexistent' }));
  assert.throws(() => validateAndDecodeStroke({ ...base, color: 'red' }));
  assert.throws(() => validateAndDecodeStroke({ ...base, opacity: NaN }));
  assert.throws(() => validateAndDecodeStroke({ ...base, opacity: 0.01 }));
  assert.throws(() => validateAndDecodeStroke({ ...base, width: Infinity }));
  assert.throws(() => validateAndDecodeStroke({ ...base, width: 500 }));
  assert.throws(() => validateAndDecodeStroke({ ...base, seed: -1 }));
  assert.throws(() => validateAndDecodeStroke({ ...base, seed: 1.5 }));
  assert.throws(() => validateAndDecodeStroke({ ...base, ox: 2 ** 31 }));
  assert.throws(() => validateAndDecodeStroke({ ...base, q: 1000 }));
  assert.throws(() => validateAndDecodeStroke({ ...base, q: 0 }));

  // Scale-invariant ink: same 100px x 10px screen drawing costs identical ink from z=-11 to z=+12
  for (const zoom of [2 ** -11, 1, 2 ** 12]) {
    const q = 1 / (8 * zoom);
    const lenWorld = 100 / zoom;
    const widthWorld = 10 / zoom;
    const zPts = [{ x: 0, y: 0, p: 0.5 }, { x: lenWorld, y: 0, p: 0.5 }];
    const parsedZ = validateAndDecodeStroke({
      ...base,
      width: widthWorld,
      q,
      pts: toBase64(encodePoints(zPts, 0, 0, q)),
    });
    assert.ok(Math.abs(parsedZ.ink - 1200) < 1e-6, `expected 1200 ink at zoom ${zoom}, got ${parsedZ.ink}`);
  }
});

test('simplifyPoints preserves corners and removes collinear points', () => {
  const line = [];
  for (let i = 0; i <= 20; i++) line.push({ x: i * 10, y: 0, p: 0.5 });
  const simp = simplifyPoints(line, 0.3);
  assert.equal(simp.length, 2);
  assert.deepEqual(simp[0], line[0]);
  assert.deepEqual(simp[1], line[20]);

  const corner = [{ x: 0, y: 0, p: 0.5 }, { x: 50, y: 50, p: 0.5 }, { x: 100, y: 0, p: 0.5 }];
  assert.equal(simplifyPoints(corner, 0.3).length, 3);
});
