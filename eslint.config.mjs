// Lint with SonarSource's own JavaScript/TypeScript rules (eslint-plugin-sonarjs), so that what
// SonarQube will say about a file is known before it is pushed. SonarQube Cloud stays the judge:
// this is the same rule set run early, not a replacement for the quality gate.
import sonarjs from "eslint-plugin-sonarjs";
import tseslint from "typescript-eslint";

export default [
  { ignores: ["node_modules/**", "coverage/**", "runs/**", "spec/**", "build/.tmp/**", "build/log/**", "sim/sample-repo/**"] },
  {
    files: ["**/*.ts", "**/*.mjs"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: { allowDefaultProject: ["*.mjs", "bin/*.mjs", "build/*.mjs"] }, tsconfigRootDir: import.meta.dirname }
    }
  },
  sonarjs.configs.recommended
];
