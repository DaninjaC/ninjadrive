import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CAPTION_LENGTH,
  batchMessageIds,
  collectFolderMessageIds,
  collectSubtreeFolderIds,
  emptyTrash,
  extractInitials,
  getBreadcrumbs,
  getDaysInTrash,
  getFolderPath,
  isDescendantFolder,
  isDirectPeerInput,
  isExpiredInTrash,
  matchesQuickFilter,
  mergeDriveIndices,
  parseCaptionMetadata,
  permanentlyDeleteFile,
  permanentlyDeleteFolder,
  pruneTombstones,
  rebuildIndexFromMessages,
  restoreFile,
  restoreFolder,
  selectNewestIndexCandidate,
  serializeCaptionMetadata,
  softDeleteFile,
  softDeleteFolder,
} from './driveIndex';
import type {DriveFolder, DriveIndex} from '../types/drive';

test('getBreadcrumbs and getFolderPath resolve nested folder hierarchies', () => {
  const folders: DriveFolder[] = [
    {id: 'f1', name: 'Músicas & Sets', parentId: null, createdAt: '2026-01-01T00:00:00Z'},
    {id: 'f2', name: 'Sets 2026', parentId: 'f1', createdAt: '2026-01-02T00:00:00Z'},
    {id: 'f3', name: 'Vinil', parentId: 'f2', createdAt: '2026-01-03T00:00:00Z'},
  ];

  const trail = getBreadcrumbs('f3', folders);
  assert.deepEqual(
    trail.map((f) => f.id),
    ['f1', 'f2', 'f3']
  );
  assert.equal(getFolderPath('f3', folders), '/Músicas & Sets/Sets 2026/Vinil');
  assert.equal(getFolderPath(null, folders), '/');
});

test('isDescendantFolder prevents circular folder moves and collectSubtreeFolderIds finds all children', () => {
  const folders: DriveFolder[] = [
    {id: 'a', name: 'A', parentId: null, createdAt: '2026-01-01T00:00:00Z'},
    {id: 'b', name: 'B', parentId: 'a', createdAt: '2026-01-01T00:00:00Z'},
    {id: 'c', name: 'C', parentId: 'b', createdAt: '2026-01-01T00:00:00Z'},
    {id: 'd', name: 'D', parentId: null, createdAt: '2026-01-01T00:00:00Z'},
  ];

  assert.equal(isDescendantFolder('a', 'a', folders), true);
  assert.equal(isDescendantFolder('c', 'a', folders), true);
  assert.equal(isDescendantFolder('d', 'a', folders), false);
  assert.equal(isDescendantFolder(null, 'a', folders), false);

  const subtree = collectSubtreeFolderIds('a', folders);
  assert.deepEqual(Array.from(subtree).sort(), ['a', 'b', 'c']);
});

test('caption metadata serializes compact i/t/cs JSON, parses legacy part/total, and never exceeds 900 chars', () => {
  const caption = serializeCaptionMetadata({
    p: '/Músicas',
    n: 'track.mp3',
    part: 2,
    total: 3,
    size: 4_000_000_000,
    mime: 'audio/mpeg',
    cs: 268_435_456,
  });
  const rawObj = JSON.parse(caption) as Record<string, unknown>;
  assert.equal(rawObj.i, 2);
  assert.equal(rawObj.t, 3);
  assert.equal(rawObj.cs, 268_435_456);

  const parsed = parseCaptionMetadata(caption);
  assert.ok(parsed);
  assert.equal(parsed.p, '/Músicas');
  assert.equal(parsed.n, 'track.mp3');
  assert.equal(parsed.part, 2);
  assert.equal(parsed.total, 3);
  assert.equal(parsed.size, 4_000_000_000);
  assert.equal(parsed.cs, 268_435_456);

  // Legacy format with part/total remains readable
  const legacyParsed = parseCaptionMetadata(
    '{"p":"/Antigos","n":"mix.wav","part":1,"total":2,"cs":1992294400}'
  );
  assert.ok(legacyParsed);
  assert.equal(legacyParsed.part, 1);
  assert.equal(legacyParsed.total, 2);
  assert.equal(legacyParsed.cs, 1_992_294_400);

  // Extremely long folder path & file name stay strictly <= 900 chars and valid JSON
  const hugePath = '/' + 'PastaMuitoLongaComAcentosÁÉÍÓÚ'.repeat(40);
  const hugeName = 'arquivo_com_nome_gigante_'.repeat(30) + '.flac';
  const truncatedCaption = serializeCaptionMetadata({
    p: hugePath,
    n: hugeName,
    part: 1,
    total: 4,
    size: 900_000_000,
    mime: 'audio/flac',
    cs: 268_435_456,
  });
  assert.ok(truncatedCaption.length <= MAX_CAPTION_LENGTH);
  const reparsed = parseCaptionMetadata(truncatedCaption);
  assert.ok(reparsed);
  assert.equal(reparsed.part, 1);
  assert.equal(reparsed.total, 4);
  assert.equal(reparsed.cs, 268_435_456);
  assert.ok(reparsed.n.endsWith('.flac'));

  assert.equal(parseCaptionMetadata('invalid text without json'), null);
});

test('mergeDriveIndices prevents resurrecting deleted items via tombstones and prunes tombstones > 90 days', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const oldTombstoneIso = '2026-08-01T00:00:00Z'; // > 90 days before Dec 10

  const local: DriveIndex = {
    version: 2,
    lastActivityAt: '2026-12-10T10:00:00Z',
    folders: [
      {id: 'f-local', name: 'Local', parentId: null, createdAt: '2026-12-10T10:00:00Z'},
    ],
    files: [
      {
        id: 'file-local',
        name: 'novo.flac',
        folderId: 'f-local',
        size: 1000,
        mimeType: 'audio/flac',
        createdAt: '2026-12-10T10:00:00Z',
        messageIds: [50],
        isChunked: false,
        chunkSize: 1900 * 1024 * 1024,
      },
    ],
    deletedFileIds: {
      'file-deleted': '2026-12-10T09:00:00Z',
      'file-expired-tombstone': oldTombstoneIso,
    },
    deletedFolderIds: {
      'f-deleted': '2026-12-10T09:00:00Z',
    },
  };

  const remote: DriveIndex = {
    version: 2,
    lastActivityAt: '2026-12-09T10:00:00Z',
    folders: [
      {id: 'f-remote', name: 'Remota', parentId: null, createdAt: '2026-12-09T10:00:00Z'},
      // Stale folder on remote device that was deleted locally
      {id: 'f-deleted', name: 'Apagada', parentId: null, createdAt: '2026-12-01T00:00:00Z'},
    ],
    files: [
      {
        id: 'file-remote',
        name: 'foto.jpg',
        folderId: 'f-remote',
        size: 2000,
        mimeType: 'image/jpeg',
        createdAt: '2026-12-09T10:00:00Z',
        messageIds: [40],
        isChunked: false,
        chunkSize: 1900 * 1024 * 1024,
      },
      // Stale file on remote device that was deleted locally
      {
        id: 'file-deleted',
        name: 'antigo.mp3',
        folderId: 'f-remote',
        size: 500,
        mimeType: 'audio/mpeg',
        createdAt: '2026-12-01T00:00:00Z',
        messageIds: [41],
        isChunked: false,
        chunkSize: 1900 * 1024 * 1024,
      },
    ],
  };

  const merged = mergeDriveIndices(local, remote, now);
  assert.deepEqual(
    merged.folders.map((f) => f.id).sort(),
    ['f-local', 'f-remote']
  );
  assert.deepEqual(
    merged.files.map((f) => f.id).sort(),
    ['file-local', 'file-remote']
  );
  assert.equal(merged.deletedFileIds?.['file-deleted'], '2026-12-10T09:00:00Z');
  assert.equal(merged.deletedFileIds?.['file-expired-tombstone'], undefined);
  assert.equal(merged.deletedFolderIds?.['f-deleted'], '2026-12-10T09:00:00Z');

  // Direct pruneTombstones check
  const pruned = pruneTombstones(
    {keep: '2026-11-01T00:00:00Z', drop: oldTombstoneIso},
    now
  );
  assert.deepEqual(Object.keys(pruned), ['keep']);
});

test('rebuildIndexFromMessages validates 1..total multi-part completeness and respects per-file cs chunkSize', () => {
  const rebuilt = rebuildIndexFromMessages([
    {
      id: 10,
      fileName: 'index.json',
      caption: 'NinjaDrive Index',
      size: 512,
    },
    {
      id: 22,
      caption: '{"p":"/Músicas/Sets","n":"dj_set.wav","part":2,"total":2,"size":2500000000,"cs":1500000000}',
      fileName: 'dj_set.wav.part002',
      size: 1_000_000_000,
      mimeType: 'audio/wav',
    },
    {
      id: 21,
      caption: '{"p":"/Músicas/Sets","n":"dj_set.wav","part":1,"total":2,"size":2500000000,"cs":1500000000}',
      fileName: 'dj_set.wav.part001',
      size: 1_500_000_000,
      mimeType: 'audio/wav',
    },
    // Multi-part file missing part 2 of 3 -> must be marked incomplete
    {
      id: 41,
      caption: '{"p":"/Backups","n":"arquivo_quebrado.zip","part":1,"total":3,"size":5000000000,"cs":1800000000}',
      fileName: 'arquivo_quebrado.zip.part001',
      size: 1_800_000_000,
      mimeType: 'application/zip',
    },
    {
      id: 43,
      caption: '{"p":"/Backups","n":"arquivo_quebrado.zip","part":3,"total":3,"size":5000000000,"cs":1800000000}',
      fileName: 'arquivo_quebrado.zip.part003',
      size: 1_400_000_000,
      mimeType: 'application/zip',
    },
    {
      id: 30,
      fileName: 'manual_solto.pdf',
      size: 120_000,
      mimeType: 'application/pdf',
    },
  ]);

  assert.equal(rebuilt.folders.length, 3);
  assert.equal(rebuilt.files.length, 3);

  const djSet = rebuilt.files.find((f) => f.name === 'dj_set.wav');
  assert.ok(djSet);
  assert.equal(djSet.isChunked, true);
  assert.equal(djSet.incomplete, undefined);
  assert.equal(djSet.chunkSize, 1_500_000_000);
  assert.deepEqual(djSet.messageIds, [21, 22]);
  assert.equal(djSet.size, 2_500_000_000);
  assert.equal(matchesQuickFilter(djSet, 'audio'), true);

  const broken = rebuilt.files.find((f) => f.name === 'arquivo_quebrado.zip');
  assert.ok(broken);
  assert.equal(broken.incomplete, true);
  assert.equal(broken.expectedParts, 3);
  assert.equal(broken.chunkSize, 1_800_000_000);
  assert.deepEqual(broken.messageIds, [41, 43]);

  const orphan = rebuilt.files.find((f) => f.name === 'manual_solto.pdf');
  assert.ok(orphan);
  assert.equal(orphan.folderId, null);
  assert.equal(orphan.incomplete, undefined);
  assert.equal(matchesQuickFilter(orphan, 'documents'), true);
});

test('30-day Trash soft-delete, restore, permanent delete, and emptyTrash lifecycle works cleanly', () => {
  const baseIndex: DriveIndex = {
    version: 2,
    lastActivityAt: '2026-11-01T10:00:00Z',
    folders: [
      {id: 'f1', name: 'Album', parentId: null, createdAt: '2026-10-01T00:00:00Z'},
      {id: 'f2', name: 'Bonus', parentId: 'f1', createdAt: '2026-10-01T00:00:00Z'},
    ],
    files: [
      {
        id: 'track1',
        name: '01.mp3',
        folderId: 'f1',
        size: 1000,
        mimeType: 'audio/mpeg',
        createdAt: '2026-10-01T00:00:00Z',
        messageIds: [101],
        isChunked: false,
        chunkSize: 1900 * 1024 * 1024,
      },
      {
        id: 'track2',
        name: '02.mp3',
        folderId: 'f2',
        size: 2000,
        mimeType: 'audio/mpeg',
        createdAt: '2026-10-01T00:00:00Z',
        messageIds: [102, 103],
        isChunked: true,
        chunkSize: 1900 * 1024 * 1024,
      },
    ],
  };

  // Soft-delete folder moves entire subtree to Lixeira without deleting messages
  const trashedAt = '2026-11-05T10:00:00Z';
  const trashed = softDeleteFolder(baseIndex, 'f1', trashedAt);
  assert.equal(trashed.folders.every((f) => f.trashedAt === trashedAt), true);
  assert.equal(trashed.files.every((f) => f.trashedAt === trashedAt), true);
  assert.equal(matchesQuickFilter(trashed.files[0], 'audio'), false);
  assert.equal(matchesQuickFilter(trashed.files[0], 'trash'), true);

  // 30-day hint calculation
  assert.equal(getDaysInTrash(trashedAt, new Date('2026-12-04T09:00:00Z')), 28);
  assert.equal(isExpiredInTrash(trashedAt, new Date('2026-12-04T09:00:00Z')), false);
  assert.equal(isExpiredInTrash(trashedAt, new Date('2026-12-06T12:00:00Z')), true);

  // Restoring a single file whose parent folder is still trashed moves it safely to root
  const singleRestored = restoreFile(trashed, 'track1', '2026-11-06T10:00:00Z');
  const restoredTrack1 = singleRestored.files.find((f) => f.id === 'track1');
  assert.ok(restoredTrack1);
  assert.equal(restoredTrack1.trashedAt, undefined);
  assert.equal(restoredTrack1.folderId, null);

  // Restoring entire folder restores subtree cleanly
  const folderRestored = restoreFolder(trashed, 'f1', '2026-11-06T10:00:00Z');
  assert.equal(folderRestored.folders.every((f) => !f.trashedAt), true);
  assert.equal(folderRestored.files.every((f) => !f.trashedAt), true);

  // Permanent delete removes item, records tombstone, and returns messageIds for Telegram revoke
  const permFile = permanentlyDeleteFile(
    softDeleteFile(baseIndex, 'track1', trashedAt),
    'track1',
    '2026-12-10T10:00:00Z'
  );
  assert.deepEqual(permFile.messageIdsToDelete, [101]);
  assert.equal(permFile.nextIndex.files.length, 1);
  assert.equal(
    permFile.nextIndex.deletedFileIds?.['track1'],
    '2026-12-10T10:00:00Z'
  );

  // Permanent delete folder revokes entire subtree
  const permFolder = permanentlyDeleteFolder(
    trashed,
    'f1',
    '2026-12-10T10:00:00Z'
  );
  assert.deepEqual(permFolder.messageIdsToDelete.sort(), [101, 102, 103]);
  assert.equal(permFolder.nextIndex.folders.length, 0);
  assert.equal(permFolder.nextIndex.files.length, 0);
  assert.ok(permFolder.nextIndex.deletedFolderIds?.['f1']);
  assert.ok(permFolder.nextIndex.deletedFolderIds?.['f2']);

  // Empty trash clears all trashed items and collects their messageIds
  const emptied = emptyTrash(trashed, '2026-12-10T10:00:00Z');
  assert.deepEqual(emptied.messageIdsToDelete.sort(), [101, 102, 103]);
  assert.equal(emptied.nextIndex.files.length, 0);
  assert.equal(emptied.nextIndex.folders.length, 0);
});

test('batchMessageIds splits large message arrays into sequential chunks of 100', () => {
  const ids = Array.from({length: 245}, (_, i) => i + 1);
  const batches = batchMessageIds(ids, 100);
  assert.equal(batches.length, 3);
  assert.equal(batches[0].length, 100);
  assert.equal(batches[1].length, 100);
  assert.equal(batches[2].length, 45);
  assert.equal(batches[0][0], 1);
  assert.equal(batches[2][44], 245);
  assert.deepEqual(batchMessageIds([]), []);
});

test('collectFolderMessageIds gathers non-trashed files recursively from folder and nested subfolders', () => {
  const folders: DriveFolder[] = [
    {id: 'f1', name: 'Músicas', parentId: null, createdAt: '2026-01-01T00:00:00Z'},
    {id: 'f2', name: 'Sub', parentId: 'f1', createdAt: '2026-01-01T00:00:00Z'},
    {id: 'f3', name: 'Outra', parentId: null, createdAt: '2026-01-01T00:00:00Z'},
  ];
  const files = [
    {
      id: 'a',
      name: 'a.mp3',
      folderId: 'f1',
      size: 100,
      mimeType: 'audio/mpeg',
      createdAt: '2026-01-01T00:00:00Z',
      messageIds: [10, 11],
      isChunked: true,
      chunkSize: 1900 * 1024 * 1024,
    },
    {
      id: 'b',
      name: 'b.mp3',
      folderId: 'f2',
      size: 100,
      mimeType: 'audio/mpeg',
      createdAt: '2026-01-01T00:00:00Z',
      messageIds: [20],
      isChunked: false,
      chunkSize: 1900 * 1024 * 1024,
    },
    {
      id: 'b-trashed',
      name: 'lixo.mp3',
      folderId: 'f2',
      size: 100,
      mimeType: 'audio/mpeg',
      createdAt: '2026-01-01T00:00:00Z',
      trashedAt: '2026-01-02T00:00:00Z',
      messageIds: [25],
      isChunked: false,
      chunkSize: 1900 * 1024 * 1024,
    },
    {
      id: 'c',
      name: 'c.jpg',
      folderId: 'f3',
      size: 100,
      mimeType: 'image/jpeg',
      createdAt: '2026-01-01T00:00:00Z',
      messageIds: [30],
      isChunked: false,
      chunkSize: 1900 * 1024 * 1024,
    },
  ];

  const collected = collectFolderMessageIds('f1', folders, files);
  assert.equal(collected.fileCount, 2);
  assert.deepEqual(collected.messageIds, [10, 11, 20]);
});

test('extractInitials and isDirectPeerInput validate Telegram usernames and phones', () => {
  assert.equal(extractInitials('DJ Nave'), 'DN');
  assert.equal(extractInitials('Aline'), 'AL');
  assert.equal(isDirectPeerInput('@aline_souza'), true);
  assert.equal(isDirectPeerInput('+5511999999999'), true);
  assert.equal(isDirectPeerInput('Aline'), false);
  assert.equal(isDirectPeerInput('@ab'), false);
});

test('selectNewestIndexCandidate picks newer unpinned recent index over older pinned index and breaks ties by messageId', () => {
  const base: DriveIndex = {
    version: 2,
    lastActivityAt: '2026-12-10T10:00:00.000Z',
    folders: [],
    files: [],
  };

  // Unpinned recent message saved after a FLOOD_WAIT on pinMessage is newer than the older pinned message
  const selected = selectNewestIndexCandidate([
    {
      messageId: 100,
      isPinned: true,
      messageTimestampMs: Date.parse('2026-12-10T10:00:00.000Z'),
      caption: 'NinjaDrive Index v2 • 2026-12-10T10:00:00.000Z',
      index: {...base, lastActivityAt: '2026-12-10T10:00:00.000Z'},
    },
    {
      messageId: 105,
      isPinned: false,
      messageTimestampMs: Date.parse('2026-12-10T10:05:00.000Z'),
      caption: 'NinjaDrive Index v2 • 2026-12-10T10:05:00.000Z',
      index: {...base, lastActivityAt: '2026-12-10T10:05:00.000Z'},
    },
  ]);
  assert.ok(selected);
  assert.equal(selected.messageId, 105);

  // Pinned message edited in-place later wins over an older unpinned message
  const editedPinned = selectNewestIndexCandidate([
    {
      messageId: 100,
      isPinned: true,
      messageTimestampMs: Date.parse('2026-12-10T11:00:00.000Z'),
      caption: 'NinjaDrive Index v2 • 2026-12-10T11:00:00.000Z',
      index: {...base, lastActivityAt: '2026-12-10T11:00:00.000Z'},
    },
    {
      messageId: 105,
      isPinned: false,
      messageTimestampMs: Date.parse('2026-12-10T10:05:00.000Z'),
      caption: 'NinjaDrive Index v2 • 2026-12-10T10:05:00.000Z',
      index: {...base, lastActivityAt: '2026-12-10T10:05:00.000Z'},
    },
  ]);
  assert.ok(editedPinned);
  assert.equal(editedPinned.messageId, 100);

  // Exact timestamp tie breaks by highest messageId
  const tie = selectNewestIndexCandidate([
    {
      messageId: 200,
      isPinned: true,
      messageTimestampMs: Date.parse('2026-12-10T12:00:00.000Z'),
      caption: 'NinjaDrive Index v2 • 2026-12-10T12:00:00.000Z',
      index: {...base, lastActivityAt: '2026-12-10T12:00:00.000Z'},
    },
    {
      messageId: 201,
      isPinned: false,
      messageTimestampMs: Date.parse('2026-12-10T12:00:00.000Z'),
      caption: 'NinjaDrive Index v2 • 2026-12-10T12:00:00.000Z',
      index: {...base, lastActivityAt: '2026-12-10T12:00:00.000Z'},
    },
  ]);
  assert.ok(tie);
  assert.equal(tie.messageId, 201);
  assert.equal(selectNewestIndexCandidate([]), null);
});
