/**
 * Capability-gated WhatsApp Business App Coexistence & Embedded Signup helpers
 * (PRD-02 §6.3, PRD-P3 §P3.5).
 *
 * NEVER claim every number/country supports Coexistence — always check live
 * eligibility flags, and ALWAYS suppress bot/automation triggers on outbound
 * `smb_message_echoes` sent from the business owner's mobile app!
 */

export interface CoexistenceEligibilityInput {
  featureFlagEnabled: boolean;
  countryCode: string;
  metaEligibilityConfirmed: boolean;
  appVersionEligible: boolean;
}

export interface CoexistenceEligibilityResult {
  eligible: boolean;
  reasons: string[];
}

export function evaluateCoexistenceEligibility(
  input: CoexistenceEligibilityInput
): CoexistenceEligibilityResult {
  const reasons: string[] = [];
  if (!input.featureFlagEnabled) {
    reasons.push('Coexistence feature flag is disabled for this workspace/environment.');
  }
  if (!input.metaEligibilityConfirmed) {
    reasons.push('Live Meta eligibility verification has not completed.');
  }
  if (!input.appVersionEligible) {
    reasons.push('WhatsApp Business App version compatibility not verified.');
  }
  return { eligible: reasons.length === 0, reasons };
}

export interface NormalizedEchoMessage {
  phoneNumberId: string;
  wamid: string;
  recipientWaId: string;
  text: string;
  timestampIso: string;
  isCoexistenceEcho: true;
  /** HARD SAFETY RULE: echoes from mobile Business App MUST NEVER fire bots. */
  suppressAutomations: true;
  suppressAiAutoReply: true;
}

/**
 * Parses `smb_message_echoes` entries defensively so mobile replies mirror
 * cleanly into BizVoxa's shared inbox without causing self-trigger loops.
 */
export function normalizeCoexistenceEchoes(payload: unknown): NormalizedEchoMessage[] {
  const results: NormalizedEchoMessage[] = [];
  if (!payload || typeof payload !== 'object') return results;
  const entries = (payload as { entry?: unknown[] }).entry;
  if (!Array.isArray(entries)) return results;

  for (const entry of entries) {
    const changes = (entry as { changes?: unknown[] }).changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      const ch = change as { field?: string; value?: Record<string, unknown> };
      if (ch.field !== 'smb_message_echoes' || !ch.value) continue;
      const meta = ch.value.metadata as { phone_number_id?: string } | undefined;
      const phoneNumberId = meta?.phone_number_id;
      const echoes = ch.value.message_echoes;
      if (!phoneNumberId || !Array.isArray(echoes)) continue;

      for (const raw of echoes) {
        const msg = raw as {
          id?: string;
          to?: string;
          timestamp?: string;
          text?: { body?: string };
        };
        if (!msg.id || !msg.to) continue;
        const tsSec = Number(msg.timestamp);
        results.push({
          phoneNumberId,
          wamid: msg.id,
          recipientWaId: msg.to,
          text: msg.text?.body ?? '[non-text echo]',
          timestampIso: Number.isFinite(tsSec)
            ? new Date(tsSec * 1000).toISOString()
            : new Date().toISOString(),
          isCoexistenceEcho: true,
          suppressAutomations: true,
          suppressAiAutoReply: true,
        });
      }
    }
  }
  return results;
}
