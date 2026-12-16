import {
  CLIENT_CAPABILITIES_META_KEY,
  inputRequired,
  inputResponse,
  type InputRequest,
  type InputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server';

/**
 * Elicitation, form mode (FR-MCP-10), in the 2026-07-28 style: a tool returns `inputRequired(...)` and the client
 * retries the call with `inputResponses`; a task waits in `input_required` until `tasks/update` answers (tasks.ts).
 * Only flat confirmations, never secrets. The SDK refuses an embedded request the client did not declare
 * (`-32021`), so the server checks the capability first; 2025 clients on the stateless path cannot be asked and
 * use the `confirm` argument instead.
 */

/** Key of the confirmation in `inputRequests` / `inputResponses`. */
export const CONFIRM_KEY = 'confirm';

/** Whether these client capabilities allow a form-mode elicitation (`elicitation: {}` means form, for older clients). */
function formElicitation(caps: unknown): boolean {
  const e = (caps as { elicitation?: Record<string, unknown> } | undefined)?.elicitation;
  if (!e || typeof e !== 'object') return false;
  return Object.keys(e).length === 0 || 'form' in e;
}

/** From the raw request params (tasks layer): `params._meta[clientCapabilities].elicitation`. */
export function paramsAllowElicitation(params: Record<string, unknown> | undefined): boolean {
  const meta = params?._meta as Record<string, unknown> | undefined;
  return formElicitation(meta?.[CLIENT_CAPABILITIES_META_KEY]);
}

/** From the handler context of the SDK: the per-request envelope (2026-07-28 only). */
export function contextAllowsElicitation(ctx: ServerContext): boolean {
  const env = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  return formElicitation(env?.[CLIENT_CAPABILITIES_META_KEY]);
}

/** The embedded `elicitation/create` request: one required boolean. */
export function confirmRequest(message: string): InputRequest {
  return inputRequired.elicit({
    mode: 'form',
    message,
    requestedSchema: {
      type: 'object',
      properties: {
        confirm: { type: 'boolean', title: 'Bestätigen', description: 'Ja, ausführen' },
      },
      required: ['confirm'],
    },
  });
}

export type Confirmation = 'confirmed' | 'declined' | 'missing';

/** Reads the client's answer to `confirmRequest`; anything but `accept` with `confirm: true` is no. Untrusted input. */
export function readConfirmation(responses: Record<string, unknown> | undefined): Confirmation {
  const view = inputResponse(responses, CONFIRM_KEY);
  if (view.kind === 'missing') return 'missing';
  if (view.kind === 'elicit' && view.action === 'accept' && view.content?.confirm === true) return 'confirmed';
  return 'declined';
}

/**
 * Asks before a tool runs. A client that can elicit always asks its user (the model cannot skip that with an
 * argument); there `'go'` needs the accepted answer, otherwise the gate returns the `InputRequiredResult` to return or
 * `'declined'`. A client that cannot elicit gets `'go'` only with `confirmArg === true`, else `'ask'`: the tool then
 * answers with the question as text.
 */
export function confirmGate(
  ctx: ServerContext,
  message: string,
  confirmArg?: boolean,
): 'go' | 'declined' | 'ask' | InputRequiredResult {
  if (contextAllowsElicitation(ctx)) {
    const answer = readConfirmation(ctx.mcpReq.inputResponses);
    if (answer === 'confirmed') return 'go';
    if (answer === 'declined') return 'declined';
    return inputRequired({ inputRequests: { [CONFIRM_KEY]: confirmRequest(message) } });
  }
  return confirmArg === true ? 'go' : 'ask';
}
