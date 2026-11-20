// Lets `node --test` load the real client sources: Vite resolves extensionless relative
// imports ("../store"); node does not. Registered from the tests that need it, before they
// dynamically import src modules. Bare specifiers (react, livekit-client) pass through.
export async function resolve(specifier, context, next) {
  if ((specifier.startsWith(".") || specifier.startsWith("/")) && !/\.[a-z]+$/.test(specifier)) {
    try {
      return await next(specifier + ".ts", context);
    } catch {
      // not a .ts module (or genuinely missing): fall through to the normal error
    }
  }
  return next(specifier, context);
}
