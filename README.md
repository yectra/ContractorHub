# Contractor SaaS

Field service scheduling, dispatch, and technician execution application built with React, TypeScript, Vite, and AWS Amplify Gen 2.

## AWS Amplify Setup & Configuration

`amplify_outputs.json` is **gitignored** and must never be committed because it contains environment-specific AWS Cognito and AppSync resource identifiers. A structural reference template is provided in [`amplify_outputs.example.json`](./amplify_outputs.example.json).

### Local Development Bootstrap

1. Install dependencies:
   ```bash
   npm install
   ```
2. Configure your AWS CLI credentials (or AWS profile) for the target sandbox account.
3. Start the Amplify Gen 2 sandbox to deploy backend resources and generate a local `amplify_outputs.json`:
   ```bash
   npx ampx sandbox
   ```
4. In a separate terminal, start the frontend dev server:
   ```bash
   npm run dev
   ```
   > **Note:** If `amplify_outputs.json` was created or replaced after `npm run dev` was already running, restart the Vite dev server (`npm run dev`) so the bundler picks up the new file.

### Local vs. Deployed (CI/CD) Configuration

- **Local (`npx ampx sandbox`)**: Generates `amplify_outputs.json` at the project root for your personal sandbox stack. `src/amplify-config.ts` loads it automatically via Vite (`import.meta.glob`) and calls `Amplify.configure(...)` when valid `auth` / `data` settings are present.
- **Deployed / CI-CD**: AWS Amplify Hosting / CI pipelines run `ampx pipeline-deploy` (or `ampx generate outputs`) during the build to produce `amplify_outputs.json` before `npm run build` bundles the app.
- **Missing or Unconfigured Outputs**: If `amplify_outputs.json` does not exist yet or contains `{}` / placeholder values, `src/amplify-config.ts` logs a warning instead of configuring Amplify with empty settings, and `src/main.tsx` renders a non-crashing setup notice instead of mounting Cognito `<Authenticator>`.

## React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```
