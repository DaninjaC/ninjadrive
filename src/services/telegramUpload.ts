import {Buffer} from 'buffer';
import {Api} from 'telegram';
import {CustomFile} from 'telegram/client/uploads';
import type {EntityLike} from 'telegram/define';

/**
 * GramJS's `client.sendFile` calls `uploadFile` without forwarding `maxBufferSize`,
 * which defaults to `20 * 1024 * 1024 - 1`. For any payload larger than that,
 * GramJS ignores `customFile.buffer` and reads `customFile.path`, throwing:
 * "Either one of `buffer` or `filePath` should be specified" when `path === ''`.
 */
export const GRAMJS_DIRECT_CUSTOM_FILE_LIMIT = 20 * 1024 * 1024 - 1;

export type UploadableBinary = Blob | ArrayBuffer | Uint8Array;
export type NamedBuffer = Buffer & {name?: string};

export interface GramJsUploadClient<TPeer = EntityLike> {
  uploadFile: (params: {
    file: CustomFile;
    workers: number;
    maxBufferSize?: number;
    onProgress?: (progress: number) => void;
  }) => Promise<Api.InputFile | Api.InputFileBig>;
  sendFile: (
    entity: TPeer,
    params: {
      file: NamedBuffer | CustomFile | Api.InputFile | Api.InputFileBig;
      caption?: string;
      forceDocument?: boolean;
      silent?: boolean;
      attributes?: Api.TypeDocumentAttribute[];
      progressCallback?: (progress: number) => void;
    }
  ) => Promise<{id: number}>;
}

/**
 * Converts a browser Blob, ArrayBuffer, or Uint8Array into a genuine Node `Buffer`
 * instance from the `buffer` package so GramJS works reliably in browsers & Android WebView.
 */
export async function toNodeBuffer(data: UploadableBinary): Promise<Buffer> {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof Uint8Array) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  return Buffer.from(await data.arrayBuffer());
}

/**
 * Creates a named Node `Buffer` (`buf.name = fileName`) accepted natively by GramJS
 * `client.sendFile` without relying on cross-bundle `instanceof CustomFile` checks.
 */
export async function createNamedBuffer(
  fileName: string,
  data: UploadableBinary
): Promise<NamedBuffer> {
  const buf = (await toNodeBuffer(data)) as NamedBuffer;
  buf.name = fileName;
  return buf;
}

/**
 * Instantiates a GramJS `CustomFile` backed by a real Node `Buffer` instance.
 */
export async function createGramJsCustomFile(
  fileName: string,
  data: UploadableBinary
): Promise<CustomFile> {
  const fileBuffer = await toNodeBuffer(data);
  return new CustomFile(fileName, fileBuffer.byteLength, '', fileBuffer);
}

/**
 * Uploads and sends a binary payload to a Telegram peer with `forceDocument: true`
 * (zero compression).
 *
 * - Payloads <= 20 MB - 1 byte: passed directly as a named `Buffer` (`buf.name = fileName`)
 *   to `client.sendFile` (GramJS converts it internally via `Buffer.isBuffer`).
 * - Payloads > 20 MB - 1 byte: uploaded first via `client.uploadFile` using a `CustomFile`
 *   with explicit `maxBufferSize: customFile.size` so GramJS uses `customFile.buffer`
 *   instead of requiring a filesystem `filePath`, then sent via `client.sendFile`.
 */
export async function sendCustomFileToPeer<TPeer = EntityLike>(
  client: GramJsUploadClient<TPeer>,
  peer: TPeer,
  opts: {
    fileName: string;
    data: UploadableBinary;
    caption?: string;
    silent?: boolean;
    onProgress?: (ratio: number) => void;
  }
): Promise<{id: number}> {
  const fileBuffer = await toNodeBuffer(opts.data);

  if (fileBuffer.byteLength > GRAMJS_DIRECT_CUSTOM_FILE_LIMIT) {
    const customFile = new CustomFile(
      opts.fileName,
      fileBuffer.byteLength,
      '',
      fileBuffer
    );
    const uploadedHandle = await client.uploadFile({
      file: customFile,
      workers: 1,
      maxBufferSize: customFile.size,
      onProgress: opts.onProgress,
    });

    return client.sendFile(peer, {
      file: uploadedHandle,
      caption: opts.caption,
      forceDocument: true,
      silent: opts.silent ?? true,
      attributes: [
        new Api.DocumentAttributeFilename({fileName: opts.fileName}),
      ],
    });
  }

  const namedBuf = fileBuffer as NamedBuffer;
  namedBuf.name = opts.fileName;

  return client.sendFile(peer, {
    file: namedBuf,
    caption: opts.caption,
    forceDocument: true,
    silent: opts.silent ?? true,
    progressCallback: opts.onProgress,
  });
}
