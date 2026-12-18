/** Where to go after signing in: the page that sent us to sign in, if it is one of ours. */
export function afterSignIn(next: unknown): string {
  // Only same-app paths: "//evil.example", "https://…", and "/" followed by a backslash (which
  // browsers read as "//") would leave the app.
  return typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/';
}
