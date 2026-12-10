import test from 'node:test';
import assert from 'node:assert/strict';
import {
  batchMessageIds,
  collectFolderMessageIds,
  collectSubtreeFolderIds,
  extractInitials,
  getBreadcrumbs,
  getFolderPath,
  isDescendantFolder,
  isDirectPeerInput,
  matchesQuickFilter,
  mergeDriveIndices,
  parseCaptionMetadata,
  rebuildIndexFromMessages,
  serializeCaptionMetadata,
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

test('caption metadata serializes and parses compact JSON disaster recovery payload', () => {
  const caption = serializeCaptionMetadata({
    p: '/Músicas',
    n: 'track.mp3',
    part: 2,
    total: 3,
    size: 4_000_000_000,
    mime: 'audio/mpeg',
  });
  const parsed = parseCaptionMetadata(caption);
  assert.ok(parsed);
  assert.equal(parsed.p, '/Músicas');
  assert.equal(parsed.n, 'track.mp3');
  assert.equal(parsed.part, 2);
  assert.equal(parsed.total, 3);
  assert.equal(parsed.size, 4_000_000_000);
  assert.equal(parseCaptionMetadata('invalid text without json'), null);
});

test('mergeDriveIndices preserves additions from both local and remote devices', () => {
  const local: DriveIndex = {
    version: 1,
    lastActivityAt: '2026-12-10T10:00:00Z',
    folders: [{id: 'f-local', name: 'Local', parentId: null, createdAt: '2026-12-10T10:00:00Z'}],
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
  };

  const remote: DriveIndex = {
    version: 1,
    lastActivityAt: '2026-12-09T10:00:00Z',
    folders: [{id: 'f-remote', name: 'Remota', parentId: null, createdAt: '2026-12-09T10:00:00Z'}],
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
    ],
  };

  const merged = mergeDriveIndices(local, remote);
  assert.equal(merged.folders.length, 2);
  assert.equal(merged.files.length, 2);
  assert.equal(merged.lastActivityAt, '2026-12-10T10:00:00Z');
});

test('rebuildIndexFromMessages reconstructs nested folders and ordered multi-part chunks', () => {
  const rebuilt = rebuildIndexFromMessages([
    {
      id: 10,
      fileName: 'index.json',
      caption: 'NinjaDrive Index',
      size: 512,
    },
    {
      id: 22,
      caption: '{"p":"/Músicas/Sets","n":"dj_set.wav","part":2,"total":2,"size":2500000000}',
      fileName: 'dj_set.wav.part002',
      size: 600_000_000,
      mimeType: 'audio/wav',
    },
    {
      id: 21,
      caption: '{"p":"/Músicas/Sets","n":"dj_set.wav","part":1,"total":2,"size":2500000000}',
      fileName: 'dj_set.wav.part001',
      size: 1_900_000_000,
      mimeType: 'audio/wav',
    },
    {
      id: 30,
      fileName: 'manual_solto.pdf',
      size: 120_000,
      mimeType: 'application/pdf',
    },
  ]);

  assert.equal(rebuilt.folders.length, 2);
  assert.equal(rebuilt.files.length, 2);

  const djSet = rebuilt.files.find((f) => f.name === 'dj_set.wav');
  assert.ok(djSet);
  assert.equal(djSet.isChunked, true);
  assert.deepEqual(djSet.messageIds, [21, 22]);
  assert.equal(djSet.size, 2_500_000_000);
  assert.equal(matchesQuickFilter(djSet, 'audio'), true);

  const orphan = rebuilt.files.find((f) => f.name === 'manual_solto.pdf');
  assert.ok(orphan);
  assert.equal(orphan.folderId, null);
  assert.equal(matchesQuickFilter(orphan, 'documents'), true);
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

test('collectFolderMessageIds gathers files recursively from folder and nested subfolders', () => {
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
