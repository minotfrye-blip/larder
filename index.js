// Larder grocery categorizer - Cloudflare Worker
// Proxies categorization requests to Anthropic's API with the API key
// kept server-side as a Wrangler secret.

const MODEL = 'claude-haiku-4-5-20251001';

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowedOrigin = env.ALLOWED_ORIGIN || '*';
    const corsOrigin = allowedOrigin === '*' || origin === allowedOrigin ? (allowedOrigin === '*' ? '*' : origin) : allowedOrigin;

    const corsHeaders = {
      'Access-Control-Allow-Origin': corsOrigin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    };

    // Preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);

    // Health check
    if (request.method === 'GET' && url.pathname === '/') {
      return new Response('Larder categorizer online', {
        headers: { ...corsHeaders, 'Content-Type': 'text/plain' },
      });
    }

    if (request.method !== 'POST' || url.pathname !== '/categorize') {
      return json({ error: 'Not found' }, 404, corsHeaders);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid JSON' }, 400, corsHeaders);
    }

    const item = (body.item || '').toString().trim();
    const categories = Array.isArray(body.categories) ? body.categories : [];

    if (!item) return json({ error: 'Missing item' }, 400, corsHeaders);
    if (!categories.length) return json({ error: 'Missing categories' }, 400, corsHeaders);
    if (item.length > 100) return json({ error: 'Item too long' }, 400, corsHeaders);
    if (categories.length > 30) return json({ error: 'Too many categories' }, 400, corsHeaders);

    if (!env.ANTHROPIC_API_KEY) {
      return json({ error: 'Server not configured' }, 500, corsHeaders);
    }

    const prompt = `You categorize grocery items. Pick the single best category from this list for the item "${item}".

Categories:
${categories.map(c => `- ${c}`).join('\n')}

Rules:
- Respond with ONLY the category name, exactly as written above.
- No punctuation, no explanation, no quotes.
- If nothing fits well, respond with: other`;

    try {
      const apiRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: 30,
          messages: [{ role: 'user', content: prompt }],
        }),
      });

      if (!apiRes.ok) {
        const errText = await apiRes.text();
        console.error('Anthropic API error', apiRes.status, errText);
        return json({ error: 'AI service error', category: 'other' }, 502, corsHeaders);
      }

      const data = await apiRes.json();
      const raw = (data?.content?.[0]?.text || '').toLowerCase().trim();

      // Validate against the allowed list. Tolerate trailing punctuation.
      const cleaned = raw.replace(/[.,;:!?'"`]/g, '').trim();
      const match = categories.find(c => c.toLowerCase() === cleaned);
      const category = match || 'other';

      return json({ category, item }, 200, corsHeaders);
    } catch (e) {
      console.error('Worker exception', e);
      return json({ error: 'Internal error', category: 'other' }, 500, corsHeaders);
    }
  },
};

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}
