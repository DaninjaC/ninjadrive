import test from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'buffer';
import {Api} from 'telegram';
import {CustomFile} from 'telegram/client/uploads';
import {
  GRAMJS_DIRECT_CUSTOM_FILE_LIMIT,
  createGramJsCustomFile,
  sendCustomFileToPeer,
  type GramJsUploadClient,
} from './telegramUpload';

test('createGramJsCustomFile converts Blob, ArrayBuffer, and Uint8Array into a CustomFile with real Buffer', async () => {
  const fromBlob = await createGramJsCustomFile(
    'musica.mp3',
    new Blob([new Uint8Array([1, 2, 3, 4])])
  );
  assert.ok(fromBlob instanceof CustomFile);
  assert.equal(fromBlob.name, 'musica.mp3');
  assert.equal(fromBlob.size, 4);
  assert.equal(fromBlob.path, '');
  assert.equal(Buffer.isBuffer(fromBlob.buffer), true);
  assert.deepEqual(Array.from(fromBlob.buffer!), [1, 2, 3, 4]);

  const uint8 = new Uint8Array([10, 20, 30, 40, 50]).subarray(1, 4);
  const fromSubarray = await createGramJsCustomFile('index.json', uint8);
  assert.equal(fromSubarray.size, 3);
  assert.equal(Buffer.isBuffer(fromSubarray.buffer), true);
  assert.deepEqual(Array.from(fromSubarray.buffer!), [20, 30, 40]);

  const rawBuf = new Uint8Array([9, 8]).buffer;
  const fromArrayBuffer = await createGramJsCustomFile('foto.png', rawBuf);
  assert.equal(fromArrayBuffer.size, 2);
  assert.equal(Buffer.isBuffer(fromArrayBuffer.buffer), true);
  assert.deepEqual(Array.from(fromArrayBuffer.buffer!), [9, 8]);
});

test('sendCustomFileToPeer sends files <= 20 MB directly via sendFile with forceDocument: true and named Buffer', async () => {
  let uploadFileCalled = false;
  const sendCalls: Array<Parameters<GramJsUploadClient<string>['sendFile']>[1]> =
    [];

  const mockClient: GramJsUploadClient<string> = {
    uploadFile: async () => {
      uploadFileCalled = true;
      throw new Error('Should not call uploadFile for <= 20 MB payloads');
    },
    sendFile: async (_peer, params) => {
      sendCalls.push(params);
      return {id: 101};
    },
  };

  const result = await sendCustomFileToPeer(mockClient, 'channel-ref', {
    fileName: 'index.json',
    data: new TextEncoder().encode('{"version":2}'),
    caption: 'NinjaDrive Index',
    silent: true,
  });

  assert.equal(result.id, 101);
  assert.equal(uploadFileCalled, false);
  assert.equal(sendCalls.length, 1);
  const sendParams = sendCalls[0];
  assert.equal(sendParams.forceDocument, true);
  assert.equal(Buffer.isBuffer(sendParams.file), true);
  const sentBuf = sendParams.file as Buffer & {name?: string};
  assert.equal(sentBuf.name, 'index.json');
  assert.equal(sentBuf.byteLength, 13);
});

test('sendCustomFileToPeer uploads files > 20 MB via uploadFile with explicit maxBufferSize before sendFile', async () => {
  const bigSize = GRAMJS_DIRECT_CUSTOM_FILE_LIMIT + 1024;
  const bigPayload = new Uint8Array(bigSize);

  const uploadCalls: Array<
    Parameters<GramJsUploadClient<string>['uploadFile']>[0]
  > = [];
  const sendCalls: Array<Parameters<GramJsUploadClient<string>['sendFile']>[1]> =
    [];

  const fakeHandle = new Api.InputFileBig({
    id: 999 as unknown as never,
    parts: 42,
    name: 'dj_set.flac',
  });

  const mockClient: GramJsUploadClient<string> = {
    uploadFile: async (params) => {
      uploadCalls.push(params);
      params.onProgress?.(0.5);
      return fakeHandle;
    },
    sendFile: async (_peer, params) => {
      sendCalls.push(params);
      return {id: 202};
    },
  };

  const progressValues: number[] = [];
  const result = await sendCustomFileToPeer(mockClient, 'channel-ref', {
    fileName: 'dj_set.flac',
    data: bigPayload,
    caption: '{"p":"/Sets","n":"dj_set.flac","i":1,"t":1}',
    onProgress: (r) => progressValues.push(r),
  });

  assert.equal(result.id, 202);
  assert.equal(uploadCalls.length, 1);
  const uploadParams = uploadCalls[0];
  assert.ok(uploadParams.file instanceof CustomFile);
  assert.equal(Buffer.isBuffer(uploadParams.file.buffer), true);
  assert.equal(uploadParams.maxBufferSize, bigSize);
  assert.deepEqual(progressValues, [0.5]);

  assert.equal(sendCalls.length, 1);
  const sendParams = sendCalls[0];
  assert.equal(sendParams.file, fakeHandle);
  assert.equal(sendParams.forceDocument, true);
  assert.equal(sendParams.attributes?.length, 1);
  assert.ok(
    sendParams.attributes![0] instanceof Api.DocumentAttributeFilename
  );
  assert.equal(
    (sendParams.attributes![0] as Api.DocumentAttributeFilename).fileName,
    'dj_set.flac'
  );
});
