// Google OAuth (refresh token -> access token) and a small fetch wrapper.

export async function accessToken(env) {
  console.log('[google] secrets present — client id:', !!env.GOOGLE_CLIENT_ID, 'client secret:', !!env.GOOGLE_CLIENT_SECRET, 'refresh token:', !!env.GOOGLE_REFRESH_TOKEN);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  console.log('[google] token refresh status:', r.status);
  if (!r.ok) throw new Error(`Google token ${r.status}: ${await r.text()}`);
  console.log('[google] access token obtained');
  return (await r.json()).access_token;
}

export async function gapi(token, url, opts = {}) {
  const r = await fetch(url, {
    ...opts,
    headers: { authorization: `Bearer ${token}`, ...(opts.headers || {}) },
  });
  if (!r.ok) {
    const err = new Error(`Google ${r.status} ${url.split('?')[0]}: ${await r.text()}`);
    err.status = r.status;
    throw err;
  }
  return r.status === 204 ? null : r.json();
}
