import { describe, expect, it, vi } from 'vitest';
import { SignInFlows, signInPage, type SignInTarget } from './sign-in.ts';

function target(): SignInTarget & { begun: string[] } {
  const begun: string[] = [];
  return {
    begun,
    beginSignIn: vi.fn(async (_device, { state }) => {
      begun.push(state);
      return { ok: true as const, url: `https://accounts.example/authorize?state=${state}` };
    }),
    finishSignIn: vi.fn(async () => ({ ok: true as const })),
  };
}

const REDIRECT = SignInFlows.redirectUri(3000);

describe('signing in', () => {
  it('uses a loopback IP literal for the redirect', () => {
    expect(REDIRECT).toBe('http://127.0.0.1:3000/api/sign-in/callback');
  });

  it('finishes with the state it made, for the device it was made for, once', async () => {
    const t = target();
    const flows = new SignInFlows(t);
    const begun = await flows.begin('dev1', REDIRECT);
    expect(begun).toMatchObject({ ok: true });
    const state = t.begun[0]!;
    const back = `${REDIRECT}?code=abc&state=${state}`;

    await expect(flows.finish(back, 'dev2')).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('another device') },
    });
    await expect(flows.finish(back)).resolves.toMatchObject({ ok: true, deviceId: 'dev1' });
    expect(t.finishSignIn).toHaveBeenCalledWith('dev1', {
      url: back,
      state,
      redirectUri: REDIRECT,
    });
    // Used once.
    await expect(flows.finish(back)).resolves.toMatchObject({ ok: false });
  });

  it('refuses addresses it did not start, old ones and non-addresses', async () => {
    let now = 0;
    const t = target();
    const flows = new SignInFlows(t, () => now);
    await expect(flows.finish('not a url')).resolves.toMatchObject({ ok: false });
    await expect(flows.finish(`${REDIRECT}?code=x&state=nope`)).resolves.toMatchObject({
      ok: false,
    });
    await flows.begin('dev1', REDIRECT);
    now += 11 * 60_000;
    await expect(flows.finish(`${REDIRECT}?code=x&state=${t.begun[0]}`)).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('expired') },
    });
    expect(t.finishSignIn).not.toHaveBeenCalled();
  });

  it('refuses a sign-in page that isn’t HTTPS', async () => {
    const flows = new SignInFlows({
      beginSignIn: async () => ({ ok: true, url: 'javascript:alert(1)' }),
      finishSignIn: async () => ({ ok: true }),
    });
    await expect(flows.begin('dev1', REDIRECT)).resolves.toMatchObject({ ok: false });
  });

  it('escapes the message on the landing page', () => {
    expect(signInPage(false, '<b>x</b>')).toContain('&lt;b&gt;x&lt;/b&gt;');
  });
});
