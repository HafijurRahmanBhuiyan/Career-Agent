import { handlePdfStreamError } from './stream-error';

describe('handlePdfStreamError', () => {
  it('logs only the request id and destroys a response after headers are sent', () => {
    const response = { headersSent: true, destroy: jest.fn() };
    const logger = { error: jest.fn() };
    const error = new Error('private CV text should not be logged');

    expect(handlePdfStreamError(error, response, 'request-123', logger)).toBe(true);
    expect(logger.error).toHaveBeenCalledWith({ requestId: 'request-123' }, 'CV PDF stream failed');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('private CV text');
    expect(response.destroy).toHaveBeenCalledWith(error);
  });

  it('leaves errors before headers for the JSON exception filter', () => {
    const response = { headersSent: false, destroy: jest.fn() };
    const logger = { error: jest.fn() };

    expect(handlePdfStreamError(new Error('render failed'), response, 'request-456', logger)).toBe(
      false,
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(response.destroy).not.toHaveBeenCalled();
  });
});
