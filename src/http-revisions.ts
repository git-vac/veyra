export const supportRevisions = ['working/v1', 'ack-without-write/v1', 'commit-then-restore/v1'] as const;
export type SupportRevision = typeof supportRevisions[number];
