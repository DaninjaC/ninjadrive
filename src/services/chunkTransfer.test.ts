import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CHUNK_SIZE,
  formatBytes,
  formatChunkFileName,
  planFileChunks,
  resolveChunkByteRanges,
} from './chunkTransfer';

test('MAX_CHUNK_SIZE is exactly 1.9 GB and planFileChunks splits oversized files sequentially', () => {
  assert.equal(MAX_CHUNK_SIZE, 1900 * 1024 * 1024);

  const small = planFileChunks(500 * 1024 * 1024);
  assert.equal(small.length, 1);
  assert.equal(small[0].part, 1);
  assert.equal(small[0].total, 1);

  const largeSize = MAX_CHUNK_SIZE * 2 + 123_456;
  const large = planFileChunks(largeSize);
  assert.equal(large.length, 3);
  assert.equal(large[0].start, 0);
  assert.equal(large[0].end, MAX_CHUNK_SIZE);
  assert.equal(large[1].start, MAX_CHUNK_SIZE);
  assert.equal(large[1].end, MAX_CHUNK_SIZE * 2);
  assert.equal(large[2].size, 123_456);
});

test('formatChunkFileName preserves name for single part and appends .partNNN for multi-part', () => {
  assert.equal(formatChunkFileName('set.flac', 1, 1), 'set.flac');
  assert.equal(formatChunkFileName('set.flac', 1, 3), 'set.flac.part001');
  assert.equal(formatChunkFileName('set.flac', 12, 15), 'set.flac.part012');
});

test('resolveChunkByteRanges handles byte requests crossing chunk boundaries', () => {
  // 2 chunks of 1000 bytes each, total file size 1800 bytes
  const slices = resolveChunkByteRanges(1800, 1000, [501, 502], 950, 1149);
  assert.equal(slices.length, 2);
  assert.deepEqual(slices[0], {
    messageId: 501,
    chunkIndex: 0,
    offsetInChunk: 950,
    length: 50,
  });
  assert.deepEqual(slices[1], {
    messageId: 502,
    chunkIndex: 1,
    offsetInChunk: 0,
    length: 150,
  });
});

test('formatBytes uses pt-BR decimal comma formatting', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1,50 KB');
  assert.equal(formatBytes(1024 * 1024 * 48.2), '48,2 MB');
});
