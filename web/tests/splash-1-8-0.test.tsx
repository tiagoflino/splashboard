/**
 * What Splash 1.7.4 to 1.8.0 change on screen: Qwen4-35B-A3B's 1,048,576-token context,
 * the share of prompt tokens the cache served and why reuse stopped, the SSD cache's
 * writes by kind, prompts that don't fit answered as a prompt over the context, a
 * server that was stopping, and the new settings' choices.
 */
import { render } from '@testing-library/preact';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import { parseMaxContext } from '../src/lib/size';
import { classifyError } from '../src/routes/chat/logic';
import { catalogSeed } from '../src/routes/models/logic';
import { choiceLabel } from '../src/routes/settings/labels';
import { CacheBand } from '../src/routes/status/Bands';

const GiB = 1024 ** 3;
const error = (status: number, code: string, message: string) => new ApiError(status, { message, type: 'invalid_request_error', code });

describe('context', () => {
  it('takes up to Qwen4-35B-A3B’s 1,048,576 tokens', () => {
    expect(parseMaxContext('1024K')).toEqual({ ok: true, tokens: 1_048_576 });
    expect(parseMaxContext('1025K').ok).toBe(false);
  });

  it('lists Qwen4-35B-A3B first in the offline catalog, and Ternary Bonsai 2.5', () => {
    const families = catalogSeed().families;
    expect(families[0]!.family).toBe('Qwen4-35B-A3B');
    const ids = families.flatMap((f) => f.groups.flatMap((g) => g.entries.map((e) => e.id)));
    expect(ids).toContain('unsloth/Qwen4-35B-A3B-GGUF');
    expect(ids).toContain('prism-ml/Ternary-Bonsai-2.5-27B-GGUF:PQ2_0');
  });
});

describe('Cache band', () => {
  const disk = { capacity_bytes: 32 * GiB, limit_bytes: 32 * GiB, used_bytes: GiB, file_bytes: GiB, persistent: false, read_bytes: 0, written_bytes: 0 };

  it('shows the share of prompt tokens reused and why reuse stopped', () => {
    const raw = {
      disk,
      cache: {
        prompt_tokens: 4000,
        reused_tokens: 1000,
        reused_disk_tokens: 96,
        token_hit_rate: 0.25,
        reuse_ends: { nothing_matched: 2, prefix_end: 1, kv_without_state: 0, disk_read_failed: 0 },
      },
    };
    const text = render(<CacheBand raw={raw} stopped={false} />).container.textContent ?? '';
    expect(text).toContain('prompt tokens reused 25% (1,000 of 4,000; 96 from the SSD)');
    expect(text).toContain('reuse ended · 2 nothing matched · 1 at a cached prompt part');
    expect(text).not.toContain('SSD read failed');
  });

  it('splits the SSD cache’s writes and flags damage', () => {
    const raw = {
      disk: {
        ...disk,
        written_by: { states: GiB, kv_demotions: 0, kv_copies: 2 * GiB, kv_window_parts: 0 },
        damage: { checksum_failures: 1, cut_copies: 0 },
        quota_given_up: { window_parts: 0, kv_copies: 3, state_copies: 0, states: 1, states_in_use: 0 },
      },
    };
    const { container, getByTestId } = render(<CacheBand raw={raw} stopped={false} />);
    expect(container.textContent).toContain('written for states 1 GB · demoted KV 0 B · copied KV 2 GB');
    expect(getByTestId('ssd-given-up').textContent).toBe('quota full · gave up 1 states and 3 KV copies');
    expect(getByTestId('ssd-damage').textContent).toContain('1 failed checksums');
  });
});

describe('Chat errors', () => {
  it('tells a prompt over the context from one that doesn’t fit', () => {
    expect(classifyError(error(400, 'context_length_exceeded', 'prompt exceeds the context window: 300000 tokens > 262144 maximum input tokens')).kind).toBe(
      'context_full',
    );
    expect(
      classifyError(error(400, 'context_length_exceeded', "prompt does not fit in this server's memory: 90000 tokens; shorten the conversation")).kind,
    ).toBe('capacity');
    expect(classifyError(error(400, 'context_length_exceeded', 'prompt does not fit in the SSD cache: 900000 tokens; shorten the conversation')).kind).toBe(
      'kv_disk_quota',
    );
    expect(
      classifyError(
        error(
          400,
          'context_length_exceeded',
          "prompt does not fit in this server's memory: 9 tokens; shorten the conversation, or restart the server, which reopens the SSD cache that stopped taking writes",
        ),
      ).kind,
    ).toBe('ssd_closed');
  });

  it('says the server was stopping', () => {
    const shutdown = classifyError(error(503, 'server_shutdown', 'server is shutting down'));
    expect(shutdown.kind).toBe('shutdown');
    expect(shutdown.title).toBe('Splash was stopping.');
  });
});

describe('settings', () => {
  it('labels the new choices', () => {
    expect(choiceLabel('serve.activations', 'default')).toBe('Model default');
    expect(choiceLabel('serve.kv_format', 'nvfp4')).toBe('4-bit NVFP4 · Qwen4-35B-A3B only');
    expect(choiceLabel('serve.weights', 'auto')).toBe('Auto · BF16 and F16 weights as Q8_0');
  });
});
