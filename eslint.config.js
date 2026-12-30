import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// \u002F is a slash. A plain one would end the expression inside the selector below.
const SERVER_FOLDER = '(^|\\u002F)server(\\u002F|$)';
const NO_SERVER_CODE = 'Only routes in src/app/api may use the server folder.';

export default tseslint.config(
  { ignores: ['.next', 'next-env.d.ts', 'node_modules', 'coverage'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.next,
    ],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // This code runs only in the browser, but Next.js brings the types of Node's globals.
    files: ['src/{components,editor,model,sync}/**', 'src/App.tsx', 'src/app/{Editor.tsx,EditorLoader.tsx,session.ts}'],
    rules: { 'no-restricted-globals': ['error', 'Buffer', 'global', 'process'] },
  },
  {
    // Everything except the routes. Server code holds secrets and would also make the page much larger.
    files: ['src/{components,editor,model,sync,app}/**', 'src/App.tsx'],
    ignores: ['src/app/api/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: SERVER_FOLDER, message: NO_SERVER_CODE }] }],
      'no-restricted-syntax': [
        'error',
        { selector: `ImportExpression[source.value=/${SERVER_FOLDER}/]`, message: NO_SERVER_CODE },
        { selector: `ImportExpression TemplateElement[value.raw=/${SERVER_FOLDER}/]`, message: NO_SERVER_CODE },
      ],
    },
  },
  {
    files: ['*.config.js', 'scripts/*.js'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
);
