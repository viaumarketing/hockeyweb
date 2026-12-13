// Lets the command-line scripts (tsx) load modules marked `import 'server-only'`. Next.js handles
// that marker itself; outside Next.js it has nothing to guard, so it resolves to an empty module.
import { register } from 'node:module';

const hook = `
export async function resolve(specifier, context, next) {
  if (specifier === 'server-only') return { url: 'data:text/javascript,', shortCircuit: true };
  return next(specifier, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hook)}`);
