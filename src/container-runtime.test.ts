import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

// Mock logger
vi.mock('./logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock child_process — store the mock fn so tests can configure it
const mockExecSync = vi.fn();
vi.mock('child_process', () => ({
  execSync: (...args: unknown[]) => mockExecSync(...args),
}));

// Mock process.kill for orphan cleanup tests
const originalKill = process.kill;
const mockProcessKill = vi.fn();

import {
  CONTAINER_RUNTIME_BIN,
  readonlyMountArgs,
  stopContainer,
  ensureContainerRuntimeRunning,
  cleanupOrphans,
} from './container-runtime.js';
import { logger } from './logger.js';

beforeEach(() => {
  vi.clearAllMocks();
  process.kill = mockProcessKill as unknown as typeof process.kill;
});

// Restore process.kill after all tests
afterAll(() => {
  process.kill = originalKill;
});

// --- Pure functions ---

describe('readonlyMountArgs', () => {
  it('returns --ro-bind flag pair', () => {
    const args = readonlyMountArgs('/host/path', '/container/path');
    expect(args).toEqual(['--ro-bind', '/host/path', '/container/path']);
  });
});

describe('stopContainer', () => {
  it('returns pkill command targeting sandbox name', () => {
    const cmd = stopContainer('test-123');
    expect(cmd).toContain('nanoclaw-sandbox-test-123');
    expect(cmd).toContain('pkill');
  });
});

// --- ensureContainerRuntimeRunning ---

describe('ensureContainerRuntimeRunning', () => {
  it('succeeds when bwrap is available and functional', () => {
    // First call: which bwrap
    mockExecSync.mockReturnValueOnce('/usr/bin/bwrap');
    // Second call: bwrap sandbox test
    mockExecSync.mockReturnValueOnce('ok');

    ensureContainerRuntimeRunning();

    expect(mockExecSync).toHaveBeenCalledTimes(2);
    expect(logger.debug).toHaveBeenCalledWith(
      'Bubblewrap runtime available',
    );
  });

  it('throws when bwrap is not installed', () => {
    mockExecSync.mockImplementationOnce(() => {
      throw new Error('not found');
    });

    expect(() => ensureContainerRuntimeRunning()).toThrow(
      'Bubblewrap is required but not found',
    );
    expect(logger.error).toHaveBeenCalled();
  });

  it('throws when bwrap sandbox test fails', () => {
    // which bwrap succeeds
    mockExecSync.mockReturnValueOnce('/usr/bin/bwrap');
    // sandbox test fails
    mockExecSync.mockImplementationOnce(() => {
      throw new Error('namespace error');
    });

    expect(() => ensureContainerRuntimeRunning()).toThrow(
      'Bubblewrap sandbox test failed',
    );
  });
});

// --- cleanupOrphans ---

describe('cleanupOrphans', () => {
  it('kills orphaned bwrap processes by PID', () => {
    mockExecSync.mockReturnValueOnce(
      '12345 bwrap nanoclaw-sandbox-group1\n67890 bwrap nanoclaw-sandbox-group2\n',
    );
    mockProcessKill.mockReturnValue(true);

    cleanupOrphans();

    expect(mockProcessKill).toHaveBeenCalledWith(12345, 'SIGTERM');
    expect(mockProcessKill).toHaveBeenCalledWith(67890, 'SIGTERM');
    expect(logger.info).toHaveBeenCalledWith(
      { count: 2 },
      'Stopped orphaned bwrap processes',
    );
  });

  it('does nothing when no orphans exist', () => {
    mockExecSync.mockReturnValueOnce('');

    cleanupOrphans();

    expect(mockProcessKill).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('warns and continues when pgrep fails', () => {
    mockExecSync.mockImplementationOnce(() => {
      throw new Error('pgrep not available');
    });

    cleanupOrphans(); // should not throw

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      'Failed to clean up orphaned bwrap processes',
    );
  });

  it('continues killing remaining processes when one kill fails', () => {
    mockExecSync.mockReturnValueOnce(
      '11111 bwrap nanoclaw-sandbox-a\n22222 bwrap nanoclaw-sandbox-b\n',
    );
    // First kill throws (already stopped)
    mockProcessKill.mockImplementationOnce(() => {
      throw new Error('ESRCH');
    });
    // Second kill succeeds
    mockProcessKill.mockReturnValueOnce(true);

    cleanupOrphans(); // should not throw

    expect(mockProcessKill).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith(
      { count: 2 },
      'Stopped orphaned bwrap processes',
    );
  });
});
