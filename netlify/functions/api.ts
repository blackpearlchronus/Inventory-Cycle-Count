import { handleApiRequest } from './_shared/apiHandler.ts';

const MAX_BODY_BYTES = 5 * 1024 * 1024;

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  let parsedBody: unknown = undefined;
  if (method !== 'GET' && method !== 'HEAD' && method !== 'DELETE') {
    const contentLength = Number(request.headers.get('content-length') || '0');
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return jsonResponse(413, { ok: false, code: 'payload_too_large', message: 'Request body is too large.' });
    }
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return jsonResponse(413, { ok: false, code: 'payload_too_large', message: 'Request body is too large.' });
    }
    if (raw.trim().length > 0) {
      try {
        parsedBody = JSON.parse(raw);
      } catch {
        return jsonResponse(400, { ok: false, code: 'invalid_json', message: 'Invalid JSON request body.' });
      }
    }
  }

  const result = await handleApiRequest(
    method,
    url.pathname,
    parsedBody,
    request.headers.get('authorization'),
  );
  return jsonResponse(result.status, result.body);
}
