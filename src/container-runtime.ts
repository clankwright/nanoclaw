/**
 * Container runtime abstraction for NanoClaw.
 * All runtime-specific logic lives here so swapping runtimes means changing one file.
 *
 * This implementation uses bubblewrap (bwrap) instead of Docker for lightweight
 * OS-level sandboxing via Linux namespaces. No daemon required.
 */
import { execSync } from 'child_process';
import fs from 'fs';

import { logger } from './logger.js';

/** The sandbox binary. Override via BWRAP_BIN env var. */
export const CONTAINER_RUNTIME_BIN =
  process.env.BWRAP_BIN || 'bwrap';

/**
 * Hostname containers use to reach the host machine.
 * With bwrap (shared host network), localhost works directly.
 */
export const CONTAINER_HOST_GATEWAY = '127.0.0.1';

/**
 * Address the credential proxy binds to.
 * bwrap shares the host network stack, so 127.0.0.1 is always reachable.
 */
export const PROXY_BIND_HOST =
  process.env.CREDENTIAL_PROXY_HOST || '127.0.0.1';

/** CLI args for host gateway resolution (no-op for bwrap; host network is shared). */
export function hostGatewayArgs(): string[] {
  return [];
}

/** Returns CLI args for a readonly bind mount in bwrap syntax. */
export function readonlyMountArgs(
  hostPath: string,
  containerPath: string,
): string[] {
  return ['--ro-bind', hostPath, containerPath];
}

/**
 * Stop a sandbox process by PID.
 * Returns shell command for exec() compatibility with existing timeout handler.
 */
export function stopContainer(name: string): string {
  // name is the containerName which embeds the PID for bwrap;
  // however the timeout handler in container-runner uses exec() with this string.
  // We use pkill to match the process by its identifying label.
  return `pkill -f "nanoclaw-sandbox-${name}" 2>/dev/null || true`;
}

/** Ensure bubblewrap is available on the system. */
export function ensureContainerRuntimeRunning(): void {
  try {
    execSync(`which ${CONTAINER_RUNTIME_BIN}`, {
      stdio: 'pipe',
      timeout: 5000,
    });
    logger.debug('Bubblewrap runtime available');
  } catch (err) {
    logger.error({ err }, 'Failed to find bubblewrap');
    console.error(
      '\n╔════════════════════════════════════════════════════════════════╗',
    );
    console.error(
      '║  FATAL: Bubblewrap (bwrap) not found                          ║',
    );
    console.error(
      '║                                                                ║',
    );
    console.error(
      '║  Agents cannot run without a sandbox runtime. To fix:          ║',
    );
    console.error(
      '║  1. Install bubblewrap: sudo apt install bubblewrap            ║',
    );
    console.error(
      '║  2. Verify: bwrap --ro-bind / / echo ok                       ║',
    );
    console.error(
      '║  3. Restart NanoClaw                                           ║',
    );
    console.error(
      '╚════════════════════════════════════════════════════════════════╝\n',
    );
    throw new Error('Bubblewrap is required but not found', {
      cause: err,
    });
  }

  // Verify bwrap actually works (namespace support may be disabled)
  try {
    execSync(
      `${CONTAINER_RUNTIME_BIN} --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --unshare-pid echo ok`,
      { stdio: 'pipe', timeout: 10000 },
    );
  } catch (err) {
    logger.error({ err }, 'Bubblewrap sandbox test failed');
    console.error(
      '\nBubblewrap is installed but sandboxing failed.',
    );
    console.error(
      'Check that unprivileged user namespaces are enabled:',
    );
    console.error(
      '  cat /proc/sys/kernel/unprivileged_userns_clone  # should be 1\n',
    );
    throw new Error('Bubblewrap sandbox test failed', { cause: err });
  }
}

/** Kill orphaned bwrap agent processes from previous runs. */
export function cleanupOrphans(): void {
  try {
    const output = execSync(
      `pgrep -af "nanoclaw-sandbox-" 2>/dev/null || true`,
      { stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf-8' },
    );
    const lines = output.trim().split('\n').filter(Boolean);
    for (const line of lines) {
      const pid = line.split(/\s+/)[0];
      if (pid) {
        try {
          process.kill(parseInt(pid, 10), 'SIGTERM');
        } catch {
          /* already stopped */
        }
      }
    }
    if (lines.length > 0) {
      logger.info(
        { count: lines.length },
        'Stopped orphaned bwrap processes',
      );
    }
  } catch (err) {
    logger.warn({ err }, 'Failed to clean up orphaned bwrap processes');
  }
}
