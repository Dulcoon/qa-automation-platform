import { Controller, Inject, MessageEvent, Module, Query, Sse, UseGuards } from '@nestjs/common';
import { filter, interval, map, merge, type Observable } from 'rxjs';
import { REDIS_CHANNELS, type SseEventEnvelope } from '@qa-platform/shared-types';
import { QueueService } from '../../common/queue.module';
import { SessionAuthGuard } from '../../common/guards';

@Controller('api/v1/events')
@UseGuards(SessionAuthGuard)
export class EventsController {
  constructor(@Inject(QueueService) private readonly queueService: QueueService) {}

  @Sse()
  stream(
    @Query('resourceType') resourceType = 'execution',
    @Query('resourceId') resourceId = '',
  ): Observable<MessageEvent> {
    const live$ = this.queueService.getLiveEventsStream().pipe(
      filter((evt) => {
        if (resourceType && evt.resourceType !== resourceType) return false;
        if (resourceId && evt.resourceId !== resourceId) return false;
        return true;
      }),
      map((evt): MessageEvent => ({ id: evt.eventId, data: evt })),
    );

    const heartbeat$ = interval(15000).pipe(
      map((): MessageEvent => {
        const envelope: SseEventEnvelope<{ channel: string; heartbeat: boolean }> = {
          eventId: `hb_${Date.now()}`,
          resourceType:
            resourceType === 'discovery' || resourceType === 'generation' ? resourceType : 'execution',
          resourceId,
          eventType:
            resourceType === 'discovery' ? 'discovery.status.changed' : 'execution.status.changed',
          occurredAt: new Date().toISOString(),
          data: {
            channel: REDIS_CHANNELS.LIVE_EVENTS,
            heartbeat: true,
          },
        };
        return { id: envelope.eventId, data: envelope };
      }),
    );

    return merge(live$, heartbeat$);
  }
}

@Module({
  controllers: [EventsController],
})
export class EventsModule {}
