import { trace, context as otelContext, isSpanContextValid, SpanStatusCode, type AttributeValue } from '@opentelemetry/api';
import { getPropagatedAttributesFromContext, LangfuseOtelSpanAttributes } from '@langfuse/core';
import { propagateAttributes } from '@langfuse/tracing';
import { flushTracing, isTracingEnabled, langfuse, recordErrorTrace, USE_AI_TRACER_NAME, type ErrorTraceParams } from './instrumentation';

/**
 * Backend-agnostic telemetry handle for a single agent run.
 * Wraps OpenTelemetry span creation and Langfuse-specific helpers
 * so that agent code never imports OTEL or instrumentation directly.
 */
export interface RunSpan {
  /** Whether telemetry is active (use for `experimental_telemetry` gating). */
  readonly active: boolean;

  /**
   * Trace ID of this run's span, which the AI SDK spans started inside `wrap` share (sent in
   * RUN_STARTED and RUN_FINISHED, so feedback can be linked). Undefined when no tracer records the span.
   */
  readonly traceId: string | undefined;

  /** Execute `fn` within the parent OTEL context so child spans are grouped. */
  wrap<T>(fn: () => T): T;

  /** Set the input attribute on the span (shown in Langfuse list view). */
  setInput(value: unknown): void;

  /** Set the output attribute on the span (shown in Langfuse list view). */
  setOutput(value: unknown): void;

  /** Set OK status and end the OTEL span. */
  end(): void;

  /** Set ERROR status and end the OTEL span. */
  endWithError(message: string): void;

  /** Fire-and-forget error trace recording (pre-streamText errors). */
  recordError(params: ErrorTraceParams): void;
}

interface StartRunSpanConfig {
  runId: string;
  sessionId: string;
  attributes?: Record<string, AttributeValue>;
}

const RUN_SPAN_NAME = 'use-ai.agent.run';

/**
 * Creates a `RunSpan` that groups all step iterations under one OTEL trace.
 * Returns a no-op implementation when telemetry is disabled (zero overhead).
 */
export function startRunSpan(config: StartRunSpanConfig): RunSpan {
  const { runId, sessionId } = config;

  if (!langfuse.enabled && !isTracingEnabled()) {
    return {
      active: false,
      traceId: undefined,
      wrap: <T>(fn: () => T): T => fn(),
      setInput: () => {},
      setOutput: () => {},
      end: () => {},
      endWithError: () => {},
      recordError: () => {},
    };
  }

  // Langfuse span processors copy propagated trace attributes onto every span started in this context.
  // A trace name the caller already propagated is kept.
  const hasCallerTraceName = getPropagatedAttributesFromContext(otelContext.active())[LangfuseOtelSpanAttributes.TRACE_NAME] !== undefined;
  const runContext = hasCallerTraceName
    ? otelContext.active()
    : propagateAttributes({ traceName: RUN_SPAN_NAME }, () => otelContext.active());
  const parentSpan = trace.getTracer(USE_AI_TRACER_NAME).startSpan(RUN_SPAN_NAME, {
    attributes: {
      'ai.telemetry.functionId': 'use-ai',
      'ai.telemetry.metadata.runId': runId,
      'ai.telemetry.metadata.sessionId': sessionId,
      ...config.attributes,
    },
  }, runContext);
  const parentOtelContext = trace.setSpan(runContext, parentSpan);
  // Without a registered tracer provider the span is a no-op one, whose trace ID is all zeros.
  const spanContext = parentSpan.spanContext();

  return {
    active: true,
    traceId: isSpanContextValid(spanContext) ? spanContext.traceId : undefined,

    wrap<T>(fn: () => T): T {
      return otelContext.with(parentOtelContext, fn);
    },

    setInput(value: unknown) {
      parentSpan.setAttribute(
        'langfuse.observation.input',
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    },

    setOutput(value: unknown) {
      parentSpan.setAttribute(
        'langfuse.observation.output',
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    },

    end() {
      parentSpan.setStatus({ code: SpanStatusCode.OK });
      parentSpan.end();
    },

    endWithError(message: string) {
      parentSpan.setStatus({ code: SpanStatusCode.ERROR, message });
      parentSpan.end();
    },

    recordError(params: ErrorTraceParams) {
      recordErrorTrace(params);
    },
  };
}

/**
 * Flushes all pending telemetry data.
 * Flushes both OTel span processors and any direct Langfuse SDK writes.
 */
export async function flushTelemetry(): Promise<void> {
  await flushTracing();
  await langfuse.client?.flush();
}
