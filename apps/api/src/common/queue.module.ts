import crypto from 'node:crypto';
import { Global, Injectable, Module, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { Subject, type Observable } from 'rxjs';
import {
  QUEUE_NAMES,
  REDIS_CHANNELS,
  type SseEventEnvelope,
  type SseEventType,
  type SseResourceType,
} from '@qa-platform/shared-types';

export interface DiscoveryQueueJob {
  discoveryId: string;
}

export interface ExecutionQueueJob {
  executionId: string;
}

@Injectable()
export class QueueService implements OnModuleDestroy {
  private discoveryQueue: Queue<DiscoveryQueueJob> | null = null;
  private executionQueue: Queue<ExecutionQueueJob> | null = null;
  private pubRedis: Redis | null = null;
  private subRedis: Redis | null = null;
  private readonly liveEvents$ = new Subject<SseEventEnvelope<Record<string, unknown>>>();
  private subInitialized = false;

  private getRedisUrl(): string {
    return process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
  }

  private ensureQueues() {
    if (!this.discoveryQueue) {
      this.discoveryQueue = new Queue<DiscoveryQueueJob>(QUEUE_NAMES.DISCOVERY, {
        connection: { url: this.getRedisUrl(), lazyConnect: true, maxRetriesPerRequest: 2 },
      });
    }
    if (!this.executionQueue) {
      this.executionQueue = new Queue<ExecutionQueueJob>(QUEUE_NAMES.EXECUTION, {
        connection: { url: this.getRedisUrl(), lazyConnect: true, maxRetriesPerRequest: 2 },
      });
    }
  }

  private ensurePubRedis(): Redis {
    if (!this.pubRedis) {
      this.pubRedis = new Redis(this.getRedisUrl(), {
        lazyConnect: true,
        maxRetriesPerRequest: 2,
      });
      this.pubRedis.on('error', () => undefined);
    }
    return this.pubRedis;
  }

  private ensureSubRedis(): void {
    if (this.subInitialized) return;
    this.subInitialized = true;
    this.subRedis = new Redis(this.getRedisUrl(), {
      lazyConnect: true,
      maxRetriesPerRequest: null,
    });
    this.subRedis.on('error', () => undefined);
    this.subRedis.on('message', (channel: string, message: string) => {
      if (channel !== REDIS_CHANNELS.LIVE_EVENTS) return;
      try {
        const parsed = JSON.parse(message) as SseEventEnvelope<Record<string, unknown>>;
        this.liveEvents$.next(parsed);
      } catch {
        // Ignore malformed event payload
      }
    });
    void this.subRedis.subscribe(REDIS_CHANNELS.LIVE_EVENTS).catch(() => undefined);
  }

  async enqueueDiscovery(discoveryId: string): Promise<void> {
    this.ensureQueues();
    await this.discoveryQueue!.add(
      'run-discovery',
      { discoveryId },
      {
        jobId: `disc_${discoveryId}`,
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  }

  async enqueueExecution(executionId: string): Promise<void> {
    this.ensureQueues();
    await this.executionQueue!.add(
      'run-execution',
      { executionId },
      {
        jobId: `exec_${executionId}`,
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  }

  async publishEvent(input: {
    resourceType: SseResourceType;
    resourceId: string;
    eventType: SseEventType;
    data: Record<string, unknown>;
  }): Promise<void> {
    const envelope: SseEventEnvelope<Record<string, unknown>> = {
      eventId: `evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      eventType: input.eventType,
      occurredAt: new Date().toISOString(),
      data: input.data,
    };

    // Emit locally first so same-process SSE clients receive immediately even if Redis is briefly busy
    this.liveEvents$.next(envelope);

    try {
      const pub = this.ensurePubRedis();
      await pub.publish(REDIS_CHANNELS.LIVE_EVENTS, JSON.stringify(envelope));
    } catch {
      // Non-fatal: DB remains source of truth
    }
  }

  getLiveEventsStream(): Observable<SseEventEnvelope<Record<string, unknown>>> {
    this.ensureSubRedis();
    return this.liveEvents$.asObservable();
  }

  async onModuleDestroy(): Promise<void> {
    this.liveEvents$.complete();
    await Promise.allSettled([
      this.discoveryQueue?.close(),
      this.executionQueue?.close(),
      this.pubRedis?.quit(),
      this.subRedis?.quit(),
    ]);
  }
}

@Global()
@Module({
  providers: [QueueService],
  exports: [QueueService],
})
export class QueueModule { }

