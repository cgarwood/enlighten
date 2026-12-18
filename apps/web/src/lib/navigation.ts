/** Where to go after signing in: the page that sent us to sign in, if it is one of ours. */
export function afterSignIn(next: unknown): string {
  // Only same-app paths: "//evil.example" or "https://…" would leave the app.
  return typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}
