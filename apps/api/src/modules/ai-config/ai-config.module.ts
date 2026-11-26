import crypto from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  checkModelCapabilities,
  testAiProviderConnection,
} from '@qa-platform/ai-provider-adapter';
import { resolveAndValidateHostname, validateTargetUrlSyntax } from '@qa-platform/browser-core';
import {
  aiModelProfiles,
  aiProviderConnections,
  aiTaskBindings,
  type QaDatabase,
} from '@qa-platform/db';
import { AI_PROVIDER_TYPES, AI_TASK_TYPES } from '@qa-platform/shared-types';
import { AuditService, CryptoService, QA_DB } from '../../common/db.module';
import {
  CsrfGuard,
  RequirePermissions,
  type RequestWithSession,
  SessionAuthGuard,
  WorkspaceRbacGuard,
} from '../../common/guards';
import { okResponse, parseOrThrow } from '../../common/http';

const CreateConnectionSchema = z.object({
  provider: z.enum(AI_PROVIDER_TYPES),
  name: z.string().min(2).max(120),
  apiKey: z.string().min(4).max(500),
  baseUrl: z.string().url().optional().nullable(),
});

const UpdateConnectionSchema = z.object({
  name: z.string().min(2).max(120).optional(),
  apiKey: z.string().min(4).max(500).optional(),
  baseUrl: z.string().url().optional().nullable(),
  status: z.enum(['active', 'disabled']).optional(),
});

const CreateModelSchema = z.object({
  modelIdentifier: z.string().min(1).max(120),
  displayName: z.string().min(1).max(120).optional(),
  capabilities: z
    .object({
      text: z.boolean().default(true),
      vision: z.boolean().default(false),
      structuredOutput: z.boolean().default(false),
      toolCalling: z.boolean().optional(),
    })
    .optional(),
});

const SetBindingSchema = z.object({
  modelProfileId: z.string().uuid(),
  config: z.record(z.string(), z.unknown()).optional(),
  isEnabled: z.boolean().optional(),
});

@Controller('api/v1')
@UseGuards(SessionAuthGuard, CsrfGuard, WorkspaceRbacGuard)
export class AiConfigController {
  constructor(
    @Inject(QA_DB) private readonly db: QaDatabase,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) { }

  private async validateProviderBaseUrl(provider: string, baseUrl?: string | null) {
    if (!baseUrl) {
      if (provider === 'openai_compatible') {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'baseUrl is required for openai_compatible provider.',
        });
      }
      return null;
    }

    const syntax = validateTargetUrlSyntax(baseUrl);
    if (!syntax.valid || !syntax.hostname || !syntax.normalizedUrl) {
      throw new BadRequestException({
        code: 'TARGET_HOST_NOT_ALLOWED',
        message: syntax.reason ?? 'Invalid AI provider baseUrl.',
      });
    }

    try {
      const dnsCheck = await resolveAndValidateHostname(syntax.hostname);
      if (!dnsCheck.allowed) {
        throw new BadRequestException({
          code: 'TARGET_HOST_NOT_ALLOWED',
          message: dnsCheck.reason ?? 'Provider host resolved to restricted IP.',
        });
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
    }
    return syntax.normalizedUrl;
  }

  private async getConnectionInWorkspace(connectionId: string, workspaceId: string) {
    const rows = await this.db
      .select()
      .from(aiProviderConnections)
      .where(
        and(
          eq(aiProviderConnections.id, connectionId),
          eq(aiProviderConnections.workspaceId, workspaceId),
        ),
      )
      .limit(1);
    const conn = rows[0];
    if (!conn) {
      throw new NotFoundException({
        code: 'AI_PROVIDER_NOT_CONFIGURED',
        message: 'AI provider connection not found in active workspace.',
      });
    }
    return conn;
  }

  @Get('ai-connections')
  @RequirePermissions('ai_config:read')
  async listConnections(@Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const conns = await this.db
      .select({
        id: aiProviderConnections.id,
        workspaceId: aiProviderConnections.workspaceId,
        provider: aiProviderConnections.provider,
        name: aiProviderConnections.name,
        maskedKey: aiProviderConnections.maskedKey,
        baseUrl: aiProviderConnections.baseUrl,
        status: aiProviderConnections.status,
        lastConnectionTestAt: aiProviderConnections.lastConnectionTestAt,
        lastConnectionStatus: aiProviderConnections.lastConnectionStatus,
        createdAt: aiProviderConnections.createdAt,
        updatedAt: aiProviderConnections.updatedAt,
      })
      .from(aiProviderConnections)
      .where(eq(aiProviderConnections.workspaceId, workspaceId))
      .orderBy(asc(aiProviderConnections.name));

    const models = await this.db.select().from(aiModelProfiles).orderBy(asc(aiModelProfiles.displayName));

    return okResponse(
      conns.map((c) => ({
        ...c,
        keyConfigured: true,
        models: models.filter((m) => m.providerConnectionId === c.id),
      })),
    );
  }

  @Post('ai-connections')
  @RequirePermissions('ai_config:write')
  async createConnection(@Body() rawBody: unknown, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const body = parseOrThrow(CreateConnectionSchema, rawBody);
    const normalizedBaseUrl = await this.validateProviderBaseUrl(body.provider, body.baseUrl);
    const enc = this.crypto.encrypt(body.apiKey.trim());
    const connectionId = crypto.randomUUID();

    await this.db.insert(aiProviderConnections).values({
      id: connectionId,
      workspaceId,
      provider: body.provider,
      name: body.name.trim(),
      apiKeyCiphertext: enc.ciphertext,
      maskedKey: enc.masked,
      secretKeyVersion: enc.keyVersion,
      baseUrl: normalizedBaseUrl,
      status: 'active',
    });

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      eventType: 'ai_connection.created',
      resourceType: 'ai_provider_connection',
      resourceId: connectionId,
      metadataRedacted: { provider: body.provider, name: body.name.trim() },
    });

    return okResponse({
      id: connectionId,
      provider: body.provider,
      name: body.name.trim(),
      maskedKey: enc.masked,
      keyConfigured: true,
      baseUrl: normalizedBaseUrl,
      status: 'active',
      models: [],
    });
  }

  @Patch('ai-connections/:connectionId')
  @RequirePermissions('ai_config:write')
  async updateConnection(
    @Param('connectionId') connectionId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    const workspaceId = req.qaSession!.workspaceId!;
    const existing = await this.getConnectionInWorkspace(connectionId, workspaceId);
    const body = parseOrThrow(UpdateConnectionSchema, rawBody);

    const nextBaseUrl =
      body.baseUrl !== undefined
        ? await this.validateProviderBaseUrl(existing.provider, body.baseUrl)
        : existing.baseUrl;

    const updates: Record<string, unknown> = {
      baseUrl: nextBaseUrl,
      updatedAt: new Date(),
    };
    if (body.name !== undefined) updates.name = body.name.trim();
    if (body.status !== undefined) updates.status = body.status;
    if (body.apiKey !== undefined) {
      const enc = this.crypto.encrypt(body.apiKey.trim());
      updates.apiKeyCiphertext = enc.ciphertext;
      updates.maskedKey = enc.masked;
      updates.secretKeyVersion = enc.keyVersion;
    }

    await this.db
      .update(aiProviderConnections)
      .set(updates)
      .where(eq(aiProviderConnections.id, connectionId));

    await this.audit.log({
      workspaceId,
      actorUserId: req.qaSession!.userId,
      eventType: 'ai_connection.updated',
      resourceType: 'ai_provider_connection',
      resourceId: connectionId,
      metadataRedacted: { rotatedKey: Boolean(body.apiKey) },
    });

    return okResponse({ id: connectionId, updated: true });
  }

  @Delete('ai-connections/:connectionId')
  @HttpCode(204)
  @RequirePermissions('ai_config:write')
  async deleteConnection(@Param('connectionId') connectionId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    await this.getConnectionInWorkspace(connectionId, workspaceId);
    await this.db
      .delete(aiProviderConnections)
      .where(eq(aiProviderConnections.id, connectionId));
  }

  @Post('ai-connections/:connectionId/test')
  @RequirePermissions('ai_config:write')
  async testConnection(@Param('connectionId') connectionId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const conn = await this.getConnectionInWorkspace(connectionId, workspaceId);
    const apiKey = this.crypto.decrypt(conn.apiKeyCiphertext);

    const result = await testAiProviderConnection({
      provider: conn.provider as (typeof AI_PROVIDER_TYPES)[number],
      apiKey,
      baseUrl: conn.baseUrl,
    });

    await this.db
      .update(aiProviderConnections)
      .set({
        lastConnectionTestAt: new Date(),
        lastConnectionStatus: result.status,
        updatedAt: new Date(),
      })
      .where(eq(aiProviderConnections.id, connectionId));

    return okResponse(result);
  }

  @Get('ai-connections/:connectionId/models')
  @RequirePermissions('ai_config:read')
  async listModels(@Param('connectionId') connectionId: string, @Req() req: RequestWithSession) {
    await this.getConnectionInWorkspace(connectionId, req.qaSession!.workspaceId!);
    const rows = await this.db
      .select()
      .from(aiModelProfiles)
      .where(eq(aiModelProfiles.providerConnectionId, connectionId));
    return okResponse(rows);
  }

  @Post('ai-connections/:connectionId/models')
  @RequirePermissions('ai_config:write')
  async createModel(
    @Param('connectionId') connectionId: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    await this.getConnectionInWorkspace(connectionId, req.qaSession!.workspaceId!);
    const body = parseOrThrow(CreateModelSchema, rawBody);
    const modelId = crypto.randomUUID();

    await this.db.insert(aiModelProfiles).values({
      id: modelId,
      providerConnectionId: connectionId,
      modelIdentifier: body.modelIdentifier.trim(),
      displayName: body.displayName?.trim() || body.modelIdentifier.trim(),
      capabilities: body.capabilities ?? { text: true, vision: false, structuredOutput: false },
      isEnabled: true,
    });

    const created = await this.db
      .select()
      .from(aiModelProfiles)
      .where(eq(aiModelProfiles.id, modelId))
      .limit(1);
    return okResponse(created[0]);
  }

  @Delete('ai-models/:modelId')
  @HttpCode(204)
  @RequirePermissions('ai_config:write')
  async deleteModel(@Param('modelId') modelId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const rows = await this.db
      .select({ id: aiModelProfiles.id, workspaceId: aiProviderConnections.workspaceId })
      .from(aiModelProfiles)
      .innerJoin(
        aiProviderConnections,
        eq(aiModelProfiles.providerConnectionId, aiProviderConnections.id),
      )
      .where(eq(aiModelProfiles.id, modelId))
      .limit(1);
    if (!rows[0] || rows[0].workspaceId !== workspaceId) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Model profile not found.' });
    }
    await this.db.delete(aiModelProfiles).where(eq(aiModelProfiles.id, modelId));
  }

  @Post('ai-models/:modelId/capability-check')
  @RequirePermissions('ai_config:write')
  async checkCapabilities(@Param('modelId') modelId: string, @Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const rows = await this.db
      .select({
        modelId: aiModelProfiles.id,
        modelIdentifier: aiModelProfiles.modelIdentifier,
        provider: aiProviderConnections.provider,
        apiKeyCiphertext: aiProviderConnections.apiKeyCiphertext,
        baseUrl: aiProviderConnections.baseUrl,
        workspaceId: aiProviderConnections.workspaceId,
      })
      .from(aiModelProfiles)
      .innerJoin(
        aiProviderConnections,
        eq(aiModelProfiles.providerConnectionId, aiProviderConnections.id),
      )
      .where(eq(aiModelProfiles.id, modelId))
      .limit(1);

    const row = rows[0];
    if (!row || row.workspaceId !== workspaceId) {
      throw new NotFoundException({ code: 'PROJECT_NOT_FOUND', message: 'Model profile not found.' });
    }

    const apiKey = this.crypto.decrypt(row.apiKeyCiphertext);
    const result = await checkModelCapabilities({
      provider: row.provider as (typeof AI_PROVIDER_TYPES)[number],
      apiKey,
      baseUrl: row.baseUrl,
      modelIdentifier: row.modelIdentifier,
    });

    await this.db
      .update(aiModelProfiles)
      .set({
        capabilities: {
          text: result.text,
          vision: result.vision,
          structuredOutput: result.structuredOutput,
        },
        updatedAt: new Date(),
      })
      .where(eq(aiModelProfiles.id, modelId));

    return okResponse(result);
  }

  @Get('ai-task-bindings')
  @RequirePermissions('ai_config:read')
  async listBindings(@Req() req: RequestWithSession) {
    const workspaceId = req.qaSession!.workspaceId!;
    const rows = await this.db
      .select({
        id: aiTaskBindings.id,
        taskType: aiTaskBindings.taskType,
        modelProfileId: aiTaskBindings.modelProfileId,
        isEnabled: aiTaskBindings.isEnabled,
        config: aiTaskBindings.config,
        modelIdentifier: aiModelProfiles.modelIdentifier,
        displayName: aiModelProfiles.displayName,
        providerConnectionId: aiModelProfiles.providerConnectionId,
      })
      .from(aiTaskBindings)
      .innerJoin(aiModelProfiles, eq(aiTaskBindings.modelProfileId, aiModelProfiles.id))
      .where(eq(aiTaskBindings.workspaceId, workspaceId));

    return okResponse(rows);
  }

  @Put('ai-task-bindings/:taskType')
  @RequirePermissions('ai_config:write')
  async upsertBinding(
    @Param('taskType') taskType: string,
    @Body() rawBody: unknown,
    @Req() req: RequestWithSession,
  ) {
    if (!AI_TASK_TYPES.includes(taskType as (typeof AI_TASK_TYPES)[number])) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: `Unsupported taskType: ${taskType}`,
      });
    }

    const workspaceId = req.qaSession!.workspaceId!;
    const body = parseOrThrow(SetBindingSchema, rawBody);

    const modelRows = await this.db
      .select({ id: aiModelProfiles.id, workspaceId: aiProviderConnections.workspaceId })
      .from(aiModelProfiles)
      .innerJoin(
        aiProviderConnections,
        eq(aiModelProfiles.providerConnectionId, aiProviderConnections.id),
      )
      .where(eq(aiModelProfiles.id, body.modelProfileId))
      .limit(1);

    if (!modelRows[0] || modelRows[0].workspaceId !== workspaceId) {
      throw new NotFoundException({
        code: 'PROJECT_NOT_FOUND',
        message: 'Model profile does not belong to active workspace.',
      });
    }

    await this.db
      .insert(aiTaskBindings)
      .values({
        workspaceId,
        taskType,
        modelProfileId: body.modelProfileId,
        config: body.config ?? {},
        isEnabled: body.isEnabled ?? true,
      })
      .onConflictDoUpdate({
        target: [aiTaskBindings.workspaceId, aiTaskBindings.taskType],
        set: {
          modelProfileId: body.modelProfileId,
          config: body.config ?? {},
          isEnabled: body.isEnabled ?? true,
          updatedAt: new Date(),
        },
      });

    return okResponse({ taskType, modelProfileId: body.modelProfileId, isEnabled: body.isEnabled ?? true });
  }
}

@Module({
  controllers: [AiConfigController],
})
export class AiConfigModule { }

