import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reportedHostCall } from './hostCall.js';

describe('reportedHostCall', () => {
  let warn;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('returns true and reports nothing when the call resolves', async () => {
    const report = vi.fn();
    const ok = await reportedHostCall('sendMessage', () => Promise.resolve({}), report);
    expect(ok).toBe(true);
    expect(report).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('treats an undefined result as success', async () => {
    const report = vi.fn();
    expect(await reportedHostCall('sendMessage', () => Promise.resolve(undefined), report)).toBe(true);
    expect(report).not.toHaveBeenCalled();
  });

  it('reports a thrown error with its message', async () => {
    const report = vi.fn();
    const ok = await reportedHostCall('sendMessage', () => Promise.reject(new Error('host gone')), report);
    expect(ok).toBe(false);
    expect(report).toHaveBeenCalledWith('sendMessage', 'threw', 'host gone');
    expect(warn).toHaveBeenCalledOnce();
  });

  it('reports an isError result with its content', async () => {
    const report = vi.fn();
    const result = { isError: true, content: [{ type: 'text', text: 'not allowed' }] };
    const ok = await reportedHostCall('updateModelContext', () => Promise.resolve(result), report);
    expect(ok).toBe(false);
    expect(report).toHaveBeenCalledWith('updateModelContext', 'isError', JSON.stringify(result.content));
  });

  it('truncates a long detail to 200 characters', async () => {
    const report = vi.fn();
    await reportedHostCall('sendMessage', () => Promise.reject(new Error('x'.repeat(500))), report);
    expect(report.mock.calls[0][2]).toHaveLength(200);
  });

  it('never throws when report itself fails', async () => {
    const report = vi.fn().mockRejectedValue(new Error('server down'));
    const ok = await reportedHostCall('sendMessage', () => Promise.reject(new Error('boom')), report);
    expect(ok).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('works without a report callback', async () => {
    expect(await reportedHostCall('sendMessage', () => Promise.reject('plain string'))).toBe(false);
    expect(warn).toHaveBeenCalledWith('Host call sendMessage failed (threw): plain string');
  });
});
