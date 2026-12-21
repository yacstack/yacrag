import { OpenTelemetry } from '@ai-sdk/otel';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { registerTelemetry } from 'ai';
import type { Config } from './config.ts';
import { log } from './log.ts';

let recordContent = false;
let on = false;

/**
 * Tracing with OpenTelemetry (OTLP over HTTP) when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, e.g. to Langfuse, SigNoz
 * or an OpenTelemetry collector; otherwise nothing happens. Every call of the language model becomes a span (AI SDK
 * telemetry: model, tokens, time, tool calls). The exporter reads the other standard variables itself
 * (`OTEL_EXPORTER_OTLP_HEADERS`, …). Prompts, documents and answers stay out of the spans unless
 * `OTEL_RECORD_AI_CONTENT=true`: they hold what people asked and what their documents say.
 */
export function startTracing(c: Config, app: string): boolean {
  if (on || !c.OTEL_EXPORTER_OTLP_ENDPOINT) return on;
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      'service.name': c.OTEL_SERVICE_NAME ?? `yacrag-${app}`,
      'deployment.environment': c.APP_STAGE,
    }),
    spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
  });
  trace.setGlobalTracerProvider(provider);
  registerTelemetry(new OpenTelemetry());
  recordContent = c.OTEL_RECORD_AI_CONTENT;
  on = true;
  for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.once(signal, () => void provider.shutdown().catch(() => undefined));
  log('info', 'tracing.started', { app, content: recordContent });
  return true;
}

/** Telemetry options of one AI SDK call; `functionId` names the step in the trace (e.g. `chat.answer`). */
export function aiTelemetry(functionId: string) {
  return { isEnabled: on, functionId, recordInputs: recordContent, recordOutputs: recordContent };
}
