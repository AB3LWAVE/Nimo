import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServerApp } from '../server.ts';

async function startEphemeralServer(rateLimitMax = 50) {
  const { server, wss } = await createServerApp({
    skipVite: true,
    rateLimitMax,
    rateLimitWindowMs: 60_000,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function close() {
    wss.clients.forEach((c) => {
      try {
        c.close();
      } catch {
        // Ignore
      }
    });
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return { baseUrl, close };
}

test('server exposes /api/health with security headers and returns JSON 404 for unknown /api routes', async () => {
  const srv = await startEphemeralServer();
  try {
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(
      healthRes.headers.get('cross-origin-opener-policy'),
      'same-origin-allow-popups'
    );
    const healthBody = (await healthRes.json()) as { ok: boolean; assistant: string };
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.assistant, 'Nimo');

    const notFoundRes = await fetch(`${srv.baseUrl}/api/nonexistent-endpoint`);
    assert.equal(notFoundRes.status, 404);
    assert.match(notFoundRes.headers.get('content-type') || '', /application\/json/);
    const notFoundBody = (await notFoundRes.json()) as { error: string };
    assert.match(notFoundBody.error, /not found/i);
  } finally {
    await srv.close();
  }
});

test('server validates malformed JSON, /api/chat, and /api/hybrid/fallback inputs cleanly', async () => {
  const srv = await startEphemeralServer();
  try {
    const badJsonRes = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"prompt":',
    });
    assert.equal(badJsonRes.status, 400);
    const badJson = (await badJsonRes.json()) as { error: string };
    assert.match(badJson.error, /malformed json/i);

    const emptyChatRes = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '   ' }),
    });
    assert.equal(emptyChatRes.status, 400);

    const badMimeRes = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Inspect',
        image: { data: 'AAAA', mimeType: 'application/pdf' },
      }),
    });
    assert.equal(badMimeRes.status, 400);
    assert.match(((await badMimeRes.json()) as { error: string }).error, /unsupported image format/i);

    const badTempRes = await fetch(`${srv.baseUrl}/api/hybrid/fallback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Hello', temperature: 9 }),
    });
    assert.equal(badTempRes.status, 400);
  } finally {
    await srv.close();
  }
});

test('server validates /api/audio/*, /api/learn/*, and /api/coding/assist payloads', async () => {
  const srv = await startEphemeralServer();
  try {
    const badVoiceRes = await fetch(`${srv.baseUrl}/api/audio/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello', voiceName: '../../etc/passwd' }),
    });
    assert.equal(badVoiceRes.status, 400);

    const badAudioMimeRes = await fetch(`${srv.baseUrl}/api/audio/transcribe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioBase64: 'AAAA', mimeType: 'text/plain' }),
    });
    assert.equal(badAudioMimeRes.status, 400);

    const badLearnAction = await fetch(`${srv.baseUrl}/api/learn/language`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delete_all' }),
    });
    assert.equal(badLearnAction.status, 400);

    const badQuizCount = await fetch(`${srv.baseUrl}/api/learn/general`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate_quiz', questionCount: 51, topic: 'Physics' }),
    });
    assert.equal(badQuizCount.status, 400);

    const badQuizType = await fetch(`${srv.baseUrl}/api/learn/general`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate_quiz', questionCount: 5, questionType: 'essay' }),
    });
    assert.equal(badQuizType.status, 400);

    const emptyCodingRes = await fetch(`${srv.baseUrl}/api/coding/assist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'explain', code: '', prompt: '' }),
    });
    assert.equal(emptyCodingRes.status, 400);
  } finally {
    await srv.close();
  }
});

test('server enforces per-IP rate limiting on /api/* while keeping /api/health available', async () => {
  const srv = await startEphemeralServer(3);
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${srv.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '' }),
      });
      assert.equal(res.status, 400);
    }

    const limitedRes = await fetch(`${srv.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '' }),
    });
    assert.equal(limitedRes.status, 429);
    assert.ok(limitedRes.headers.get('retry-after'));

    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
  } finally {
    await srv.close();
  }
});

test('server upgrades /ws/live WebSocket connections cleanly and returns structured error when GEMINI_API_KEY is unset', async () => {
  const { WebSocket } = await import('ws');
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const srv = await startEphemeralServer();
  try {
    const wsUrl = srv.baseUrl.replace('http://', 'ws://') + '/ws/live?mode=chat';
    const messagePromise = new Promise<{ error?: string }>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('WebSocket test timed out'));
      }, 4000);

      ws.on('message', (data) => {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(data.toString()) as { error?: string });
        } catch (err) {
          reject(err);
        }
      });

      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const payload = await messagePromise;
    assert.match(payload.error || '', /Gemini API key is missing|Settings > Secrets/i);
  } finally {
    if (prevKey !== undefined) {
      process.env.GEMINI_API_KEY = prevKey;
    }
    await srv.close();
  }
});
