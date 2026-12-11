import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DownloadIntegrityError,
  MAX_CHUNK_SIZE,
  downloadFileFromDrive,
  formatBytes,
  formatChunkFileName,
  planFileChunks,
  resolveChunkByteRanges,
  uploadFileToDrive,
} from './chunkTransfer';
import type {DriveFile} from '../types/drive';

test('MAX_CHUNK_SIZE is exactly 256 MB and planFileChunks splits oversized files sequentially', () => {
  assert.equal(MAX_CHUNK_SIZE, 256 * 1024 * 1024);

  const small = planFileChunks(128 * 1024 * 1024);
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

test('resolveChunkByteRanges handles byte requests crossing chunk boundaries for any per-file chunkSize', () => {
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

test('uploadFileToDrive cleans up already-uploaded orphan chunks if a later part fails', async () => {
  const payload = new Uint8Array(250);
  const file = new File([payload], 'backup.tar', {type: 'application/x-tar'});
  const deletedBatches: number[][] = [];
  let partAttempt = 0;

  await assert.rejects(
    async () => {
      await uploadFileToDrive({
        file,
        folderId: 'f1',
        folderPath: '/Backups',
        chunkSize: 100, // forces 3 parts: 100, 100, 50
        uploadChunkToTelegram: async () => {
          partAttempt += 1;
          if (partAttempt === 3) {
            throw new Error('FLOOD_WAIT_30');
          }
          return 700 + partAttempt;
        },
        deleteUploadedChunks: async (ids) => {
          deletedBatches.push(ids);
        },
        onTaskUpdate: () => undefined,
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('parte 3/3'));
      assert.ok(err.message.includes('2 partes parciais foram removidas'));
      return true;
    }
  );

  assert.equal(partAttempt, 3);
  assert.deepEqual(deletedBatches, [[701, 702]]);
});

test('downloadFileFromDrive blocks incomplete files and rejects truncated byte streams', async () => {
  const incompleteFile: DriveFile = {
    id: 'inc-1',
    name: 'quebrado.zip',
    folderId: null,
    size: 500,
    mimeType: 'application/zip',
    createdAt: '2026-12-10T00:00:00Z',
    messageIds: [11, 13],
    isChunked: true,
    chunkSize: 200,
    incomplete: true,
    expectedParts: 3,
  };

  await assert.rejects(
    async () => {
      await downloadFileFromDrive({
        file: incompleteFile,
        downloadChunkFromTelegram: async () => undefined,
        onTaskUpdate: () => undefined,
      });
    },
    (err: unknown) => err instanceof DownloadIntegrityError
  );

  const truncatedFile: DriveFile = {
    id: 'trunc-1',
    name: 'video.mp4',
    folderId: null,
    size: 1000,
    mimeType: 'video/mp4',
    createdAt: '2026-12-10T00:00:00Z',
    messageIds: [21],
    isChunked: false,
    chunkSize: MAX_CHUNK_SIZE,
  };

  await assert.rejects(
    async () => {
      await downloadFileFromDrive({
        file: truncatedFile,
        downloadChunkFromTelegram: async ({onChunkData}) => {
          // Simulate silent truncation: only 400 bytes out of 1000 arrive
          await onChunkData(new Uint8Array(400));
        },
        onTaskUpdate: () => undefined,
      });
    },
    (err: unknown) => {
      assert.ok(err instanceof DownloadIntegrityError);
      assert.ok(err.message.includes('400/1000 bytes'));
      return true;
    }
  );
});

test('formatBytes uses pt-BR decimal comma formatting', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1536), '1,50 KB');
  assert.equal(formatBytes(1024 * 1024 * 48.2), '48,2 MB');
});
