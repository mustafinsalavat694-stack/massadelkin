module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const openAiKey = process.env.OPENAI_API_KEY;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!openAiKey || !supabaseUrl || !supabaseKey) {
    return res.status(503).json({ error: 'AI service is not configured on the server.' });
  }

  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Sign in is required.' });

  try {
    // Verify the Supabase session before spending the server-side OpenAI key.
    const userResponse = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: supabaseKey, Authorization: `Bearer ${token}` }
    });
    if (!userResponse.ok) return res.status(401).json({ error: 'Session is invalid or expired.' });

    const body = req.body || {};
    if (body.model !== 'gpt-4o-mini' || !Array.isArray(body.messages) || body.messages.length > 4) {
      return res.status(400).json({ error: 'Invalid AI request.' });
    }
    const content = JSON.stringify(body);
    if (content.length > 5_000_000) return res.status(413).json({ error: 'Image or request is too large.' });

    const aiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openAiKey}` },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: body.messages,
        response_format: body.response_format?.type === 'json_object' ? { type: 'json_object' } : undefined,
        max_tokens: Math.min(Number(body.max_tokens) || 450, 700)
      })
    });
    const data = await aiResponse.json();
    if (!aiResponse.ok) return res.status(aiResponse.status).json({ error: data.error?.message || 'AI provider request failed.' });
    return res.status(200).json(data);
  } catch (error) {
    return res.status(500).json({ error: 'AI service temporarily unavailable.' });
  }
}
