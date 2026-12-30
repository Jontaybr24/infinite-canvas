import test from 'node:test';
import assert from 'node:assert/strict';
import { rgbToHex, sampleCanvasColor } from '../public/js/eyedropper.js';

test('rgbToHex formats and clamps RGB channels to lowercase #rrggbb', () => {
  assert.equal(rgbToHex(0, 0, 0), '#000000');
  assert.equal(rgbToHex(255, 255, 255), '#ffffff');
  assert.equal(rgbToHex(56, 189, 248), '#38bdf8');
  assert.equal(rgbToHex(-10, 300, 15.6), '#00ff10');
});

test('sampleCanvasColor maps CSS coords to HiDPI backing pixels and clamps bounds', () => {
  let queried = null;
  const fakeCanvas = {
    width: 400,
    height: 200,
    getBoundingClientRect() {
      return { width: 200, height: 100 };
    },
    getContext() {
      return {
        getImageData(x, y, w, h) {
          queried = { x, y, w, h };
          return { data: new Uint8ClampedArray([168, 85, 247, 255]) };
        },
      };
    },
  };

  assert.equal(sampleCanvasColor(fakeCanvas, 50, 25), '#a855f7');
  assert.deepEqual(queried, { x: 100, y: 50, w: 1, h: 1 });

  // Out-of-bounds coords clamp safely into canvas backing store
  assert.equal(sampleCanvasColor(fakeCanvas, 999, -20), '#a855f7');
  assert.deepEqual(queried, { x: 399, y: 0, w: 1, h: 1 });

  assert.equal(sampleCanvasColor(null, 0, 0), null);
});
