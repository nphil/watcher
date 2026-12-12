// Lets `node --experimental-strip-types` follow extensionless relative imports (`./image`) the way webpack does in the plugin build.
import { register } from 'node:module';

register('./ts-resolve-hooks.mjs', import.meta.url);
