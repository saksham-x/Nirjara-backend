import js from '@eslint/js';
import globals from 'globals';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

/**
 * ESLint and Prettier are split by responsibility rather than overlapped:
 * ESLint owns code correctness, Prettier owns formatting. `eslint-config-prettier`
 * is applied LAST and switches off every ESLint rule that could contradict
 * Prettier, so the two can never disagree about the same line.
 */
export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**'],
  },

  js.configs.recommended,

  /* Type-aware linting. Costs a little speed, but it is the only way to catch
     the failure modes that matter here — floating promises, unsafe `any`
     spreading out of a driver call, misused async handlers. */
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,

  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      /* A leading underscore is the conventional "intentionally unused" marker,
         which Express needs: error middleware must declare four parameters and
         some handlers legitimately ignore `req`. */
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],

      /* Type-only imports must be written as `import type`, which the
         `verbatimModuleSyntax` compiler option also requires. */
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],

      /* An unawaited promise in a request handler is a silently lost error. */
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',

      /* All application output goes through pino so it is structured,
         level-filtered and redacted. The one legitimate exception is overridden
         below. */
      'no-console': 'error',

      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-return-await': 'off',
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
    },
  },

  {
    /* The config loader runs before the logger exists — it *is* what configures
       the logger — so console.error is the only way it can report a failure. */
    files: ['src/config/index.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  {
    /* Tests are linted with the same rules as the code they cover — that is the
       point of including them in tsconfig.json — with two narrow exceptions.

       supertest types `response.body` as `any`, deliberately: it is a JSON
       payload it cannot know the shape of. Asserting against it therefore trips
       every no-unsafe-* rule, and the alternative — a cast on each of a hundred
       assertions — would bury what each test is actually checking. The value
       those rules protect is low here anyway: an assertion against the wrong
       shape fails the test, which is the whole mechanism.

       require-await is off because `asyncHandler` takes a promise-returning
       function, so a test handler must be `async` even when it awaits nothing. */
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },

  {
    /* This config file itself is plain JS and is not part of the TS project,
       so type-aware rules cannot run on it. */
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  prettier,
);
