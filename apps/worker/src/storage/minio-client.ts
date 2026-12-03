import { createHash } from 'node:crypto';
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type {
  MinioNodeConfig,
  MinioNodeId,
  MinioStorageClient,
  ObjectHeadResult,
  ObjectReadResult,
} from '../types.js';

export function computeSha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function normalizeEtag(etag?: string | null): string | null {
  if (!etag) return null;
  return etag.replace(/^"+|"+$/g, '').trim() || null;
}

async function streamToBuffer(body: unknown): Promise<Buffer> {
  if (!body) {
    throw new Error('Empty S3 object body');
  }
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  if (typeof (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray === 'function') {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
    return Buffer.from(bytes);
  }
  if (typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Uint8Array>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new Error('Unsupported S3 object stream type');
}

export class AwsMinioStorageClient implements MinioStorageClient {
  readonly nodeId: MinioNodeId;
  readonly bucket: string;
  private readonly s3: S3Client;
  private readonly requestTimeoutMs: number;

  constructor(config: MinioNodeConfig, requestTimeoutMs = 8000) {
    this.nodeId = config.nodeId;
    this.bucket = config.bucket;
    this.requestTimeoutMs = requestTimeoutMs;
    this.s3 = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKey,
        secretAccessKey: config.secretKey,
      },
      // Fail fast per node so MinioNodeRegistry.readWithFallback and ReplicationWorker
      // can switch nodes or enter RETRY_WAIT well within the lease window.
      maxAttempts: 1,
    });
  }

  async getObject(bucket: string, objectKey: string): Promise<ObjectReadResult> {
    const response = await this.s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: objectKey,
      }),
      { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
    );

    const buffer = await streamToBuffer(response.Body);
    const sha256 = computeSha256Hex(buffer);

    return {
      buffer,
      contentType: response.ContentType ?? 'audio/mp4',
      etag: normalizeEtag(response.ETag),
      sha256,
      sourceNode: this.nodeId,
    };
  }

  async putObject(
    bucket: string,
    objectKey: string,
    body: Buffer,
    contentType: string,
    sha256: string,
  ): Promise<{ etag: string | null }> {
    // Least-privilege runtime: bucket is pre-provisioned by MinIO init; never call CreateBucket at runtime.
    const response = await this.s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: body,
        ContentType: contentType,
        Metadata: {
          sha256,
        },
      }),
      { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
    );

    return {
      etag: normalizeEtag(response.ETag),
    };
  }

  async headObject(bucket: string, objectKey: string): Promise<ObjectHeadResult> {
    try {
      const response = await this.s3.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: objectKey,
        }),
        { abortSignal: AbortSignal.timeout(this.requestTimeoutMs) },
      );
      return {
        exists: true,
        contentLength: response.ContentLength ?? null,
        etag: normalizeEtag(response.ETag),
        sha256Metadata: response.Metadata?.sha256 ?? null,
      };
    } catch (err: unknown) {
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      const name = (err as { name?: string })?.name;
      if (status === 404 || name === 'NotFound' || name === 'NoSuchKey') {
        return {
          exists: false,
          contentLength: null,
          etag: null,
          sha256Metadata: null,
        };
      }
      throw err;
    }
  }
}

export class MinioNodeRegistry {
  private readonly nodes = new Map<MinioNodeId, MinioStorageClient>();
  private readonly orderedIds: MinioNodeId[] = [];

  constructor(clients: MinioStorageClient[]) {
    for (const client of clients) {
      this.nodes.set(client.nodeId, client);
      this.orderedIds.push(client.nodeId);
    }
  }

  getNode(nodeId: MinioNodeId): MinioStorageClient | undefined {
    return this.nodes.get(nodeId);
  }

  listNodeIds(): MinioNodeId[] {
    return [...this.orderedIds];
  }

  /**
   * Read an object preferring the recorded primary node, falling back to any other registered MinIO node
   * if the preferred node is temporarily unreachable or missing the object.
   */
  async readWithFallback(
    preferredNodeId: MinioNodeId,
    bucket: string,
    objectKey: string,
  ): Promise<ObjectReadResult> {
    const attemptOrder: MinioNodeId[] = [];
    if (this.nodes.has(preferredNodeId)) {
      attemptOrder.push(preferredNodeId);
    }
    for (const id of this.orderedIds) {
      if (!attemptOrder.includes(id)) {
        attemptOrder.push(id);
      }
    }

    let lastError: unknown;
    for (const nodeId of attemptOrder) {
      const client = this.nodes.get(nodeId)!;
      try {
        return await client.getObject(bucket, objectKey);
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`Unable to read ${bucket}/${objectKey} from any MinIO node`);
  }
}
