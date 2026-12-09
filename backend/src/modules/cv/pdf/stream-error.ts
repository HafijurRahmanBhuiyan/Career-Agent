export interface PdfStreamResponse {
  headersSent: boolean;
  destroy(error?: Error): void;
}

export interface PdfStreamLogger {
  error(context: { requestId: string }, message: string): void;
}

export function handlePdfStreamError(
  error: Error,
  response: PdfStreamResponse,
  requestId: string,
  logger: PdfStreamLogger,
): boolean {
  if (!response.headersSent) return false;
  logger.error({ requestId }, 'CV PDF stream failed');
  response.destroy(error);
  return true;
}
