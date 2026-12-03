import { Injectable, HttpStatus } from '@nestjs/common';
import {
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'stream';
import { AppConfig, MinioNodeConfig } from '../common/config';
import { AppError } from '../common/envelope';

export interface MinioUploadResult {
  storedNode: 'minio-1' | 'minio-2';
  targetNode: 'minio-1' | 'minio-2' | null;
  bucket: string;
  objectKey: string;
  etag: string | null;
  usedFallback: boolean;
}

export interface MinioDownloadResult {
  buffer: Buffer;
  contentType: string;
  contentLength: number;
  sourceNode: string;
}

export interface MinioHealthSummary {
  primary: 'ok' | 'degraded' | 'error';
  secondary: 'ok' | 'degraded' | 'error';
}

interface NodeClient {
  cfg: MinioNodeConfig;
  client: S3Client;
  probeClient: S3Client;
  inFlightProbe?: Promise<boolean>;
  lastProbe?: { healthy: boolean; expiresAt: number };
}

@Injectable()
export class MinioStorageService {
  private readonly primary: NodeClient;
  private readonly secondary: NodeClient | null;
  private readonly timeoutMs: number;
  private readonly healthProbeTimeoutMs: number;
  private readonly healthProbeCacheMs: number;

  constructor(config: AppConfig) {
    this.timeoutMs = config.minio.timeoutMs;
    this.healthProbeTimeoutMs = Math.min(
      config.minio.timeoutMs,
      config.minio.healthProbeTimeoutMs || 700,
    );
    this.healthProbeCacheMs = Math.max(0, config.minio.healthProbeCacheMs ?? 2500);
    this.primary = this.createNodeClient(config.minio.primary);
    this.secondary = config.minio.secondary
      ? this.createNodeClient(config.minio.secondary)
      : null;
  }

  private createNodeClient(cfg: MinioNodeConfig): NodeClient {
    const baseOpts = {
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: cfg.accessKey,
        secretAccessKey: cfg.secretKey,
      },
    };
    return {
      cfg,
      client: new S3Client({ ...baseOpts, maxAttempts: 1 }),
      probeClient: new S3Client({ ...baseOpts, maxAttempts: 1 }),
    };
  }

  private async sendWithTimeout<T>(
    sendFn: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number,
    label: string,
  ): Promise<T> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        sendFn(controller.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error(`${label} timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Least-privilege, fast-fail health probe restricted to the audio bucket.
   * Coalesces concurrent probes and briefly caches results (2.5s default) so
   * overlapping /api/v1/health checks never starve libuv's DNS threadpool when a
   * MinIO host is unreachable.
   */
  private async probeBucketHealth(node: NodeClient): Promise<boolean> {
    const now = Date.now();
    if (this.healthProbeCacheMs > 0 && node.lastProbe && node.lastProbe.expiresAt > now) {
      return node.lastProbe.healthy;
    }
    if (node.inFlightProbe) {
      return node.inFlightProbe;
    }

    const run = this.executeBucketProbe(node)
      .then((healthy) => {
        if (this.healthProbeCacheMs > 0) {
          node.lastProbe = {
            healthy,
            expiresAt: Date.now() + this.healthProbeCacheMs,
          };
        }
        return healthy;
      })
      .finally(() => {
        node.inFlightProbe = undefined;
      });

    node.inFlightProbe = run;
    return run;
  }

  private async executeBucketProbe(node: NodeClient): Promise<boolean> {
    const deadline = Date.now() + this.healthProbeTimeoutMs;
    const remainingMs = () => Math.max(1, deadline - Date.now());

    try {
      await this.sendWithTimeout(
        (abortSignal) =>
          node.probeClient.send(new HeadBucketCommand({ Bucket: node.cfg.bucket }), {
            abortSignal,
          }),
        remainingMs(),
        `HeadBucket(${node.cfg.nodeId})`,
      );
      return true;
    } catch (err: unknown) {
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      // If policy is strictly object-scoped (no s3:ListBucket on bucket ARN),
      // verify reachability & object-level access via HeadObject (404 = healthy & authorized).
      if (status === 403 && Date.now() < deadline) {
        try {
          await this.sendWithTimeout(
            (abortSignal) =>
              node.probeClient.send(
                new HeadObjectCommand({
                  Bucket: node.cfg.bucket,
                  Key: '__health_probe__',
                }),
                { abortSignal },
              ),
            remainingMs(),
            `HeadObject(${node.cfg.nodeId})`,
          );
          return true;
        } catch (objErr: unknown) {
          const objStatus = (objErr as { $metadata?: { httpStatusCode?: number } })?.$metadata
            ?.httpStatusCode;
          const objName = (objErr as { name?: string })?.name;
          if (objStatus === 404 || objName === 'NotFound' || objName === 'NoSuchKey') {
            return true;
          }
          return false;
        }
      }
      return false;
    }
  }

  private async putToNode(
    node: NodeClient,
    objectKey: string,
    body: Buffer,
    contentType: string,
    metadata: Record<string, string>,
  ): Promise<string | null> {
    // Directly write object to pre-provisioned private audio bucket without calling CreateBucket.
    const result = await this.sendWithTimeout(
      (abortSignal) =>
        node.client.send(
          new PutObjectCommand({
            Bucket: node.cfg.bucket,
            Key: objectKey,
            Body: body,
            ContentType: contentType,
            Metadata: metadata,
          }),
          { abortSignal },
        ),
      this.timeoutMs,
      `PutObject(${node.cfg.nodeId})`,
    );
    return result.ETag ? result.ETag.replace(/"/g, '') : null;
  }

  async uploadAudioWithFallback(options: {
    objectKey: string;
    body: Buffer;
    contentType: string;
    sha256: string;
    attendanceId: string;
    logbookId: string;
  }): Promise<MinioUploadResult> {
    const metadata = {
      sha256: options.sha256,
      'attendance-id': options.attendanceId,
      'logbook-id': options.logbookId,
    };

    try {
      const etag = await this.putToNode(
        this.primary,
        options.objectKey,
        options.body,
        options.contentType,
        metadata,
      );
      return {
        storedNode: this.primary.cfg.nodeId === 'minio-2' ? 'minio-2' : 'minio-1',
        targetNode: this.secondary
          ? this.secondary.cfg.nodeId === 'minio-1'
            ? 'minio-1'
            : 'minio-2'
          : null,
        bucket: this.primary.cfg.bucket,
        objectKey: options.objectKey,
        etag,
        usedFallback: false,
      };
    } catch (primaryErr) {
      // eslint-disable-next-line no-console
      console.warn(
        `[MinioStorageService] Primary (${this.primary.cfg.nodeId}) upload failed, falling back:`,
        primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
      );

      if (!this.secondary) {
        throw new AppError({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          code: 'STORAGE_UNAVAILABLE',
          message: 'Penyimpanan audio sedang tidak tersedia. Silakan coba lagi.',
          retryable: true,
        });
      }

      try {
        const etag = await this.putToNode(
          this.secondary,
          options.objectKey,
          options.body,
          options.contentType,
          metadata,
        );
        return {
          storedNode: this.secondary.cfg.nodeId === 'minio-1' ? 'minio-1' : 'minio-2',
          targetNode: this.primary.cfg.nodeId === 'minio-2' ? 'minio-2' : 'minio-1',
          bucket: this.secondary.cfg.bucket,
          objectKey: options.objectKey,
          etag,
          usedFallback: true,
        };
      } catch (secondaryErr) {
        // eslint-disable-next-line no-console
        console.error(
          `[MinioStorageService] Secondary (${this.secondary.cfg.nodeId}) upload also failed:`,
          secondaryErr instanceof Error ? secondaryErr.message : String(secondaryErr),
        );
        throw new AppError({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          code: 'STORAGE_UNAVAILABLE',
          message: 'Seluruh node penyimpanan audio sedang tidak tersedia. Silakan coba lagi.',
          retryable: true,
        });
      }
    }
  }

  private async getFromNode(node: NodeClient, objectKey: string): Promise<MinioDownloadResult> {
    const res = await this.sendWithTimeout(
      (abortSignal) =>
        node.client.send(
          new GetObjectCommand({
            Bucket: node.cfg.bucket,
            Key: objectKey,
          }),
          { abortSignal },
        ),
      this.timeoutMs,
      `GetObject(${node.cfg.nodeId})`,
    );

    if (!res.Body) {
      throw new Error('Empty S3 body');
    }

    const buffer = await streamToBuffer(res.Body as Readable | Uint8Array);
    return {
      buffer,
      contentType: res.ContentType || 'audio/mp4',
      contentLength: res.ContentLength ?? buffer.length,
      sourceNode: node.cfg.nodeId,
    };
  }

  async downloadAudioWithFallback(
    objectKey: string,
    preferredNodeId?: string | null,
  ): Promise<MinioDownloadResult> {
    const ordered: NodeClient[] = [];
    if (this.secondary && preferredNodeId === this.secondary.cfg.nodeId) {
      ordered.push(this.secondary, this.primary);
    } else {
      ordered.push(this.primary);
      if (this.secondary) ordered.push(this.secondary);
    }

    let lastErr: unknown;
    for (const node of ordered) {
      try {
        return await this.getFromNode(node, objectKey);
      } catch (err) {
        lastErr = err;
      }
    }

    const statusCode = (lastErr as { $metadata?: { httpStatusCode?: number } })?.$metadata
      ?.httpStatusCode;
    const errName = (lastErr as { name?: string })?.name;
    if (statusCode === 404 || errName === 'NoSuchKey') {
      throw new AppError({
        status: HttpStatus.NOT_FOUND,
        code: 'OBJECT_NOT_FOUND',
        message: 'Berkas audio tidak ditemukan pada node penyimpanan yang aktif.',
        retryable: false,
      });
    }

    throw new AppError({
      status: HttpStatus.SERVICE_UNAVAILABLE,
      code: 'STORAGE_UNAVAILABLE',
      message: 'Berkas audio sementara tidak dapat diakses dari penyimpanan.',
      retryable: true,
    });
  }

  async checkHealthSummary(): Promise<MinioHealthSummary> {
    const checkOne = async (node: NodeClient | null): Promise<'ok' | 'degraded' | 'error'> => {
      if (!node) return 'degraded';
      const healthy = await this.probeBucketHealth(node);
      return healthy ? 'ok' : 'error';
    };
    const [primary, secondary] = await Promise.all([
      checkOne(this.primary),
      checkOne(this.secondary),
    ]);
    return { primary, secondary };
  }
}

async function streamToBuffer(
  body: Readable | Uint8Array | AsyncIterable<Uint8Array>,
): Promise<Buffer> {
  if (body instanceof Uint8Array) {
    return Buffer.from(body);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array | Buffer | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
