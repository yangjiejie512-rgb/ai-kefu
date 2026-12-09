import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSizeChartImage, SIZE_CHART_MAX_BYTES } from '../src/size-chart-upload.mjs';

// The browser owns image decoding. These fakes let the tests verify which bytes
// are uploaded, whether a canvas is used, and its dimensions and encoding quality.
async function withBrowserImage({ width = 1200, height = 800, encodedBytes = Buffer.alloc(150000, 7) } = {}, run) {
  const previous = new Map(['Image', 'FileReader', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const canvases = [], encodings = [];
  class TestImage {
    naturalWidth = width;
    naturalHeight = height;
    set src(value) { queueMicrotask(() => this.onload()); }
  }
  class TestReader {
    readAsDataURL(blob) {
      blob.arrayBuffer().then(value => {
        this.result = 'data:' + blob.type + ';base64,' + Buffer.from(value).toString('base64');
        this.onload();
      }, () => this.onerror());
    }
  }
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: TestImage });
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: TestReader });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const context = { drawImage() {} };
      const canvas = { width: 0, height: 0, context, getContext: () => context,
        toBlob(callback, mimeType, quality) { encodings.push({ mimeType, quality }); callback(new Blob([encodedBytes], { type: mimeType })); },
      };
      canvases.push(canvas); return canvas;
    },
  } });
  try { await run({ canvases, encodings, encodedBytes }); }
  finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test('ordinary chart uploads retain their exact bytes, even near the 5MB limit', async () => {
  await withBrowserImage({ width: 2000, height: 1800 }, async ({ canvases }) => {
    const original = Buffer.alloc(SIZE_CHART_MAX_BYTES, 193);
    const result = await prepareSizeChartImage(new File([original], '完整尺码表.png', { type: 'image/png' }));
    assert.deepEqual(Buffer.from(result.data, 'base64'), original);
    assert.equal(result.bytes, SIZE_CHART_MAX_BYTES);
    assert.equal(result.mimeType, 'image/png');
    assert.equal(result.resized, false);
    assert.equal(canvases.length, 0);
  });
});

test('large charts use one proportional 2000px resize and retain their format at high quality', async () => {
  await withBrowserImage({ width: 3600, height: 2400 }, async ({ canvases, encodings, encodedBytes }) => {
    for (const mimeType of ['image/png', 'image/jpeg', 'image/webp']) {
      const result = await prepareSizeChartImage(new File([Buffer.alloc(600000, 2)], '尺码表', { type: mimeType }));
      assert.equal(result.width, 2000);
      assert.equal(result.height, 1333);
      assert.equal(result.originalWidth, 3600);
      assert.equal(result.originalHeight, 2400);
      assert.equal(result.mimeType, mimeType);
      assert.equal(result.resized, true);
      assert.deepEqual(Buffer.from(result.data, 'base64'), encodedBytes);
    }
    assert.equal(encodings.length, 3);
    assert.deepEqual(encodings.map(value => value.mimeType), ['image/png', 'image/jpeg', 'image/webp']);
    assert.ok(encodings.every(value => value.quality === 0.94));
    assert.ok(canvases.every(value => value.width === 2000 && value.height === 1333 && value.context.imageSmoothingQuality === 'high'));
  });
});

test('unsupported, empty and oversized inputs are rejected before decoding', async () => {
  await assert.rejects(prepareSizeChartImage(new File(['x'], '动图.gif', { type: 'image/gif' })), /仅支持 PNG、JPEG、WebP/);
  await assert.rejects(prepareSizeChartImage(new File([], '空图.png', { type: 'image/png' })), /空文件/);
  await assert.rejects(prepareSizeChartImage(new File([Buffer.alloc(SIZE_CHART_MAX_BYTES + 1)], '大图.png', { type: 'image/png' })), /超过 5MB/);
});

test('unsafe decoded dimensions and oversized resize output cannot be uploaded', async () => {
  await withBrowserImage({ width: 10000, height: 10000 }, async ({ canvases }) => {
    await assert.rejects(prepareSizeChartImage(new File(['x'], '图.png', { type: 'image/png' })), /图片尺寸过大/);
    assert.equal(canvases.length, 0);
  });
  await withBrowserImage({ width: 3000, height: 3000, encodedBytes: Buffer.alloc(SIZE_CHART_MAX_BYTES + 1) }, async () => {
    await assert.rejects(prepareSizeChartImage(new File(['x'], '图.png', { type: 'image/png' })), /处理后的图片仍超过 5MB/);
  });
});
