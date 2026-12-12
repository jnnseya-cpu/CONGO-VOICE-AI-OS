import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import tseslint from "typescript-eslint";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),

  /*
   * An argument named with a leading underscore is a declared, deliberate
   * non-use: an interface the implementation must satisfy without needing the
   * value. Renaming it would lose that information, so the convention is
   * recognised instead of worked around.
   */
  {
    files: ["**/*.{ts,tsx,mjs}"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
    },
  },

  /*
   * A forgotten `await` on a security check is an open door, and the type
   * checker will not see it.
   *
   * `verifyPin` became asynchronous when the scrypt work was moved off the event
   * loop. One call site was missed:
   *
   *   if (!verifyPin(body.pin, account.pinHash)) throw badRequest(…)
   *
   * `!` accepts any value, a Promise is always truthy, so `!promise` is always
   * false — the PIN check on account deletion was silently disabled and
   * `tsc` reported nothing, because the code is perfectly well typed. A test
   * caught it; nothing else would have.
   *
   * This rule reads types and refuses a Promise used as a condition. It is
   * clean across the whole of src today, so it costs nothing to keep and it
   * closes the class rather than the instance.
   */
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-misused-promises": [
        "error",
        // Conditionals only. `checksVoidReturn` would flag every event handler
        // and React effect that calls an async function, which is idiomatic and
        // not what went wrong here.
        { checksConditionals: true, checksVoidReturn: false },
      ],
    },
  },

  /*
   * The three-way boundary, enforced.
   *
   * src/server, src/client and src/shared were separated by directory but
   * nothing stopped the line being crossed, and four imports had already
   * crossed it. The rule is one-directional:
   *
   *   shared  ← imports nothing from the platform. It is the contract.
   *   client  ← may import shared. Never server values.
   *   server  ← may import shared. Never client.
   *
   * Type-only imports across the client/server line are allowed on purpose: a
   * type is erased at build time and creates no runtime coupling, so a
   * component may name the shape of what a page hands it without being able to
   * reach the database that produced it.
   */
  {
    files: ["src/shared/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@server/*", "@client/*"], message: "src/shared is the contract both sides depend on; it may not depend on either." },
          ],
        },
      ],
    },
  },
  {
    files: ["src/client/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@server/*"],
              allowTypeImports: true,
              message: "A component may not run server code. Let the page fetch and pass the data in; `import type` is fine.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/server/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["@client/*"], message: "Server code may not reach into the component layer." },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
