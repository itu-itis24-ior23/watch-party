const ttl = 4 * 60 * 60;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/turn-credentials') return new Response(null, {status: 404});

    const origin = request.headers.get('Origin');
    const localPreview = ['localhost', '127.0.0.1'].includes(url.hostname)
      && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (origin !== env.SITE_ORIGIN && !localPreview) return new Response(null, {status: 403});

    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST',
      'Vary': 'Origin',
      'Cache-Control': 'no-store'
    };
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
    if (request.method !== 'POST') return new Response(null, {status: 405, headers: {...headers, Allow: 'POST, OPTIONS'}});
    // Either a Cloudflare TURN key (needs billing on the account) or a free Hugging Face token, which
    // gets Cloudflare's relays through Hugging Face's FastRTC service (10 GB a month, no card).
    const ownKey = env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN;
    if (!ownKey && !env.HF_TOKEN) return new Response(null, {status: 503, headers});

    const ip = request.headers.get('CF-Connecting-IP') || 'local';
    const {success} = await env.ISSUANCE_LIMIT.limit({key: 'watch-party:' + ip});
    if (!success) return new Response(null, {status: 429, headers: {...headers, 'Retry-After': '60'}});

    try {
      const response = ownKey
        ? await fetch('https://rtc.live.cloudflare.com/v1/turn/keys/'
            + encodeURIComponent(env.TURN_KEY_ID) + '/credentials/generate-ice-servers', {
            method: 'POST',
            headers: {Authorization: 'Bearer ' + env.TURN_KEY_API_TOKEN, 'Content-Type': 'application/json'},
            body: JSON.stringify({ttl}),
            signal: AbortSignal.timeout(6000)
          })
        : await fetch('https://fastrtc-turn-service.hf.space/credentials?ttl=' + ttl, {
            headers: {Authorization: 'Bearer ' + env.HF_TOKEN},
            signal: AbortSignal.timeout(6000)
          });
      if (response.ok) {
        const body = await response.json();
        // browsers can't use port 53, so drop those entries rather than let them time out
        const iceServers = [body.iceServers ?? body].flat()
          .map(s => ({...s, urls: [s.urls].flat().filter(url => !/:53(\?|$)/.test(url))}))
          .filter(s => s.urls.length);
        if (iceServers.some(s => s.username && s.credential && s.urls.some(url => /^turns?:/.test(url)))) {
          return Response.json({iceServers, ttl}, {headers});
        }
      }
    } catch {
      // Upstream responses may contain credentials. Only expose the failure status.
    }
    return new Response(null, {status: 502, headers});
  }
};
