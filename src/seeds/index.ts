/**
 * Seeder discovery.
 *
 * Importing a seeder module is what registers it, so this file is the one place
 * that has to know they exist. A feature module adds its seeder by adding one
 * line here; nothing else in the codebase changes.
 *
 * Registration by import side effect rather than by scanning the filesystem at
 * runtime: a directory walk would work in development and then find nothing in
 * `dist/`, where the files are `.js` and the paths differ. An explicit import is
 * also the only version that a bundler, the type checker and a reader can all
 * follow.
 */
import '@/seeds/example.seed.js';

export {
  getSeeders,
  registerSeeder,
  type Seeder,
  type SeedContext,
  type SeedResult,
} from '@/seeds/registry.js';
export { runSeeders, type SeedRunOptions, type SeedRunSummary } from '@/seeds/run-seeders.js';
