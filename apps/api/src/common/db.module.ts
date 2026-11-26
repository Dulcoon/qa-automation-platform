import { Global, Inject, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import type { Pool } from 'pg';
import {
  auditEvents,
  createDb,
  createDbPool,
  decryptSecret,
  encryptSecret,
  maskSecret,
  type QaDatabase,
} from '@qa-platform/db';

export const QA_DB = Symbol('QA_DB');
export const QA_PG_POOL = Symbol('QA_PG_POOL');

@Injectable()
export class CryptoService {
  private getMasterKey(): string {
    const key = process.env.MASTER_ENCRYPTION_KEY;
    if (!key) {
      throw new Error('MASTER_ENCRYPTION_KEY is not configured.');
    }
    return key;
  }

  private getKeyVersion(): string {
    return process.env.MASTER_KEY_VERSION ?? 'v1';
  }

  encrypt(plaintext: string): { ciphertext: string; keyVersion: string; masked: string } {
    const keyVersion = this.getKeyVersion();
    const ciphertext = encryptSecret(plaintext, this.getMasterKey(), keyVersion);
    return {
      ciphertext,
      keyVersion,
      masked: maskSecret(plaintext),
    };
  }

  decrypt(ciphertext: string): string {
    return decryptSecret(ciphertext, this.getMasterKey());
  }

  mask(plaintext: string): string {
    return maskSecret(plaintext);
  }
}

@Injectable()
export class AuditService {
  constructor(@Inject(QA_DB) private readonly db: QaDatabase) { }

  async log(input: {
    workspaceId: string;
    actorUserId?: string | null;
    projectId?: string | null;
    eventType: string;
    resourceType: string;
    resourceId?: string | null;
    metadataRedacted?: Record<string, unknown>;
  }): Promise<void> {
    await this.db.insert(auditEvents).values({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId ?? null,
      projectId: input.projectId ?? null,
      eventType: input.eventType,
      resourceType: input.resourceType,
      resourceId: input.resourceId ?? null,
      metadataRedacted: input.metadataRedacted ?? {},
    });
  }
}

@Global()
@Module({
  providers: [
    {
      provide: QA_PG_POOL,
      useFactory: () => {
        const connectionString =
          process.env.DATABASE_URL ??
          'postgresql://qa_app:change_me@127.0.0.1:5432/qa_automation_platform';
        return createDbPool(connectionString);
      },
    },
    {
      provide: QA_DB,
      inject: [QA_PG_POOL],
      useFactory: (pool: Pool) => createDb(pool),
    },
    CryptoService,
    AuditService,
  ],
  exports: [QA_DB, QA_PG_POOL, CryptoService, AuditService],
})
export class DbModule implements OnModuleDestroy {
  constructor(@Inject(QA_PG_POOL) private readonly pool: Pool) { }

  async onModuleDestroy() {
    await this.pool.end();
  }
}

