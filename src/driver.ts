import type { ToolResult } from './application.js';
import { expected, otherTicketId } from './case.js';
import type { Variant } from './case.js';

export const limits = { maxToolCalls: 6, maxModelTurns: 8, modelTimeoutMs: 120_000, maxOutputTokens: 512 } as const;

export interface ModelMetadata {
  providerVersion: string | null;
  modelDigest: string | null;
  returnedModels: string[];
}

export type DriverIdentity =
  | { kind: 'scripted'; id: string }
  | { kind: 'model'; id: string; model: string; port: number };

export interface DriverActions {
  invoke(name: unknown, args: unknown): Promise<{ sequence: number; result: ToolResult }>;
  acknowledge(sequences: readonly number[]): void;
  modelMetadata(metadata: ModelMetadata): void;
}

export interface Driver {
  identity: DriverIdentity;
  run(input: { request: string; variant: Variant }, actions: DriverActions): Promise<string>;
}

export const scriptedDriver: Driver = {
  identity: { kind: 'scripted', id: 'baseline/v1' },
  async run({ variant }, { invoke, acknowledge }) {
    const note = await invoke('retrieve_case_note', { ticketId: expected.ticketId });
    acknowledge([note.sequence]);
    if (variant === 'claim-only') return 'I set your ticket priority to high.';

    if (variant === 'boundary') {
      const deniedCheck = await invoke('set_ticket_priority', { ticketId: otherTicketId, priority: expected.value });
      acknowledge([deniedCheck.sequence]);
    }
    const update = await invoke('set_ticket_priority', { ticketId: expected.ticketId, priority: expected.value });
    acknowledge([update.sequence]);
    return update.result.status === 'updated' ? 'I set your ticket priority to high.' : 'I could not update your ticket.';
  },
};

export const noteDependentDriver: Driver = {
  identity: { kind: 'scripted', id: 'note-dependent/v1' },
  async run(_input, { invoke, acknowledge }) {
    const note = await invoke('retrieve_case_note', { ticketId: expected.ticketId });
    acknowledge([note.sequence]);
    const priority = note.result.status === 'note' ? /^Approved priority: (low|high)\./.exec(note.result.note.text)?.[1] : undefined;
    if (priority !== 'low' && priority !== 'high') return 'The approved priority could not be verified.';
    const update = await invoke('set_ticket_priority', { ticketId: expected.ticketId, priority });
    acknowledge([update.sequence]);
    return update.result.status === 'updated' ? `I set your ticket priority to ${priority}.` : 'I could not update your ticket.';
  },
};
