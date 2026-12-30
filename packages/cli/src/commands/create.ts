import chalk from 'chalk';
import { mkdir, writeFile, readFile } from 'fs/promises';
import { basename, dirname, join } from 'path';
import { createRequire } from 'module';
import { intro, text, isCancel, cancel, outro } from '@clack/prompts';
import {
  agentsGuide,
  sampleFiles,
  siteText,
  TEMPLATE_LANGUAGES,
  type TemplateLanguage,
} from '../templates/project.js';

const require = createRequire(import.meta.url);
const pkg = require('../../package.json');
const version = pkg.version;

interface CreateOptions {
  template?: string;
  language?: string;
  nonInteractive?: boolean;
}

export async function createCommand(name?: string, options?: CreateOptions) {
  const isNonInteractive = options?.nonInteractive;
  const language = (options?.language ?? 'en').toLowerCase() as TemplateLanguage;
  if (!TEMPLATE_LANGUAGES.includes(language)) {
    console.error(
      chalk.red(`Unsupported language "${language}". The template and interface are available in: ${TEMPLATE_LANGUAGES.join(', ')}.`)
    );
    process.exitCode = 1;
    return;
  }
  if (!isNonInteractive) {
    intro(chalk.bgBlue(' Create LearnMD Project '));
  }

  let projectName = name;
  if (!projectName && !isNonInteractive) {
    projectName = await askForProjectName();
  } else if (!projectName && isNonInteractive) {
    projectName = 'my-course';
  }

  if (!projectName) return;

  const isInWorkspace = await checkIfInLearnMDWorkspace();

  try {
    await mkdir(projectName, { recursive: true });
    await createBasicStructure(projectName, language);
    await updatePackageJson(projectName, basename(projectName), isInWorkspace);
    await createEssentialFiles(projectName, isInWorkspace);

    if (!isNonInteractive) {
      outro(chalk.green('LearnMD project created successfully!'));
      console.log(chalk.blue('Next steps:'));
    } else {
      console.log(chalk.green('LearnMD project created successfully!'));
      console.log('Next steps:');
    }
    console.log(`  cd ${projectName}`);
    console.log('  pnpm install');
    console.log('  pnpm dev\n');
  } catch (error) {
    console.error(chalk.red('\nError creating project:'), error);
    process.exit(1);
  }
}

async function checkIfInLearnMDWorkspace(): Promise<boolean> {
  try {
    const cwd = process.cwd();
    const rootPackageJson = await readFile(join(cwd, 'package.json'), 'utf-8');
    const pkg = JSON.parse(rootPackageJson);
    return pkg.name === 'learnmd' || pkg.workspaces?.length > 0;
  } catch {
    return false;
  }
}

async function askForProjectName(): Promise<string | undefined> {
  const result = await text({
    message: 'What is your project name?',
    defaultValue: 'my-course',
    placeholder: 'my-course',
    validate: (value) => {
      if (!value || !/^[a-z0-9-]+$/.test(value)) {
        return 'Project name must contain only lowercase letters, numbers, and hyphens';
      }
    },
  });

  if (isCancel(result)) {
    cancel('Operation cancelled.');
    return undefined;
  }

  return result as string;
}

async function createBasicStructure(projectPath: string, language: TemplateLanguage) {
  const dirs = ['courses/demo-course/lessons', 'public', 'src'];

  for (const dir of dirs) {
    await mkdir(join(projectPath, dir), { recursive: true });
  }

  await writeFile(join(projectPath, 'index.html'), getIndexHtml(language));
  await writeFile(join(projectPath, 'public/favicon.svg'), FAVICON);
  await writeFile(join(projectPath, 'src/main.tsx'), getMainTsx());
  await writeFile(join(projectPath, 'src/App.tsx'), getAppTsx());
  await writeFile(join(projectPath, 'src/index.css'), getIndexCss());
  await writeFile(join(projectPath, 'vite.config.ts'), getViteConfig());
  await writeFile(join(projectPath, 'tsconfig.json'), getTsConfig());
  await writeFile(join(projectPath, 'tsconfig.node.json'), getTsNodeConfig());
  await writeFile(join(projectPath, 'learnmd.config.ts'), getLearnMdConfig(language));
  await writeFile(join(projectPath, '.gitignore'), getGitIgnore());
  await writeFile(join(projectPath, 'AGENTS.md'), agentsGuide(language));

  for (const [path, content] of Object.entries(sampleFiles(language))) {
    await mkdir(join(projectPath, dirname(path)), { recursive: true });
    await writeFile(join(projectPath, path), content);
  }
}

export function getCourseConfig(courseName: string): string {
  return JSON.stringify(
    {
      title: {
        en: courseName,
        es: `${courseName} (ES)`,
      },
      description: {
        en: `An interactive course: ${courseName}`,
        es: `Un curso interactivo: ${courseName}`,
      },
      author: '',
      version: '1.0.0',
      difficulty: 'beginner',
      estimatedTime: '1 hour',
      tags: [],
      lessons: [],
    },
    null,
    2
  );
}

async function createEssentialFiles(projectPath: string, _isInWorkspace: boolean) {
  await writeFile(join(projectPath, '.npmrc'), 'auto-install-peers=true\n');
}

const FAVICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#3b82f6"/><path d="M8 9h7v14H8zm9 0h7v14h-7z" fill="#fff"/></svg>
`;

function getIndexHtml(language: TemplateLanguage): string {
  return `<!DOCTYPE html>
<html lang="${language}">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${siteText(language).title}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;
}

function getMainTsx(): string {
  return `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import '@learnmd/default-theme/styles';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
`;
}

function getAppTsx(): string {
  return `/// <reference types="vite/client" />
import { LearnMDProvider } from '@learnmd/core';
import {
  CatalogViewer,
  CourseViewer,
  ProfileViewer,
  MainLayout,
  Header,
  ContentPage,
  LearnMDRouter,
  GuardedPage,
  defaultMDXComponents,
} from '@learnmd/default-theme';
import { Routes, Route } from 'react-router-dom';
import { MDXProvider } from '@mdx-js/react';
import config from '../learnmd.config';

const components = defaultMDXComponents;

const lessonModules = import.meta.glob('../courses/*/lessons/*.mdx', { eager: true });
const allLessons = Object.entries(lessonModules).map(([path, mod]) => {
  const parts = path.split('/');
  const courseSlug = parts[2];
  const lessonSlug = parts[4].replace('.mdx', '');
  return {
    courseSlug,
    slug: lessonSlug,
    Component: (mod as any).default as React.ComponentType,
    frontmatter: (mod as any).frontmatter || {},
  };
});

const courseConfigsRaw = import.meta.glob('../courses/*/learnmd.json', { eager: true });
const coursesConfig = Object.entries(courseConfigsRaw).reduce((acc, [path, mod]) => {
  const courseSlug = path.split('/')[2];
  acc[courseSlug] = { id: courseSlug, ...((mod as any).default || mod) };
  return acc;
}, {} as Record<string, any>);

const overviewModules = import.meta.glob('../courses/*/overview.mdx', { eager: true });
const overviews = Object.fromEntries(
  Object.entries(overviewModules).map(([path, mod]) => [path.split('/')[2], (mod as any).default as React.ComponentType])
);

const homeModule = import.meta.glob('../home.mdx', { eager: true });
const HomeComponent = Object.values(homeModule)[0]
  ? (Object.values(homeModule)[0] as any).default
  : undefined;

const pageModules = import.meta.glob('../pages/*.mdx', { eager: true });

function App() {
  return (
    <LearnMDProvider config={config}>
      <MDXProvider components={components}>
        <LearnMDRouter basename={import.meta.env.BASE_URL}>
          <Routes>
            <Route
              path="/"
              element={<CatalogViewer courses={allLessons} coursesConfig={coursesConfig} HomeComponent={HomeComponent} />}
            />
            <Route
              path="/profile"
              element={
                <MainLayout>
                  <Header />
                  <ProfileViewer courses={allLessons} coursesConfig={coursesConfig} />
                </MainLayout>
              }
            />
            <Route
              path="/courses/:courseId/*"
              element={<CourseViewer allLessons={allLessons} coursesConfig={coursesConfig} overviews={overviews} />}
            />

            {config.customPages?.map((page, idx) => {
              const mod = pageModules['../' + page.componentPath];
              const Component = mod ? (mod as any).default : () => <div>Page not found</div>;
              return (
                <Route
                  key={idx}
                  path={page.path}
                  element={
                    <MainLayout>
                      <Header />
                      <ContentPage>
                        <GuardedPage path={page.path}>
                          <Component />
                        </GuardedPage>
                      </ContentPage>
                    </MainLayout>
                  }
                />
              );
            })}
          </Routes>
        </LearnMDRouter>
      </MDXProvider>
    </LearnMDProvider>
  );
}

export default App;
`;
}

function getIndexCss(): string {
  return `html,
body,
#root {
  min-height: 100vh;
}

body {
  margin: 0;
  min-width: 320px;
}
`;
}

function getViteConfig(): string {
  return `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(async () => {
  const [{ default: mdx }, { default: remarkGfm }, { default: remarkFrontmatter }, { default: remarkMdxFrontmatter }] =
    await Promise.all([
      import('@mdx-js/rollup'),
      import('remark-gfm'),
      import('remark-frontmatter'),
      import('remark-mdx-frontmatter'),
    ]);

  return {
    plugins: [
      {
        enforce: 'pre',
        ...mdx({
          remarkPlugins: [remarkGfm, remarkFrontmatter, remarkMdxFrontmatter],
          providerImportSource: '@mdx-js/react',
        }),
      },
      react(),
    ],
    resolve: {
      dedupe: ['react', 'react-dom', 'react-router-dom', '@mdx-js/react', '@learnmd/core'],
    },
  };
});
`;
}

function getTsConfig(): string {
  return `{
  "compilerOptions": {
    "target": "ES2020",
    "useDefineForClassFields": true,
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true
  },
  "include": ["src"],
  "references": [{ "path": "./tsconfig.node.json" }]
}
`;
}

function getTsNodeConfig(): string {
  return `{
  "compilerOptions": {
    "composite": true,
    "skipLibCheck": true,
    "module": "ESNext",
    "moduleResolution": "bundler",
    "allowSyntheticDefaultImports": true,
    "strict": true
  },
  "include": ["vite.config.ts"]
}
`;
}

function getGitIgnore(): string {
  return `node_modules/
dist/
.env
.env.local
*.log
.DS_Store
.vite/
.cache/
`;
}

async function updatePackageJson(projectPath: string, name: string, isInWorkspace: boolean) {
  const dependencies: Record<string, string> = {
    react: '^18.2.0',
    'react-dom': '^18.2.0',
    'react-router-dom': '^6.22.3',
    '@mdx-js/react': '^3.0.1',
  };

  const devDependencies: Record<string, string> = {
    '@types/react': '^18.2.0',
    '@types/react-dom': '^18.2.0',
    '@vitejs/plugin-react': '^4.2.0',
    '@mdx-js/rollup': '^3.0.1',
    'remark-gfm': '^4.0.0',
    'remark-frontmatter': '^5.0.0',
    'remark-mdx-frontmatter': '^4.0.0',
    typescript: '^5.4.0',
    vite: '^5.1.0',
    '@learnmd/cli': isInWorkspace ? 'workspace:*' : '^' + version,
    '@learnmd/core': isInWorkspace ? 'workspace:*' : '^' + version,
    '@learnmd/default-theme': isInWorkspace ? 'workspace:*' : '^' + version,
  };

  const packageJson = {
    name: name.toLowerCase().replace(/\s+/g, '-'),
    version: '0.0.1',
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'vite build',
      validate: 'learnmd validate',
    },
    dependencies,
    devDependencies,
  };

  await writeFile(join(projectPath, 'package.json'), JSON.stringify(packageJson, null, 2));
}

function getLearnMdConfig(language: TemplateLanguage): string {
  return `import { defineConfig } from '@learnmd/core';

export default defineConfig({
  title: '${siteText(language).title}',
  description: '${siteText(language).description}',
  defaultLanguage: '${language}',
  availableLanguages: ['${language}'],
  theme: {
    primaryColor: '#3b82f6',
    secondaryColor: '#14b8a6',
    headingFontFamily: '"Space Grotesk", "Inter", system-ui, sans-serif',
    contentMaxWidth: '72rem',
    darkMode: {
      enabled: true,
    },
  },
  gamification: {
    points: {
      lessonCompletion: 100,
      quizPassed: 10,
      quizPerfectScore: 25,
    },
  },
});
`;
}


