import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import mdx from '@mdx-js/rollup';
import { getMDXOptions } from '@learnmd/core';
import learnMdConfig from './learnmd.config';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/** Publishes the backend contract next to the docs, straight from its package. */
function publishContract(): Plugin {
  const source = resolve(__dirname, '../packages/contract/openapi.yaml');
  return {
    name: 'learnmd-publish-contract',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.split('?')[0].endsWith('/openapi.yaml')) return next();
        res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
        res.end(readFileSync(source));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'openapi.yaml', source: readFileSync(source) });
    },
  };
}

export default defineConfig(async () => {
  const mdxOptions = await getMDXOptions(learnMdConfig);

  return {
    base: '/LearnMD/',
    plugins: [
      {
        enforce: 'pre',
        ...mdx(mdxOptions)
      },
      react(),
      publishContract()
    ],
    resolve: {
      alias: {
        '@': resolve(__dirname, './src'),
      },
      dedupe: ['react', 'react-dom', 'react-router-dom', '@mdx-js/react', '@learnmd/core']
    },
  };
});
