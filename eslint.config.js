import babelParser from '@babel/eslint-parser';
import stylistic from '@stylistic/eslint-plugin';

export default [
  { ignores: ['dist/', '.wrangler/', '.vercel/'] },
  {
    plugins: { '@stylistic': stylistic },
    rules: { '@stylistic/quotes': ['error', 'single'] },
  },
  {
    files: ['**/*.ts'],
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: { parserOpts: { plugins: ['typescript'] } },
      },
    },
  },
];
