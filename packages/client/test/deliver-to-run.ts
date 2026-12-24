import { EventType } from '@meetsmore-oss/use-ai-core';
import type { UseAIClient } from '../src/client';
import type { AGUIEvent } from '../src/types';

const started = new WeakSet<UseAIClient>();

/**
 * Delivers `event` to `client` as an event of its run in flight, and returns it as delivered.
 * A client takes events only while a run is in flight, so a run is sent first: before the
 * client's first event, and before a RUN_STARTED that finds none in flight. The event gets
 * that run's id, as the server puts it on every event of a run. The run's messages start empty, so a test
 * reads only what the events add.
 */
export function deliverToRun(client: UseAIClient, event: AGUIEvent | Record<string, unknown>): AGUIEvent {
  const idle = client.currentRunId === null;
  if (idle && (event.type === EventType.RUN_STARTED || !started.has(client))) {
    void client.sendPrompt('');
    client.runMessages.length = 0;
  }
  started.add(client);
  const delivered = (client.currentRunId ? { ...event, runId: client.currentRunId } : event) as AGUIEvent;
  (client as unknown as { handleEvent(e: AGUIEvent): void }).handleEvent(delivered);
  return delivered;
}
