/**
 * Read a request body of at most `maxBytes`, or `null` when it's bigger.
 *
 * Webhook bodies arrive before anything is authenticated, so a body is never
 * buffered whole: a declared `content-length` over the limit is refused
 * up front, and a chunked body is read piece by piece and abandoned (the
 * stream cancelled) as soon as it passes the limit.
 */
export async function readBodyWithLimit(req: Request, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!req.body) return Buffer.alloc(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}
