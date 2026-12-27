import { describe, expect, it } from 'vitest';
import { createDefaultAiSettings, toActiveAiConfig } from '@/ai/aiConfigStore';
import { chatCompletionJson, chatCompletionStream } from '@/ai/openaiClient';
import { DelimiterStreamParser, ThinkTagFilter } from '@/ai/thinkFilter';

function makeSseResponse(chunks: string[], delayMs = 0): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const ch of chunks) {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        controller.enqueue(encoder.encode(ch));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

describe('ThinkTagFilter & DelimiterStreamParser (Review Focus #2 & #3)', () => {
  it('strips <think>...</think> split across arbitrary chunks without leaking thoughts', () => {
    const filter = new ThinkTagFilter();
    const parts = [
      '前文',
      '<thi',
      'nk>这是一段很长的自言自语',
      '不应该显示给玩家</th',
      'ink>清河城暮色四合。',
    ];
    let out = '';
    for (const p of parts) out += filter.push(p);
    out += filter.flush();
    expect(out).toBe('前文清河城暮色四合。');
  });

  it('buffers <<<META_JSON>>> across chunks so raw JSON never leaks into narration', () => {
    const deltas: string[] = [];
    const parser = new DelimiterStreamParser((c) => deltas.push(c));
    const streamParts = [
      '<<<NARR',
      'ATION>>>\n雨声淅沥，',
      '茶棚灯火微晃。<<<ME',
      'TA_JSON>>>\n{"heading":"雨夜茶棚","actionLabels":{"a":"避雨"}}',
    ];
    for (const p of streamParts) parser.push(p);
    const res = parser.finish();
    expect(deltas.join('')).toBe('雨声淅沥，茶棚灯火微晃。');
    expect(deltas.join('')).not.toContain('<<<');
    expect(deltas.join('')).not.toContain('{');
    expect(res.hasMetaDelimiter).toBe(true);
    expect(JSON.parse(res.metaRaw).heading).toBe('雨夜茶棚');
  });

  it('keeps prose intact when small model omits <<<NARRATION>>> or misspells trailing delimiter', () => {
    const deltas: string[] = [];
    const parser = new DelimiterStreamParser((c) => deltas.push(c));
    parser.push('青石镇集市人声鼎沸。');
    parser.push('<<<META_TYPO>>>{"bad":true}');
    const res = parser.finish();
    expect(res.narration).toBe('青石镇集市人声鼎沸。');
    expect(res.hasMetaDelimiter).toBe(false);
    expect(deltas.join('')).not.toContain('META_TYPO');
  });
});

describe('openaiClient SSE filtering, idle timeout, and errors (Task P2-2, Review Focus #2 & #4)', () => {
  function localConfig() {
    const s = createDefaultAiSettings();
    s.enabled = true;
    s.activePreset = 'local_qwen';
    return toActiveAiConfig(s);
  }

  it('ignores delta.reasoning_content, filters split <think>, and asks Ollama not to think for local Qwen', async () => {
    let capturedBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return makeSseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"内部思考1"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"<thi"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"nk>隐藏思考</think>夜风吹过城门。"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    };

    const seen: string[] = [];
    const text = await chatCompletionStream(
      localConfig(),
      [{ role: 'user', content: 'hi' }],
      (c) => seen.push(c),
      { fetchImpl: mockFetch },
    );

    expect(capturedBody.think).toBe(false);
    expect(capturedBody.reasoning_effort).toBe('none');
    expect(text).toBe('夜风吹过城门。');
    expect(seen.join('')).toBe('夜风吹过城门。');
  });

  it('sends the no-think hints only to Ollama endpoints, never to a plain OpenAI-compatible server', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const recordingFetch: typeof fetch = async (_url, init) => {
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const settings = createDefaultAiSettings();
    settings.enabled = true;
    settings.activePreset = 'custom';
    settings.profiles.custom.baseUrl = 'https://api.example.com/v1';
    settings.profiles.custom.model = 'some-model';
    settings.profiles.custom.disableThinking = true;
    await chatCompletionJson(toActiveAiConfig(settings), [{ role: 'user', content: 'hi' }], {
      fetchImpl: recordingFetch,
    });

    // A strict server would reject reasoning_effort "none" (it only knows low/medium/high).
    expect(seenBodies[0]).not.toHaveProperty('think');
    expect(seenBodies[0]).not.toHaveProperty('reasoning_effort');
  });

  it('uses idle timeout (survives slow steady streaming longer than single idle window, aborts on silence)', async () => {
    // 4 chunks spaced 35ms apart = 140ms total > 80ms idleTimeoutMs, must SUCCEED!
    const slowSteadyFetch: typeof fetch = async () =>
      makeSseResponse(
        [
          'data: {"choices":[{"delta":{"content":"山"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"雨"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"欲"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"来"}}]}\n\n',
          'data: [DONE]\n\n',
        ],
        35,
      );

    const out = await chatCompletionStream(
      localConfig(),
      [{ role: 'user', content: 'hi' }],
      () => {},
      { fetchImpl: slowSteadyFetch, idleTimeoutMs: 90 },
    );
    expect(out).toBe('山雨欲来');

    // Silent hung stream must time out cleanly
    const hungFetch: typeof fetch = async (_url, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener('abort', () => {
              controller.error(new Error('aborted'));
            });
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );

    await expect(
      chatCompletionStream(localConfig(), [{ role: 'user', content: 'hi' }], () => {}, {
        fetchImpl: hungFetch,
        idleTimeoutMs: 60,
      }),
    ).rejects.toThrow(/空闲超时/);
  });

  it('reports readable Chinese error on HTTP 401 and strips code fences in JSON mode', async () => {
    const authFailFetch: typeof fetch = async () => new Response('invalid key', { status: 401 });
    await expect(
      chatCompletionJson(localConfig(), [{ role: 'user', content: 'hi' }], { fetchImpl: authFailFetch }),
    ).rejects.toThrow(/认证失败/);

    const fencedFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '<think>ok</think>\n```json\n{"a":1}\n```' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const cleaned = await chatCompletionJson(localConfig(), [{ role: 'user', content: 'hi' }], {
      fetchImpl: fencedFetch,
    });
    expect(JSON.parse(cleaned)).toEqual({ a: 1 });
  });

  it('auto-retries once without think, reasoning_effort and response_format on HTTP 400 in both JSON and stream modes', async () => {
    const seenJsonBodies: Array<Record<string, unknown>> = [];
    const jsonCompatFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenJsonBodies.push(body);
      if ('think' in body || 'response_format' in body) {
        return new Response('unknown field think or response_format', { status: 400 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const jsonOut = await chatCompletionJson(localConfig(), [{ role: 'user', content: 'hi' }], {
      fetchImpl: jsonCompatFetch,
    });
    expect(seenJsonBodies).toHaveLength(2);
    expect(seenJsonBodies[0].think).toBe(false);
    expect(seenJsonBodies[0].reasoning_effort).toBe('none');
    expect(seenJsonBodies[0].response_format).toEqual({ type: 'json_object' });
    expect(seenJsonBodies[1].think).toBeUndefined();
    expect(seenJsonBodies[1].reasoning_effort).toBeUndefined();
    expect(seenJsonBodies[1].response_format).toBeUndefined();
    expect(JSON.parse(jsonOut)).toEqual({ ok: true });

    // A server that chokes on reasoning_effort alone also gets the stripped retry.
    const pickyBodies: Array<Record<string, unknown>> = [];
    const pickyFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      pickyBodies.push(body);
      if ('reasoning_effort' in body) return new Response('unsupported reasoning_effort', { status: 400 });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const pickyOut = await chatCompletionJson(localConfig(), [{ role: 'user', content: 'hi' }], {
      fetchImpl: pickyFetch,
    });
    expect(pickyBodies).toHaveLength(2);
    expect(pickyBodies[1]).not.toHaveProperty('reasoning_effort');
    expect(JSON.parse(pickyOut)).toEqual({ ok: true });

    const seenStreamBodies: Array<Record<string, unknown>> = [];
    const streamCompatFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenStreamBodies.push(body);
      if ('think' in body) {
        return new Response('unknown field think', { status: 400 });
      }
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"兼容降级成功。"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    };

    const streamOut = await chatCompletionStream(
      localConfig(),
      [{ role: 'user', content: 'hi' }],
      () => {},
      { fetchImpl: streamCompatFetch },
    );
    expect(seenStreamBodies).toHaveLength(2);
    expect(seenStreamBodies[1].think).toBeUndefined();
    expect(streamOut).toBe('兼容降级成功。');
  });
});
