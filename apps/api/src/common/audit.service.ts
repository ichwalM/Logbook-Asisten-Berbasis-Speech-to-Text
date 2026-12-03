import { Injectable } from '@nestjs/common';
import { DatabaseService, QueryExecutor } from '../db/database.service';
import { generateUuidV7, toMysqlDatetime } from './uuid';

export interface AuditEntry {
  actorUserId: string | null;
  actorRole: string | null;
  eventType: string;
  entityType: string;
  entityId: string | null;
  requestId?: string | null;
  instanceId?: string | null;
  metadata?: Record<string, unknown> | null;
}

@Injectable()
export class AuditService {
  constructor(private readonly db: DatabaseService) {}

  async log(entry: AuditEntry, conn?: QueryExecutor): Promise<void> {
    await this.db.execute(
      `INSERT INTO audit_logs (
         audit_id, actor_user_id, actor_role, event_type, entity_type, entity_id,
         request_id, instance_id, metadata_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        generateUuidV7(),
        entry.actorUserId,
        entry.actorRole,
        entry.eventType,
        entry.entityType,
        entry.entityId,
        entry.requestId ?? null,
        entry.instanceId ?? null,
        entry.metadata ? JSON.stringify(entry.metadata) : null,
        toMysqlDatetime(),
      ],
      conn,
    );
  }
}
