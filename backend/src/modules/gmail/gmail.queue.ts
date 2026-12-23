export const GMAIL_QUEUE = 'gmail-sync';
export interface GmailSyncJobData {
  taskRunId: string;
}
export function gmailJobData(taskRunId: string): GmailSyncJobData {
  return { taskRunId };
}
